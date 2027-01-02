# Planner (#40): Add tests for the scraper and price parsing using the saved Amazon pages

## Approach

This is a resumed run. An earlier pass through this pipeline (commits `3685073`..`08d4aa7`) already did the seam-extraction half of this issue: `check-wishlist.js` is guarded by `require.main === module` and exports `parsePrice`, `resolveUrl`, `parseAuthor`, `resolveImageUrl`, `mergeItems`, and `extractCurrentItems`. A subsequent manual merge of `main` (`68fd8c8`) brought in an independent, overlapping refactor (the thumbnail/author feature, `9493df0`) that covers some of the same ground a different way — `escapeHtml` now lives in, and is exported and unit-tested from, `email-html.js` rather than `check-wishlist.js`. Between the two, every function this issue's design names as needing tests is already a real, exported, independently-callable seam, and three of the four acceptance criteria already have passing coverage:

- `test/check-wishlist.test.js` already covers `parsePrice`, `resolveUrl`, `mergeItems`, and the require-has-no-side-effects guarantee.
- `test/email-html.test.js` already covers `escapeHtml`.
- `test/scraping-fixtures.test.js` already drives both fixtures through the real `extractCurrentItems` in headless Chrome with JS disabled and every request aborted (no live Amazon, no SMTP), satisfying the "offline, in the existing required check" requirement. `.github/workflows/test.yml` already runs a plain `npm ci && npm test` with no Chrome-download skip — nothing to change there.

What's left is the part of the design that hasn't been acted on yet:

1. **Exact fixture item counts aren't asserted anywhere.** Verified directly against the fixture files: `wishlist-happy-path.html` has exactly 40 `[id^="item_"]` elements and 40 `.a-offscreen` price strings (all parseable); `wishlist-partial-price-failures.html` has exactly 50 of each. The existing fixture test only asserts `items.length > 0`.
2. **The "partial price failures" fixture doesn't contain the failure its name and `test/fixtures/README.md` describe.** Checked directly: every one of its 50 `itemPrice_` elements already has real, non-empty price markup identical in shape to the happy-path fixture — a live capture can't freeze Amazon's client-side price-fetch API mid-failure. The design's own fix for this is to synthesize the failure in the test (remove a subset of `itemPrice_` elements in memory before extracting, then restore them and re-extract) rather than rely on the fixture file itself, and to correct the README's claim to match.

No production-code changes and no new seams are needed for either remaining item — both are additions to `test/scraping-fixtures.test.js` plus a doc correction. This keeps the non-goal ("no behavior changes") intact trivially: nothing in `check-wishlist.js` is touched.

## Seams

No new seams. Both tasks below call functions that already exist and are already exported — named here so neither task needs to re-derive a signature:

| Function | Signature | Responsibility | Source |
|---|---|---|---|
| `extractCurrentItems` | `(page: puppeteer.Page) => Promise<Item[]>` | Runs `page.evaluate(...)` to pull `{ id, title, priceText, href, imageSrc, imageAlt, bylineText }` for every `[id^="item_"]` element currently in the DOM. | `check-wishlist.js` (already exported) |
| `parsePrice` | `(text: string \| null) => number \| null` | Parses a price string (e.g. `"$12.99"`) into a float, or `null` if unparseable/absent. | `check-wishlist.js` (already exported) |
| `mergeItems` | `(itemMap: Map<string, Item>, found: Item[]) => Map<string, Item>` | Mutates and returns `itemMap`, merging each item in `found` by `id`: fills in `priceText`/`imageSrc`/`bylineText` from `found` only where the existing entry is missing that field, never overwriting a field the map already has. | `check-wishlist.js` (already exported) |

`Item` shape (documentation only): `{ id: string, title: string, priceText: string | null, href: string | null, imageSrc: string | null, imageAlt: string | null, bylineText: string | null }`.

## Task breakdown

### Task 1/2 — Assert exact fixture item counts and full price coverage for the happy-path fixture

**Files:**
- Modify: `test/scraping-fixtures.test.js`

**Interfaces:**
- Consumes: `extractFromFixture(fixtureName)` (already defined in this file), `parsePrice` from `../check-wishlist` (not yet imported in this file).
- Produces: nothing new for later tasks.

- [ ] **Step 1: Write the failing tests**

Add to `test/scraping-fixtures.test.js`, alongside the existing `require`s:

```js
const { extractCurrentItems, resolveImageUrl, parseAuthor, parsePrice } = require('../check-wishlist');
```

