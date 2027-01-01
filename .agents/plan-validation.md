# Plan Validator (#40): Add tests for the scraper and price parsing using the saved Amazon pages

## Verdict
`approved` — the plan is sound and its seam extraction is verified line-for-line against the real file; one real gap (Task 5 touching a workflow file) is worth calling out explicitly but does not require a re-plan, since the harness already has a generic mechanism for it.

## Checks

**1. Every acceptance criterion maps to a real test case**

Verified against the actual issue body (`gh issue view 40`), not just the plan's own checklist:

- "Happy path fixture yields 40 items, all priced. Other yields 50." → Task 6 asserts `items.length === 40` and `items.every(i => i.priceText !== null)` against `wishlist-happy-path.html`; Task 7 asserts `items.length === 50` against `wishlist-partial-price-failures.html`. I independently grepped both fixtures (`grep -c 'id="item_'` / `'id="itemPrice_'`) and confirmed 40/40 and 50/50 respectively — the plan's counts are real, not assumed.
- "Importing `check-wishlist.js` does not launch a browser or send email." → Task 1's test monkey-patches `puppeteer.launch`/`nodemailer.createTransport` to throw, then requires the module fresh. This is a real behavioral assertion, not a checklist entry — it would actually fail today (the file currently runs its IIFE unconditionally on load) and pass only once the `require.main` guard lands.
- "`parsePrice`, `resolveUrl`, `escapeHtml` and the merge logic have unit tests." → Task 2 (existing pure functions, exported but logic untouched) and Task 3 (`mergeItems`, newly extracted) both have real assertions per case, including the two cases that actually encode the load-bearing merge rule (existing-wins-if-priced; unpriced item can still be filled later).
- "Everything runs in the existing required `test` check, with no requests to Amazon or SMTP." → Task 5 (Chrome available in `test.yml`) + Tasks 6-7 (`page.setJavaScriptEnabled(false)` and `page.setRequestInterception(true)` with every request aborted). This is a reasonable proxy for "no network," not a perfect guarantee, but it's a real mechanism, not an assertion of intent.

All four are covered by actual test cases that would fail before the corresponding code change and pass after — not just checklist claims.

**2. Seam extraction against this codebase's actual failure history**

I read the real `check-wishlist.js` (not just the plan's quoted excerpts) and confirmed the plan's line numbers are exact: the inline extraction callback is lines 68-86, the `itemMap`/`mergeItems` closure is lines 88-96, and the load-time IIFE is lines 203-251 — all match what the plan says byte-for-byte, which matters because the Planner's own diffs are anchored to these exact ranges.

The merge rule in the new pure `mergeItems(existingItems, foundItems)` is semantically identical to the original closure: same `existing.priceText === null && item.priceText !== null` condition, same "existing wins once it has a price" behavior, just threaded through a returned array instead of a closed-over `Map`. I traced the proposed call sites in `scrollAndCollect` (`items = mergeItems(items, await extractCurrentItems())`, repeated at each of the four original call points) and the final `return items.map(...)` — this preserves the original order of operations (first pass, scroll loop, final settle, scroll-to-top resettle, optional reload+retry) exactly, which is the part of this plan most worth scrutinizing given CLAUDE.md's merge/retry items. `extractItemsFromPage` is extracted verbatim with the same `[id^="item_"]` selector CLAUDE.md calls out by name — not rewritten, not "cleaned up."

One gap: there's no automated test that exercises `scrapeWishlist()`'s own orchestration (the `scrollAndCollect`/reload-retry glue) end-to-end — only the extracted `mergeItems` and `extractItemsFromPage` are tested in isolation. A bug in how the refactor *threads* `items` through the closure (e.g., a missed reassignment) wouldn't be caught by any test in this plan. This is a reasonable scope limit given the issue's own design section scopes testing to "item extraction, merging and `parsePrice` ... callable on their own," and the Analyzer's caveats already flag this exact risk for the Tester stage to double-check — but it's worth the Implementer reading Task 3's "verify by hand" step literally rather than rubber-stamping it, since it's the one place a subtle regression in load-bearing logic could slip through untested.

**3. Stays inside the issue's non-goals**

The issue's non-goal is "No behavior changes." Every task is a refactor-test pairing with an explicit "no logic change" or "already correct, no code change" annotation; the plan's own closing section lists out everything deliberately left untouched (scroll/retry timing and thresholds, the `[id^="item_"]` selector, `sendEmail()`, `notification-state.js`, `check-wishlist.yml`) and all of that matches what I can see in the real files. The `test.yml` Chrome-download change (Task 5) and the fixtures README correction (Task 7) were both explicitly anticipated in the issue's own Design section, not scope creep the Planner added on its own.

**4. Load-bearing list touched without justification**

Not silent on this, which is itself worth noting as a pass rather than assuming it by default: the plan's Approach section states directly that "every refactor here preserves the exact existing semantics (see `CLAUDE.md`'s load-bearing list)," Task 3's verify step calls out the merge rule as "the one step in the plan most worth double-checking by hand... since it's on `CLAUDE.md`'s load-bearing list," and Task 4's verify step explicitly confirms the selector is untouched. The SMTP/IPv4 item and `SAVE_DEBUG_ARTIFACTS` are correctly identified as out of scope entirely, not merely unmentioned.

## Findings

1. **Task 5 edits `.github/workflows/test.yml`, and the plan doesn't acknowledge this is a workflow file.** `docs/AGENT_HARNESS.md`'s "third hard boundary" section is explicit that this pipeline's credentials cannot push any change under `.github/workflows/*` — GitHub itself rejects it, not a convention. `implementer.md` already has a generic rule for this ("say so explicitly in your final commit message and stop... needs a human to apply by hand"), so the Implementer dispatched for Task 5 won't silently fail — but the plan itself gives that Implementer no warning that this specific task is the one that will hit the wall, and doesn't use the documented `Manual (#40): (5/7) <summary>` commit-title convention anywhere in its own text. Recommend the Planner add one sentence to Task 5 flagging this explicitly, so the Implementer (and anyone reading the plan cold) knows up front this task ends in a stop-and-handoff rather than a normal commit, rather than discovering it only once the push is rejected.

2. **Unconfirmed: whether the Implementer's own job environment (not `test.yml`) has the system libraries Puppeteer's headless Chrome needs.** Tasks 6-7's fixture tests need to actually launch a real browser inside whatever Implementer job runs them, in `agent-pipeline.yml` — a different workflow than `test.yml`, which Task 5 is the only task to touch. `agent-pipeline.yml`'s `implementer` job has no step installing `libnss3`/`libgtk-3-0`/etc. the way `check-wishlist.yml` and the new `test.yml` step do. GitHub's hosted `ubuntu-latest` runners do ship Chrome and its dependencies pre-installed, which likely makes this moot in practice, but the plan doesn't address it either way. Not blocking — flagging so the Tester (or a human, if Tasks 6-7's Implementer job unexpectedly can't launch Chrome) doesn't have to rediscover this from scratch.
