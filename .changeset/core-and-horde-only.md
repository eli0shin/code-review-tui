---
'code-review-tui': minor
---

Support only herdr-core and Horde. `review` no longer runs in Herdr panes or Herdr app tabs, and no longer reads the `${XDG_CONFIG_HOME:-$HOME/.config}/horde/frontend` selection file. Run it in a Horde tab: each diff or Review Command tab now starts with `hc run` and is placed and named in herdr-core's layout, so it opens even when the Horde window is closed. Only focus goes through `horde`; when Horde cannot focus the new tab, `review` shows a notice instead of an error.
