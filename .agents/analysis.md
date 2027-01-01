# Analyzer (#40): Add tests for the scraper and price parsing using the saved Amazon pages

## Scope confirmation

Fully specified. Verified against the actual code:

- `check-wishlist.js` exists with all required functions: `parsePrice()` (line 27), `resolveUrl()` (line 33), `escapeHtml()` (line 38), plus merge logic and extraction logic nested inside `scrapeWishlist()` (lines 68-96).
- Test fixtures exist in `test/fixtures/`: `wishlist-happy-path.html` (40 items) and `wishlist-partial-price-failures.html` (50 items).
- Current code runs an IIFE on load (line 203) with no `require.main === module` guard, making the file unimportable.
- The issue correctly identifies that `wishlist-partial-price-failures.html` lacks the failure it describes: grep for `itemPrice_` elements shows all 50 have prices, contradicting the README's claim of price API failures. The design calls for fixing this by blanking prices in the test setup.

The acceptance criteria are specific and testable:
- Fixture item counts are verifiable (40 and 50 respectively).
- Importability can be confirmed by attempting `require('./check-wishlist.js')`.
- Unit test coverage for four function groups is checkable.
- Test execution within the existing `test` check with no external requests is verifiable.

The non-goal ("no behavior changes") is clear: this is refactoring, not feature work.

## Risk classification

**scraping-touching**

This task requires refactoring `scrapeWishlist()` and the merge logic to make them testable, which touches CLAUDE.md's load-bearing list (items 2, 3, 9-10: merge logic, item selector, retry behavior). While the issue explicitly guarantees "no behavior changes," any refactoring of load-bearing code risks silent regression if the extracted functions are not carefully tested. The Tester stage will need to verify the refactored behavior matches the original—in particular, that merged results from multiple scroll passes are identical to results from the original inline code, and that the retry logic still works as designed when called from tests.

The task does not touch `sendEmail()`'s connection handling (item 4 in the load-bearing list) or change SMTP behavior, so the email-related aspects remain pure-logic for downstream stages.

## Caveats

- The Tester stage will need Chrome available (either via `npm install` download or pointing to the runner's own binary per the design).
- The Tester stage (which has network access) should verify against live Amazon that the refactored extraction logic preserves behavior—in particular, that item merging across scroll steps still produces complete data. This is critical because the merge logic is on the load-bearing list.
- The partial-price-failures fixture will be corrected in the test setup by blanking prices in memory, not by modifying the file on disk—the README note about this should be added in the same PR.
