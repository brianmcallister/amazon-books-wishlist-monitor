# Planner (#42): Record the details of every daily run for later analysis

## Approach

Add a permanent, queryable audit trail of every daily run. `run-record.js` is a
new pure-function module (same shape as `notification-state.js`) that classifies
a run's outcome and assembles one JSON record from facts the caller already has,
redacting secret env-var values before returning it. `check-wishlist.js` collects
those facts as it runs (HTTP status, final URL, page title, body text, whether it
reloaded, item/priced/match/fresh counts, whether it emailed, any thrown error)
and writes `run-record.json` regardless of how the run ends. `scripts/append-run-
history.js`, invoked by the workflow after the check step, appends that record
(or a synthetic `workflow_error` record if it's missing/invalid) to
`run-history.jsonl` and commits it to `main`, combined with any `notified.json`
change, retrying through a rebase if `main` moved underneath it.

This only ever *reads* facts `scrapeWishlist()` already computes (`response.status()`,
`page.url()`, `page.title()`, the existing bot-check body-text snippet, and the
existing reload-retry branch's own condition) — it does not change selectors,
scrolling, merging, reloading, waits, or `sendEmail()`, per `CLAUDE.md` and the
issue's own scope note. `check-wishlist.js`'s main flow keeps its existing
`(async () => { ... })().catch(...)` shape; new lines are inserted as siblings of
the existing ones (no new wrapping block, no re-indentation) so the diff stays
small for #37, which is touching the same file concurrently. The one exception is
changing `process.exit(1)` to `process.exitCode = 1` in the `.catch`, which is
required so the new `.finally()` (where the record is written) still runs before
the process exits — the exit code itself is unchanged.

Git operations in `scripts/append-run-history.js` use `child_process.execFileSync`
directly, matching `scripts/log-stage-cost.js` and `scripts/pr-risk-check.js`'s
existing pattern — no new dependency. Tests use `node:test` / `node:assert/strict`
against real temporary git repositories (`git init --bare` + a clone), per the
issue's own acceptance criteria and this project's preference for exercising real
behavior over mocks.

## Global Constraints

- Redact exactly these five env values, nowhere else: `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_TO`, `EMAIL_FROM`.
- `outcome` is exactly one of `exception`, `http_error`, `no_items`, `ok` (from `run-record.js`) or `workflow_error` (written only by `scripts/append-run-history.js`, never by `run-record.js`).
- `attempts` holds at most one entry for now (#41 adds retries later) — don't build retry logic.
- No new npm dependency. Git operations go through `child_process.execFileSync`, not a git library.
- Tests use `node:test` / `node:assert/strict` (this repo's only test framework — see `test/notification-state.test.js`), run via `npm test`.
- Do not change selectors, scrolling, merging, reloading, waits, or `sendEmail()` in `check-wishlist.js` — only read facts already computed there.
- Do not change which runs pass/fail, retries, or the exit code for empty scrapes (explicit issue non-goals).
- `run-record.json` is local/ignored, never committed.

## Review Focus

- `classifyOutcome` with `httpStatus: null` and `threw: false` (a response was never obtained, but nothing threw) must resolve to `http_error`, not crash or silently fall through to `ok` — covered in Task 1.
- An exception raised after a successful scrape (e.g. `sendEmail` throwing) must still produce a top-level `outcome: 'exception'`, even though the embedded `attempts[0].outcome` is `'ok'` — covered in Task 2 (one of the issue's five required scenarios).
- `redactSecrets` must not throw and must leave the text untouched when a secret env var is `undefined` or `''` — covered in Task 1.
- `scripts/append-run-history.js` must treat a present-but-empty or truncated `run-record.json` (not just a missing file) as "missing or invalid" and fall back to a `workflow_error` record, not throw — covered in Task 4.
- A rebase that fails outright on a genuine conflict (not just a non-fast-forward rejection) inside `pushWithRebaseRetry` must `git rebase --abort` before giving up, rather than leaving the working tree mid-rebase — covered in Task 5.

## Seams

| Function | File | Signature | Responsibility |
|---|---|---|---|
| `classifyOutcome` | `run-record.js` | `({ threw, httpStatus, itemCount }) -> 'exception'\|'http_error'\|'no_items'\|'ok'` | First-match classification in that priority order. |
| `buildAttempt` | `run-record.js` | `({ threw, httpStatus, finalUrl, pageTitle, itemCount }) -> { outcome, http_status, final_url, page_title, items }` | Builds one entry of the `attempts` array. |
| `redactSecrets` | `run-record.js` | `(record, env) -> record` | Returns a deep copy of `record` with any occurrence of `SMTP_HOST`/`SMTP_USER`/`SMTP_PASS`/`EMAIL_TO`/`EMAIL_FROM`'s value, anywhere in its serialized text, replaced with `'[redacted]'`. |
| `buildErrorDetails` *(internal, not exported)* | `run-record.js` | `(err) -> { name, code, message } \| null` | Normalizes an `Error`/`null` into the record's `error` shape. |
| `buildBodyPreview` *(internal, not exported)* | `run-record.js` | `(bodyText) -> string \| null` | First 500 characters of `bodyText`, or `null`. |
| `buildRunRecord` | `run-record.js` | `(facts, env) -> record` | Assembles the full record described in the issue, applying `classifyOutcome`/`buildErrorDetails`/`buildBodyPreview` and finally `redactSecrets`. |
| `writeRunRecord` | `check-wishlist.js` | `(record) -> void` | `fs.writeFileSync('run-record.json', ...)`; on failure, logs `::warning::` and swallows the error. |
| `scrapeWishlist` *(interface change, not new)* | `check-wishlist.js` | `(url) -> { items, httpStatus, finalUrl, pageTitle, bodyText, reloaded }` | Was `(url) -> items`. Same scraping behavior; now also resolves the facts it already computes internally. |
| `loadRunRecord` | `scripts/append-run-history.js` | `(path) -> record \| null` | Reads + `JSON.parse`s `run-record.json`; `null` on any read/parse failure (missing, empty, truncated, invalid JSON). |
| `buildWorkflowErrorRecord` | `scripts/append-run-history.js` | `(env, now) -> record` | Builds the `workflow_error` record used when `loadRunRecord` returns `null`. |
| `hasChanges` | `scripts/append-run-history.js` | `(path) -> boolean` | `git status --porcelain -- <path>` is non-empty. |
| `pushWithRebaseRetry` | `scripts/append-run-history.js` | `(maxAttempts) -> boolean` | Pushes `HEAD:main`; on rejection, fetches + rebases onto `origin/main` and retries, up to `maxAttempts` total pushes. Aborts a conflicted rebase rather than leaving it mid-flight. |

## Task breakdown

### Task 1: `run-record.js` — classification, attempt building, redaction

**Files:**
- Create: `run-record.js`
- Create: `test/run-record.test.js`

**Interfaces:**
- Produces: `classifyOutcome`, `buildAttempt`, `redactSecrets` (signatures in Seams table above) — consumed by Task 2's `buildRunRecord` and by Task 3's `check-wishlist.js` wiring.

- [ ] **Step 1: Write the failing tests**

```js
const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyOutcome, buildAttempt, redactSecrets } = require('../run-record');

test('classifyOutcome returns exception when threw is true, regardless of other facts', () => {
  assert.equal(classifyOutcome({ threw: true, httpStatus: 200, itemCount: 5 }), 'exception');
});

test('classifyOutcome returns http_error for a non-2xx status', () => {
  assert.equal(classifyOutcome({ threw: false, httpStatus: 503, itemCount: null }), 'http_error');
});

test('classifyOutcome returns http_error when no response was ever obtained', () => {
  assert.equal(classifyOutcome({ threw: false, httpStatus: null, itemCount: null }), 'http_error');
});

test('classifyOutcome returns no_items for a 2xx response with zero items', () => {
  assert.equal(classifyOutcome({ threw: false, httpStatus: 200, itemCount: 0 }), 'no_items');
});

test('classifyOutcome returns ok otherwise', () => {
  assert.equal(classifyOutcome({ threw: false, httpStatus: 200, itemCount: 12 }), 'ok');
});

test('buildAttempt wires fields and derives outcome', () => {
  const attempt = buildAttempt({
    threw: false,
    httpStatus: 200,
    finalUrl: 'https://www.amazon.com/hz/wishlist/ls/ABC',
    pageTitle: 'My Wish List',
    itemCount: 9,
  });
  assert.deepEqual(attempt, {
    outcome: 'ok',
    http_status: 200,
    final_url: 'https://www.amazon.com/hz/wishlist/ls/ABC',
    page_title: 'My Wish List',
    items: 9,
  });
});

test('buildAttempt nulls out unreached fields', () => {
  const attempt = buildAttempt({ threw: true, httpStatus: null, finalUrl: null, pageTitle: null, itemCount: null });
  assert.deepEqual(attempt, { outcome: 'exception', http_status: null, final_url: null, page_title: null, items: null });
});

test('redactSecrets replaces every listed secret value wherever it appears', () => {
  const record = {
    error: { name: 'Error', code: 'ECONNREFUSED', message: 'connect to smtp.example.com as bot@example.com failed' },
    body_preview: 'Login with bot@example.com / hunter2 to continue. Contact owner@example.com. Send from no-reply@example.com.',
  };
  const env = {
    SMTP_HOST: 'smtp.example.com',
    SMTP_USER: 'bot@example.com',
    SMTP_PASS: 'hunter2',
    EMAIL_TO: 'owner@example.com',
    EMAIL_FROM: 'no-reply@example.com',
  };
  const redacted = redactSecrets(record, env);
  const text = JSON.stringify(redacted);
  for (const value of Object.values(env)) {
    assert.ok(!text.includes(value), `expected ${value} to be redacted`);
  }
  assert.match(redacted.error.message, /connect to \[redacted\] as \[redacted\] failed/);
});

test('redactSecrets leaves text untouched when secrets are undefined or empty', () => {
  const record = { body_preview: 'nothing secret here' };
  const redacted = redactSecrets(record, { SMTP_HOST: undefined, SMTP_USER: '', SMTP_PASS: null, EMAIL_TO: undefined, EMAIL_FROM: undefined });
  assert.deepEqual(redacted, record);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/run-record.test.js`
Expected: FAIL with `Cannot find module '../run-record'`.

- [ ] **Step 3: Implement `run-record.js`**

```js
'use strict';

const SECRET_ENV_KEYS = ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'EMAIL_TO', 'EMAIL_FROM'];

function classifyOutcome({ threw, httpStatus, itemCount }) {
  if (threw) return 'exception';
  if (httpStatus === null || httpStatus === undefined || httpStatus < 200 || httpStatus >= 300) return 'http_error';
  if (itemCount === 0) return 'no_items';
  return 'ok';
}

function buildAttempt({ threw, httpStatus, finalUrl, pageTitle, itemCount }) {
  return {
    outcome: classifyOutcome({ threw, httpStatus, itemCount }),
    http_status: httpStatus ?? null,
    final_url: finalUrl ?? null,
    page_title: pageTitle ?? null,
    items: itemCount ?? null,
  };
}

function redactSecrets(record, env) {
  let text = JSON.stringify(record);
  for (const key of SECRET_ENV_KEYS) {
    const value = env[key];
    if (value) text = text.split(value).join('[redacted]');
  }
  return JSON.parse(text);
}

module.exports = { classifyOutcome, buildAttempt, redactSecrets };
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/run-record.test.js`
Expected: PASS (9 tests).

- [ ] **Step 5: Commit**

```bash
git add run-record.js test/run-record.test.js
git commit -m "Add classifyOutcome, buildAttempt and redactSecrets to run-record.js"
```

---

### Task 2: `run-record.js` — `buildRunRecord` assembly

**Files:**
- Modify: `run-record.js`
- Modify: `test/run-record.test.js`

**Interfaces:**
- Consumes: `classifyOutcome`, `buildAttempt`, `redactSecrets` from Task 1 (exact signatures above).
- Produces: `buildRunRecord(facts, env) -> record` — consumed by Task 3's `check-wishlist.js` wiring. `facts` shape:

```js
{
  timestamp,     // ISO 8601 string
  runId, runAttempt, sha,     // strings or null
  durationMs,    // number or null
  attempts,      // array built via buildAttempt(); [] if none were ever started
  threw,         // boolean — did the run throw, anywhere (not just during scraping)
  error,         // Error instance or null
  httpStatus,    // number or null — used for top-level outcome classification
  itemCount, pricedCount, matchesCount, freshCount,   // numbers or null
  emailed, reloaded,   // booleans or null
  bodyText,      // string or null — source for body_preview
}
```

- [ ] **Step 1: Write the failing tests** (the issue's five required scenarios)

```js
const { buildRunRecord } = require('../run-record');

function baseFacts(overrides) {
  return Object.assign({
    timestamp: '2026-01-01T13:00:00.000Z',
    runId: '123', runAttempt: '1', sha: 'abc1234',
    durationMs: 42000,
    attempts: [],
    threw: false, error: null,
    httpStatus: null,
    itemCount: null, pricedCount: null, matchesCount: null, freshCount: null,
    emailed: false, reloaded: false,
    bodyText: null,
  }, overrides);
}

test('buildRunRecord: a successful run', () => {
  const attempt = require('../run-record').buildAttempt({ threw: false, httpStatus: 200, finalUrl: 'https://amazon.com/x', pageTitle: 'Wish List', itemCount: 12 });
  const record = buildRunRecord(baseFacts({
    attempts: [attempt], httpStatus: 200, itemCount: 12, pricedCount: 10, matchesCount: 3, freshCount: 3,
    emailed: true, reloaded: false, bodyText: 'Your Amazon Wish List',
  }), {});
  assert.equal(record.outcome, 'ok');
  assert.equal(record.items, 12);
  assert.equal(record.priced, 10);
  assert.equal(record.matches, 3);
  assert.equal(record.fresh, 3);
  assert.equal(record.emailed, true);
  assert.equal(record.reloaded, false);
  assert.equal(record.error, null);
  assert.equal(record.body_preview, null);
  assert.equal(record.attempts.length, 1);
});

test('buildRunRecord: a 503 response', () => {
  const record = buildRunRecord(baseFacts({
    httpStatus: 503, itemCount: null, bodyText: 'Service Unavailable',
    attempts: [require('../run-record').buildAttempt({ threw: false, httpStatus: 503, finalUrl: 'https://amazon.com/x', pageTitle: null, itemCount: null })],
  }), {});
  assert.equal(record.outcome, 'http_error');
  assert.equal(record.error, null);
  assert.equal(record.body_preview, 'Service Unavailable');
});

test('buildRunRecord: zero items found', () => {
  const record = buildRunRecord(baseFacts({
    httpStatus: 200, itemCount: 0, pricedCount: 0, matchesCount: 0, freshCount: 0, bodyText: 'Your Amazon Wish List (empty)',
    attempts: [require('../run-record').buildAttempt({ threw: false, httpStatus: 200, finalUrl: 'https://amazon.com/x', pageTitle: 'Wish List', itemCount: 0 })],
  }), {});
  assert.equal(record.outcome, 'no_items');
  assert.equal(record.items, 0);
  assert.equal(record.error, null);
  assert.equal(record.body_preview, 'Your Amazon Wish List (empty)');
});

test('buildRunRecord: an exception before the page loads', () => {
  const err = new Error('net::ERR_CONNECTION_TIMED_OUT');
  const record = buildRunRecord(baseFacts({ threw: true, error: err, attempts: [] }), {});
  assert.equal(record.outcome, 'exception');
  assert.deepEqual(record.error, { name: 'Error', code: null, message: 'net::ERR_CONNECTION_TIMED_OUT' });
  assert.equal(record.body_preview, null);
  assert.deepEqual(record.attempts, []);
  assert.equal(record.items, null);
});

test('buildRunRecord: an exception while sending email overrides a successful scrape attempt', () => {
  const attempt = require('../run-record').buildAttempt({ threw: false, httpStatus: 200, finalUrl: 'https://amazon.com/x', pageTitle: 'Wish List', itemCount: 5 });
  const err = new Error('SMTP connection refused');
  err.code = 'ECONNREFUSED';
  const record = buildRunRecord(baseFacts({
    attempts: [attempt], httpStatus: 200, itemCount: 5, pricedCount: 5, matchesCount: 2, freshCount: 2,
    emailed: false, reloaded: false, threw: true, error: err, bodyText: 'Your Amazon Wish List',
  }), {});
  assert.equal(record.outcome, 'exception');
  assert.equal(record.attempts[0].outcome, 'ok');
  assert.deepEqual(record.error, { name: 'Error', code: 'ECONNREFUSED', message: 'SMTP connection refused' });
  assert.equal(record.emailed, false);
  assert.equal(record.matches, 2);
});

test('buildRunRecord redacts secrets found anywhere in the assembled record', () => {
  const err = new Error('auth failed for user bot@example.com on smtp.example.com');
  const record = buildRunRecord(baseFacts({ threw: true, error: err }), { SMTP_HOST: 'smtp.example.com', SMTP_USER: 'bot@example.com' });
  assert.doesNotMatch(record.error.message, /smtp\.example\.com|bot@example\.com/);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/run-record.test.js`
Expected: FAIL with `buildRunRecord is not a function`.

- [ ] **Step 3: Implement `buildRunRecord` in `run-record.js`**

Add private helpers `buildErrorDetails(err)` (returns `{ name: err.name ?? null, code: err.code ?? null, message: err.message ?? null }` or `null` when `err` is falsy) and `buildBodyPreview(bodyText)` (returns `bodyText.slice(0, 500)` when `bodyText` is a string, else `null`). Then:

```js
function buildRunRecord(facts, env) {
  const {
    timestamp, runId, runAttempt, sha, durationMs,
    attempts, threw, error, httpStatus, itemCount,
    pricedCount, matchesCount, freshCount, emailed, reloaded, bodyText,
  } = facts;

  const outcome = classifyOutcome({ threw, httpStatus, itemCount });

  const record = {
    timestamp,
    run_id: runId ?? null,
    run_attempt: runAttempt ?? null,
    sha: sha ?? null,
    duration_ms: durationMs ?? null,
    outcome,
    attempts: attempts ?? [],
    items: itemCount ?? null,
    priced: pricedCount ?? null,
    matches: matchesCount ?? null,
    fresh: freshCount ?? null,
    emailed: emailed ?? null,
    reloaded: reloaded ?? null,
    error: outcome === 'ok' ? null : buildErrorDetails(error),
    body_preview: outcome === 'ok' ? null : buildBodyPreview(bodyText),
  };

  return redactSecrets(record, env);
}
```

Update `module.exports` to also include `buildRunRecord`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/run-record.test.js`
Expected: PASS (15 tests total).

- [ ] **Step 5: Commit**

```bash
git add run-record.js test/run-record.test.js
git commit -m "Add buildRunRecord to assemble the full run-history record"
```

---

### Task 3: Wire fact-collection into `check-wishlist.js`

**Files:**
- Modify: `check-wishlist.js`
- Modify: `.gitignore`

**Interfaces:**
- Consumes: `buildAttempt`, `buildRunRecord` from `./run-record` (Tasks 1–2).
- Produces: `run-record.json` on disk after every run (success, early return, or error) — consumed by Task 4's `scripts/append-run-history.js`.

No new automated test file — `check-wishlist.js` has no existing unit tests (it's the Puppeteer/SMTP orchestrator; only its extracted pure-function dependencies, like `notification-state.js`, are unit tested — `run-record.js` now follows that same pattern). Verify this task with `node --check` (syntax only) and the full suite from Tasks 1–2, per the steps below. Do not run `node check-wishlist.js` — it launches a real browser against live Amazon, which only the Tester stage may do, at most once, and only if it decides a live check is warranted.

- [ ] **Step 1: Add the `run-record` import**

At the top of `check-wishlist.js`, alongside the existing `require('./notification-state')`:

```js
const { buildAttempt, buildRunRecord } = require('./run-record');
```

- [ ] **Step 2: Make `scrapeWishlist` resolve facts alongside `items`**

In `scrapeWishlist`, replace:

```js
    const response = await page.goto(url, { waitUntil: 'networkidle2', timeout: 30000 });
    console.log(`HTTP status: ${response.status()}`);
    console.log(`Final URL: ${page.url()}`);
    console.log(`Page title: ${await page.title()}`);

    const bodyText = await page.evaluate(() => document.body.innerText.slice(0, 300));
```

with:

```js
    const response = await page.goto(url, { waitUntil: 'networkidle2', timeout: 30000 });
    const httpStatus = response.status();
    const finalUrl = page.url();
    const pageTitle = await page.title();
    console.log(`HTTP status: ${httpStatus}`);
    console.log(`Final URL: ${finalUrl}`);
    console.log(`Page title: ${pageTitle}`);

    const bodyText = await page.evaluate(() => document.body.innerText.slice(0, 500));
```

(The slice grows from 300 to 500 so the existing `bodyText` variable can also serve as the record's `body_preview` source — no second page read.)

Immediately before the existing `const missingAfterFirstPass = ...` line, add:

```js
    let reloaded = false;
```

Inside the `if (missingAfterFirstPass > 0) { ... }` block that follows, add `reloaded = true;` as its first line.

Replace the function's final block:

```js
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
    }));
```

with:

```js
    if (process.env.SAVE_DEBUG_ARTIFACTS === 'true') {
      await page.screenshot({ path: 'wishlist-debug.png', fullPage: true });
      fs.writeFileSync('wishlist-debug.html', await page.content());
      console.log('Saved wishlist-debug.png and wishlist-debug.html');
    }

    return {
      items: Array.from(itemMap.values()).map((item) => ({
        title: item.title,
        price: parsePrice(item.priceText),
        priceText: item.priceText,
        url: resolveUrl(item.href),
      })),
      httpStatus,
      finalUrl,
      pageTitle,
      bodyText,
      reloaded,
    };
```

This changes nothing about selectors, scrolling, merging, or the reload/retry decision itself — `missingAfterFirstPass`, `scrollAndCollect`, and the selectors are untouched.

- [ ] **Step 3: Collect run facts in the main flow**

Immediately above the existing `(async () => {` line, add:

```js
const RUN_RECORD_PATH = 'run-record.json';

function writeRunRecord(record) {
  try {
    fs.writeFileSync(RUN_RECORD_PATH, JSON.stringify(record));
  } catch (err) {
    console.log(`::warning::Failed to write ${RUN_RECORD_PATH}: ${err.message}`);
  }
}

const runStart = new Date();
const runFacts = {
  timestamp: runStart.toISOString(),
  runId: process.env.GITHUB_RUN_ID || null,
  runAttempt: process.env.GITHUB_RUN_ATTEMPT || null,
  sha: process.env.GITHUB_SHA || null,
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
```

Inside the existing `(async () => { ... })()` body, change:

```js
  const items = await scrapeWishlist(WISHLIST_URL);
  console.log(`Scanned ${items.length} items.`);
```

to:

```js
  const scrapeResult = await scrapeWishlist(WISHLIST_URL);
  const items = scrapeResult.items;
  runFacts.httpStatus = scrapeResult.httpStatus;
  runFacts.bodyText = scrapeResult.bodyText;
  runFacts.reloaded = scrapeResult.reloaded;
  runFacts.itemCount = items.length;
  runFacts.attempts.push(
    buildAttempt({
      threw: false,
      httpStatus: scrapeResult.httpStatus,
      finalUrl: scrapeResult.finalUrl,
      pageTitle: scrapeResult.pageTitle,
      itemCount: items.length,
    })
  );
  console.log(`Scanned ${items.length} items.`);
```

After the existing `const priced = items.filter(...).sort(...);` line, add:

```js
  runFacts.pricedCount = priced.length;
```

After the existing `const matches = priced.filter(...);` line, add:

```js
  runFacts.matchesCount = matches.length;
```

After the existing `const { freshMatches, suppressedMatches } = partitionMatches(...);` line, add:

```js
  runFacts.freshCount = freshMatches.length;
```

After the existing `await sendEmail({ matches: freshMatches, totalScanned: items.length });` / `console.log('Email sent.');` lines, add:

```js
  runFacts.emailed = true;
```

- [ ] **Step 4: Write the record on every exit path**

Replace the existing tail:

```js
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
```

with:

```js
})()
  .catch((err) => {
    runFacts.threw = true;
    runFacts.error = err;
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => {
    runFacts.durationMs = Date.now() - runStart.getTime();
    writeRunRecord(buildRunRecord(runFacts, process.env));
  });
```

`process.exitCode = 1` (instead of `process.exit(1)`) is required so `.finally()` still runs before Node exits; the resulting exit code is identical. This covers the success path (top-level code runs to its natural end, falls into `.finally()`), both early `return` paths (dry-run-with-matches and nothing-fresh — `return` inside an async function resolves the promise, which still reaches `.finally()`), and the error path (`.catch` sets `threw`/`error`, then `.finally()` still runs).

- [ ] **Step 5: Add `run-record.json` to `.gitignore`**

```
node_modules/
*.png
!docs/designs/**/*.png
wishlist-debug.html
run-record.json
```

- [ ] **Step 6: Verify**

Run: `node --check check-wishlist.js`
Expected: no output (valid syntax).

Run: `npm test`
Expected: all existing tests (Tasks 1–2's `run-record.test.js`, plus `notification-state.test.js`) still PASS — this task adds no new test file, so the count shouldn't change.

- [ ] **Step 7: Commit**

```bash
git add check-wishlist.js .gitignore
git commit -m "Collect run facts in check-wishlist.js and write run-record.json"
```

---

### Task 4: `scripts/append-run-history.js` — load, build, commit

**Files:**
- Create: `scripts/append-run-history.js`
- Create: `test/append-run-history.test.js`

**Interfaces:**
- Produces: `loadRunRecord`, `buildWorkflowErrorRecord`, `hasChanges`, and a `main()` that appends + commits (no push retry yet — that's Task 5). Exported via `module.exports` with a `require.main === module` guard, so tests can call the functions directly instead of spawning a subprocess.

- [ ] **Step 1: Write the failing tests**

```js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { loadRunRecord, buildWorkflowErrorRecord, hasChanges, main } = require('../scripts/append-run-history');

function sh(cwd, cmd, args) {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8' });
}

// git 2.45+'s safe.bareRepository=explicit rejects commands run with cwd set
// directly to a bare repo; --git-dir sidesteps that regardless of git version
// or the running environment's safe.bareRepository config.
function shBare(originPath, args) {
  return execFileSync('git', ['--git-dir', originPath, ...args], { encoding: 'utf8' });
}

// Sets up a bare "origin" repo plus a working clone with an initial commit
// already on main, with notified.json present so tests can dirty it.
function setupRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'run-history-'));
  const originPath = path.join(root, 'origin.git');
  const workPath = path.join(root, 'work');
  sh(root, 'git', ['init', '--bare', '-b', 'main', originPath]);
  sh(root, 'git', ['clone', originPath, workPath]);
  sh(workPath, 'git', ['config', 'user.email', 'test@example.com']);
  sh(workPath, 'git', ['config', 'user.name', 'Test']);
  fs.writeFileSync(path.join(workPath, 'notified.json'), '{}\n');
  fs.writeFileSync(path.join(workPath, 'run-history.jsonl'), '');
  sh(workPath, 'git', ['add', 'notified.json', 'run-history.jsonl']);
  sh(workPath, 'git', ['commit', '-m', 'initial']);
  sh(workPath, 'git', ['push', 'origin', 'main']);
  return { root, originPath, workPath };
}

function runMainIn(workPath) {
  const originalCwd = process.cwd();
  process.chdir(workPath);
  try {
    main();
  } finally {
    process.chdir(originalCwd);
  }
}

function withEnv(env, fn) {
  const saved = {};
  for (const key of Object.keys(env)) saved[key] = process.env[key];
  Object.assign(process.env, env);
  try {
    fn();
  } finally {
    for (const key of Object.keys(env)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

test('loadRunRecord returns null when the file is missing', () => {
  assert.equal(loadRunRecord(path.join(os.tmpdir(), 'does-not-exist.json')), null);
});

test('loadRunRecord returns null for an empty file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-record-'));
  const filePath = path.join(dir, 'run-record.json');
  fs.writeFileSync(filePath, '');
  assert.equal(loadRunRecord(filePath), null);
});

test('loadRunRecord returns null for truncated/invalid JSON', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-record-'));
  const filePath = path.join(dir, 'run-record.json');
  fs.writeFileSync(filePath, '{"outcome": "ok"');
  assert.equal(loadRunRecord(filePath), null);
});

test('loadRunRecord returns the parsed record for valid JSON', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-record-'));
  const filePath = path.join(dir, 'run-record.json');
  fs.writeFileSync(filePath, JSON.stringify({ outcome: 'ok' }));
  assert.deepEqual(loadRunRecord(filePath), { outcome: 'ok' });
});

