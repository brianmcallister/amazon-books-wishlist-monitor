const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');
const { extractCurrentItems, mergeItems, parsePrice, resolveImageUrl, parseAuthor } = require('../check-wishlist');

async function withFixturePage(fixtureName, run) {
  const html = fs.readFileSync(path.join(__dirname, 'fixtures', fixtureName), 'utf8');
  const browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage();
    // The fixtures reference live Amazon scripts and images; keep the test offline.
    await page.setJavaScriptEnabled(false);
    await page.setRequestInterception(true);
    page.on('request', (request) => request.abort());
    await page.setContent(html, { waitUntil: 'domcontentloaded' });
    return await run(page);
  } finally {
    await browser.close();
  }
}

const extractFromFixture = (fixtureName) => withFixturePage(fixtureName, extractCurrentItems);

for (const fixtureName of ['wishlist-happy-path.html', 'wishlist-partial-price-failures.html']) {
  test(`every item in ${fixtureName} yields a real https cover image and a clean author`, async () => {
    const items = await extractFromFixture(fixtureName);
    assert.ok(items.length > 0);
    for (const item of items) {
      const image = resolveImageUrl(item.imageSrc);
      assert.match(image, /^https:\/\/m\.media-amazon\.com\/images\/I\//, `missing/placeholder image for "${item.title}"`);

      const author = parseAuthor(item.bylineText);
      assert.ok(author && author.length > 0, `missing author for "${item.title}"`);
      assert.ok(!author.startsWith('by '), `author still has "by " prefix for "${item.title}"`);
      assert.ok(!/\([^)]*\)$/.test(author), `author still has trailing format parenthetical for "${item.title}"`);
    }
  });
}

for (const [fixtureName, count] of [['wishlist-happy-path.html', 40], ['wishlist-partial-price-failures.html', 50]]) {
  test(`${fixtureName} yields ${count} items, all priced`, async () => {
    const items = await extractFromFixture(fixtureName);
    assert.equal(items.length, count);
    for (const item of items) {
      assert.ok(parsePrice(item.priceText) > 0, `missing price for "${item.title}"`);
    }
  });
}

test('items whose price elements are missing come back unpriced, and a later pass fills them in', async () => {
  const [failed, complete] = await withFixturePage('wishlist-partial-price-failures.html', async (page) => {
    const before = await extractCurrentItems(page);
    await page.evaluate(() => {
      // Remove every element the price selectors can match, including the
      // wrappers with "price" in their class. Leaving one behind yields ''
      // instead of null, which is the separate bug in issue #44.
      for (const el of [...document.querySelectorAll('[id^="item_"]')].slice(0, 10)) {
        el.querySelectorAll('[id^="itemPrice_"], [class*="price"]').forEach((node) => node.remove());
      }
    });
    return [await extractCurrentItems(page), before];
  });

  assert.equal(failed.length, 50);
  assert.equal(failed.filter((item) => item.priceText === null).length, 10);

  const merged = mergeItems(mergeItems(new Map(), failed), complete);
  assert.deepEqual(
    [...merged.values()].map((item) => item.priceText),
    complete.map((item) => item.priceText)
  );
});
