const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');
const { extractCurrentItems, resolveImageUrl, parseAuthor } = require('../check-wishlist');

async function extractFromFixture(fixtureName) {
  const html = fs.readFileSync(path.join(__dirname, 'fixtures', fixtureName), 'utf8');
  const browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage();
    // The fixtures reference live Amazon scripts and images; keep the test offline.
    await page.setJavaScriptEnabled(false);
    await page.setRequestInterception(true);
    page.on('request', (request) => request.abort());
    await page.setContent(html, { waitUntil: 'domcontentloaded' });
    return await extractCurrentItems(page);
  } finally {
    await browser.close();
  }
}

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
