# Analyzer (#42): Record the details of every daily run for later analysis

## Scope confirmation

Fully specified. The issue documents:

- **Data design**: Exact JSON fields for `run-history.jsonl` with outcome classification rules (exception, http_error, no_items, ok, workflow_error), per-run data, per-attempt data, and redaction rules for sensitive environment variables.
- **Code structure**: Three new/modified files with clear responsibilities — `run-record.js` (pure functions to classify outcomes and build records), modifications to `check-wishlist.js` (collect facts during run), and `scripts/append-run-history.js` (append to history file and commit).
- **Integration points**: How the script interacts with `notified.json` (combined commit), git rebasing strategy (up to 3 retries on push conflicts), dry-run and branch-filtering behavior, and gitignore update.
- **Testing requirements**: Five concrete test scenarios for `run-record.js`, redaction tests, and five concrete scenarios for the append script including git repository behavior.
- **Workflow integration**: Exact step to replace in the workflow (though Planner is responsible for the diff; implementation is by hand as noted).
- **Load-bearing code constraints**: Explicitly states what is allowed (reading facts that `scrapeWishlist()` already has: HTTP status, final URL, title, page text, reload state) and what is forbidden (changing selectors, scrolling, merging, reloading, waits, or `sendEmail()`).

All acceptance criteria are concrete and verifiable. No ambiguity found when cross-checked against the current code structure and the notification-state.js module pattern.

## Risk classification

**Scraping-touching**. Although this change does not modify the scraping logic itself (selectors, DOM traversal, scroll behavior, retry logic), it touches `check-wishlist.js`, which is the load-bearing orchestrator file that calls `scrapeWishlist()`. The new requirement to read and record facts from inside the scraping process (HTTP status, final URL, title, page text, reload flag) means this change is tightly coupled to the structure of the scraping function and must not disturb its behavior. It sits in the high-risk category because any mistake — missing a fact or recording it incorrectly — would silently corrupt the run history, and bugs in how facts are collected from the scrape could mask or compound scraping issues. The issue explicitly warns against this: "Do not change selectors, scrolling, merging, reloading, waits or `sendEmail()`" — a constraint that would be unnecessary for pure-logic work.

## Caveats

- Issue #37 is being built in parallel and also edits `check-wishlist.js`. Implementer must keep changes to that file minimal and avoid re-indenting or moving existing code to avoid merge conflicts.
- The workflow file change (`.github/workflows/check-wishlist.yml`) cannot be applied by the Implementer and will be applied by hand from the Planner's diff — this is documented in the issue and is not a gap in this pipeline run.
- No live Amazon check is authorized or needed; offline fixture-based tests are sufficient per the issue's own scope statement.
