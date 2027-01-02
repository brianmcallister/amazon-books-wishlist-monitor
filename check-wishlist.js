const dns = require('dns');
dns.setDefaultResultOrder('ipv4first');

const fs = require('fs');
const puppeteer = require('puppeteer');
const nodemailer = require('nodemailer');
const {
  loadNotifiedState,
  saveNotifiedState,
  partitionMatches,
  buildUpdatedState,
  pruneState,
  formatSuppressionSummary,
  isDryRun,
  formatDryRunMessage,
} = require('./notification-state');
const { buildEmailHtml } = require('./email-html');
const { buildAttempt, buildRunRecord } = require('./run-record');

const DEFAULT_WISHLIST_URL =
  'https://www.amazon.com/hz/wishlist/ls/9NVXER5P409J?type=wishlist&filter=unpurchased&sort=price-asc&viewType=list';
const DEFAULT_EMAIL_TO = 'brian@brianmcallister.com';

const WISHLIST_URL = process.env.WISHLIST_URL || DEFAULT_WISHLIST_URL;
const PRICE_THRESHOLD = Number(process.env.PRICE_THRESHOLD || 5);
const NOTIFIED_STATE_PATH = 'notified.json';
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

function parsePrice(text) {
  if (!text) return null;
  const match = text.replace(/,/g, '').match(/\$?(\d+(?:\.\d{1,2})?)/);
  return match ? parseFloat(match[1]) : null;
}

function resolveUrl(href) {
  if (!href) return null;
  return href.startsWith('http') ? href : new URL(href, 'https://www.amazon.com').toString();
}

function resolveImageUrl(rawSrc) {
  if (!rawSrc) return null;
  if (!rawSrc.startsWith('https://')) return null;
  if (rawSrc.includes('/images/G/01/wishlist/placeholder')) return null;
  return rawSrc;
}

function parseAuthor(bylineText) {
  if (!bylineText) return null;
  return bylineText
    .trim()
    .replace(/^by /, '')
    .replace(/\s*\([^)]*\)$/, '')
    .trim();
}

function mergeItems(itemMap, found) {
  for (const item of found) {
    const existing = itemMap.get(item.id);
    if (!existing) {
      itemMap.set(item.id, item);
      continue;
    }
    const merged = { ...existing };
    if (existing.priceText === null && item.priceText !== null) {
      merged.priceText = item.priceText;
      merged.title = item.title;
      merged.href = item.href;
    }
    // Compare resolved URLs so that Amazon's placeholder never blocks the real cover.
    if (!resolveImageUrl(existing.imageSrc) && resolveImageUrl(item.imageSrc)) {
      merged.imageSrc = item.imageSrc;
      merged.imageAlt = item.imageAlt;
    }
    if (!existing.bylineText && item.bylineText) {
      merged.bylineText = item.bylineText;
    }
    itemMap.set(item.id, merged);
  }
  return itemMap;
}

// Amazon virtualizes the wishlist: items scrolled out of view can have their price
// element (and image/byline) unmounted before a single end-of-scroll read would catch
// it. So instead of reading once at the bottom, we read at every scroll step and merge
// by item id, keeping whichever pass actually saw each field.
const extractCurrentItems = (page) =>
  page.evaluate(() => {
    const results = [];
    document.querySelectorAll('[id^="item_"]').forEach((el) => {
      const titleEl = el.querySelector('[id^="itemName_"]') || el.querySelector('a[href*="/dp/"]');
      const priceEl =
        el.querySelector('[id^="itemPrice_"]') ||
        el.querySelector('.a-price .a-offscreen') ||
        el.querySelector('[class*="price"]');
      const imageEl = el.querySelector('img');
      const bylineEl = el.querySelector('[id^="item-byline-"]');
      if (!titleEl) return;
      results.push({
        id: el.id,
        title: titleEl.textContent.trim(),
        priceText: priceEl ? priceEl.textContent.trim() : null,
        href: titleEl.tagName === 'A' ? titleEl.getAttribute('href') : titleEl.closest('a')?.getAttribute('href'),
        imageSrc: imageEl ? imageEl.getAttribute('src') : null,
        imageAlt: imageEl ? imageEl.getAttribute('alt') : null,
        bylineText: bylineEl ? bylineEl.textContent.trim() : null,
      });
    });
    return results;
  });

