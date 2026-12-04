# Use only herdr-core and Horde

`review` now runs only inside a Horde tab. Support for Herdr (the `herdr` CLI, `HERDR_ENV`, and its workspaces, tabs, and panes), the Herdr app (`herdr-app`), and the frontend selection file `${XDG_CONFIG_HOME:-$HOME/.config}/horde/frontend` is removed. Horde is the only window, so `review` never chooses between two.

Horde keeps spaces, tabs, and splits in herdr-core's `herdr-app` document and mirrors it live, so `review` edits the layout there rather than through the window. Each action starts its terminal with `hc run` and the `herdr.space` and `herdr.tab` labels, then places it as a new, named tab with a small `hc connect` client that speaks plain JSON-RPC: compare-and-set at the version read, retried on conflict, editing the raw JSON in place so unknown fields survive. The tab then exists even when no window is open, and Horde's `tab.rename` is no longer needed.

Which space or tab is showing lives only in the window, so focus stays on Horde's CLI: `horde ls` to wait until the window shows the new tab, then `horde do agent.focus`, and `agent.focus` back to the Review Queue when the tab's command returns. Focus fails softly. When Horde is not running or cannot focus the tab, the action still succeeds and the Review Queue shows a notice instead of a failure.

This supersedes [ADR 0001](./0001-use-herdr-tabs-for-tool-switching.md), [ADR 0002](./0002-support-the-herdr-app.md), [ADR 0003](./0003-select-the-herdr-app-before-herdr.md), and [ADR 0004](./0004-drive-horde-by-its-new-name.md).

Superseded in part by [ADR 0006](./0006-open-tabs-through-terminal-labels.md): `review` now opens, names, and focuses tabs through terminal labels, and no longer edits the layout document or calls `horde`.
