# Fixtures

Each file here is a real `wishlist-debug.html` DOM dump captured by `check-wishlist.js`
(`SAVE_DEBUG_ARTIFACTS=true`, see `.github/workflows/check-wishlist.yml`), pulled from a past
workflow run's artifact rather than hand-written. Tests parse these offline instead of hitting
live Amazon, per `docs/AGENT_HARNESS.md`'s "don't hammer live Amazon" rule and the pipeline's
Implementer stage having no live network access at all.

- `wishlist-happy-path.html` — a clean run: 40 items, every price parsed on the first pass.
- `wishlist-partial-price-failures.html` — 50 items, from a run before the scroll-merge and
  reload-retry fixes landed (see `CLAUDE.md`'s load-bearing fixes list, items 2 and 3). Despite
  its name, every item in the saved page has a price. `test/scraping-fixtures.test.js`
  recreates the failure by removing price elements in memory.

## Adding a new fixture

Only add a fixture from a live Amazon check that already happened for another reason (a
manual debugging run, or the pipeline's approval-gated live-check job — see
`docs/AGENT_HARNESS.md`). Never trigger a live run just to seed a fixture; pull the
`wishlist-debug` artifact from a run that already exists. Name the file for the scenario it
covers, not the run it came from, and add a line to the list above explaining what it's for.
