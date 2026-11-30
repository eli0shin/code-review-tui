---
'code-review-tui': minor
---

Read the frontend selection from herdr-frontend's own configuration directory, `${XDG_CONFIG_HOME:-$HOME/.config}/herdr-frontend/frontend`. The old `${XDG_CONFIG_HOME:-$HOME/.config}/herdr/frontend` file is no longer read; move its contents to the new path to keep driving herdr-frontend.