(extends the existing destructure with `parsePrice` — everything else on that line is unchanged)

Then add, after the existing `for (const fixtureName of [...])` block:

```js
const EXPECTED_ITEM_COUNTS = {
  'wishlist-happy-path.html': 40,
  'wishlist-partial-price-failures.html': 50,
};

for (const [fixtureName, expectedCount] of Object.entries(EXPECTED_ITEM_COUNTS)) {
  test(`${fixtureName} yields exactly ${expectedCount} items`, async () => {
    const items = await extractFromFixture(fixtureName);
    assert.equal(items.length, expectedCount);
  });
}

test('every item in wishlist-happy-path.html has a parseable price', async () => {
  const items = await extractFromFixture('wishlist-happy-path.html');
  for (const item of items) {
    assert.notEqual(parsePrice(item.priceText), null, `missing price for "${item.title}"`);
  }
});
```

- [ ] **Step 2: Run it to make sure it fails for the right reason**

Run: `npx node --test test/scraping-fixtures.test.js`
Expected: fails with `parsePrice is not defined` (or a `ReferenceError`) before the destructure edit is in place. This is a test-only change against already-correct production code, so once the import line above is added there's no separate red state to chase — the three new tests should pass immediately.

- [ ] **Step 3: No production code to write.** `extractCurrentItems` and `parsePrice` already produce the right values (confirmed above by counting `[id^="item_"]` and `.a-offscreen` occurrences directly in both fixture files: 40 and 50 respectively, all with real price text). This task only adds coverage for existing, already-correct behavior.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx node --test test/scraping-fixtures.test.js`
Expected: all tests pass, including the 5 pre-existing ones in this file.

- [ ] **Step 5: Commit**

```bash
git add test/scraping-fixtures.test.js
git commit -m "Assert exact fixture item counts and full price coverage for the happy-path fixture"
```

---

### Task 2/2 — Simulate the price-fetch failure in memory, verify merge/retry recovers it, and correct the fixture README

**Files:**
- Modify: `test/scraping-fixtures.test.js`
- Modify: `test/fixtures/README.md`

**Interfaces:**
- Consumes: `extractCurrentItems`, `mergeItems` from `../check-wishlist`; refactors the existing `extractFromFixture` helper in this file to share a new `loadFixturePage` helper (signature below) rather than duplicating the launch/setContent boilerplate.
- Produces: `loadFixturePage(fixtureName: string) => Promise<{ browser: puppeteer.Browser, page: puppeteer.Page }>` — available to any later test in this file that needs direct `page` access instead of just the extracted items.

- [ ] **Step 1: Write the failing test**

First, refactor the existing helper in `test/scraping-fixtures.test.js` so `extractFromFixture` is built on a reusable `loadFixturePage`:

```js
async function loadFixturePage(fixtureName) {
  const html = fs.readFileSync(path.join(__dirname, 'fixtures', fixtureName), 'utf8');
  const browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox'] });
  const page = await browser.newPage();
  // The fixtures reference live Amazon scripts and images; keep the test offline.
  await page.setJavaScriptEnabled(false);
  await page.setRequestInterception(true);
  page.on('request', (request) => request.abort());
  await page.setContent(html, { waitUntil: 'domcontentloaded' });
  return { browser, page };
}

