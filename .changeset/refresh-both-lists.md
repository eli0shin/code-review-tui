---
'code-review-tui': patch
---

Refresh both lists, not only the one shown. My PRs and the Review Queue each load their first page on launch and refresh on the configured interval and on `r`, so `m` switches to an up-to-date list without waiting for it to load.
