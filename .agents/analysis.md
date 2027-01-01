# Analyzer (#42): Record the details of every daily run for later analysis

## Scope confirmation

Fully specified. The issue documents:

- **Data design**: Exact JSON fields for `run-history.jsonl` with outcome classification rules (exception, http_error, no_items, ok, workflow_error), per-run data, per-attempt data, and redaction rules for sensitive environment variables.
- **Code structure**: Three new/modified files with clear responsibilities — `run-record.js` (pure functions to classify outcomes and build records), modifications to `check-wishlist.js` (collect facts during run), and `scripts/append-run-history.js` (append to history file and commit).
- **Integration points**: How the script interacts with `notified.json` (combined commit), git rebasing strategy (up to 3 retries on push conflicts), dry-run and branch-filtering behavior, and gitignore update.
- **Testing requirements**: Five concrete test scenarios for `run-record.js`, redaction tests, and five concrete scenarios for the append script including git repository behavior. The "Testing the scrape" section explicitly requires running `scrapeWishlist()` against a local HTTP server with fixture HTML files via Puppeteer, with Content-Security-Policy headers to prevent external requests.
- **Workflow integration**: Exact step to replace in the workflow (though Planner is responsible for the diff; implementation is by hand as noted).
- **Load-bearing code constraints**: Explicitly states what is allowed (reading facts that `scrapeWishlist()` already has: HTTP status, final URL, title, page text, reload state) and what is forbidden (changing selectors, scrolling, merging, reloading, waits, or `sendEmail()`).

All acceptance criteria are concrete and verifiable. No ambiguity found when cross-checked against the current code structure and the notification-state.js module pattern.

## Risk classification

**Scraping-touching**. This change touches `check-wishlist.js` and restructures the return value of `scrapeWishlist()` from an array of items to an object containing `{ items, httpStatus, finalUrl, pageTitle, bodyText, reloaded }`. Although the change does not modify the scraping logic itself (selectors, DOM traversal, scroll behavior, retry decision), it is tightly coupled to the structure of the scraping function and must not disturb its behavior. The issue explicitly requires running the refactored `scrapeWishlist()` against local HTML fixtures via Puppeteer to verify that the new return shape works correctly against both the happy-path fixture and the reload-retry fixture. This is exactly the class of change that warrants fixture-based regression testing because any mistake in threading the new fields could silently corrupt the run history, and bugs in how facts are collected could mask or compound scraping issues. The explicit requirement for fixture testing confirms the high-risk category.

## Caveats

- Issue #37 is being built in parallel and also edits `check-wishlist.js`. Implementer must keep changes to that file minimal and avoid re-indenting or moving existing code to avoid merge conflicts.
- The workflow file change (`.github/workflows/check-wishlist.yml`) cannot be applied by the Implementer and will be applied by hand from the Planner's diff — this is documented in the issue and is not a gap in this pipeline run.
- The Plan Validator has rejected the prior plan because Task 3 lacks fixture-based testing of the `scrapeWishlist()` return value change. The revised plan must use Puppeteer to load `test/fixtures/wishlist-happy-path.html` and `test/fixtures/wishlist-partial-price-failures.html` and verify both the returned shape and the collected facts (particularly that `reloaded === false` for the happy path and `reloaded === true` for the reload-retry fixture).
- No live Amazon check is authorized or needed; offline fixture-based tests are sufficient per the issue's own scope statement.
