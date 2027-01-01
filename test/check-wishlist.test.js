const test = require('node:test');
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');
const nodemailer = require('nodemailer');

test('requiring check-wishlist.js does not launch a browser or send email', () => {
  const originalLaunch = puppeteer.launch;
  const originalCreateTransport = nodemailer.createTransport;
  puppeteer.launch = () => {
    throw new Error('puppeteer.launch should not be called on require');
  };
  nodemailer.createTransport = () => {
    throw new Error('nodemailer.createTransport should not be called on require');
  };
  try {
    delete require.cache[require.resolve('../check-wishlist')];
    assert.doesNotThrow(() => require('../check-wishlist'));
  } finally {
    puppeteer.launch = originalLaunch;
    nodemailer.createTransport = originalCreateTransport;
  }
});

test('check-wishlist.js exports parsePrice, resolveUrl, and escapeHtml', () => {
  const mod = require('../check-wishlist');
  assert.equal(typeof mod.parsePrice, 'function');
  assert.equal(typeof mod.resolveUrl, 'function');
  assert.equal(typeof mod.escapeHtml, 'function');
});

const { parsePrice, resolveUrl, escapeHtml } = require('../check-wishlist');

test('parsePrice parses a plain dollar amount', () => {
  assert.equal(parsePrice('$12.99'), 12.99);
});

test('parsePrice parses an amount with no dollar sign', () => {
  assert.equal(parsePrice('12.99'), 12.99);
});

test('parsePrice strips thousands-separator commas', () => {
  assert.equal(parsePrice('$1,234.56'), 1234.56);
});

test('parsePrice parses a whole-dollar amount with no decimal', () => {
  assert.equal(parsePrice('$5'), 5);
});

test('parsePrice returns null for null input', () => {
  assert.equal(parsePrice(null), null);
});

test('parsePrice returns null for an empty string', () => {
  assert.equal(parsePrice(''), null);
});

test('parsePrice returns null when there is no parseable number', () => {
  assert.equal(parsePrice('Currently unavailable'), null);
});

test('resolveUrl resolves a relative href against the Amazon origin', () => {
  assert.equal(
    resolveUrl('/dp/B0123456789/ref=something'),
    'https://www.amazon.com/dp/B0123456789/ref=something'
  );
});

test('resolveUrl leaves an absolute href unchanged', () => {
  assert.equal(
    resolveUrl('https://www.amazon.com/dp/B0123456789'),
    'https://www.amazon.com/dp/B0123456789'
  );
});

test('resolveUrl returns null for null input', () => {
  assert.equal(resolveUrl(null), null);
});

test('resolveUrl returns null for an empty string', () => {
  assert.equal(resolveUrl(''), null);
});

test('escapeHtml escapes angle brackets, ampersands, and quotes', () => {
  assert.equal(
    escapeHtml(`<b>Tom & Jerry's "Big" Day</b>`),
    '&lt;b&gt;Tom &amp; Jerry&#39;s &quot;Big&quot; Day&lt;/b&gt;'
  );
});

test('escapeHtml leaves plain text unchanged', () => {
  assert.equal(escapeHtml('plain text'), 'plain text');
});

const { mergeItems } = require('../check-wishlist');

test('mergeItems adds items not yet seen', () => {
  const result = mergeItems([], [{ id: 'item_1', title: 'Book A', priceText: '$9.99', href: '/dp/A' }]);
  assert.deepEqual(result, [{ id: 'item_1', title: 'Book A', priceText: '$9.99', href: '/dp/A' }]);
});

test('mergeItems fills in a price for an item that previously had none', () => {
  const existing = [{ id: 'item_1', title: 'Book A', priceText: null, href: '/dp/A' }];
  const found = [{ id: 'item_1', title: 'Book A', priceText: '$9.99', href: '/dp/A' }];
  const result = mergeItems(existing, found);
  assert.equal(result.find((i) => i.id === 'item_1').priceText, '$9.99');
});

test('mergeItems keeps the existing priced item rather than overwriting it', () => {
  const existing = [{ id: 'item_1', title: 'Book A', priceText: '$9.99', href: '/dp/A' }];
  const found = [{ id: 'item_1', title: 'Book A', priceText: '$19.99', href: '/dp/A' }];
  const result = mergeItems(existing, found);
  assert.equal(result.find((i) => i.id === 'item_1').priceText, '$9.99');
});

test('mergeItems leaves a still-unpriced item unpriced when neither pass has a price', () => {
  const existing = [{ id: 'item_1', title: 'Book A', priceText: null, href: '/dp/A' }];
  const found = [{ id: 'item_1', title: 'Book A', priceText: null, href: '/dp/A' }];
  const result = mergeItems(existing, found);
  assert.equal(result.find((i) => i.id === 'item_1').priceText, null);
});

test('mergeItems preserves items absent from the new found list', () => {
  const existing = [{ id: 'item_1', title: 'Book A', priceText: '$9.99', href: '/dp/A' }];
  const result = mergeItems(existing, []);
  assert.deepEqual(result, existing);
});

const { extractItemsFromPage } = require('../check-wishlist');

test('extractItemsFromPage is exported as a standalone, zero-argument function', () => {
  assert.equal(typeof extractItemsFromPage, 'function');
  assert.equal(extractItemsFromPage.length, 0);
});
