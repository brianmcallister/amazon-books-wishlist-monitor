# Plan Validator (#42): Record the details of every daily run for later analysis

## Verdict

`rejected` — the plan's test coverage for everything except `scrapeWishlist()` is thorough and well cross-checked, but the one task that actually restructures the load-bearing scraping function (Task 3) ships with zero automated verification, despite a fixture corpus that exists specifically to test that function.

## Checks

**1. Does every acceptance criterion map to a real test case?**

Six of seven criteria do, concretely:
- "Tests cover building the record for a success, a 503, zero items, an exception before the page loads, and an exception while sending email" → Task 2's five `buildRunRecord` tests match these scenarios exactly, including asserting `attempts[0].outcome === 'ok'` while the top-level `outcome` is `'exception'` for the email-failure case — a real regression-catching assertion, not a checklist claim.
- "A test shows that redaction removes each of the listed values" → Task 1's `redactSecrets` test iterates all five env values and asserts none survive in the serialized output.
- "Tests run the append script against temporary local git repositories: normal append, missing record, combined commit, `main` moving during the run, a feature branch, a dry run" → all six are present as real tests against real bare-repo + clone fixtures (Task 4 for five of them, Task 5 for the rebase-retry case), not mocked git.
- "Each run on `main`... adds exactly one valid JSON line, in at most one commit" → asserted directly via commit-count and line-count checks in Task 4's tests.
- "The README describes the log and gives a `jq` example" → Task 6, concrete text given.
- "No test contacts Amazon, GitHub or a mail server" → true throughout; all git operations are against local temp repos, no network.

The seventh — **"Which runs pass, fail or send email is unchanged"** — has no real test behind it. It's backed only by prose in the coverage checklist ("`scrapeWishlist`'s selectors/scrolling/merging/reload/wait logic and `sendEmail` are untouched") and a `node --check` syntax pass. That's an argument from reading the diff, not a test that would catch a regression if the refactor introduced one. See Check 2 for why this matters here specifically.

**2. Does the plan's seam extraction make sense given the codebase's failure history?**

The non-test parts of the seam extraction are sound: `classifyOutcome`/`buildAttempt`/`redactSecrets`/`buildRunRecord` are pure functions cleanly separated from the orchestrator, matching `notification-state.js`'s existing pattern, and the plan is explicit and correct that it does not touch selectors, scrolling, merging, or the reload-retry *decision* (`missingAfterFirstPass > 0` is untouched; only a `reloaded` boolean is added alongside it).

But Task 3 — the only task touching `check-wishlist.js`'s `scrapeWishlist()`, explicitly called out as load-bearing by `CLAUDE.md` — changes that function's **return shape** from an array to an object (`{ items, httpStatus, finalUrl, pageTitle, bodyText, reloaded }`), and the plan's own text says: *"No new automated test file — `check-wishlist.js` has no existing unit tests... Verify this task with `node --check` (syntax only)."* `node --check` validates syntax, not that the refactor actually works — it would not catch a mis-threaded field, a typo in a property name, or the `reloaded` flag ending up on the wrong branch.

This is exactly the class of gap the Plan Validator exists to catch: **`test/fixtures/wishlist-happy-path.html` and `test/fixtures/wishlist-partial-price-failures.html` already exist in this repo** (per `test/fixtures/README.md`, captured from real runs) for precisely this purpose — `AGENT_HARNESS.md`'s "Snapshot/fixture testing" section describes loading them via Puppeteer's `page.setContent()` with zero network activity, available to any stage, not just the Tester. `wishlist-partial-price-failures.html` in particular was captured from a run that hit the exact reload-retry path this task adds a `reloaded` flag around — it is close to a ready-made assertion that `reloaded === true` for that fixture and `reloaded === false` for the happy-path one, plus a shape check on the new return object. The plan doesn't use either fixture anywhere. (Note: `test/scraping-fixtures.test.js`, which does load these fixtures, exists only on the unmerged `issue-37` branch — it is not available here, so this plan can't lean on it.)

**3. Does the plan stay inside the issue's non-goals?**

Yes. No dashboard, no database, no retry logic beyond the single specified rebase-retry loop, no new notifications, and the "no change to the exit code for empty scrapes" non-goal is specifically traced through: the `no_items` path still reaches a bare `return` with no `process.exitCode` set, matching today's behavior exactly.

**4. Is anything in the load-bearing list touched without explicit, deliberate justification?**

Mostly yes, with one omission. The plan explicitly justifies every load-bearing touch it makes: the selector/scroll/merge/reload-decision logic is stated as untouched, the `bodyText` slice growing from 300→500 chars is justified (reuse for `body_preview`, strictly additive), and the `process.exit(1)` → `process.exitCode = 1` change is justified (required for `.finally()` to run; exit code itself unchanged). SMTP/`sendEmail()` and `SAVE_DEBUG_ARTIFACTS` are correctly left alone and not mentioned, which is fine since they're untouched.

The omission: the plan never explicitly justifies *why* restructuring `scrapeWishlist`'s return value — a change to the load-bearing function's own interface, not just reading facts from it — needs no fixture-based regression test. Silence on that point is itself a finding, per this check's own standard.

## Findings

1. **(Primary, blocking) Task 3 needs a fixture-based test for the refactored `scrapeWishlist()`.** Using Puppeteer directly (already a dependency, no network involved — `browser.newPage()` + `page.setContent(fs.readFileSync('test/fixtures/....html', 'utf8'))`), add a test (new file, e.g. `test/scrape-wishlist.test.js`, or folded into an existing one) that:
   - Loads `wishlist-happy-path.html` and asserts the returned shape has `items` as a non-empty array and `reloaded === false`.
   - Loads `wishlist-partial-price-failures.html` and asserts `reloaded` reflects the reload-retry path correctly for that fixture (if this fixture predates the reload-retry fix, as `test/fixtures/README.md` suggests it does, this load will exercise `page.reload()` against the same static content — confirm this works offline before committing to the exact assertion, since a static `setContent()` page reloading itself may behave differently than a live page reload; if it doesn't, at minimum assert the new return shape and field types against both fixtures, and note the `reloaded`-on-a-static-fixture limitation explicitly rather than silently skipping it).
   - This does not require network access and is well within what the Implementer stage is authorized to do — it is not a live Amazon check.
   This closes the real gap behind the "which runs pass, fail or send email is unchanged" acceptance criterion, which otherwise has no test backing it at all.

2. **(Minor, non-blocking) Worth a one-line note in the plan, not a functional change:** Check 4 above should be answered explicitly in the plan's own text for the `scrapeWishlist` interface change specifically (not just "we didn't change behavior," but "here's why no fixture test is needed" — which, per Finding 1, turns out not to be a defensible position, so this note becomes moot once Finding 1 is addressed).

No other findings. The record-building, redaction, and git-append/rebase-retry logic (Tasks 1, 2, 4, 5) are well-specified, their tests are real regression tests rather than checklist theater, and the plan's scope discipline around the issue's non-goals is solid.
