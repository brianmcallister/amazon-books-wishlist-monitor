# Planner (#42): Record the details of every daily run for later analysis

## Approach

Add a permanent, queryable audit trail of every daily run. `run-record.js` is a
new pure-function module (same shape as `notification-state.js`) that classifies
a run's outcome and assembles one JSON record from facts the caller already has,
redacting secret values before returning it. `check-wishlist.js` collects those
facts as it runs (HTTP status, final URL, page title, body text, whether it
reloaded, item/priced/match/fresh counts, whether it emailed, any thrown error)
and writes `run-record.json` regardless of how the run ends. `scripts/append-run-
history.js`, invoked by the workflow after the check step, appends that record
(or a synthetic `workflow_error` record if it's missing/invalid) to
`run-history.jsonl` and commits it to `main`, combined with any `notified.json`
change, retrying through a rebase if `main` moved underneath it.

**This is a revised plan.** A prior pass was rejected by the Plan Validator
(`.agents/plan-validation.md`) for one primary reason: the task touching
`scrapeWishlist()` — the load-bearing function `CLAUDE.md` singles out — shipped
with `node --check` (syntax only) as its only verification, no fixture-based
regression test, despite `test/fixtures/*.html` existing for exactly this
purpose. Fixing that properly surfaced two further corrections this plan makes,
neither flagged by the validator but both traceable directly to the issue text:

1. **`scrapeWishlist()` keeps returning an array, full stop.** The issue says so
   explicitly ("Keep `scrapeWishlist()` returning its array of items. Pass it an
   optional second argument, an object that it fills in with each fact as soon as
   it is known.") — the rejected plan instead changed the return value to an
   object (`{ items, httpStatus, ... }`), which is a different, larger interface
   change than the issue asked for and would have touched every caller. This plan
   uses an output parameter instead: `scrapeWishlist(url, facts = {})` mutates
   `facts` in place as each value becomes known, so a value set before a later
   throw (e.g. during the reload) survives on the caller's object even though the
   function itself rejects — verified directly against a local server during
   planning (see Task 3).
2. **The hardcoded default email recipient must be redacted too.** The issue
   says so explicitly ("Also redact the built-in default recipient that
   `sendEmail()` uses when `EMAIL_TO` is unset.") The rejected plan redacted
   using `process.env` directly, which is `undefined` for `EMAIL_TO` in exactly
   the case the issue calls out — the default literal would never be redacted.
   This plan extracts the existing inline default into a named constant and
   resolves it before handing the redaction list to `buildRunRecord` (Task 4).

This only ever *reads* facts `scrapeWishlist()` already computes (`response.status()`,
`page.url()`, `page.title()`, the existing bot-check body-text snippet, and the
existing reload-retry branch's own condition) — it does not change selectors,
scrolling, merging, reloading, waits, or `sendEmail()`, per `CLAUDE.md` and the
issue's own scope note. `check-wishlist.js`'s main flow keeps its existing
`(async () => { ... })().catch(...)` shape; new lines are inserted as siblings of
the existing ones (no re-indentation of unrelated code), so the diff stays small.
The one structural change is `process.exit(1)` becoming `process.exitCode = 1` in
the `.catch`, required so a new `.finally()` (where the record is written) still
runs before the process exits — the exit code itself is unchanged.

Git operations in `scripts/append-run-history.js` use `child_process.execFileSync`
directly, matching `scripts/log-stage-cost.js` and `scripts/pr-risk-check.js`'s
existing pattern — no new dependency. Tests use `node:test` / `node:assert/strict`
against real temporary git repositories (`git init --bare` + a clone) and a real
local HTTP server + real headless Chrome for the `scrapeWishlist()` fixture tests,
per the issue's own acceptance criteria and this project's preference for
exercising real behavior over mocks.

## Global Constraints

- Redact exactly these five values, nowhere else: `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`, the effective `EMAIL_TO` (env var or the hardcoded default), `EMAIL_FROM`.
- `outcome` is exactly one of `exception`, `http_error`, `no_items`, `ok` (from `run-record.js`) or `workflow_error` (written only by `scripts/append-run-history.js`, never by `run-record.js`).
- `attempts` holds at most one entry for now (#41 adds retries later) — don't build retry logic. An entry is pushed whenever `scrapeWishlist()` was called at all, whether it resolved or threw — see Task 4.
- No new npm dependency. Git operations go through `child_process.execFileSync`, not a git library.
- Tests use `node:test` / `node:assert/strict` (this repo's only test framework — see `test/notification-state.test.js`), run via `npm test`.
- Do not change selectors, scrolling, merging, reloading, waits, or `sendEmail()` in `check-wishlist.js` — only read facts already computed there, plus the one-line `DEFAULT_EMAIL_TO` extraction needed for correct redaction (Task 4).
- Do not change which runs pass/fail, retries, or the exit code for empty scrapes (explicit issue non-goals).
- `run-record.json` is local/ignored, never committed.
- No live Amazon request from any test — `test/fixtures/*.html` served from a local HTTP server only.

## Review Focus

- `classifyOutcome` with `httpStatus: null` and `threw: false` (a response was never obtained, but nothing threw) must resolve to `http_error`, not crash or silently fall through to `ok` — covered in Task 1.
- An exception raised after a successful scrape (e.g. `sendEmail` throwing) must still produce a top-level `outcome: 'exception'`, even though the embedded `attempts[0].outcome` is `'ok'` — covered in Task 2.
- A mid-reload failure in the real `scrapeWishlist()` must still leave the facts gathered during the successful first pass (`httpStatus`, `finalUrl`, `pageTitle`, `reloaded: true`) on the caller's `facts` object even though the call itself rejects — covered in Task 3, against a real local server.
- `redactSecrets` must not throw and must leave text untouched when a secret value is `undefined`, `null`, or `''` — covered in Task 1.
- `scripts/append-run-history.js` must treat a present-but-empty or truncated `run-record.json` (not just a missing file) as "missing or invalid" and fall back to a `workflow_error` record, not throw — covered in Task 5.
- A rebase that fails outright on a genuine conflict (not just a non-fast-forward rejection) inside `pushWithRebaseRetry` must `git rebase --abort` before giving up, rather than leaving the working tree mid-rebase — covered in Task 6.

## Seams

| Function | File | Signature | Responsibility |
|---|---|---|---|
| `classifyOutcome` | `run-record.js` | `({ threw, httpStatus, itemCount }) -> 'exception'\|'http_error'\|'no_items'\|'ok'` | First-match classification in that priority order. |
| `buildAttempt` | `run-record.js` | `({ threw, httpStatus, finalUrl, pageTitle, itemCount }) -> { outcome, http_status, final_url, page_title, items }` | Builds one entry of the `attempts` array. |
| `buildErrorDetails` *(internal, not exported)* | `run-record.js` | `(err) -> { name, code, message } \| null` | Normalizes an `Error`/`null` into the record's `error` shape. |
| `buildBodyPreview` *(internal, not exported)* | `run-record.js` | `(bodyText) -> string \| null` | First 500 characters of `bodyText`, or `null`. |
| `redactSecrets` | `run-record.js` | `(record, env) -> record` | Deep copy of `record` with any occurrence of `env.SMTP_HOST`/`SMTP_USER`/`SMTP_PASS`/`EMAIL_TO`/`EMAIL_FROM`'s value, anywhere in its string values, replaced with `'[redacted]'`. |
| `buildRunRecord` | `run-record.js` | `(facts, env) -> record` | Assembles the full record described in the issue, applying `classifyOutcome`/`buildErrorDetails`/`buildBodyPreview` and finally `redactSecrets`. |
| `scrapeWishlist` *(facts param added, return value unchanged)* | `check-wishlist.js` | `(url, facts = {}) -> items[]` | Same return contract and same scraping behavior. Also mutates the optional `facts` object with `httpStatus`/`finalUrl`/`pageTitle`/`bodyText`/`reloaded` as each becomes known — survives a later throw. |
| `recordScrapeAttempt` *(internal, main-flow closure)* | `check-wishlist.js` | `(threw, itemCount) -> void` | Copies the current `scrapeFacts` into `runFacts` and pushes one `buildAttempt()` entry — called whether the scrape resolved or threw. |
| `writeRunRecord` | `check-wishlist.js` | `(record) -> void` | `fs.writeFileSync('run-record.json', ...)`; on failure, logs `::warning::` and swallows the error. |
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
- Produces: `classifyOutcome`, `buildAttempt`, `redactSecrets` (signatures in Seams table above) — consumed by Task 2's `buildRunRecord` and Task 4's `check-wishlist.js` wiring.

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
    pageTitle: 'Amazon.com',
    itemCount: 9,
  });
  assert.deepEqual(attempt, {
    outcome: 'ok',
    http_status: 200,
    final_url: 'https://www.amazon.com/hz/wishlist/ls/ABC',
    page_title: 'Amazon.com',
    items: 9,
  });
});

test('buildAttempt nulls out unreached fields for a throw with nothing collected yet', () => {
  const attempt = buildAttempt({ threw: true, httpStatus: null, finalUrl: null, pageTitle: null, itemCount: null });
  assert.deepEqual(attempt, { outcome: 'exception', http_status: null, final_url: null, page_title: null, items: null });
});

test('buildAttempt reflects an exception that happened after facts were already collected', () => {
  // e.g. the reload itself failed -- the first pass's status/url/title are known, but the attempt still threw.
  const attempt = buildAttempt({ threw: true, httpStatus: 200, finalUrl: 'https://www.amazon.com/x', pageTitle: 'Amazon.com', itemCount: null });
  assert.equal(attempt.outcome, 'exception');
  assert.equal(attempt.http_status, 200);
  assert.equal(attempt.final_url, 'https://www.amazon.com/x');
  assert.equal(attempt.page_title, 'Amazon.com');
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

test('redactSecrets leaves text untouched when secrets are undefined, null or empty', () => {
  const record = { body_preview: 'nothing secret here' };
  const redacted = redactSecrets(record, { SMTP_HOST: undefined, SMTP_USER: '', SMTP_PASS: null, EMAIL_TO: undefined, EMAIL_FROM: undefined });
  assert.deepEqual(redacted, record);
});

test('redactSecrets does not mutate the record it was given', () => {
  const record = { body_preview: 'contains secret-value here' };
  redactSecrets(record, { SMTP_HOST: 'secret-value' });
  assert.equal(record.body_preview, 'contains secret-value here');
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

function redactSecrets(value, env) {
  if (typeof value === 'string') {
    return SECRET_ENV_KEYS.reduce((acc, key) => {
      const secret = env[key];
      return secret ? acc.split(secret).join('[redacted]') : acc;
    }, value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSecrets(item, env));
  }
  if (value && typeof value === 'object') {
    const result = {};
    for (const [key, v] of Object.entries(value)) {
      result[key] = redactSecrets(v, env);
    }
    return result;
  }
  return value;
}

module.exports = { classifyOutcome, buildAttempt, redactSecrets };
```

(Redacting each string value directly, rather than `JSON.stringify`-then-split-then-`JSON.parse`, is what the issue asks for — "Redact each string value in the record rather than the serialized JSON, so a secret containing a quote or backslash is still caught.")

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/run-record.test.js`
Expected: PASS (11 tests).

- [ ] **Step 5: Commit**

```bash
git add run-record.js test/run-record.test.js
git commit -m "Add classifyOutcome, buildAttempt and redactSecrets to run-record.js"
git push
```

---

### Task 2: `run-record.js` — `buildRunRecord` assembly

**Files:**
- Modify: `run-record.js`
- Modify: `test/run-record.test.js`

**Interfaces:**
- Consumes: `classifyOutcome`, `buildAttempt`, `redactSecrets` from Task 1.
- Produces: `buildRunRecord(facts, env) -> record` — consumed by Task 4's `check-wishlist.js` wiring. `facts` shape:

```js
{
  timestamp,     // ISO 8601 string
  runId, runAttempt, sha,     // strings or null
  durationMs,    // number or null
  attempts,      // array built via buildAttempt(); [] only for the workflow_error case (Task 5) -- check-wishlist.js always pushes exactly one entry, whether the scrape resolved or threw
  threw,         // boolean -- did the run throw, anywhere (not just during scraping)
  error,         // Error instance or null
  httpStatus,    // number or null -- used for top-level outcome classification
  itemCount, pricedCount, matchesCount, freshCount,   // numbers or null
  emailed, reloaded,   // booleans or null
  bodyText,      // string or null -- source for body_preview
}
```

- [ ] **Step 1: Write the failing tests** (the issue's five required scenarios)

```js
const { buildRunRecord, buildAttempt } = require('../run-record');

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
  const attempt = buildAttempt({ threw: false, httpStatus: 200, finalUrl: 'https://amazon.com/x', pageTitle: 'Amazon.com', itemCount: 12 });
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
  const attempt = buildAttempt({ threw: false, httpStatus: 503, finalUrl: 'https://amazon.com/x', pageTitle: null, itemCount: null });
  const record = buildRunRecord(baseFacts({
    httpStatus: 503, itemCount: null, bodyText: 'Service Unavailable', attempts: [attempt],
  }), {});
  assert.equal(record.outcome, 'http_error');
  assert.equal(record.error, null);
  assert.equal(record.body_preview, 'Service Unavailable');
});

test('buildRunRecord: zero items found', () => {
  const attempt = buildAttempt({ threw: false, httpStatus: 200, finalUrl: 'https://amazon.com/x', pageTitle: 'Amazon.com', itemCount: 0 });
  const record = buildRunRecord(baseFacts({
    httpStatus: 200, itemCount: 0, pricedCount: 0, matchesCount: 0, freshCount: 0,
    bodyText: 'Your Amazon Wish List (empty)', attempts: [attempt],
  }), {});
  assert.equal(record.outcome, 'no_items');
  assert.equal(record.items, 0);
  assert.equal(record.error, null);
  assert.equal(record.body_preview, 'Your Amazon Wish List (empty)');
});

test('buildRunRecord: an exception before the page loads', () => {
  // scrapeWishlist() threw before any fact was collected -- one attempt entry still
  // exists (a scrape was attempted), but every field on it is null.
  const err = new Error('net::ERR_CONNECTION_TIMED_OUT');
  const attempt = buildAttempt({ threw: true, httpStatus: null, finalUrl: null, pageTitle: null, itemCount: null });
  const record = buildRunRecord(baseFacts({ threw: true, error: err, attempts: [attempt] }), {});
  assert.equal(record.outcome, 'exception');
  assert.deepEqual(record.error, { name: 'Error', code: null, message: 'net::ERR_CONNECTION_TIMED_OUT' });
  assert.equal(record.body_preview, null);
  assert.deepEqual(record.attempts, [{ outcome: 'exception', http_status: null, final_url: null, page_title: null, items: null }]);
  assert.equal(record.items, null);
});

test('buildRunRecord: an exception while sending email overrides a successful scrape attempt', () => {
  const attempt = buildAttempt({ threw: false, httpStatus: 200, finalUrl: 'https://amazon.com/x', pageTitle: 'Amazon.com', itemCount: 5 });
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
  const record = buildRunRecord(baseFacts({ threw: true, error: err, attempts: [] }), { SMTP_HOST: 'smtp.example.com', SMTP_USER: 'bot@example.com' });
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
Expected: PASS (17 tests total).

- [ ] **Step 5: Commit**

```bash
git add run-record.js test/run-record.test.js
git commit -m "Add buildRunRecord to assemble the full run-history record"
git push
```

---

### Task 3: `scrapeWishlist()` — facts output parameter, fixture-tested against a local server

This is the task touching the load-bearing scraping function. It changes nothing
about selectors, scrolling, merging, or the reload/retry decision — only adds an
output parameter the function writes known facts into, keeping its return value
(the items array) exactly as it is today.

**Files:**
- Modify: `check-wishlist.js`
- Create: `test/scrape-wishlist.test.js`
- Create: `test/fixtures/wishlist-empty.html`
- Create: `test/fixtures/wishlist-one-missing-price.html`
- Modify: `test/fixtures/README.md`

**Interfaces:**
- Produces: `scrapeWishlist(url, facts = {}) -> items[]`, exported from `check-wishlist.js` — consumed directly by this task's own tests, and by Task 4's main-flow wiring.

**Why two new, synthetic fixtures, not the existing `wishlist-partial-price-failures.html`:**
during planning, the existing fixture was run through the real `scrapeWishlist()`
via a local server (not just `extractCurrentItems()` via `page.setContent()`) to
check whether it would trigger the reload path. It does not: every one of its 50
items already has a non-null `priceText` once parsed statically (the real
virtualization failure it was captured from can't be replayed from a frozen DOM —
`docs/AGENT_HARNESS.md`'s "Snapshot/fixture testing" section says the same thing
about the scroll/merge logic itself). Reliably exercising "at least one item has
*no* matching price element at all" needs a fixture built to guarantee that, so
Tasks 3 adds `wishlist-one-missing-price.html`: a small, hand-written (not
live-captured) page using the same selector shapes as the real fixtures, with one
item's price element omitted entirely. This is a different class of fixture than
`test/fixtures/README.md`'s existing two — it exists to test *orchestration*
(does a missing price element trigger exactly one reload, is `reloaded` set),
not *selector fidelity against real Amazon markup* — and Step 5 below updates
that README to say so, so nobody later assumes it needs a live capture to change.

- [ ] **Step 1: Write the failing tests**

Create the two fixtures first.

`test/fixtures/wishlist-empty.html`:

```html
<!DOCTYPE html>
<html>
<head><title>Amazon.com</title></head>
<body>
<p>Your wish list has no items matching the current filters.</p>
</body>
</html>
```

`test/fixtures/wishlist-one-missing-price.html` (3 items; the second has no
price-related element anywhere in its container, so none of
`extractCurrentItems`'s three price selectors match it):

```html
<!DOCTYPE html>
<html>
<head><title>Amazon.com</title></head>
<body>
<div id="item_AAAAAAAAAA">
  <a id="itemName_AAAAAAAAAA" href="/dp/B000000001">Book One</a>
  <span id="itemPrice_AAAAAAAAAA">$2.99</span>
  <img src="https://m.media-amazon.com/images/I/fake1.jpg" alt="Book One">
  <span id="item-byline-AAAAAAAAAA">by Author One (Kindle Edition)</span>
</div>
<div id="item_BBBBBBBBBB">
  <a id="itemName_BBBBBBBBBB" href="/dp/B000000002">Book Two (no price element at all)</a>
  <img src="https://m.media-amazon.com/images/I/fake2.jpg" alt="Book Two">
  <span id="item-byline-BBBBBBBBBB">by Author Two (Kindle Edition)</span>
</div>
<div id="item_CCCCCCCCCC">
  <a id="itemName_CCCCCCCCCC" href="/dp/B000000003">Book Three</a>
  <span id="itemPrice_CCCCCCCCCC">$4.50</span>
  <img src="https://m.media-amazon.com/images/I/fake3.jpg" alt="Book Three">
  <span id="item-byline-CCCCCCCCCC">by Author Three (Kindle Edition)</span>
</div>
</body>
</html>
```

`test/scrape-wishlist.test.js`:

```js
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
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/scrape-wishlist.test.js`
Expected: FAIL with `scrapeWishlist is not a function` (not yet exported) or a
`TypeError` reading `facts.httpStatus` (not yet populated).

- [ ] **Step 3: Add the `facts` output parameter to `scrapeWishlist`**

Change the function signature:

```js
async function scrapeWishlist(url, facts = {}) {
```

Replace:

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
    facts.httpStatus = response.status();
    facts.finalUrl = page.url();
    facts.pageTitle = await page.title();
    console.log(`HTTP status: ${facts.httpStatus}`);
    console.log(`Final URL: ${facts.finalUrl}`);
    console.log(`Page title: ${facts.pageTitle}`);

    const bodyText = await page.evaluate(() => document.body.innerText.slice(0, 500));
    facts.bodyText = bodyText;
```

(The slice grows from 300 to 500 so this same read can also serve as the record's
`body_preview` source later — still just reading `document.body.innerText`, no new
page interaction.)

Immediately before the existing `const missingAfterFirstPass = ...` line, add:

```js
    facts.reloaded = false;
```

Inside the `if (missingAfterFirstPass > 0) { ... }` block that follows, add
`facts.reloaded = true;` as its first line, before the `console.log(...)` in that
block.

Do not change `missingAfterFirstPass`'s computation, `scrollAndCollect`, the
selectors, or the final `return Array.from(itemMap.values()).map(...)` — that
return statement is untouched; only the two new `facts.*` assignments above are
added to the function body.

- [ ] **Step 4: Export `scrapeWishlist`**

```js
module.exports = { parseAuthor, resolveImageUrl, mergeItems, extractCurrentItems, scrapeWishlist };
```

- [ ] **Step 5: Update `test/fixtures/README.md`**

Add a new section distinguishing the two fixture categories:

```markdown
## Orchestration-test fixtures (synthetic, not live captures)

`wishlist-empty.html` and `wishlist-one-missing-price.html` are hand-written, not
captured from a live run. They exist to test `scrapeWishlist()`'s own control
flow (does a 200-with-zero-items get recorded correctly, does a genuinely missing
price element trigger exactly one reload) rather than selector fidelity against
real Amazon markup, which the two fixtures above already cover. A real captured
page cannot reliably stand in here: `wishlist-partial-price-failures.html`, when
run through the real scrape (not just `extractCurrentItems()`), does not actually
trigger a reload — every item's price parses once its DOM snapshot is read
statically, since the live virtualization failure it was captured from can't be
replayed from a frozen page (see `docs/AGENT_HARNESS.md`'s "Snapshot/fixture
testing" section). Keep these two synthetic and minimal; don't try to make them
"more real" by hand-copying chunks of the live fixtures into them.
```

- [ ] **Step 6: Run tests to verify they pass**

Run: `node --test test/scrape-wishlist.test.js`
Expected: PASS (5 tests; the last one takes ~30s).

Run: `node --test test/scraping-fixtures.test.js` (the existing fixture test)
Expected: still PASS, unchanged — confirms `extractCurrentItems`'s own contract
wasn't disturbed.

- [ ] **Step 7: Commit**

```bash
git add check-wishlist.js test/scrape-wishlist.test.js test/fixtures/wishlist-empty.html test/fixtures/wishlist-one-missing-price.html test/fixtures/README.md
git commit -m "Add a facts output parameter to scrapeWishlist, fixture-tested against a local server"
git push
```

---

### Task 4: Wire fact-collection into `check-wishlist.js`'s main flow

**Files:**
- Modify: `check-wishlist.js`
- Modify: `.gitignore`

**Interfaces:**
- Consumes: `buildAttempt`, `buildRunRecord` from `./run-record` (Tasks 1–2); `scrapeWishlist(url, facts)` from Task 3.
- Produces: `run-record.json` on disk after every run (success, early return, or error) — consumed by Task 5's `scripts/append-run-history.js`.

No new automated test file — `check-wishlist.js`'s orchestrator (the
`require.main === module` block) has no existing unit-test harness; only its
extracted pure-function dependencies are unit tested (`notification-state.js`,
and now `run-record.js`). Verify this task with `node --check` (syntax) plus the
full suite from Tasks 1–3, per the steps below. **Do not run `node
check-wishlist.js`** — it launches a real browser against live Amazon, which only
the Tester stage may do, at most once, and only if it decides a live check is
warranted.

- [ ] **Step 1: Add the `run-record` import and the default-recipient constant**

At the top of `check-wishlist.js`, alongside the existing
`require('./notification-state')`:

```js
const { buildAttempt, buildRunRecord } = require('./run-record');
```

Near `DEFAULT_WISHLIST_URL`, add:

```js
const DEFAULT_EMAIL_TO = 'brian@brianmcallister.com';
```

In `sendEmail()`, replace:

```js
  const to = process.env.EMAIL_TO || 'brian@brianmcallister.com';
```

with:

```js
  const to = process.env.EMAIL_TO || DEFAULT_EMAIL_TO;
```

(Single source of truth for the default recipient — Step 4 below reuses the same
constant so the redaction list actually covers it, per the issue's explicit
requirement to redact the built-in default when `EMAIL_TO` is unset.)

- [ ] **Step 2: Collect run-level facts and wrap the scrape call**

Immediately above the existing `if (require.main === module) {` line, add:

```js
const RUN_RECORD_PATH = 'run-record.json';

function writeRunRecord(record) {
  try {
    fs.writeFileSync(RUN_RECORD_PATH, JSON.stringify(record));
  } catch (err) {
    console.log(`::warning::Failed to write ${RUN_RECORD_PATH}: ${err.message}`);
  }
}
```

Inside `if (require.main === module) {`, before the existing `(async () => {`,
add:

```js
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
```

Inside the `(async () => { ... })()` body, change:

```js
    const items = await scrapeWishlist(WISHLIST_URL);
    console.log(`Scanned ${items.length} items.`);
```

to:

```js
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
```

After the existing `const priced = items.filter((i) => i.price !== null).sort((a, b) => a.price - b.price);` line, add:

```js
    runFacts.pricedCount = priced.length;
```

After the existing `const matches = priced.filter((i) => i.price < PRICE_THRESHOLD);` line, add:

```js
    runFacts.matchesCount = matches.length;
```

After the existing `const { freshMatches, suppressedMatches } = partitionMatches(matches, notifiedState, now);` line, add:

```js
    runFacts.freshCount = freshMatches.length;
```

After the existing `console.log('Email sent.');` line, add:

```js
    runFacts.emailed = true;
```

- [ ] **Step 3: Write the record on every exit path**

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
      const secrets = {
        SMTP_HOST: process.env.SMTP_HOST,
        SMTP_USER: process.env.SMTP_USER,
        SMTP_PASS: process.env.SMTP_PASS,
        EMAIL_TO: process.env.EMAIL_TO || DEFAULT_EMAIL_TO,
        EMAIL_FROM: process.env.EMAIL_FROM,
      };
      writeRunRecord(buildRunRecord(runFacts, secrets));
    });
```

`process.exitCode = 1` (instead of `process.exit(1)`) is required so `.finally()`
still runs before Node exits; the resulting exit code is identical. This covers
the success path (falls through to `.finally()`), both early `return` paths
(dry-run-with-matches and nothing-fresh — `return` inside an async function
resolves the promise, which still reaches `.finally()`), and the error path
(`.catch` sets `threw`/`error`, re-thrown scrape errors included, then
`.finally()` still runs).

- [ ] **Step 4: Add `run-record.json` to `.gitignore`**

```
node_modules/
*.png
!docs/designs/**/*.png
wishlist-debug.html
run-record.json
```

- [ ] **Step 5: Verify**

Run: `node --check check-wishlist.js`
Expected: no output (valid syntax).

Run: `npm test`
Expected: all existing tests plus Tasks 1–3's new files all PASS (no new test
file added by this task, so the count is unchanged from Task 3's end state).

- [ ] **Step 6: Commit**

```bash
git add check-wishlist.js .gitignore
git commit -m "Collect run facts in check-wishlist.js's main flow and write run-record.json"
git push
```

---

### Task 5: `scripts/append-run-history.js` — load, build, commit

**Files:**
- Create: `scripts/append-run-history.js`
- Create: `test/append-run-history.test.js`

**Interfaces:**
- Produces: `loadRunRecord`, `buildWorkflowErrorRecord`, `hasChanges`, and a `main()` that appends + commits (no push retry yet — that's Task 6). Exported via `module.exports` with a `require.main === module` guard, so tests can call the functions directly instead of spawning a subprocess.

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
// already on main, with notified.json and run-history.jsonl present so tests
// can dirty them.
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
  assert.deepEqual(record.attempts, []);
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

(Task 6 appends more tests to this same file and reuses `setupRepo`/`sh`/`shBare`
directly — no export needed, they're already in scope there.)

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

(`pushWithRebaseRetry` and the exit-code branching on push failure are added in
Task 6 — this task's `main()` pushes once and lets a failure throw, which is
enough for all of this task's tests since none of them induce a push conflict.)

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/append-run-history.test.js`
Expected: PASS (10 tests).

- [ ] **Step 5: Commit**

```bash
git add scripts/append-run-history.js test/append-run-history.test.js
git commit -m "Add scripts/append-run-history.js: load, build and commit a run-history record"
git push
```

---

### Task 6: `scripts/append-run-history.js` — rebase-retry and failure exit codes

**Files:**
- Modify: `scripts/append-run-history.js`
- Modify: `test/append-run-history.test.js`

**Interfaces:**
- Consumes: everything from Task 5, including its exported `setupRepo`/`sh`/`shBare`/`withEnv`/`runMainIn` test helpers.
- Produces: `pushWithRebaseRetry(maxAttempts) -> boolean`, and `main()` now uses it and sets the process exit code on exhausted retries.

- [ ] **Step 1: Write the failing tests**

Add to `test/append-run-history.test.js` (reusing this file's own `setupRepo`,
`sh`, `shBare` from Task 5 — already in scope, same file):

```js
const { pushWithRebaseRetry } = require('../scripts/append-run-history');

test('pushWithRebaseRetry rebases and retries when main moved, then succeeds', () => {
  const { workPath, originPath, root } = setupRepo();

  // A second clone pushes a non-conflicting commit to origin/main first.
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
    { cwd: workPath, env: { ...process.env, GITHUB_REF: 'refs/heads/main', DRY_RUN: undefined } }
  );

  assert.equal(result.status, 1);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/append-run-history.test.js`
Expected: FAIL — `pushWithRebaseRetry` is not exported / `main` still pushes
exactly once with no retry.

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
Expected: PASS (13 tests total).

- [ ] **Step 5: Commit**

```bash
git add scripts/append-run-history.js test/append-run-history.test.js
git commit -m "Retry append-run-history's push through a rebase, and set the exit code on exhausted retries"
git push
```

---

### Task 7: README documentation and final verification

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
Expected: PASS — `test/run-record.test.js`, `test/scrape-wishlist.test.js`,
`test/append-run-history.test.js`, and every pre-existing test file all green,
with zero tests touching the network (the `scrape-wishlist.test.js` run takes
noticeably longer than the rest, ~30s, for the documented reload-timeout test).

- [ ] **Step 3: Commit**

```bash
git add README.md
git commit -m "Document run-history.jsonl and add a jq example to the README"
git push
```

---

## Workflow change (NOT an Implementer task — applied by hand per CLAUDE.md / AGENT_HARNESS.md)

GitHub rejects this pipeline's push to `.github/workflows/*`. The exact diff
below must be applied manually, in a separate PR, once the code above is merged
to `main`. Until then, `run-record.json` is written locally and ignored —
merging the code above is safe on its own.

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

(`GITHUB_REF`, `GITHUB_RUN_ID`, `GITHUB_RUN_ATTEMPT`, and `GITHUB_SHA` are already
present in every Actions step's default environment — no need to map them
explicitly. `DRY_RUN` is likewise not set anywhere in this workflow today, so
`append-run-history.js` runs unconditionally here, same as every other
production run.) The existing 7-day `wishlist-debug` artifact upload step,
further down, is unchanged — the pipeline's live-check job downloads it by that
name.

Title this commit, once applied: `Manual (#42): Replace the notification-state commit step with run-history recording.`

## Coverage checklist

| Acceptance criterion | Covered by |
|---|---|
| Tests cover building the record for a success, a 503, zero items, an exception before the page loads, and an exception while sending email. | Task 2 |
| Tests run `scrapeWishlist()` against the local server and check both the returned items and the collected facts for: the happy path (40 items, no reload), a 503, an empty 200 page, a page with a missing price (exactly one reload, `reloaded` is true), and a failure during that reload (the earlier facts are kept). | Task 3 |
| A test shows that redaction removes each of the listed values. | Task 1 |
| Tests run the append script against temporary local git repositories: normal append, missing record, combined commit with `notified.json`, `main` moving during the run, a feature branch, a dry run. | Task 5 (normal append, missing record, combined commit, feature branch, dry run) and Task 6 (main moving during the run) |
| Each run on `main` that is not a dry run adds exactly one valid JSON line, in at most one commit. | Task 5's "normal append" and "combined commit" tests assert exactly one new commit and exactly one new `run-history.jsonl` line |
| Which runs pass, fail or send email is unchanged. | Task 3 (scrapeWishlist's selectors/scrolling/merging/reload/wait logic untouched, return value unchanged) and Task 4 (`process.exitCode = 1` replaces `process.exit(1)` with identical observable effect; `sendEmail()` untouched beyond the one-constant extraction) |
| The README describes the log and gives a `jq` example that counts outcomes by month. | Task 7 |
| No test contacts Amazon, GitHub or a mail server. | All tasks — `run-record.js` tests are pure-function unit tests; Task 3's tests use a local HTTP server with a CSP header blocking any outbound request; `append-run-history.js` tests use only local temp git repositories, never a real remote |
| Workflow diff for `check-wishlist.yml`, applied by hand | Documented above, exact diff, excluded from the Implementer task list per the issue's own instruction |

**Not touched by this plan** (checked against the issue's non-goals): no
dashboard, no database, no retry logic beyond the single rebase-retry loop the
issue itself specifies for the git push, no new notifications, and no change to
the exit code for an empty scrape (`no_items` is recorded but `check-wishlist.js`
still exits 0 in that case, exactly as today). `#41`'s future multi-attempt
retries are deliberately not built — `attempts` stays a 0-or-1-element array,
produced by calling `buildAttempt` at most once per run (zero only for the
synthetic `workflow_error` case).
