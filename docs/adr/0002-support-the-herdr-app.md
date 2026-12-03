# Support the Herdr app alongside Herdr

The Herdr app is a separate product from Herdr: herdr-core runs its terminals, and the `herdr-app` CLI arranges them in spaces and tabs. Its terminals have no `HERDR_ENV`, so `review` refused to start in them. `review` now also opens its Herdr tabs through `herdr-app` when `HC_TERMINAL_ID` identifies its terminal, keeping Herdr's behavior: one new tab per action in the Review Queue's space, `review`'s environment plus the pull request values, and best-effort return focus followed by closing the tab.

`herdr-app do tab.new` takes a program rather than a shell command and has no environment option, so the tab runs `/usr/bin/env` with the child environment before `/bin/sh -c`. The app wraps that program in the login shell and leaves an interactive shell when it returns, so the cleanup ends the tab's own terminal instead of closing a tab by ID; the tab's ID is not known to the program it runs.

`HERDR_ENV=1` keeps precedence, so Herdr running inside an app terminal still uses Herdr. Superseded by [ADR 0003](./0003-select-the-herdr-app-before-herdr.md): `HC_TERMINAL_ID` now takes precedence.

A frontend selection file, `${XDG_CONFIG_HOME:-$HOME/.config}/herdr/frontend`, now chooses between the Herdr app and herdr-frontend, another window over herdr-core. A missing or unreadable file keeps the Herdr app. `review` reads the file itself for each action and calls the selected app; no shim sits between them. herdr-frontend serves `ls` and the commands other tools use, but not `tab.new`, `pane.focus`, or `terminal.kill`. So `review` starts the tab's terminal with `hc run`, using the `herdr.space` and `herdr.tab` labels that herdr-frontend places, names the tab and focuses the terminal once `ls` shows it, and returns focus with `agent.focus`. That terminal runs the program directly rather than a login shell, so it ends when the program returns and needs no kill.

The frontend selection file has since moved to `${XDG_CONFIG_HOME:-$HOME/.config}/herdr-frontend/frontend`, herdr-frontend's own configuration directory, because `~/.config/herdr/` belongs to Herdr and is not present on every computer. `review` reads only the new path.

Superseded in part by [ADR 0004](./0004-drive-horde-by-its-new-name.md): herdr-frontend is now Horde, `review` runs `horde`, and the selection file is `${XDG_CONFIG_HOME:-$HOME/.config}/horde/frontend`.

Superseded by [ADR 0005](./0005-use-only-herdr-core-and-horde.md): `review` now supports only herdr-core and Horde.