test('buildWorkflowErrorRecord builds a record with outcome workflow_error', () => {
  const now = new Date('2026-01-01T00:00:00.000Z');
  const record = buildWorkflowErrorRecord({ GITHUB_RUN_ID: '9', GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: 'deadbeef' }, now);
  assert.equal(record.outcome, 'workflow_error');
  assert.equal(record.timestamp, '2026-01-01T00:00:00.000Z');
  assert.equal(record.run_id, '9');
  assert.equal(record.sha, 'deadbeef');
  assert.equal(record.items, null);
  assert.ok(record.error && record.error.message);
});

test('main appends a normal record and pushes to main', () => {
  const { workPath, originPath } = setupRepo();
  fs.writeFileSync(path.join(workPath, 'run-record.json'), JSON.stringify({ outcome: 'ok', items: 3 }));
  withEnv({ GITHUB_REF: 'refs/heads/main', DRY_RUN: undefined }, () => runMainIn(workPath));

  const remoteLog = shBare(originPath, ['log', '--oneline', 'main']).trim().split('\n');
  assert.equal(remoteLog.length, 2); // initial + the new history commit
  const historyLines = fs.readFileSync(path.join(workPath, 'run-history.jsonl'), 'utf8').trim().split('\n');
  assert.equal(historyLines.length, 1);
  assert.deepEqual(JSON.parse(historyLines[0]), { outcome: 'ok', items: 3 });
});

