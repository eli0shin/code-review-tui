# Open tabs through terminal labels

`review` no longer edits herdr-core's layout document or calls the `horde` CLI. `horde ls` and `horde do` reach only the Horde window on `review`'s own machine, so a review running on another machine, or shown in a window on another machine, could not focus its tabs. Eli wants review to work from any machine, whichever Horde window shows it.

Each action now reads the Review Queue's space from its own terminal's `herdr.space` label with `hc get`, then starts the tab's terminal with `hc run` and four labels: `herdr.space`, a fresh `herdr.tab`, `herdr.tab_name` (the tab's name), and `herdr.focus_from` (the Review Queue's terminal). A Horde window places the terminal in a new tab of that space and names it from `herdr.tab_name`. Only a window whose focused tab holds the `herdr.focus_from` terminal focuses the new tab, so a window on another machine, or one showing something else, keeps its focus. When the tab's program ends, Horde removes the tab and goes back to the tab that opened it, so the tab's script no longer ends with `horde do agent.focus`.

`review` no longer places the tab in herdr-core's layout document itself: Horde adopts any live terminal labeled `herdr.space` once a window reads that machine's layout, and names its tab from `herdr.tab_name`, so the edit is no longer needed. With no window open, the labeled terminal keeps running, and a window adopts it when it opens. With nothing to focus from `review`, there is no focus failure and no notice.

This needs a Horde release that reads `herdr.tab_name` and `herdr.focus_from`. It supersedes the layout-document and focus parts of [ADR 0005](./0005-use-only-herdr-core-and-horde.md).
