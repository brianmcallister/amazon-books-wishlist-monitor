# Changelog

Notable changes to the wishlist monitor, its email and its agent pipeline, newest first. Routine dependency updates, internal refactors and docs are left out.

## 2027-01-01

- The digest email shows each book's cover and author, and the cover links to the book. Books without a cover get a gray box instead. (#37, PR #59)
- Pipeline pull requests get a "Run telemetry" section with tokens, cache use, tool calls and time per stage, covering every run for the issue. The Run Cost table stays until the two totals have been compared on a real run. (PR #57)

## 2026-11-29

- Moved to Nodemailer 10 and Puppeteer 25, the libraries that send the email and drive Chrome. (PR #34)

## 2026-09-04

- A pipeline run now fails if a stage leaves out a required section of its notes or pull request description. Before this, a missing section went unnoticed. (#31, PR #33)

## 2026-08-07

- Each pipeline stage runs as its own GitHub Actions job, so every pull request shows the real cost of each stage. This replaced the original single-session pipeline. (PR #30)

## 2026-07-19

- Set `DRY_RUN=true` to run the full check without sending email or updating `notified.json`. (#14, PR #15)

## 2026-07-18

- First release: a daily check of a public Amazon wish list that emails the books under `PRICE_THRESHOLD`.
- A book that has been emailed is not emailed again for 14 days, even if it stays under the threshold. (#1, PR #9)
- The daily run needs a `STATE_COMMIT_TOKEN` secret to save which books it has emailed. Without it, branch protection rejects the save and books are emailed again. (PR #11)
- Added the agent pipeline, which takes a GitHub issue through to a pull request for a person to merge. (PR #5)