test('main falls back to a workflow_error record when run-record.json is missing', () => {
  const { workPath, originPath } = setupRepo();
  withEnv({ GITHUB_REF: 'refs/heads/main', DRY_RUN: undefined, GITHUB_RUN_ID: '1', GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: 'abc' }, () => runMainIn(workPath));

  const historyLines = fs.readFileSync(path.join(workPath, 'run-history.jsonl'), 'utf8').trim().split('\n');
  assert.equal(JSON.parse(historyLines[0]).outcome, 'workflow_error');
  const remoteLog = shBare(originPath, ['log', '--oneline', 'main']).trim().split('\n');
  assert.equal(remoteLog.length, 2);
});

test('main commits notified.json together with run-history.jsonl when notified.json changed', () => {
  const { workPath, originPath } = setupRepo();
  fs.writeFileSync(path.join(workPath, 'notified.json'), '{"B000000000":"2026-01-01T00:00:00.000Z"}\n');
  fs.writeFileSync(path.join(workPath, 'run-record.json'), JSON.stringify({ outcome: 'ok' }));
  withEnv({ GITHUB_REF: 'refs/heads/main', DRY_RUN: undefined }, () => runMainIn(workPath));

  const lastCommitFiles = shBare(originPath, ['show', '--name-only', '--format=', 'main']).trim().split('\n').sort();
  assert.deepEqual(lastCommitFiles, ['notified.json', 'run-history.jsonl']);
  const remoteLog = shBare(originPath, ['log', '--oneline', 'main']).trim().split('\n');
  assert.equal(remoteLog.length, 2); // still exactly one combined commit
});

