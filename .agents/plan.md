# Planner (#40): Add tests for the scraper and price parsing using the saved Amazon pages

## Approach

`check-wishlist.js` currently has no importable surface: it runs a top-level `(async () => { ... })()` IIFE the moment the file loads, so `require('./check-wishlist')` in a test would immediately launch a real browser and attempt a real SMTP send. `parsePrice`, `resolveUrl`, and `escapeHtml` are already pure top-level functions but aren't exported. The merge-by-id logic (`itemMap` + its `mergeItems` closure) and the DOM-extraction logic (`extractCurrentItems`'s `page.evaluate(() => {...})` callback) are both inlined inside `scrapeWishlist()`, with no handle a test can call independently.

This plan makes the file importable without side effects, extracts the merge logic into a standalone pure function, extracts the DOM-extraction callback into a standalone named function usable by both production code and fixture-driven browser tests, and adds unit/fixture tests for all of it. `test.yml` currently sets `PUPPETEER_SKIP_DOWNLOAD: 'true'`, which blocks the fixture tests from launching a real (headless) Chrome — that gets flipped to match the same Chrome-install pattern `check-wishlist.yml` already uses, since unit tests will now launch a browser against static fixture HTML (zero network) rather than a live page.

No scraping/merge/retry/selector behavior changes — every refactor here preserves the exact existing semantics (see `CLAUDE.md`'s load-bearing list), confirmed by the fixture tests passing against the same selectors and merge rule that existed before this change.

## Seams

| Function | Signature | Responsibility |
|---|---|---|
| `parsePrice` | `(text: string \| null) => number \| null` | Already exists (line 27); parses a price string into a float. Export only, no logic change. |
| `resolveUrl` | `(href: string \| null) => string \| null` | Already exists (line 33); resolves a relative href against `https://www.amazon.com`. Export only, no logic change. |
| `escapeHtml` | `(str: string) => string` | Already exists (line 38); escapes `& < > " '` for safe HTML interpolation. Export only, no logic change. |
| `mergeItems` | `(existingItems: Item[], foundItems: Item[]) => Item[]` | NEW. Pure extraction of the inline `itemMap`/`mergeItems` closure (lines 88-96). Merges `foundItems` into `existingItems` by `id`, keeping whichever version of each item has a non-null `priceText` (existing wins if it already has one; otherwise the new one replaces it). Returns a plain array, not a `Map`. |
| `extractItemsFromPage` | `() => Item[]` | NEW. Standalone top-level function extracted from the inline `page.evaluate(() => {...})` callback (lines 68-86). Must stay free of any closure over `page`/outer scope so it can be passed by reference to `page.evaluate()` both in `scrapeWishlist()` and directly in fixture-driven tests. Reads `document.querySelectorAll('[id^="item_"]')` and returns `{ id, title, priceText, href }[]`. |

`Item` shape (not a real type, just documentation): `{ id: string, title: string, priceText: string | null, href: string | null }`.

## Task breakdown

### Task 1/7 — Guard the load-time IIFE and export the existing pure functions

**Files:** `check-wishlist.js`, `test/check-wishlist.test.js` (new)

**RED** — create `test/check-wishlist.test.js`:

```js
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
```

Run `npx node --test test/check-wishlist.test.js` — both tests fail (module isn't importable without side effects yet; no exports exist).

**GREEN** — in `check-wishlist.js`, wrap the bottom IIFE (currently lines 203-251):

```js
(async () => {
  const items = await scrapeWishlist(WISHLIST_URL);
  ...
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
```

with a `require.main` guard, and add `module.exports` immediately after it:

```js
if (require.main === module) {
  (async () => {
    const items = await scrapeWishlist(WISHLIST_URL);
    ...
  })().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { parsePrice, resolveUrl, escapeHtml };
```

**Verify:** `npx node --test test/check-wishlist.test.js` — both tests pass. `npm run check` still works unchanged (still runs the real scrape when executed directly, since `require.main === module` is true for `node check-wishlist.js`).

---

### Task 2/7 — Unit tests for `parsePrice`, `resolveUrl`, `escapeHtml`

**Files:** `test/check-wishlist.test.js`

**RED/GREEN together** (these functions already exist and are already correct — this task is pure test-writing, not a behavior change): append to `test/check-wishlist.test.js`:

```js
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
```

**Verify:** `npx node --test test/check-wishlist.test.js` — all tests pass, with no code changes needed in `check-wishlist.js` (this task only adds coverage for existing, already-correct behavior).

---

### Task 3/7 — Extract and export `mergeItems`

**Files:** `check-wishlist.js`, `test/check-wishlist.test.js`

**RED** — append to `test/check-wishlist.test.js` (importing `mergeItems`, which doesn't exist yet, so these fail):

```js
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
```

**GREEN** — in `check-wishlist.js`, add a top-level `mergeItems` function near `parsePrice`/`resolveUrl`/`escapeHtml` (after line 40):

```js
function mergeItems(existingItems, foundItems) {
  const itemMap = new Map(existingItems.map((item) => [item.id, item]));
  for (const item of foundItems) {
    const existing = itemMap.get(item.id);
    if (!existing || (existing.priceText === null && item.priceText !== null)) {
      itemMap.set(item.id, item);
    }
  }
  return Array.from(itemMap.values());
}
```

Then replace the inline `itemMap`/`mergeItems` closure and every call site inside `scrapeWishlist()` (lines 88-96, 98-118, 120-135, 143) to thread a plain array through `mergeItems` instead of closing over a `Map`:

```js
let items = [];

const scrollAndCollect = async () => {
  items = mergeItems(items, await extractCurrentItems());

  let scrolled = 0;
  const scrollHeight = await page.evaluate(() => document.body.scrollHeight);
  while (scrolled <= scrollHeight) {
    await page.evaluate((y) => window.scrollBy(0, y), 800);
    scrolled += 800;
    await new Promise((resolve) => setTimeout(resolve, 250));
    items = mergeItems(items, await extractCurrentItems());
  }
  await new Promise((resolve) => setTimeout(resolve, 1000));
  items = mergeItems(items, await extractCurrentItems());

  await page.evaluate(() => window.scrollTo(0, 0));
  await new Promise((resolve) => setTimeout(resolve, 1000));
  items = mergeItems(items, await extractCurrentItems());
};

await scrollAndCollect();
console.log(`Unique items merged after first pass: ${items.length}`);

const missingAfterFirstPass = items.filter((i) => i.priceText === null).length;
if (missingAfterFirstPass > 0) {
  console.log(`${missingAfterFirstPass} item(s) still missing a price after first pass. Reloading and retrying once...`);
  await page.reload({ waitUntil: 'networkidle2', timeout: 30000 });
  await new Promise((resolve) => setTimeout(resolve, 1000));
  await scrollAndCollect();
  const missingAfterRetry = items.filter((i) => i.priceText === null).length;
  console.log(`${missingAfterRetry} item(s) still missing a price after retry.`);
}
```

And the final `return` (line 143) changes from `Array.from(itemMap.values()).map(...)` to `items.map(...)`.

Add `mergeItems` to `module.exports`: `module.exports = { parsePrice, resolveUrl, escapeHtml, mergeItems };`.

**Verify:** `npx node --test test/check-wishlist.test.js` — all tests pass. Read through `scrapeWishlist()` once more to confirm the merge rule (existing-wins-if-priced, else newest-with-a-price-wins) is identical to the pre-refactor `itemMap` closure — this is the one step in the plan most worth double-checking by hand, since it's on `CLAUDE.md`'s load-bearing list.

---

### Task 4/7 — Extract and export `extractItemsFromPage`

**Files:** `check-wishlist.js`, `test/check-wishlist.test.js`

**RED** — append to `test/check-wishlist.test.js`:

```js
const { extractItemsFromPage } = require('../check-wishlist');

test('extractItemsFromPage is exported as a standalone, zero-argument function', () => {
  assert.equal(typeof extractItemsFromPage, 'function');
  assert.equal(extractItemsFromPage.length, 0);
});
```

This fails because `extractItemsFromPage` doesn't exist yet. (Its actual DOM-reading behavior is verified in Tasks 6 and 7, against real fixture HTML in a real page — it can't be meaningfully unit-tested here since it depends on `document`, which doesn't exist outside a page context.)

**GREEN** — in `check-wishlist.js`, add a top-level `extractItemsFromPage` function (after `mergeItems`, still before `scrapeWishlist`), extracted verbatim from the current inline callback (lines 69-86):

```js
function extractItemsFromPage() {
  const results = [];
  document.querySelectorAll('[id^="item_"]').forEach((el) => {
    const titleEl = el.querySelector('[id^="itemName_"]') || el.querySelector('a[href*="/dp/"]');
    const priceEl =
      el.querySelector('[id^="itemPrice_"]') ||
      el.querySelector('.a-price .a-offscreen') ||
      el.querySelector('[class*="price"]');
    if (!titleEl) return;
    results.push({
      id: el.id,
      title: titleEl.textContent.trim(),
      priceText: priceEl ? priceEl.textContent.trim() : null,
      href: titleEl.tagName === 'A' ? titleEl.getAttribute('href') : titleEl.closest('a')?.getAttribute('href'),
    });
  });
  return results;
}
```

Replace the inline `extractCurrentItems` definition inside `scrapeWishlist()` (lines 68-86) with:

```js
const extractCurrentItems = () => page.evaluate(extractItemsFromPage);
```

Add `extractItemsFromPage` to `module.exports`: `module.exports = { parsePrice, resolveUrl, escapeHtml, mergeItems, extractItemsFromPage };`.

**Verify:** `npx node --test test/check-wishlist.test.js` — all tests pass. `extractItemsFromPage`'s selector logic is byte-for-byte identical to what was inline before (the item-container selector `[id^="item_"]`, per `CLAUDE.md`, is untouched).

---

### Task 5/7 — Let the test workflow launch a real (headless, offline) Chrome

**Files:** `.github/workflows/test.yml`

Tasks 6 and 7 need Puppeteer's Chrome binary available in the `test` required-status-check job. `test.yml` currently sets `PUPPETEER_SKIP_DOWNLOAD: 'true'` on `npm ci` because, until now, no test ever launched a browser. Mirror the exact pattern `.github/workflows/check-wishlist.yml` already uses (install Chrome's system dependencies, let `npm ci` download Chrome normally):

Change:

```yaml
      - run: npm ci
        env:
          PUPPETEER_SKIP_DOWNLOAD: 'true' # unit tests don't launch a browser; skip the Chromium download

      - run: npm test
```

to:

```yaml
      - name: Install headless Chrome system dependencies
        run: sudo apt-get update && sudo apt-get install -y libnss3 libatk-bridge2.0-0 libgtk-3-0 libgbm1 libasound2t64 || true

      - run: npm ci

      - run: npm test
```

Also update the file's header comment (currently: "Runs entirely against unit tests and fixtures -- no live Amazon or SMTP calls") — it's still accurate (fixture-driven browser tests still make zero network requests, see Tasks 6-7) so it can stay as-is; no wording change needed unless it explicitly claimed "no browser," which it doesn't.

**Verify:** No local verification is possible for the workflow file itself (it only runs in GitHub Actions). Confirm via `cat .github/workflows/test.yml` that the env var is gone and the new step matches `check-wishlist.yml`'s step verbatim. This task makes no code change to `check-wishlist.js` or any test file, so `npx node --test` should still pass unchanged (it was passing before this task, using whatever Chrome is available in the current environment already — `PUPPETEER_SKIP_DOWNLOAD` only affects environments where `npm ci` installs fresh).

---

### Task 6/7 — Fixture-based browser test: happy path

**Files:** `test/scrape-wishlist.test.js` (new)

**RED/GREEN together** (no `check-wishlist.js` change expected — this task exercises Tasks 3 and 4's seams against real fixture HTML and should pass once those are in place):

```js
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');
const { extractItemsFromPage } = require('../check-wishlist');

let browser;

test.before(async () => {
  browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox'] });
});

test.after(async () => {
  await browser.close();
});

async function loadFixture(fixtureName) {
  const page = await browser.newPage();
  await page.setJavaScriptEnabled(false);
  await page.setRequestInterception(true);
  page.on('request', (req) => req.abort());
  const html = fs.readFileSync(path.join(__dirname, 'fixtures', fixtureName), 'utf8');
  await page.setContent(html, { waitUntil: 'domcontentloaded' });
  return page;
}

test('the happy-path fixture yields 40 items, all with a price', async () => {
  const page = await loadFixture('wishlist-happy-path.html');
  try {
    const items = await page.evaluate(extractItemsFromPage);
    assert.equal(items.length, 40);
    assert.ok(items.every((i) => i.priceText !== null));
  } finally {
    await page.close();
  }
});
```

**Verify:** `npx node --test test/scrape-wishlist.test.js` — passes, confirming `extractItemsFromPage` reads exactly 40 items from `wishlist-happy-path.html`, each with a non-null `priceText`, with `setJavaScriptEnabled(false)` and request interception confirming zero network activity and no page-script execution (satisfies "no requests to Amazon" for this check).

---

### Task 7/7 — Fixture-based browser test: partial price failures, and fix the fixtures README

**Files:** `test/scrape-wishlist.test.js`, `test/fixtures/README.md`

`wishlist-partial-price-failures.html` does not actually contain any missing prices (confirmed: all 50 of its `itemPrice_` elements are populated) — the Analyzer and the issue both flagged this. Simulate the failure in memory instead of editing the fixture file on disk.

**RED/GREEN together** — append to `test/scrape-wishlist.test.js`:

```js
test('the partial-price-failures fixture yields 50 items; blanking a subset in memory simulates the missing-price scenario', async () => {
  const page = await loadFixture('wishlist-partial-price-failures.html');
  try {
    const blankedCount = await page.evaluate(() => {
      const priceEls = document.querySelectorAll('[id^="itemPrice_"]');
      const toBlank = Array.from(priceEls).slice(0, 10);
      toBlank.forEach((el) => {
        el.textContent = '';
      });
      return toBlank.length;
    });

    const items = await page.evaluate(extractItemsFromPage);
    assert.equal(items.length, 50);

    const missing = items.filter((i) => i.priceText === null || i.priceText === '');
    assert.equal(missing.length, blankedCount);
  } finally {
    await page.close();
  }
});
```

Then update `test/fixtures/README.md`'s `wishlist-partial-price-failures.html` bullet, which currently claims the file itself has empty `itemPrice_` elements — replace it with:

```markdown
- `wishlist-partial-price-failures.html` — despite the filename, every one of its 50 items has
  a populated `itemPrice_` element (confirmed by inspection; see issue #40). The missing-price
  scenario this fixture exists to guard against (see `CLAUDE.md`'s load-bearing fixes list,
  items 2 and 3) is synthesized in `test/scrape-wishlist.test.js` by blanking a subset of
  `itemPrice_` elements in memory after loading the fixture, since the file on disk doesn't
  contain the failure on its own.
```

**Verify:** `npx node --test test/scrape-wishlist.test.js` — both fixture tests pass. `npx node --test` (full suite, no args) — every test file in `test/` passes. `git diff test/fixtures/README.md` shows only the one corrected bullet, no other wording changes.

## Coverage checklist

| Acceptance criterion (issue #40) | Covered by |
|---|---|
| Happy path fixture yields 40 items, all priced. Other yields 50. | Task 6 (40, all priced), Task 7 (50, with a synthesized subset missing) |
| Importing `check-wishlist.js` does not launch a browser or send email. | Task 1 |
| `parsePrice`, `resolveUrl`, `escapeHtml` and the merge logic have unit tests. | Task 2 (`parsePrice`/`resolveUrl`/`escapeHtml`), Task 3 (`mergeItems`) |
| Everything runs in the existing required `test` check, with no requests to Amazon or SMTP. | Task 5 (enables Chrome in that workflow), Tasks 6-7 (fixtures loaded via `page.setContent` with `setJavaScriptEnabled(false)` + all requests intercepted and aborted — zero network calls) |

**What this plan does not touch** (per the issue's stated non-goal, "no behavior changes"):
- The scroll/retry timing, thresholds, or reload trigger condition in `scrapeWishlist()` — only *where* the merge/extraction logic lives changes, not when or how often it runs.
- The `[id^="item_"]` container selector or any other CSS selector in the extraction logic.
- `sendEmail()`'s IPv4 pre-resolution or any SMTP behavior — untouched by this plan entirely.
- `notification-state.js` and its existing 20 tests — untouched.
- The `check-wishlist.yml` live-run workflow — only `test.yml` changes, and only its Chrome-install step.
- Any new feature, bug fix, or behavior change to the scraper itself — bugs found in it have their own issues under the same epic, per the issue's non-goals.
