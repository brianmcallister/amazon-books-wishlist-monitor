# Planner (#37): Show book cover thumbnails and authors in the digest email

## Approach

The digest email currently renders a plain `<ul>` built inline inside `sendEmail()`, and `extractCurrentItems()`/`mergeItems()` only carry title, price, and href through the scrape. This plan adds a cover image and author to every scraped item without touching the load-bearing selector, scroll/merge/retry, or SMTP connection logic called out in `CLAUDE.md`, then replaces the inline `<ul>` with a new pure HTML-building module implementing the approved "compact list" layout (table-based, inline styles, 72px cover + title/author/price per row).

The shape is six bite-sized tasks: two standalone pure-function additions (author parsing, image-URL validation), a merge-logic refactor (independent merge of image/byline from price), a scrape-layer wiring task (verified against both fixtures with a Puppeteer `page.setContent` test, zero network), a new `email-html.js` module built and tested in isolation from SMTP, and a final wiring task that swaps `sendEmail()` over to it and confirms everything else (plain text, subject, price filter, 14-day suppression) is untouched.

## Seams

| Function | File | Signature | Responsibility |
|---|---|---|---|
| `parseAuthor` | `check-wishlist.js` | `(bylineText: string\|null) => string\|null` | Strip the leading `by ` and trailing `(Format)` from a raw byline, keep multiple authors as written. |
| `resolveImageUrl` | `check-wishlist.js` | `(rawSrc: string\|null) => string\|null` | Accept only `https:` cover URLs; reject Amazon's placeholder image and anything falsy. |
| `mergeItems` | `check-wishlist.js` | `(itemMap: Map, found: RawItem[]) => Map` | Merge a new scroll pass into the running item map, updating price/title/href only when price newly appears, and image/byline independently the first time each is seen — never regressing a field already found. |
| `extractCurrentItems` | `check-wishlist.js` | `(page: puppeteer.Page) => Promise<RawItem[]>` | Read the current DOM state of the wishlist page (unchanged selector/scroll behavior), now also returning `imageSrc`, `imageAlt`, `bylineText` per item. |
| `buildEmailHtml` | `email-html.js` (new) | `({ matches, totalScanned, wishlistUrl, priceThreshold }) => string` | Pure function producing the full compact-list HTML email body, independently testable without SMTP. |
| `escapeHtml` | `email-html.js` (moved from `check-wishlist.js`) | `(str: string) => string` | HTML-escape a string for safe interpolation into the email body. |

`RawItem` (internal shape, not exported): `{ id, title, priceText, href, imageSrc, imageAlt, bylineText }`.

## Task breakdown

### Review Focus

