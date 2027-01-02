# Plan Validator (#42): Revised plan approved — fixture-based scrapeWishlist testing now present

## Verdict
`approved`. The revised plan directly fixes the one reason the prior pass was rejected (Task 3 now runs the real `scrapeWishlist()` against a local HTTP server with dedicated fixtures instead of `node --check`), every acceptance criterion maps to a real test case, the load-bearing code touched is read-only and explicitly justified, and the plan stays inside the issue's stated non-goals.

## Checks

**1. Does every acceptance criterion map to a real test case in the plan's test table?**
Yes, all three, each a concrete `test(...)` block with real assertions, not a checklist entry:
- "Tests cover building the record for a success, a 503, zero items, an exception before the page loads, and an exception while sending email" → Task 2's five `buildRunRecord` tests (lines 317–389 of `.agents/plan.md`), each asserting `outcome`, `error`, `body_preview`, and the relevant counts for that exact scenario.
- "Tests run `scrapeWishlist()` against the local server and check both the returned items and the collected facts for: happy path (40 items, no reload), a 503, an empty 200 page, a missing-price page (exactly one reload), and a failure during that reload" → Task 3's five tests (lines 562–656), run against a real `node:http` server on `127.0.0.1` with a real headless-Chrome `scrapeWishlist()` call, asserting both `items.length` and every `facts.*` field. This is the fix for the prior rejection — verified these are genuine fixture/integration tests, not syntax checks.
- "A test shows that redaction removes each of the listed values" → Task 1's `redactSecrets` test (lines 171–189), asserting none of the five secret values survive in the serialized record, plus a second test for the undefined/null/empty case.

**2. Does the plan's seam extraction make sense given the codebase's actual failure history?**
Yes. I read the current `check-wishlist.js` on this branch directly (not just the plan's quoted snippets) and confirmed every "replace this exact block" instruction in Tasks 3–4 matches the file byte-for-byte at the stated location (the `page.goto`/`console.log`/`bodyText` block at lines 121–126, the `missingAfterFirstPass` site at line 163–165, the `require.main` block at lines 238–288, and the exports line 290). `scrapeWishlist` keeps its exact return contract (`Array.from(itemMap.values()).map(...)`, untouched) and gains only an output parameter it mutates — selectors, `mergeItems`, `scrollAndCollect`, the reload decision, and all timeouts are untouched. This is exactly the right seam for a fixture-testable change to load-bearing code: it reads facts the function already computes rather than restructuring control flow, and now has a real test proving a mid-reload failure still leaves the first pass's facts on the caller's object (Task 3's last test, which forces a genuine 30s navigation timeout against a server that intentionally hangs on the second request — not a mocked timeout).
One thing worth flagging rather than silently accepting: the plan's own `wishlist-partial-price-failures.html` claim (that the fixture can't trigger the reload path because its "missing" prices are empty strings, not truly absent elements) checks out against the real file on disk — `test/fixtures/README.md` itself describes that fixture as leaving `itemPrice_` elements "present but empty," and `extractCurrentItems`'s `priceText: priceEl ? priceEl.textContent.trim() : null` makes an empty string non-null. So the two new synthetic fixtures are justified, not just asserted.

**3. Does the plan stay inside the issue's stated non-goals?**
Yes. The issue says this work only records what happens and does not change which runs pass/fail or add retries; the Global Constraints section explicitly forbids building retry logic beyond the one rebase-retry loop the issue itself specifies, keeps `attempts` at 0-or-1 entries, and the coverage checklist's "Not touched by this plan" row explicitly confirms the exit code for an empty scrape is unchanged. The workflow-file diff is correctly excluded from the Implementer's task list and flagged for manual application, per both the issue and `CLAUDE.md`/`docs/AGENT_HARNESS.md`'s third hard boundary.

**4. Is anything in the load-bearing list touched without explicit, deliberate justification?**
No silent touches found. Checked against each load-bearing item in `CLAUDE.md`:
- Item container selector, scroll/merge logic, reload-and-retry logic: untouched in substance; the plan states this explicitly in its Approach and Scope sections and backs it with Task 3's real fixture tests.
- SMTP IPv4 pre-resolution: untouched. The only `sendEmail()` edit is extracting the hardcoded default recipient literal into a `DEFAULT_EMAIL_TO` constant so it can be redacted — unrelated to the DNS/IPv4-pinning code a few lines above it in the same function. The plan calls this out explicitly in Global Constraints ("only read facts already computed there, plus the one-line `DEFAULT_EMAIL_TO` extraction needed for correct redaction") rather than leaving it unaddressed, and it's directly required by the issue's own text ("Also redact the built-in default recipient that `sendEmail()` uses when `EMAIL_TO` is unset").
- `SAVE_DEBUG_ARTIFACTS=true` / debug artifacts: untouched and explicitly addressed — the plan states the existing 7-day `wishlist-debug` artifact step is left as-is, and only adds a new, separate 90-day `wishlist-failure` artifact upload gated on the recorded outcome.

## Findings
None.
