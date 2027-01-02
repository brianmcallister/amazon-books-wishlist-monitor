# Fixtures

Each file here is a real `wishlist-debug.html` DOM dump captured by `check-wishlist.js`
(`SAVE_DEBUG_ARTIFACTS=true`, see `.github/workflows/check-wishlist.yml`), pulled from a past
workflow run's artifact rather than hand-written. Tests parse these offline instead of hitting
live Amazon, per `docs/AGENT_HARNESS.md`'s "don't hammer live Amazon" rule and the pipeline's
Implementer stage having no live network access at all.

- `wishlist-happy-path.html` — a clean run: every item's price parsed on the first pass.
- `wishlist-partial-price-failures.html` — captured from a run before the scroll-merge and
  reload-retry fixes landed (see `CLAUDE.md`'s load-bearing fixes list, items 2 and 3);
  Amazon's client-side price API failed for a subset of items, leaving their `itemPrice_`
  elements present but empty. Exists to catch a regression on that exact bug class.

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

## Adding a new fixture

Only add a fixture from a live Amazon check that already happened for another reason (a
manual debugging run, or the pipeline's approval-gated live-check job — see
`docs/AGENT_HARNESS.md`). Never trigger a live run just to seed a fixture; pull the
`wishlist-debug` artifact from a run that already exists. Name the file for the scenario it
covers, not the run it came from, and add a line to the list above explaining what it's for.
