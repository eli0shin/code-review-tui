# Drive Horde by its new name

herdr-frontend is now Horde. Its command is `horde`, and its configuration directory is `${XDG_CONFIG_HOME:-$HOME/.config}/horde`. `herdr-frontend` remains a link to the same binary, but `review` now runs `horde ls` and `horde do`, and its messages name Horde.

The frontend selection file moves with the configuration directory to `${XDG_CONFIG_HOME:-$HOME/.config}/horde/frontend`. It is still a fixed path with no fallback: `review` reads only the new path, so a file left at `herdr-frontend/frontend` selects the Herdr app. Horde's `horde migrate` moves the old configuration directory, and the dotfiles that track it move it in the same change. The file's contents are unchanged: `herdr-frontend` selects Horde, because the word is the contract the selection file shares with other tools.

This supersedes the selection-file path and command name in [ADR 0002](./0002-support-the-herdr-app.md).

Superseded by [ADR 0005](./0005-use-only-herdr-core-and-horde.md): `review` now supports only herdr-core and Horde.