async function extractFromFixture(fixtureName) {
  const { browser, page } = await loadFixturePage(fixtureName);
  try {
    return await extractCurrentItems(page);
  } finally {
    await browser.close();
  }
}
```

This replaces the current body of `extractFromFixture` one-for-one; nothing calling `extractFromFixture` changes.

Then extend the import line from Task 1 to add `mergeItems`:

```js
const { extractCurrentItems, resolveImageUrl, parseAuthor, parsePrice, mergeItems } = require('../check-wishlist');
```

Then add the new test:

```js
test('removing itemPrice_ elements in memory reproduces the failure wishlist-partial-price-failures.html is named for, and a second pass + mergeItems recovers every price', async () => {
  const { browser, page } = await loadFixturePage('wishlist-partial-price-failures.html');
  try {
    const BLANKED_COUNT = 10;

    await page.evaluate((count) => {
      const priceEls = Array.from(document.querySelectorAll('[id^="itemPrice_"]')).slice(0, count);
      window.__removedPriceEls = priceEls.map((node) => ({ parent: node.parentElement, node }));
      for (const { node } of window.__removedPriceEls) {
        node.remove();
      }
    }, BLANKED_COUNT);

    const firstPass = await extractCurrentItems(page);
    assert.equal(firstPass.length, 50);
    const missingAfterFirstPass = firstPass.filter((item) => item.priceText === null);
    assert.equal(missingAfterFirstPass.length, BLANKED_COUNT);

    // Simulate the reload-and-retry: Amazon's price-fetch API succeeds on the next attempt.
    await page.evaluate(() => {
      for (const { parent, node } of window.__removedPriceEls) {
        parent.appendChild(node);
      }
      delete window.__removedPriceEls;
    });

    const secondPass = await extractCurrentItems(page);
    const itemMap = mergeItems(new Map(), firstPass);
    mergeItems(itemMap, secondPass);
    const merged = Array.from(itemMap.values());

    assert.equal(merged.length, 50);
    assert.equal(merged.filter((item) => item.priceText === null).length, 0);
  } finally {
    await browser.close();
  }
});
```

- [ ] **Step 2: Run it to make sure it fails for the right reason**

Run: `npx node --test test/scraping-fixtures.test.js`
Expected: fails on the `loadFixturePage`/`mergeItems` references before the refactor and import edit above are applied (`loadFixturePage is not defined` / `mergeItems is not defined`).

- [ ] **Step 3: No `check-wishlist.js` changes.** `extractCurrentItems` and `mergeItems` already behave exactly as asserted — this reproduces the real scroll-merge + reload-retry recovery path (`CLAUDE.md`'s load-bearing items 2–3) against real fixture-derived DOM data instead of synthetic objects.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx node --test test/scraping-fixtures.test.js`
Expected: all tests in the file pass, including Task 1's and the 5 pre-existing ones.

- [ ] **Step 5: Correct `test/fixtures/README.md`**

Replace the existing `wishlist-partial-price-failures.html` bullet with:

```markdown
- `wishlist-partial-price-failures.html` — despite the name, every one of its 50 items
  already has a real, parseable price in the raw file; a live capture can't freeze Amazon's
  client-side price-fetch API mid-failure. `test/scraping-fixtures.test.js` synthesizes the
  failure instead: it removes a subset of `itemPrice_` elements in memory before extracting
  (so those items come back with `priceText: null`, matching the real failure), then restores
  them and re-extracts to verify `mergeItems` recovers every price -- the same scroll-merge +
  reload-retry behavior `check-wishlist.js` relies on (see `CLAUDE.md`'s load-bearing fixes
  list, items 2 and 3).
```

- [ ] **Step 6: Commit**

```bash
git add test/scraping-fixtures.test.js test/fixtures/README.md
git commit -m "Simulate the price-fetch failure in memory, verify merge/retry recovery, correct fixture README"
```

## Coverage checklist

| Acceptance criterion | Status | Task |
|---|---|---|
| Happy path fixture yields 40 items, all priced. The other yields 50. | Not yet asserted anywhere — counts verified by hand against the fixture files for this plan. | Task 1 |
| Importing `check-wishlist.js` does not launch a browser or send email. | Already done (`test/check-wishlist.test.js`, committed in the earlier pass). | None — pre-existing |
| `parsePrice`, `resolveUrl`, `escapeHtml`, and the merge logic have unit tests. | `parsePrice`/`resolveUrl`/`mergeItems` already covered in `test/check-wishlist.test.js`; `escapeHtml` already covered in `test/email-html.test.js` (it now lives in `email-html.js`, extracted independently by main's thumbnail feature). Task 2 adds real-fixture-driven merge/retry coverage on top, per the issue's design. | Already done + Task 2 |
| Everything runs in the existing required `test` check, with no requests to Amazon or SMTP. | Already done — `test/scraping-fixtures.test.js` disables JS and aborts every request; `.github/workflows/test.yml` runs a plain `npm ci && npm test`, no Chrome-download skip to undo. | None — pre-existing |

**What this plan does not touch**, matching the issue's stated non-goal ("No behavior changes"):

- No change to `scrapeWishlist()`, `extractCurrentItems`'s real DOM-extraction logic, `mergeItems`'s merge semantics, or any selector.
- No change to `sendEmail()` or any SMTP handling.
- No change to `.github/workflows/test.yml` or `check-wishlist.yml` — both already in the shape this issue needs.
- No new fixture files — the two in `test/fixtures/` already have the exact item counts the acceptance criteria ask for.
