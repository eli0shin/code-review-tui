---
'code-review-tui': minor
---

Drive herdr-frontend by its new name, Horde. `review` now runs `horde` instead of `herdr-frontend` and reads the frontend selection from `${XDG_CONFIG_HOME:-$HOME/.config}/horde/frontend`. The old `${XDG_CONFIG_HOME:-$HOME/.config}/herdr-frontend/frontend` file is no longer read; run `horde migrate` or move the file to keep driving Horde. Its contents are unchanged: `herdr-frontend` still selects Horde.
