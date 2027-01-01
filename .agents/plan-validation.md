# Plan Validator (#37): Plan for cover/author thumbnails in digest email is sound and fixture-validated.

## Verdict

`approved` — the scraping/merge seam holds up under direct testing against both fixtures, load-bearing code is preserved with explicit justification, and scope matches the issue. One test-coverage gap (responsive width) is noted below but is narrow enough for the Implementer to close without a re-plan.

## Checks

**1. Acceptance criteria → real test cases.** Four of five criteria map to concrete test cases that would catch a regression, not just checklist entries:
- Cover + author in compact list → Task 4's fixture test (real extraction) + Task 5's rendering tests (real HTML assertions).
- Placeholder/missing image or author still shows title/price/link → Task 2's placeholder-rejection tests + Task 5's grey-block and omitted-author-line tests.
- Escaping → Task 5's dedicated `&`/`<`/`"` test, explicitly checked against the whole HTML string so it also catches an unescaped `alt`/`href` attribute, not just visible text.
- Plain-text/subject/price-filter/suppression unchanged → Task 6 Step 3's explicit `git diff`/`grep` verification, plus "none of Tasks 1–5 touch `notification-state.js`."

The **375px/640px responsive-width** half of "the layout works ... at 375px and 640px wide" is not covered by an actual test — the coverage checklist's justification is "640px max-width and phone `@media` padding pinned in the implementation," which is a claim about the source, not a test that would catch e.g. a wrong unit, a non-fluid text-column width, or a media-query breakpoint typo. See Finding below.

**2. Seam extraction vs. known failure history.** I did not take the plan's claims about fixture structure on faith — I loaded both fixtures into a real headless Chrome page (via the project's own Puppeteer dependency) and ran the plan's exact proposed selectors:
- `document.querySelectorAll('[id^="item_"]')` then `el.querySelector('img')` and `el.querySelector('[id^="item-byline-"]')` per item.
- Result: 0/40 (happy-path) and 0/50 (partial-price-failures) items had a missing or non-`https://m.media-amazon.com/images/I/...` image, and 0/90 total had a missing byline. Every byline matched the `by <name(s)> (<Format>)` shape the plan's `parseAuthor` targets.

This confirms the seam is real, not assumed — `querySelector('img')` reliably finds the cover (no stray earlier `<img>` in the container competing for the match) and the byline selector is present on every item in both fixtures. The plan also correctly keeps the `[id^="item_"]` selector, the four-call scroll/merge structure, and the price-only reload-and-retry trigger untouched, and changes `mergeItems`'s rule precisely (image/byline merge independently, never regressing a field already set) — this matches the issue's explicit requirement and has its own bidirectional test pair in Task 3.

**3. Non-goals.** No task touches book format, price history, ratings, a "View on Amazon" button, larger image sizes (the `_SS135_` URL is explicitly used unchanged), subject line/send-frequency, or dark-mode styling. Scope matches the issue's Design section task-for-task; nothing beyond it is introduced (e.g., no unrequested refactor of `scrapeWishlist`'s overall structure beyond what's needed to export the two functions).

**4. Load-bearing code touched without justification?** Not silent — the plan names every load-bearing item from `CLAUDE.md` and states explicitly that each is preserved: "Do not change the `[id^=\"item_\"]` selector, the scroll-then-merge loop, or the reload-and-retry condition (still keyed on missing *price* only) — only add data collection and export the function" (Task 4), and the coverage checklist's closing paragraph repeats this plus the IPv4/SMTP handling and `SAVE_DEBUG_ARTIFACTS` (untouched — no task modifies `sendEmail()`'s connection logic, only its HTML-building call). This is the deliberate justification the check requires, not an omission.

## Findings

1. **Minor — no test exercises the 375px/640px width requirement.** Task 5's tests assert heading text, row order, placeholder/author-omission behavior, and escaping, all via string matching on the returned HTML — none render the HTML at a narrow viewport or otherwise verify the layout doesn't overflow/break at 375px. Since the project already has Puppeteer as a dependency and Task 4 already uses `page.setContent()` against static HTML for a similar purpose, this is cheap to close: e.g., load `buildEmailHtml()`'s output into a page with `page.setViewport({ width: 375, height: 800 })` and assert the outer table's rendered width doesn't exceed the viewport (or, at minimum, assert the text column uses a fluid/percentage width rather than a fixed pixel width that could overflow at 375px alongside the fixed 72px cover + 12px gap). This does not require a plan revision — recommend the Implementer add it inside Task 5 rather than sending the plan back, since the rest of Task 5's seam and interfaces are correct as specified.