test('main does nothing on a feature branch', () => {
  const { workPath, originPath } = setupRepo();
  fs.writeFileSync(path.join(workPath, 'run-record.json'), JSON.stringify({ outcome: 'ok' }));
  withEnv({ GITHUB_REF: 'refs/heads/issue-42-something', DRY_RUN: undefined }, () => runMainIn(workPath));

  const historyLines = fs.readFileSync(path.join(workPath, 'run-history.jsonl'), 'utf8');
  assert.equal(historyLines, '');
  const remoteLog = shBare(originPath, ['log', '--oneline', 'main']).trim().split('\n');
  assert.equal(remoteLog.length, 1); // unchanged
});

test('main does nothing when DRY_RUN is true', () => {
  const { workPath, originPath } = setupRepo();
  fs.writeFileSync(path.join(workPath, 'run-record.json'), JSON.stringify({ outcome: 'ok' }));
  withEnv({ GITHUB_REF: 'refs/heads/main', DRY_RUN: 'true' }, () => runMainIn(workPath));

  const historyLines = fs.readFileSync(path.join(workPath, 'run-history.jsonl'), 'utf8');
  assert.equal(historyLines, '');
  const remoteLog = shBare(originPath, ['log', '--oneline', 'main']).trim().split('\n');
  assert.equal(remoteLog.length, 1);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/append-run-history.test.js`
Expected: FAIL with `Cannot find module '../scripts/append-run-history'`.

- [ ] **Step 3: Implement `scripts/append-run-history.js`**

```js
#!/usr/bin/env node
'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');

const RUN_RECORD_PATH = 'run-record.json';
const HISTORY_PATH = 'run-history.jsonl';
const NOTIFIED_PATH = 'notified.json';
const MAX_PUSH_ATTEMPTS = 3;

function sh(cmd, args) {
  return execFileSync(cmd, args, { encoding: 'utf8' });
}

function loadRunRecord(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    return null;
  }
}

