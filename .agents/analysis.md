# Analyzer (#42): Record the details of every daily run for later analysis

## Scope confirmation

Fully specified. The issue documents:

- **Data design**: Exact JSON fields for `run-history.jsonl` with outcome classification rules (exception, http_error, no_items, ok, workflow_error), per-run data, per-attempt data, and redaction rules for sensitive environment variables.
- **Code structure**: Three new/modified files with clear responsibilities — `run-record.js` (pure functions to classify outcomes and build records), modifications to `check-wishlist.js` (collect facts during run), and `scripts/append-run-history.js` (append to history file and commit).
- **Integration points**: How the script interacts with `notified.json` (combined commit), git rebasing strategy (up to 3 retries on push conflicts), dry-run and branch-filtering behavior, and gitignore update.
- **Testing requirements**: Five concrete test scenarios for `run-record.js`, redaction tests, and five concrete scenarios for the append script including git repository behavior. The "Testing the scrape" section explicitly requires running `scrapeWishlist()` against a local HTTP server with fixture HTML files via Puppeteer, with Content-Security-Policy headers to prevent external requests. Task 3 in the revised plan includes comprehensive fixture-based tests using both existing (`wishlist-happy-path.html`, `wishlist-partial-price-failures.html`) and new synthetic fixtures (`wishlist-empty.html`, `wishlist-one-missing-price.html`).
- **Workflow integration**: Exact step to replace in the workflow (though Planner is responsible for the diff; implementation is by hand as noted).
- **Load-bearing code constraints**: Explicitly states what is allowed (reading facts that `scrapeWishlist()` already has: HTTP status, final URL, title, page text, reload state) and what is forbidden (changing selectors, scrolling, merging, reloading, waits, or `sendEmail()`).

All acceptance criteria are concrete and verifiable. No ambiguity found when cross-checked against the current code structure and the notification-state.js module pattern.

## Risk classification

**Scraping-touching**. This change touches `check-wishlist.js` and `scrapeWishlist()` — explicitly identified as load-bearing by `CLAUDE.md`. Although the change preserves `scrapeWishlist()`'s return value (still an array of items) and does not modify the scraping logic itself (selectors, DOM traversal, scroll behavior, merge strategy, reload-retry decision), it adds an output parameter that must be threaded through all code paths correctly. The issue explicitly requires running the refactored function against local HTML fixtures via Puppeteer to verify that facts are collected correctly and that the reload-retry path works. This is exactly the class of change that warrants fixture-based regression testing because any mistake in threading the new fields could silently corrupt the run history, and bugs in how facts are collected could mask or compound scraping issues. The explicit requirement for fixture testing and the explicit specification that `scrapeWishlist()` must be tested against real Chrome (not just syntax-checked) confirms the high-risk category.

## Caveats

- Issue #37 is being built in parallel and also edits `check-wishlist.js`. Implementer must keep changes to that file minimal and avoid re-indenting or moving existing code to avoid merge conflicts.
- The workflow file change (`.github/workflows/check-wishlist.yml`) cannot be applied by the Implementer and will be applied by hand from the Planner's diff — this is documented in the issue and is not a gap in this pipeline run.
- The initial plan was rejected by the Plan Validator (documented in `.agents/plan-validation.md`) because Task 3 lacked fixture-based testing of the `scrapeWishlist()` interface changes. The revised plan in `.agents/plan.md` now includes comprehensive fixture-based tests in Task 3, loading both existing and newly-created fixtures and verifying both the returned shape and the collected facts.
- No live Amazon check is authorized or needed; offline fixture-based tests are sufficient per the issue's own scope statement.