async function scrapeWishlist(url, facts = {}) {
  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-blink-features=AutomationControlled'],
  });

  try {
    const page = await browser.newPage();
    await page.setUserAgent(USER_AGENT);
    await page.setViewport({ width: 1280, height: 900 });

    const response = await page.goto(url, { waitUntil: 'networkidle2', timeout: 30000 });
    facts.httpStatus = response.status();
    facts.finalUrl = page.url();
    facts.pageTitle = await page.title();
    console.log(`HTTP status: ${facts.httpStatus}`);
    console.log(`Final URL: ${facts.finalUrl}`);
    console.log(`Page title: ${facts.pageTitle}`);

    const bodyText = await page.evaluate(() => document.body.innerText.slice(0, 500));
    facts.bodyText = bodyText;
    if (/robot|captcha|automated access|unusual traffic|api-services-support/i.test(bodyText)) {
      console.log('WARNING: page body looks like a bot-check/CAPTCHA page, not the wishlist.');
      console.log(`Body text preview: ${bodyText.replace(/\s+/g, ' ').trim()}`);
    }

    const itemMap = new Map();

    const scrollAndCollect = async () => {
      mergeItems(itemMap, await extractCurrentItems(page));

      let scrolled = 0;
      const scrollHeight = await page.evaluate(() => document.body.scrollHeight);
      while (scrolled <= scrollHeight) {
        await page.evaluate((y) => window.scrollBy(0, y), 800);
        scrolled += 800;
        await new Promise((resolve) => setTimeout(resolve, 250));
        mergeItems(itemMap, await extractCurrentItems(page));
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
      mergeItems(itemMap, await extractCurrentItems(page));

      // Scroll back to the top so items that got virtualized away during the descent
      // (in particular the cheapest ones, which sort first) get a final chance to
      // re-render with their price populated.
      await page.evaluate(() => window.scrollTo(0, 0));
      await new Promise((resolve) => setTimeout(resolve, 1000));
      mergeItems(itemMap, await extractCurrentItems(page));
    };

    await scrollAndCollect();
    console.log(`Unique items merged after first pass: ${itemMap.size}`);

    // Amazon's wishlist fetches live prices via a client-side API call that sometimes
    // fails outright for a subset of items (their own UI has a hidden "An error
    // occurred, please try again in a moment" alert for exactly this case). A reload
    // re-issues that call, so retry once for any item still missing a price.
    facts.reloaded = false;
    const missingAfterFirstPass = Array.from(itemMap.values()).filter((i) => i.priceText === null).length;
    if (missingAfterFirstPass > 0) {
      facts.reloaded = true;
      console.log(`${missingAfterFirstPass} item(s) still missing a price after first pass. Reloading and retrying once...`);
      await page.reload({ waitUntil: 'networkidle2', timeout: 30000 });
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await scrollAndCollect();
      const missingAfterRetry = Array.from(itemMap.values()).filter((i) => i.priceText === null).length;
      console.log(`${missingAfterRetry} item(s) still missing a price after retry.`);
    }

    if (process.env.SAVE_DEBUG_ARTIFACTS === 'true') {
      await page.screenshot({ path: 'wishlist-debug.png', fullPage: true });
      fs.writeFileSync('wishlist-debug.html', await page.content());
      console.log('Saved wishlist-debug.png and wishlist-debug.html');
    }

    return Array.from(itemMap.values()).map((item) => ({
      title: item.title,
      price: parsePrice(item.priceText),
      priceText: item.priceText,
      url: resolveUrl(item.href),
      image: resolveImageUrl(item.imageSrc),
      author: parseAuthor(item.bylineText),
    }));
  } finally {
    await browser.close();
  }
}

async function sendEmail({ matches, totalScanned }) {
  const smtpHost = process.env.SMTP_HOST;

  // nodemailer resolves both A and AAAA records for the SMTP host and picks a RANDOM
  // address from the combined list to connect to -- it does not use Node's
  // dns.setDefaultResultOrder, so half the time it dials an IPv6 address, which
  // GitHub Actions runners often can't route (ENETUNREACH). Pre-resolve to a
  // specific IPv4 address ourselves and connect to that literal IP instead; nodemailer
  // skips its own DNS resolution entirely when given an IP. servername is set
  // explicitly so TLS/SNI still validates against the real hostname.
  let connectHost = smtpHost;
  let tlsOptions;
  try {
    const { address } = await dns.promises.lookup(smtpHost, { family: 4 });
    connectHost = address;
    tlsOptions = { servername: smtpHost };
    console.log(`Resolved ${smtpHost} to IPv4 ${address} for the SMTP connection.`);
  } catch (err) {
    console.log(`Could not resolve an IPv4 address for ${smtpHost} (${err.message}); connecting by hostname.`);
  }

  const transporter = nodemailer.createTransport({
    host: connectHost,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === 'true',
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    tls: tlsOptions,
  });

  const to = process.env.EMAIL_TO || DEFAULT_EMAIL_TO;
  const from = process.env.EMAIL_FROM || process.env.SMTP_USER;

  const textLines = matches.map((m) => `- ${m.title} -- $${m.price.toFixed(2)}\n  ${m.url}`).join('\n\n');
  const text = `${matches.length} book(s) on your wishlist are under $${PRICE_THRESHOLD}:\n\n${textLines}\n\nScanned ${totalScanned} items from ${WISHLIST_URL}`;

  const html = buildEmailHtml({ matches, totalScanned, wishlistUrl: WISHLIST_URL, priceThreshold: PRICE_THRESHOLD });

  await transporter.sendMail({
    from,
    to,
    subject: `${matches.length} wishlist book${matches.length === 1 ? '' : 's'} under $${PRICE_THRESHOLD}`,
    text,
    html,
  });
}

