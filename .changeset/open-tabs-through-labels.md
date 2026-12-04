---
'code-review-tui': minor
---

Open Diff and Review Command tabs through terminal labels instead of the `horde` CLI, so `review` works from any machine and in whichever Horde window shows it. `review` reads its space from its terminal's `herdr.space` label with `hc get`, and starts each tab with `hc run` labeled `herdr.tab_name` and `herdr.focus_from`: Horde names the tab, focuses it only in a window showing the Review Queue, and goes back to the Review Queue when it closes. `review` no longer edits herdr-core's layout document or calls `horde ls` and `horde do`, and needs a Horde release that reads these labels.