- A title, author, or alt text containing `&`, `<`, `"`, or `'` must come out escaped wherever it lands in the HTML (link text, `alt`, and anywhere it's inside an attribute) — not just in the visible text nodes. (Task 5)
- `resolveImageUrl` must reject `http://` and protocol-relative (`//...`) URLs, not just the literal placeholder path — "accept only `https:`" in the issue is a positive allow-list, not just a placeholder blocklist. (Task 2)
- A book with no author must omit that line entirely (not render an empty line/gap), per the issue's "When a book has no author, leave that line out." (Task 5)
- `mergeItems` must not let a pass that only finds a price overwrite an image/byline already captured by an earlier pass, and vice versa — both directions need their own test, not just one. (Task 3)
- The heading's singular/plural wording (`1 book ... is` vs `N books ... are`) is an exact string from the issue, easy to get half-right (plural count, singular verb). (Task 5)
- `check-wishlist.js` ends in a bottom-level IIFE that performs the real scrape-and-email run; once it's required from a test for the first time, that IIFE must not fire, or every subsequent `npm test` run triggers a real Puppeteer scrape and a real SMTP send. (Task 1)

### Task 1: `parseAuthor` pure function

**Files:**
- Modify: `check-wishlist.js`
- Test: `test/check-wishlist.test.js` (new)

**Interfaces:**
- Produces: `parseAuthor(bylineText: string|null): string|null`, used by Task 4's `scrapeWishlist()` wiring.

- [ ] **Step 1: Write the failing tests** in `test/check-wishlist.test.js`:

```js
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseAuthor } = require('../check-wishlist');

test('parseAuthor strips the leading "by " and trailing format parenthetical', () => {
  assert.equal(parseAuthor('by Michael Codella, Bruce Bennett (Kindle Edition)'), 'Michael Codella, Bruce Bennett');
});

test('parseAuthor keeps a single author as written', () => {
  assert.equal(parseAuthor('by Allan Weisbecker (Kindle Edition)'), 'Allan Weisbecker');
});

test('parseAuthor trims surrounding whitespace/newlines from the raw byline', () => {
  assert.equal(parseAuthor('\n        by Randall Munroe (Hardcover)\n    '), 'Randall Munroe');
});

test('parseAuthor handles a byline with no trailing parenthetical', () => {
  assert.equal(parseAuthor('by Randall Munroe'), 'Randall Munroe');
});

test('parseAuthor returns null for null/empty input', () => {
  assert.equal(parseAuthor(null), null);
  assert.equal(parseAuthor(''), null);
});
```

- [ ] **Step 2: Run to verify failure** — `npm test`. Expected: FAIL, `parseAuthor` is not exported / not defined.

- [ ] **Step 3: Implement `parseAuthor(bylineText)` in `check-wishlist.js`**, placed alongside the other pure helpers (`parsePrice`, `resolveUrl`). Trim the input, strip a leading `by ` (case-sensitive, matching the issue's exact format), then strip a trailing `(...)` group if present. Add it to `module.exports` — `check-wishlist.js` does not currently export anything; this task adds the first `module.exports` block.

  **Also guard the bottom-of-file IIFE** (`check-wishlist.js:203-251`, the `(async () => { ... })().catch(...)` that runs the actual scrape-and-email check) so that `require('../check-wishlist')` from a test doesn't execute it. Wrap the invocation:

  ```js
  if (require.main === module) {
    (async () => {
      // ...existing IIFE body, unchanged...
    })().catch((err) => {
      console.error(err);
      process.exit(1);
    });
  }
  ```

  This is a prerequisite for every other task in this plan that requires `check-wishlist.js` from a test file — without it, `npm test` would trigger a real Puppeteer scrape and a real SMTP send on every run. Verify by running `npm test` and confirming no `HTTP status:`/Puppeteer/SMTP log lines appear, only test output.

- [ ] **Step 4: Run to verify all five pass** — `npm test`. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add check-wishlist.js test/check-wishlist.test.js
git commit -m "Add parseAuthor to extract author names from a raw wishlist byline"
```

### Task 2: `resolveImageUrl` pure function

**Files:**
- Modify: `check-wishlist.js`
- Test: `test/check-wishlist.test.js`

**Interfaces:**
- Produces: `resolveImageUrl(rawSrc: string|null): string|null`, used by Task 4.

- [ ] **Step 1: Write the failing tests**, appended to `test/check-wishlist.test.js`:

```js
const { resolveImageUrl } = require('../check-wishlist');

test('resolveImageUrl accepts a real https cover URL unchanged', () => {
  const url = 'https://m.media-amazon.com/images/I/51-oOb7IldL._SS135_.jpg';
  assert.equal(resolveImageUrl(url), url);
});

test('resolveImageUrl rejects the Amazon placeholder image', () => {
  assert.equal(
    resolveImageUrl('https://m.media-amazon.com/images/G/01/wishlist/placeholder._CB544627345_.png'),
    null
  );
});

test('resolveImageUrl rejects a non-https URL', () => {
  assert.equal(resolveImageUrl('http://m.media-amazon.com/images/I/51-oOb7IldL._SS135_.jpg'), null);
});

test('resolveImageUrl rejects a protocol-relative URL', () => {
  assert.equal(resolveImageUrl('//m.media-amazon.com/images/I/51-oOb7IldL._SS135_.jpg'), null);
});

test('resolveImageUrl returns null for null/empty input', () => {
  assert.equal(resolveImageUrl(null), null);
  assert.equal(resolveImageUrl(''), null);
});
```

- [ ] **Step 2: Run to verify failure** — `npm test`. Expected: FAIL, `resolveImageUrl` not defined.

- [ ] **Step 3: Implement `resolveImageUrl(rawSrc)` in `check-wishlist.js`**, next to `resolveUrl`. Return `null` for falsy input, for anything not starting with `https://`, and for anything matching the placeholder path `/images/G/01/wishlist/placeholder`; otherwise return `rawSrc` unchanged. Add to `module.exports`.

- [ ] **Step 4: Run to verify all pass** — `npm test`. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add check-wishlist.js test/check-wishlist.test.js
git commit -m "Add resolveImageUrl to validate/filter scraped cover image URLs"
```

### Task 3: Independent image/byline merging in `mergeItems`

**Files:**
- Modify: `check-wishlist.js`
- Test: `test/check-wishlist.test.js`

**Interfaces:**
- Consumes: nothing new from Tasks 1–2.
- Produces: `mergeItems(itemMap: Map, found: RawItem[]): Map`, used by Task 4's `scrapeWishlist()` wiring (replaces the current closure-based merge inside `scrapeWishlist`).

This task refactors the existing in-`scrapeWishlist`-closure merge (`check-wishlist.js:89-96`) into a standalone, exported, directly-testable function, and changes its merge rule: price still only overwrites when the existing entry has no price yet (unchanged), but `imageSrc`/`imageAlt` and `bylineText` each independently fill in the first time they're seen, regardless of what happens to price in that same pass.

- [ ] **Step 1: Write the failing tests**, appended to `test/check-wishlist.test.js`:

```js
const { mergeItems } = require('../check-wishlist');

test('mergeItems fills in price after image/byline were already found', () => {
  const map = new Map();
  mergeItems(map, [{ id: '1', title: 'T', href: '/dp/X', priceText: null, imageSrc: 'https://img', imageAlt: 'alt', bylineText: 'by A' }]);
  mergeItems(map, [{ id: '1', title: 'T', href: '/dp/X', priceText: '$5.00', imageSrc: null, imageAlt: null, bylineText: null }]);
  assert.deepEqual(map.get('1'), { id: '1', title: 'T', href: '/dp/X', priceText: '$5.00', imageSrc: 'https://img', imageAlt: 'alt', bylineText: 'by A' });
});

test('mergeItems fills in image/byline after price was already found', () => {
  const map = new Map();
  mergeItems(map, [{ id: '1', title: 'T', href: '/dp/X', priceText: '$5.00', imageSrc: null, imageAlt: null, bylineText: null }]);
  mergeItems(map, [{ id: '1', title: 'T', href: '/dp/X', priceText: null, imageSrc: 'https://img', imageAlt: 'alt', bylineText: 'by A' }]);
  assert.deepEqual(map.get('1'), { id: '1', title: 'T', href: '/dp/X', priceText: '$5.00', imageSrc: 'https://img', imageAlt: 'alt', bylineText: 'by A' });
});

test('mergeItems does not let a priceless pass blank out an already-found price', () => {
  const map = new Map();
  mergeItems(map, [{ id: '1', title: 'T', href: '/dp/X', priceText: '$5.00', imageSrc: null, imageAlt: null, bylineText: null }]);
  mergeItems(map, [{ id: '1', title: 'T', href: '/dp/X', priceText: null, imageSrc: null, imageAlt: null, bylineText: null }]);
  assert.equal(map.get('1').priceText, '$5.00');
});
```

- [ ] **Step 2: Run to verify failure** — `npm test`. Expected: FAIL, `mergeItems` not defined (it's currently an unexported closure).

- [ ] **Step 3: Implement `mergeItems(itemMap, found)` in `check-wishlist.js`**, replacing the closure at `check-wishlist.js:89-96`:

```js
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
    if (!existing.imageSrc && item.imageSrc) {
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
```

Update every call site inside `scrapeWishlist()` (`scrollAndCollect`'s four `mergeItems(await extractCurrentItems())` calls) to `mergeItems(itemMap, await extractCurrentItems())` — same argument to `extractCurrentItems()` as before this task (it does not yet take a `page` parameter; that signature change is Task 4's job and will update these same call sites again). Add `mergeItems` to `module.exports`.

- [ ] **Step 4: Run to verify all pass** — `npm test`. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add check-wishlist.js test/check-wishlist.test.js
git commit -m "Merge image and byline independently of price in mergeItems"
```

### Task 4: Scrape image/byline through `extractCurrentItems` and `scrapeWishlist`

**Files:**
- Modify: `check-wishlist.js`
- Test: `test/scraping-fixtures.test.js` (new)

**Interfaces:**
- Consumes: `mergeItems` (Task 3), `parseAuthor` (Task 1), `resolveImageUrl` (Task 2).
- Produces: `extractCurrentItems(page)` now returns `imageSrc`/`imageAlt`/`bylineText` too; `scrapeWishlist()`'s final `.map()` now returns `image` and `author` fields on every item, alongside the existing `title`/`price`/`priceText`/`url`.

This is the task the Analyzer flagged as touching CLAUDE.md's load-bearing code. Do not change the `[id^="item_"]` selector, the scroll-then-merge loop, or the reload-and-retry condition (still keyed on missing *price* only) — only add data collection and export the function.

- [ ] **Step 1: Write the failing fixture test** in `test/scraping-fixtures.test.js`:

```js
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
    await page.setContent(html);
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
```

- [ ] **Step 2: Run to verify failure** — `npm test`. Expected: FAIL, `extractCurrentItems` is not exported (it's currently an inline closure inside `scrapeWishlist`) and/or returns no `imageSrc`/`bylineText`.

- [ ] **Step 3: Refactor `extractCurrentItems` into a standalone, exported `(page) =>` function** in `check-wishlist.js`, keeping the existing title/price/href logic byte-for-byte, and adding:

```js
const imageEl = el.querySelector('img');
const bylineEl = el.querySelector('[id^="item-byline-"]');
// ...pushed onto each result object:
imageSrc: imageEl ? imageEl.getAttribute('src') : null,
imageAlt: imageEl ? imageEl.getAttribute('alt') : null,
bylineText: bylineEl ? bylineEl.textContent.trim() : null,
```

Update every call site inside `scrapeWishlist()` to `extractCurrentItems(page)` (it no longer closes over `page` implicitly). Update the final `.map()` (`check-wishlist.js:143-148`) to add:

```js
image: resolveImageUrl(item.imageSrc),
author: parseAuthor(item.bylineText),
```

Add `extractCurrentItems` to `module.exports`.

- [ ] **Step 4: Run to verify the fixture tests pass** — `npm test`. Expected: PASS for both fixtures.

- [ ] **Step 5: Commit**

```bash
git add check-wishlist.js test/scraping-fixtures.test.js
git commit -m "Scrape cover image and byline through extractCurrentItems and scrapeWishlist"
```

### Task 5: `email-html.js` — the compact-list HTML builder

**Files:**
- Create: `email-html.js`
- Test: `test/email-html.test.js` (new)

**Interfaces:**
- Consumes: nothing from earlier tasks — takes plain `{ price, title, url, image, author }`-shaped match objects as input, matching the fields `scrapeWishlist()` now produces (Task 4), so it can be developed and tested independently of the scraper.
- Produces: `buildEmailHtml({ matches, totalScanned, wishlistUrl, priceThreshold }): string` and `escapeHtml(str): string`, used by Task 6.

Exact values from the issue, copied verbatim — pin these in the implementation, don't approximate:

- Container: white background, single column, max-width 640px, Arial/Helvetica font stack, padding `28px 32px` (desktop) / `20px 16px` (phone, via a `@media` max-width query — acceptable if the email client doesn't honor it, per the issue).
- Heading: 18px bold. Exactly `"{N} books on your wishlist are under ${threshold}"` for N ≠ 1, `"1 book on your wishlist is under ${threshold}"` for N = 1.
- Each row: 12px padding above/below, `1px solid #e3e3e3` line above it. Sorted by price ascending — `buildEmailHtml` must sort internally (do not assume the caller already sorted).
- Left of row: cover in a 72px square, vertically centered, 12px gap before the text column. Missing/placeholder image (already `null` by the time it reaches here, per Task 2/4) → plain grey 72px block instead of an `<img>`, so rows stay aligned.
- Right of row: title as a link — 15px text, 21px line-height, color `#0b57d0`, no underline, not truncated; then author (14px, `#5f6368`) **only if present** — omit the line entirely when absent; then price (15px bold, `#1f1f1f`).
- Footer: 13px, `#6b6b6b`, `1px` line above it: `"Scanned {totalScanned} items from your wishlist."` with "your wishlist" linking to `wishlistUrl`.
- Use the `_SS135_` image URL unchanged (no resizing/transform) and set `width`/`height` attributes on every `<img>`; `alt` is the book title.
- Title, author, and `wishlistUrl`/book `url` must all go through `escapeHtml` before being interpolated, including inside attributes (`href`, `alt`, `src`).

- [ ] **Step 1: Write the failing tests** in `test/email-html.test.js`:

```js
const test = require('node:test');
const assert = require('node:assert/strict');
const { escapeHtml, buildEmailHtml } = require('../email-html');

test('escapeHtml escapes &, <, >, ", and \'', () => {
  assert.equal(escapeHtml(`& < > " '`), '&amp; &lt; &gt; &quot; &#39;');
});

test('buildEmailHtml singular heading for exactly one book', () => {
  const html = buildEmailHtml({
    matches: [{ title: 'One Book', price: 4.5, url: 'https://amazon.com/dp/X', image: 'https://img/one.jpg', author: 'A. Author' }],
    totalScanned: 10,
    wishlistUrl: 'https://amazon.com/wishlist',
    priceThreshold: 5,
  });
  assert.match(html, /1 book on your wishlist is under \$5/);
});

test('buildEmailHtml plural heading and price-ascending row order for an odd number of books', () => {
  const html = buildEmailHtml({
    matches: [
      { title: 'Pricier', price: 4.99, url: 'https://amazon.com/dp/A', image: 'https://img/a.jpg', author: 'Auth A' },
      { title: 'Cheapest', price: 1.0, url: 'https://amazon.com/dp/B', image: 'https://img/b.jpg', author: 'Auth B' },
      { title: 'Middle', price: 3.0, url: 'https://amazon.com/dp/C', image: 'https://img/c.jpg', author: 'Auth C' },
    ],
    totalScanned: 20,
    wishlistUrl: 'https://amazon.com/wishlist',
    priceThreshold: 5,
  });
  assert.match(html, /3 books on your wishlist are under \$5/);
  const [cheapestIdx, middleIdx, pricierIdx] = ['Cheapest', 'Middle', 'Pricier'].map((t) => html.indexOf(t));
  assert.ok(cheapestIdx < middleIdx && middleIdx < pricierIdx, 'expected rows sorted lowest price first');
});

test('buildEmailHtml renders one row per book for four or more books', () => {
  const matches = ['A', 'B', 'C', 'D'].map((title, i) => ({
    title,
    price: i + 1,
    url: `https://amazon.com/dp/${title}`,
    image: `https://img/${title}.jpg`,
    author: `Author ${title}`,
  }));
  const html = buildEmailHtml({ matches, totalScanned: 30, wishlistUrl: 'https://amazon.com/wishlist', priceThreshold: 5 });
  assert.match(html, /4 books on your wishlist are under \$5/);
  for (const title of ['A', 'B', 'C', 'D']) {
    assert.match(html, new RegExp(title));
  }
});

test('buildEmailHtml renders a grey placeholder block when image is null', () => {
  const html = buildEmailHtml({
    matches: [{ title: 'No Cover', price: 2, url: 'https://amazon.com/dp/C', image: null, author: 'Auth' }],
    totalScanned: 5,
    wishlistUrl: 'https://amazon.com/wishlist',
    priceThreshold: 5,
  });
  assert.ok(!html.includes('<img'), 'expected no <img> tag when image is null, only a plain grey block');
  assert.match(html, /No Cover/);
});

test('buildEmailHtml omits the author line entirely when author is null', () => {
  const withAuthor = buildEmailHtml({
    matches: [{ title: 'Has Author', price: 2, url: 'https://amazon.com/dp/D', image: 'https://img/d.jpg', author: 'Someone' }],
    totalScanned: 5,
    wishlistUrl: 'https://amazon.com/wishlist',
    priceThreshold: 5,
  });
  const withoutAuthor = buildEmailHtml({
    matches: [{ title: 'No Author', price: 2, url: 'https://amazon.com/dp/E', image: 'https://img/e.jpg', author: null }],
    totalScanned: 5,
    wishlistUrl: 'https://amazon.com/wishlist',
    priceThreshold: 5,
  });
  assert.match(withAuthor, /Someone/);
  assert.doesNotMatch(withoutAuthor, /#5f6368/);
});

test('buildEmailHtml escapes a title containing &, <, and quotes, including inside the alt attribute', () => {
  const html = buildEmailHtml({
    matches: [{ title: `Cats & "Dogs" <Rule>`, price: 2, url: 'https://amazon.com/dp/F', image: 'https://img/f.jpg', author: 'Auth' }],
    totalScanned: 5,
    wishlistUrl: 'https://amazon.com/wishlist',
    priceThreshold: 5,
  });
  assert.ok(!html.includes('<Rule>'));
  assert.match(html, /Cats &amp; &quot;Dogs&quot; &lt;Rule&gt;/);
});
```

- [ ] **Step 2: Run to verify failure** — `npm test`. Expected: FAIL, `../email-html` does not exist.

- [ ] **Step 3: Implement `email-html.js`** — move `escapeHtml` here verbatim from `check-wishlist.js` (it will be removed from there in Task 6), and implement `buildEmailHtml({ matches, totalScanned, wishlistUrl, priceThreshold })` using nested HTML tables and inline styles (no flexbox/grid, no external stylesheet) against the exact values listed above. Sort `matches` by `price` ascending on a copy (`[...matches].sort(...)`) before rendering rows.

- [ ] **Step 4: Run to verify all pass** — `npm test`. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add email-html.js test/email-html.test.js
git commit -m "Add email-html module with the compact-list cover+author HTML layout"
```

### Task 6: Wire `buildEmailHtml` into `sendEmail()`

**Files:**
- Modify: `check-wishlist.js`

**Interfaces:**
- Consumes: `buildEmailHtml`, `escapeHtml` (Task 5, via `require('./email-html')`).
- Produces: nothing new — this is the integration point; nothing downstream depends on it.

- [ ] **Step 1: Replace the inline HTML building in `sendEmail()`** (`check-wishlist.js:189-192`) with a call to the new module:

```js
const { buildEmailHtml } = require('./email-html');
// ...
const html = buildEmailHtml({ matches, totalScanned, wishlistUrl: WISHLIST_URL, priceThreshold: PRICE_THRESHOLD });
```

Delete the old `escapeHtml` function and `htmlItems` local from `check-wishlist.js` (it now lives in, and is only used from, `email-html.js`). Leave the plain-text `text` construction (`check-wishlist.js:186-187`), the `subject` line, and everything above `sendEmail()` (price filter, suppression, dry-run) untouched.

- [ ] **Step 2: Run the full test suite** — `npm test`. Expected: PASS (all tests from Tasks 1–5, unchanged).

- [ ] **Step 3: Verify nothing else moved** — `grep -n "escapeHtml\|htmlItems" check-wishlist.js` should return nothing; `grep -n "PRICE_THRESHOLD\|subject:" check-wishlist.js` should show the same subject-line and threshold-filter code as before this plan started (`git diff main -- check-wishlist.js` should show no changes outside `sendEmail()`'s html construction, the `extractCurrentItems`/`mergeItems`/final-map additions from Tasks 1–4, and the new `require('./email-html')`).

- [ ] **Step 4: Commit**

```bash
git add check-wishlist.js
git commit -m "Wire sendEmail() to the new email-html module for the digest HTML body"
```

## Coverage checklist

| Acceptance criterion | Covered by |
|---|---|
| Each book shows its cover and author in the compact list layout | Task 4 (data scraped/resolved) + Task 5 (layout) + Task 6 (wiring) |
| Layout works with one book, an odd number, and four or more, at 375px/640px | Task 5 (one-, three-, and four-book tests; 640px max-width and phone `@media` padding pinned in the implementation) |
| A book with no image (or only the placeholder), or no author, still shows title/price/link | Task 2 (`resolveImageUrl` filters placeholder) + Task 5 (grey block / omitted author line tests) |
| Titles, authors, and URLs are escaped in the HTML | Task 5 (`escapeHtml` tests, including inside attributes) |
| Plain-text body, subject line, price filter, and 14-day suppression are unchanged | Task 6 (explicit non-change verification); none of Tasks 1–5 touch `notification-state.js`, the price-threshold filter, or the subject-line string |

**Not touched, per the issue's non-goals** (confirmed — no task in this breakdown creates or modifies any of the following):

- Book format, price history, discount percentages, ratings, or a "View on Amazon" button.
- Requesting a larger image size from Amazon (the `_SS135_` URL is used unchanged, per Task 5).
- The subject line string or send-frequency/cron logic.
- Dark-mode-specific styling.
- `notification-state.js` and the suppression window.
- The `[id^="item_"]` selector, the scroll/merge loop's scan cadence, the reload-and-retry trigger condition (still price-only), and `sendEmail()`'s IPv4 pre-resolution/connection handling — all explicitly preserved, per Task 4's and CLAUDE.md's load-bearing list.