function buildWorkflowErrorRecord(env, now) {
  return {
    timestamp: now.toISOString(),
    run_id: env.GITHUB_RUN_ID || null,
    run_attempt: env.GITHUB_RUN_ATTEMPT || null,
    sha: env.GITHUB_SHA || null,
    duration_ms: null,
    outcome: 'workflow_error',
    attempts: [],
    items: null,
    priced: null,
    matches: null,
    fresh: null,
    emailed: null,
    reloaded: null,
    error: { name: 'WorkflowError', code: null, message: `${RUN_RECORD_PATH} is missing or invalid` },
    body_preview: null,
  };
}

function hasChanges(filePath) {
  return sh('git', ['status', '--porcelain', '--', filePath]).trim().length > 0;
}

function configureGitIdentity() {
  sh('git', ['config', 'user.name', 'github-actions[bot]']);
  sh('git', ['config', 'user.email', 'github-actions[bot]@users.noreply.github.com']);
}

function main() {
  const env = process.env;
  if (env.GITHUB_REF !== 'refs/heads/main' || env.DRY_RUN === 'true') {
    console.log(`Skipping run-history append (GITHUB_REF=${env.GITHUB_REF}, DRY_RUN=${env.DRY_RUN}).`);
    return;
  }

  const record = loadRunRecord(RUN_RECORD_PATH) || buildWorkflowErrorRecord(env, new Date());
  fs.appendFileSync(HISTORY_PATH, `${JSON.stringify(record)}\n`);

  const notifiedChanged = hasChanges(NOTIFIED_PATH);
  const pathsToCommit = notifiedChanged ? [HISTORY_PATH, NOTIFIED_PATH] : [HISTORY_PATH];

  configureGitIdentity();
  sh('git', ['add', ...pathsToCommit]);
  sh('git', ['commit', '-m', 'Record run history']);
  sh('git', ['push', 'origin', 'HEAD:main']);
}

