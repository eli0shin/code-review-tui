# External process execution contract

## Decision

`review` runs inside a Horde tab. herdr-core runs the terminals and keeps the spaces, tabs, and splits in its layout document; Horde, the only window, mirrors that document live. Each Lumen, Diff Command, or Review Command action starts a terminal with `hc run`, places it in a new Herdr tab of the Review Queue's space by editing the layout document, and asks Horde to focus it. herdr-core owns that terminal, its input, and its process; Horde draws it.

Only focus goes through the `horde` CLI, because which space or tab is showing lives only in the window. Everything else goes through herdr-core: `hc run` and a short-lived `hc connect` session per action.

## Required context

Require a nonblank `HC_TERMINAL_ID`, which herdr-core sets for its own terminals. It is the Review Queue's terminal. Without it, TUI startup stops with an instruction to run `review` inside a Horde tab. There is no long-lived connection to monitor, reconnect, or shut down: each action opens one `hc connect` session and closes it.

`review` runs inside the workspace manager only when that terminal also appears in the layout document. Each action checks this first.

## herdr-core layout document

Horde keeps the layout in herdr-core's document named `herdr-app` (the name is historical). `review` reads and edits it over `hc connect` in plain JSON-RPC mode: one request per line on stdin, one reply or event per line on stdout, matched by `id`. It uses `doc.get`, `doc.set`, `terminal.get`, and `terminal.kill`. The document holds only this computer's spaces, so a terminal on another machine is never found.

Every edit reads the document, changes the raw JSON in place so fields `review` does not know survive, and writes it with `doc.set` at the version read. On a `conflict` it reads again and replays the edit, up to 8 times. An edit that changes nothing is not written. `review` never writes in reaction to a read.

## Action sequence

For each action, execute these installed CLI commands directly from `PATH` without a shell around the CLI process:

1. `doc.get` finds the Review Queue space: the space whose tabs show `HC_TERMINAL_ID` in a block. If none does, report that Horde does not show this terminal.
2. `hc run --bg --keep --no-parent --json --cwd … --label herdr.space=SPACE --label herdr.tab=TAB -- ARGV` has herdr-core start the tab's terminal in the startup working directory. `TAB` is a fresh `tb` ID followed by 32 hexadecimal digits. `ARGV` is `/usr/bin/env`, the child environment as `KEY=VALUE` arguments without `HC_*` variables (herdr-core gives each terminal its own), then `/bin/sh -c SCRIPT`. Only `.address` (or `.terminal.address`) is parsed from the reply. `--no-parent` keeps herdr-core from typing notes about the terminal into the Review Queue or ending it when `review` exits.
3. The terminal is placed in the document, as `hc-layout place` does: a new tab `TAB` in the Review Queue space, named like the Herdr tab label, whose root row holds one block for the terminal. When the window adopted the labeled terminal first, `review` only names its tab. If the space is gone, it is created again under its ID with the startup working directory as its folder. The terminal address goes into the document only after `hc run` returned it. If the edit fails, `terminal.kill` ends the terminal so that nothing runs out of sight, and the action fails.
4. Focus, which fails softly (see below).

Return the first startup, exit, JSON compatibility, or herdr-core failure before focus to the Review Queue page. Never retry an action automatically. A failed call does not disable a later user call. Each action creates a new Herdr tab; do not reuse tabs or infer Review Queue state from launched commands.

### Focus

`horde ls` repeats every 50 milliseconds until Horde shows the terminal in tab `TAB` of a space on this computer, so focus lands on the tab rather than a peek. After each listing that does not show it, `terminal.get` checks the terminal; when herdr-core reports it `finished` or no longer has it, the command already ran, and the action succeeds without focus. After 5 seconds, focus is tried anyway. `horde do agent.focus` then focuses the new terminal.

When `horde ls` or `horde do agent.focus` fails, as when Horde is not running, the action still succeeds: the tab is in the layout and shows when the window opens. The Review Queue shows a notice naming the tab and Horde's error (its stderr, or the `error` of the JSON `horde do` prints on stdout) instead of a failure.

## Lumen

`openDiff` opens Lumen only when the configuration has no `diffCommand`. Before starting anything, walk the directory from which `review` started and its ancestors for a `.git` or `.jj` marker. If none exists, report that `lumen diff` requires `review` to start inside a Git or Jujutsu repository.

`SCRIPT` creates a file with the system `mktemp`, then runs the fixed command below with stdout redirected to that file:

```text
lumen diff PULL_REQUEST_URL
```

Lumen continues to draw in the visible terminal through `/dev/tty`. If Lumen exits successfully and its stdout file is nonempty, create `/tmp/review/lumen/<org>/<repo>` and move the temporary file over `/tmp/review/lumen/<org>/<repo>/<number>.txt`. The move replaces the complete prior file with the exact stdout bytes. If Lumen exits unsuccessfully or writes no stdout, remove the temporary file and keep any prior destination unchanged. Then run the return-focus cleanup.

Use the complete canonical pull request URL under the Cursor. Quote it as one shell argument. Quote the deterministic destination directory and destination file inside the script. Use the startup working directory and inherited environment. Do not add Review Command variables. Do not parse, normalize, append, or pass the comments to the separate Review Command interaction.

## Diff Command

When the configuration has a `diffCommand`, `openDiff` runs it instead of Lumen. `SCRIPT` is:

```text
/bin/sh -c CONFIGURED_DIFF_COMMAND
```

Apply every Review Command rule below to the Diff Command: the exact configured string is the one `-c` operand, the tab uses the startup working directory, and it receives the same `REVIEW_PR_*` values. Do not check for a repository, capture stdout, or save comments. The Herdr tab label is `Diff #<number>@<repository name>`, without the repository owner.

## Review Command

`SCRIPT` runs the configured Review Command:

```text
/bin/sh -c CONFIGURED_REVIEW_COMMAND
```

The configured string is the one `-c` operand. Do not tokenize, rewrite, concatenate pull request values into, or separately evaluate it.

Use the startup working directory. Inherit the parent environment and replace the `REVIEW_PR_*` values defined by the [configuration contract](configuration-contract.md#opaque-review-command) for this Herdr tab only. Do not change the parent environment. The Herdr tab label is `Review #<number>@<repository name>`, without the repository owner.

## Terminal ownership and return focus

Once Horde focuses the tab, herdr-core and Horde own all terminal input and rendering for the launched command. OpenTUI continues to render only the Review Queue. Switching tabs uses Horde's controls.

`SCRIPT` ends with a best-effort `horde do agent.focus` for the Review Queue terminal, separated from the launched interaction by a semicolon, so it runs after the launched process and any Lumen capture handling return, even after a nonzero exit. The terminal `hc run` started ends with `SCRIPT`, and Horde then removes its pane and tab, so nothing kills it. `review` does not wait for or report the cleanup's result, and it does not retry it. Review Queue focus can race with a user focus choice.

Opening or leaving a command does not refresh or change the Review Queue or Cursor.

## Exit

Quit, end-of-input, or a termination signal exits `review` immediately after normal presentation cleanup. There is no shutdown operation. Active Herdr tabs and their commands continue under herdr-core. A created tab closes when its launched command and cleanup return.
