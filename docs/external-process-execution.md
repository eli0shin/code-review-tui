# External process execution contract

## Decision

`review` runs inside a Horde tab, on this computer or another machine. herdr-core runs the terminals; Horde windows show them. Each Lumen, Diff Command, or Review Command action starts a terminal with `hc run` and labels that tell Horde to place it in a new Herdr tab of the Review Queue's space, what to name that tab, and when to focus it. herdr-core owns that terminal, its input, and its process; Horde draws it.

`review` never talks to a Horde window: it does not call the `horde` CLI or edit herdr-core's layout document. `horde ls` and `horde do` reach only the window on `review`'s own machine, while labels reach every window. Everything goes through the `hc` CLI.

## Required context

Require a nonblank `HC_TERMINAL_ID`, which herdr-core sets for its own terminals. It is the Review Queue's terminal. Without it, TUI startup stops with an instruction to run `review` inside a Horde tab. There is no long-lived connection to monitor, reconnect, or shut down.

`review` runs inside the workspace manager only when that terminal also has a `herdr.space` label, which Horde gives the terminals it places. Each action checks this first.

## Action sequence

For each action, execute these installed CLI commands directly from `PATH` without a shell around the CLI process:

1. `hc get --json HC_TERMINAL_ID` reads the Review Queue's terminal. Its `labels["herdr.space"]` is the Review Queue space. If it has none, report that the terminal is not in a Horde space.
2. `hc run --bg --keep --no-parent --json --cwd … --label herdr.space=SPACE --label herdr.tab=TAB --label herdr.tab_name=NAME --label herdr.focus_from=HC_TERMINAL_ID -- ARGV` has herdr-core start the tab's terminal in the startup working directory. `TAB` is a fresh `tb` ID followed by 32 hexadecimal digits. `NAME` is the Herdr tab label. `ARGV` is `/usr/bin/env`, the child environment as `KEY=VALUE` arguments without `HC_*` variables (herdr-core gives each terminal its own), then `/bin/sh -c SCRIPT`. The reply is not parsed. `--no-parent` keeps herdr-core from typing notes about the terminal into the Review Queue or ending it when `review` exits.

Return the first startup, exit, or JSON compatibility failure to the Review Queue page. Never retry an action automatically. A failed call does not disable a later user call. Each action creates a new Herdr tab; do not reuse tabs or infer Review Queue state from launched commands.

### What Horde does with the labels

A Horde window places the terminal in a new tab `TAB` of the space and names it `NAME`, once; a later rename by a person wins. Only a window whose focused tab holds the `herdr.focus_from` terminal when the terminal lands focuses the new tab. Any other window, including one on another machine or one showing something else, places the tab and leaves focus alone. With no window open, the terminal keeps running, and a window places it when it opens.

`review` does not wait for, check, or report placement or focus.

## Lumen

`openDiff` opens Lumen only when the configuration has no `diffCommand`. Before starting anything, walk the directory from which `review` started and its ancestors for a `.git` or `.jj` marker. If none exists, report that `lumen diff` requires `review` to start inside a Git or Jujutsu repository.

`SCRIPT` creates a file with the system `mktemp`, then runs the fixed command below with stdout redirected to that file:

```text
lumen diff PULL_REQUEST_URL
```

Lumen continues to draw in the visible terminal through `/dev/tty`. If Lumen exits successfully and its stdout file is nonempty, create `/tmp/review/lumen/<org>/<repo>` and move the temporary file over `/tmp/review/lumen/<org>/<repo>/<number>.txt`. The move replaces the complete prior file with the exact stdout bytes. If Lumen exits unsuccessfully or writes no stdout, remove the temporary file and keep any prior destination unchanged.

Use the complete canonical pull request URL under the Cursor. Quote it as one shell argument. Quote the deterministic destination directory and destination file inside the script. Use the startup working directory and inherited environment. Do not add Review Command variables. Do not parse, normalize, append, or pass the comments to the separate Review Command interaction.

## Diff Command

When the configuration has a `diffCommand`, `openDiff` runs it instead of Lumen. `SCRIPT` is the exact configured Diff Command.

Apply every Review Command rule below to the Diff Command: the exact configured string is the one `-c` operand, the tab uses the startup working directory, and it receives the same `REVIEW_PR_*` values. Do not check for a repository, capture stdout, or save comments. The Herdr tab label is `Diff #<number>@<repository name>`, without the repository owner.

## Review Command

`SCRIPT` is the exact configured Review Command, so the configured string is the one `-c` operand. Do not tokenize, rewrite, concatenate pull request values into, or separately evaluate it.

Use the startup working directory. Inherit the parent environment and replace the `REVIEW_PR_*` values defined by the [configuration contract](configuration-contract.md#opaque-review-command) for this Herdr tab only. Do not change the parent environment. The Herdr tab label is `Review #<number>@<repository name>`, without the repository owner.

## Terminal ownership and return focus

Once Horde focuses the tab, herdr-core and Horde own all terminal input and rendering for the launched command. OpenTUI continues to render only the Review Queue. Switching tabs uses Horde's controls.

The terminal `hc run` started ends with `SCRIPT`, even after a nonzero exit, and Horde then removes its pane and tab, so nothing kills it. Closing the new tab while it is shown, whether its program quit or it was closed from the window, goes back to the tab that opened it: the Review Queue Tab. `SCRIPT` runs no focus cleanup.

Opening or leaving a command does not refresh or change the Review Queue or Cursor.

## Exit

Quit, end-of-input, or a termination signal exits `review` immediately after normal presentation cleanup. There is no shutdown operation. Active Herdr tabs and their commands continue under herdr-core. A created tab closes when its launched command returns.