module.exports = { loadRunRecord, buildWorkflowErrorRecord, hasChanges, main };

if (require.main === module) {
  main();
}
```

(`pushWithRebaseRetry` and the exit-code branching on push failure are added in Task 5 — this task's `main()` pushes once and lets a failure throw, which is enough for all of this task's tests since none of them induce a push conflict.)

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/append-run-history.test.js`
Expected: PASS (9 tests).

- [ ] **Step 5: Commit**

```bash
git add scripts/append-run-history.js test/append-run-history.test.js
git commit -m "Add scripts/append-run-history.js: load, build and commit a run-history record"
```

---

### Task 5: `scripts/append-run-history.js` — rebase-retry and failure exit codes

**Files:**
- Modify: `scripts/append-run-history.js`
- Modify: `test/append-run-history.test.js`

**Interfaces:**
- Consumes: everything from Task 4.
- Produces: `pushWithRebaseRetry(maxAttempts) -> boolean`, and `main()` now uses it and sets the process exit code on exhausted retries.

- [ ] **Step 1: Write the failing tests**

```js
const { pushWithRebaseRetry } = require('../scripts/append-run-history');

test('pushWithRebaseRetry rebases and retries when main moved, then succeeds', () => {
  const { workPath, originPath, root } = setupRepo();

  // A second clone pushes a competing commit to origin/main first.
  const otherClone = path.join(root, 'other');
  sh(root, 'git', ['clone', originPath, otherClone]);
  sh(otherClone, 'git', ['config', 'user.email', 'test@example.com']);
  sh(otherClone, 'git', ['config', 'user.name', 'Test']);
  fs.writeFileSync(path.join(otherClone, 'run-history.jsonl'), '{"outcome":"ok"}\n');
  sh(otherClone, 'git', ['add', 'run-history.jsonl']);
  sh(otherClone, 'git', ['commit', '-m', 'concurrent run']);
  sh(otherClone, 'git', ['push', 'origin', 'main']);

  // The original clone commits its own change on top of its now-stale main.
  fs.writeFileSync(path.join(workPath, 'notified.json'), '{"B111111111":"2026-01-01T00:00:00.000Z"}\n');
  sh(workPath, 'git', ['add', 'notified.json']);
  sh(workPath, 'git', ['commit', '-m', 'local change']);

  const originalCwd = process.cwd();
  process.chdir(workPath);
  let pushed;
  try {
    pushed = pushWithRebaseRetry(3);
  } finally {
    process.chdir(originalCwd);
  }

  assert.equal(pushed, true);
  const remoteLog = shBare(originPath, ['log', '--oneline', 'main']).trim().split('\n');
  assert.equal(remoteLog.length, 3); // initial + concurrent run + local change, rebased on top
});

test('pushWithRebaseRetry gives up after maxAttempts on a genuine conflict and leaves no rebase in progress', () => {
  const { workPath, originPath, root } = setupRepo();

  const otherClone = path.join(root, 'other-conflict');
  sh(root, 'git', ['clone', originPath, otherClone]);
  sh(otherClone, 'git', ['config', 'user.email', 'test@example.com']);
  sh(otherClone, 'git', ['config', 'user.name', 'Test']);
  fs.writeFileSync(path.join(otherClone, 'notified.json'), '{"conflict":"from-other"}\n');
  sh(otherClone, 'git', ['add', 'notified.json']);
  sh(otherClone, 'git', ['commit', '-m', 'conflicting change']);
  sh(otherClone, 'git', ['push', 'origin', 'main']);

  fs.writeFileSync(path.join(workPath, 'notified.json'), '{"conflict":"from-work"}\n');
  sh(workPath, 'git', ['add', 'notified.json']);
  sh(workPath, 'git', ['commit', '-m', 'conflicting local change']);

  const originalCwd = process.cwd();
  process.chdir(workPath);
  let pushed;
  try {
    pushed = pushWithRebaseRetry(3);
  } finally {
    process.chdir(originalCwd);
  }

  assert.equal(pushed, false);
  const status = sh(workPath, 'git', ['status', '--porcelain']);
  assert.equal(fs.existsSync(path.join(workPath, '.git', 'rebase-merge')), false);
  assert.equal(fs.existsSync(path.join(workPath, '.git', 'rebase-apply')), false);
});

test('main exits 1 when push ultimately fails and notified.json had changes', () => {
  const { workPath, originPath, root } = setupRepo();
  const otherClone = path.join(root, 'other-fail');
  sh(root, 'git', ['clone', originPath, otherClone]);
  sh(otherClone, 'git', ['config', 'user.email', 'test@example.com']);
  sh(otherClone, 'git', ['config', 'user.name', 'Test']);
  fs.writeFileSync(path.join(otherClone, 'notified.json'), '{"conflict":"from-other"}\n');
  sh(otherClone, 'git', ['add', 'notified.json']);
  sh(otherClone, 'git', ['commit', '-m', 'conflicting change']);
  sh(otherClone, 'git', ['push', 'origin', 'main']);

  fs.writeFileSync(path.join(workPath, 'notified.json'), '{"conflict":"from-work"}\n');
  fs.writeFileSync(path.join(workPath, 'run-record.json'), JSON.stringify({ outcome: 'ok' }));

  const result = require('node:child_process').spawnSync(
    process.execPath,
    [path.join(__dirname, '..', 'scripts', 'append-run-history.js')],
    { cwd: workPath, env: { ...process.env, GITHUB_REF: 'refs/heads/main', DRY_RUN: undefined, PATH: process.env.PATH } }
  );

  assert.equal(result.status, 1);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/append-run-history.test.js`
