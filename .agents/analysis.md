# Analyzer (#37): Show book cover thumbnails in the digest email

## Scope confirmation

Fully specified. Verified against:

- Both HTML fixtures (`wishlist-happy-path.html` and `wishlist-partial-price-failures.html`) contain image `src` URLs in `_SS135_` format for all 40 and 50 items respectively, and byline data in `[id^="item-byline-"]` elements.
- Design mockups are in `docs/designs/issue-37/` (desktop-four-books.png, phone-four-books.png, desktop-one-book.png).
- Current code: `extractCurrentItems()` reads only title, price, and href; `mergeItems()` replaces entire items on price; `sendEmail()` builds a simple bulleted list in HTML.
- Issue specifies exact changes needed: extract image and byline in `extractCurrentItems()`, merge them independently in `mergeItems()`, parse author from byline, build new HTML layout with tables/inline styles, move HTML building to its own module.
- Acceptance criteria are concrete and testable.
- Testing guidance provided for both orders of merge (image/byline first then price, and price first then image/byline).

## Risk classification

`scraping-touching`. This change modifies `extractCurrentItems()` and `mergeItems()`, both of which are explicitly listed in `CLAUDE.md`'s load-bearing code section. The issue correctly identifies itself as scraping-touching and provides detailed guidance on what NOT to touch (the `[id^="item_"]` selector, the scroll/merge/retry logic, and the IPv4 pre-resolution in `sendEmail()`).

## Caveats

The issue specifies that missing images/bylines must not trigger reload-and-retry (only missing prices do). Ensure `mergeItems()` logic does not depend on price presence when filling image and byline fields. The fixtures contain real image markup for all items, so live Amazon scraping should not be needed to verify the scraping logic during testing.