const RUN_RECORD_PATH = 'run-record.json';

function writeRunRecord(facts, secrets) {
  try {
    fs.writeFileSync(RUN_RECORD_PATH, JSON.stringify(buildRunRecord(facts, secrets)));
  } catch (err) {
    console.log(`::warning::Failed to write ${RUN_RECORD_PATH}: ${err.message}`);
  }
}

if (require.main === module) {
  const runStart = new Date();
  const runFacts = {
    timestamp: runStart.toISOString(),
    runId: process.env.GITHUB_RUN_ID || null,
    runAttempt: process.env.GITHUB_RUN_ATTEMPT || null,
    sha: process.env.GITHUB_SHA || null,
    durationMs: null,
    attempts: [],
    threw: false,
    error: null,
    httpStatus: null,
    itemCount: null,
    pricedCount: null,
    matchesCount: null,
    freshCount: null,
    emailed: false,
    reloaded: null,
    bodyText: null,
  };
  const scrapeFacts = { httpStatus: null, finalUrl: null, pageTitle: null, bodyText: null, reloaded: false };

  function recordScrapeAttempt(threw, itemCount) {
    runFacts.httpStatus = scrapeFacts.httpStatus;
    runFacts.bodyText = scrapeFacts.bodyText;
    runFacts.reloaded = scrapeFacts.reloaded;
    runFacts.attempts.push(
      buildAttempt({
        threw,
        httpStatus: scrapeFacts.httpStatus,
        finalUrl: scrapeFacts.finalUrl,
        pageTitle: scrapeFacts.pageTitle,
        itemCount,
      })
    );
  }

  (async () => {
    let items;
    try {
      items = await scrapeWishlist(WISHLIST_URL, scrapeFacts);
    } catch (err) {
      recordScrapeAttempt(true, null);
      throw err;
    }
    recordScrapeAttempt(false, items.length);
    runFacts.itemCount = items.length;
    console.log(`Scanned ${items.length} items.`);

    items.forEach((i) => {
      console.log(`  - "${i.title.slice(0, 70)}" raw="${i.priceText}" parsed=${i.price}`);
    });

    const priced = items.filter((i) => i.price !== null).sort((a, b) => a.price - b.price);
    runFacts.pricedCount = priced.length;
    const skipped = items.length - priced.length;
    if (skipped > 0) {
      console.log(`${skipped} item(s) had no parseable price and were excluded.`);
    }

    const matches = priced.filter((i) => i.price < PRICE_THRESHOLD);
    runFacts.matchesCount = matches.length;

    const notifiedState = loadNotifiedState(NOTIFIED_STATE_PATH);
    const now = new Date();
    const { freshMatches, suppressedMatches } = partitionMatches(matches, notifiedState, now);
    runFacts.freshCount = freshMatches.length;

    console.log(
      formatSuppressionSummary({
        totalMatches: matches.length,
        suppressedCount: suppressedMatches.length,
        freshCount: freshMatches.length,
        threshold: PRICE_THRESHOLD,
      })
    );

    if (isDryRun(process.env) && freshMatches.length > 0) {
      console.log(formatDryRunMessage(freshMatches.length));
      return;
    }

    if (freshMatches.length === 0) {
      console.log('No email sent (all matches already notified recently).');
      return;
    }

    await sendEmail({ matches: freshMatches, totalScanned: items.length });
    console.log('Email sent.');
    runFacts.emailed = true;

    const updatedState = buildUpdatedState(notifiedState, freshMatches, now);
    const prunedState = pruneState(updatedState, now);
    saveNotifiedState(NOTIFIED_STATE_PATH, prunedState);
  })()
    .catch((err) => {
      runFacts.threw = true;
      runFacts.error = err;
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => {
      runFacts.durationMs = Date.now() - runStart.getTime();
      const secrets = {
        SMTP_HOST: process.env.SMTP_HOST,
        SMTP_USER: process.env.SMTP_USER,
        SMTP_PASS: process.env.SMTP_PASS,
        EMAIL_TO: process.env.EMAIL_TO || DEFAULT_EMAIL_TO,
        EMAIL_FROM: process.env.EMAIL_FROM,
      };
      writeRunRecord(runFacts, secrets);
      // Exit now on failure, as before: a handle left open by the error must not
      // keep the job running until it times out.
      if (runFacts.threw) process.exit(1);
    });
}

module.exports = { parseAuthor, resolveImageUrl, mergeItems, extractCurrentItems, scrapeWishlist };