Expected: FAIL — `pushWithRebaseRetry` is not exported / `main` still pushes exactly once with no retry.

- [ ] **Step 3: Implement `pushWithRebaseRetry` and wire it into `main`**

Add to `scripts/append-run-history.js`:

```js
function pushWithRebaseRetry(maxAttempts) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      sh('git', ['push', 'origin', 'HEAD:main']);
      return true;
    } catch (err) {
      if (attempt === maxAttempts) return false;
      console.log(`Push attempt ${attempt} failed; fetching and rebasing before retrying.`);
      sh('git', ['fetch', 'origin', 'main']);
      try {
        sh('git', ['rebase', 'origin/main']);
      } catch (rebaseErr) {
        sh('git', ['rebase', '--abort']);
        return false;
      }
    }
  }
  return false;
}
```

Replace `main`'s final line (`sh('git', ['push', 'origin', 'HEAD:main']);`) with:

```js
  const pushed = pushWithRebaseRetry(MAX_PUSH_ATTEMPTS);
  if (!pushed) {
    if (notifiedChanged) {
      console.error(`Failed to push run history after ${MAX_PUSH_ATTEMPTS} attempts.`);
      process.exit(1);
    }
    console.log(`::warning::Failed to push run history after ${MAX_PUSH_ATTEMPTS} attempts.`);
  }
```

