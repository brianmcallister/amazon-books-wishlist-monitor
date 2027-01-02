const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const test = require('node:test');
const assert = require('node:assert/strict');
const { scrapeWishlist } = require('../check-wishlist');

const FIXTURES_DIR = path.join(__dirname, 'fixtures');
const HAPPY_PATH_HTML = fs.readFileSync(path.join(FIXTURES_DIR, 'wishlist-happy-path.html'), 'utf8');
const EMPTY_HTML = fs.readFileSync(path.join(FIXTURES_DIR, 'wishlist-empty.html'), 'utf8');
const ONE_MISSING_PRICE_HTML = fs.readFileSync(path.join(FIXTURES_DIR, 'wishlist-one-missing-price.html'), 'utf8');
const SERVICE_UNAVAILABLE_HTML = '<!DOCTYPE html><html><head><title>Amazon.com</title></head><body><p>Service Unavailable</p></body></html>';

// Served with Content-Security-Policy: default-src 'none' so a fixture that still
// references live Amazon scripts/images (the happy-path capture does) cannot reach
// the internet, per the issue's "Testing the scrape" section.
function startServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      res.setHeader('Content-Security-Policy', "default-src 'none'");
      handler(req, res);
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ url: `http://127.0.0.1:${port}/wishlist`, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

test('happy path: 40 items, every fact collected, no reload', async () => {
  const { url, close } = await startServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(HAPPY_PATH_HTML);
  });
  try {
    const facts = {};
    const items = await scrapeWishlist(url, facts);
    assert.equal(items.length, 40);
    assert.equal(facts.httpStatus, 200);
    assert.equal(facts.finalUrl, url);
    assert.equal(facts.pageTitle, 'Amazon.com');
    assert.equal(facts.reloaded, false);
    assert.equal(typeof facts.bodyText, 'string');
  } finally {
    await close();
  }
});

test('a 503 response is recorded as-is; scrapeWishlist does not throw or retry on it', async () => {
  const { url, close } = await startServer((req, res) => {
    res.writeHead(503, { 'Content-Type': 'text/html' });
    res.end(SERVICE_UNAVAILABLE_HTML);
  });
  try {
    const facts = {};
    const items = await scrapeWishlist(url, facts);
    assert.equal(items.length, 0);
    assert.equal(facts.httpStatus, 503);
    assert.equal(facts.reloaded, false);
  } finally {
    await close();
  }
});

test('a 200 response with zero items is recorded as zero items, not an error', async () => {
  const { url, close } = await startServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(EMPTY_HTML);
  });
  try {
    const facts = {};
    const items = await scrapeWishlist(url, facts);
    assert.equal(items.length, 0);
    assert.equal(facts.httpStatus, 200);
    assert.equal(facts.pageTitle, 'Amazon.com');
    assert.equal(facts.reloaded, false);
  } finally {
    await close();
  }
});

test('a page with one missing price triggers exactly one reload', async () => {
  let requestCount = 0;
  const { url, close } = await startServer((req, res) => {
    requestCount++;
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(ONE_MISSING_PRICE_HTML);
  });
  try {
    const facts = {};
    const items = await scrapeWishlist(url, facts);
    assert.equal(items.length, 3);
    assert.equal(requestCount, 2); // first pass + exactly one reload
    assert.equal(facts.reloaded, true);
    assert.equal(facts.httpStatus, 200);
  } finally {
    await close();
  }
});

// Slow by design: the reload uses the same real, load-bearing 30000ms navigation
// timeout as a live run (CLAUDE.md says not to change it), so this test takes just
// over 30 seconds. The server never responds to the second request, which is the
// only way observed during planning to make Chrome's reload genuinely reject here
// (a reset/garbage/redirected connection was retried or silently absorbed instead).
test('a failure during the reload keeps the facts collected during the first pass', { timeout: 40000 }, async () => {
  let requestCount = 0;
  const { url, close } = await startServer((req, res) => {
    requestCount++;
    if (requestCount >= 2) return; // hang -- forces the real navigation timeout
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(ONE_MISSING_PRICE_HTML);
  });
  try {
    const facts = {};
    await assert.rejects(() => scrapeWishlist(url, facts));
    assert.equal(facts.httpStatus, 200);
    assert.equal(facts.finalUrl, url);
    assert.equal(facts.pageTitle, 'Amazon.com');
    assert.equal(facts.reloaded, true); // set before the reload() call that then hung
  } finally {
    await close();
  }
});