Update `module.exports` to also include `pushWithRebaseRetry`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/append-run-history.test.js`
Expected: PASS (12 tests total).

- [ ] **Step 5: Commit**

```bash
git add scripts/append-run-history.js test/append-run-history.test.js
git commit -m "Retry append-run-history's push through a rebase, and set the exit code on exhausted retries"
```

---

### Task 6: README documentation and final verification

**Files:**
- Modify: `README.md`

**Interfaces:** None — documentation only, plus a final full-suite run.

- [ ] **Step 1: Add a "Run history" section to `README.md`**

Insert a new section after `## Setup` and before `## Known risks`:

```markdown
## Run history

Every run on `main` (skipped for dry runs and for any other branch) appends one
JSON line to `run-history.jsonl` in the repo root, committed the same way as
`notified.json`. Each line records the outcome (`ok`, `http_error`, `no_items`,
`exception`, or `workflow_error`), item/price/match counts, whether an email was
sent, whether the scrape reloaded and retried, and — only for non-`ok` runs — the
error details and a preview of the page body. SMTP and email-address secrets are
redacted before the line is written.

Count outcomes by month:

\`\`\`bash
jq -r '.timestamp[0:7] + " " + .outcome' run-history.jsonl | sort | uniq -c
\`\`\`
```

- [ ] **Step 2: Run the full test suite**

Run: `npm test`
Expected: PASS — `test/run-record.test.js`, `test/append-run-history.test.js`, and `test/notification-state.test.js` all green, with zero tests touching the network.

- [ ] **Step 3: Commit**

```bash
git add README.md
git commit -m "Document run-history.jsonl and add a jq example to the README"
```

---

## Workflow change (NOT an Implementer task — applied by hand per CLAUDE.md / AGENT_HARNESS.md)

GitHub rejects this pipeline's push to `.github/workflows/*`. The exact diff below must be applied manually, in a separate PR, once the code above is merged to `main`. Until then, `run-record.json` is written locally and ignored — merging the code above is safe on its own.

In `.github/workflows/check-wishlist.yml`, replace:

```yaml
      - name: Commit updated notification state
        run: |
          if [ -n "$(git status --porcelain notified.json)" ]; then
            git config user.name "github-actions[bot]"
            git config user.email "github-actions[bot]@users.noreply.github.com"
            git add notified.json
            git commit -m "Update notification state"
            git push origin main
          else
            echo "No state changes to commit."
          fi
```

with:

```yaml
      - name: Record run history
        if: always()
        run: node scripts/append-run-history.js
        env:
          DRY_RUN: ${{ vars.DRY_RUN }}

      - name: Read run outcome
        if: always()
        id: outcome
        run: |
          if [ -f run-record.json ]; then
            echo "outcome=$(node -e "console.log(JSON.parse(require('fs').readFileSync('run-record.json','utf8')).outcome)")" >> "$GITHUB_OUTPUT"
          else
            echo "outcome=unknown" >> "$GITHUB_OUTPUT"
          fi

      - name: Upload failure artifacts
        if: always() && steps.outcome.outputs.outcome != 'ok'
        uses: actions/upload-artifact@v4
        with:
          name: wishlist-failure
          path: |
            wishlist-debug.png
            wishlist-debug.html
            run-record.json
          if-no-files-found: ignore
          retention-days: 90
```

(`GITHUB_REF`, `GITHUB_RUN_ID`, `GITHUB_RUN_ATTEMPT`, and `GITHUB_SHA` are already present in every Actions step's default environment — no need to map them explicitly.) The existing 7-day `wishlist-debug` artifact upload step, further down, is unchanged — the pipeline's live-check job downloads it by that name.

Title this commit, once applied: `Manual (#42): Replace the notification-state commit step with run-history recording.`

## Coverage checklist

| Acceptance criterion | Covered by |
|---|---|
| Tests cover building the record for a success, a 503, zero items, an exception before the page loads, and an exception while sending email. | Task 2 |
| A test shows that redaction removes each of the listed values. | Task 1 |
| Tests run the append script against temporary local git repositories: normal append, missing record, combined commit with `notified.json`, `main` moving during the run, a feature branch, a dry run. | Task 4 (normal append, missing record, combined commit, feature branch, dry run) and Task 5 (main moving during the run) |
| Each run on `main` that is not a dry run adds exactly one valid JSON line, in at most one commit. | Task 4's "normal append" and "combined commit" tests assert exactly one new commit and exactly one new `run-history.jsonl` line |
| Which runs pass, fail or send email is unchanged. | Task 3 — `scrapeWishlist`'s selectors/scrolling/merging/reload/wait logic and `sendEmail` are untouched; only facts already computed are surfaced, and the exit-code path is preserved (`process.exitCode = 1` replaces `process.exit(1)` with identical observable effect) |
| The README describes the log and gives a `jq` example that counts outcomes by month. | Task 6 |
| No test contacts Amazon, GitHub or a mail server. | All tasks — `run-record.js` tests are pure-function unit tests; `append-run-history.js` tests use only local temp git repositories, never a real remote |
| Workflow diff for `check-wishlist.yml`, applied by hand | Documented above, exact diff, excluded from the Implementer task list per the issue's own instruction |

**Not touched by this plan** (checked against the issue's non-goals): no dashboard, no database, no retry logic beyond the single rebase-retry loop the issue itself specifies for the git push, no new notifications, and no change to the exit code for an empty scrape (`no_items` is recorded but `check-wishlist.js` still exits 0 in that case, exactly as today). `#41`'s future multi-attempt retries are deliberately not built — `attempts` stays a 0-or-1-element array, produced by calling `buildAttempt` once.
