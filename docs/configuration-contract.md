# Configuration, Review Command, and Diff Command contract

## Decision

`review` reads one user configuration file at `$XDG_CONFIG_HOME/review/config.json`. If `XDG_CONFIG_HOME` is unset, empty, or not an absolute path, it uses `$HOME/.config/review/config.json`. It does not merge files from `XDG_CONFIG_DIRS`.

The TUI requires a readable, valid file with `github.search` and `reviewCommand`. When the file does not exist, TUI startup silently creates the parent directories and the complete example below, then continues with that configuration. File creation uses exclusive create semantics so that it cannot overwrite a file created concurrently. Commands that do not start the TUI, such as `review update`, do not create the file and can use their updater defaults without it. An existing empty, malformed, unreadable, or invalid file must stop TUI startup and identify the file, field, and problem. The application does not replace or repair an existing file.

This path follows the XDG rule that `XDG_CONFIG_HOME` is the user-specific configuration base, defaults to `$HOME/.config`, and must be absolute.[^xdg]

## File schema

The normative machine-readable schema is [`config.schema.json`](./config.schema.json). JSON comments and trailing commas are not valid. Unknown fields are errors so that misspelled settings do not appear to work.

A complete example is:

```json
{
  "github": {
    "search": "is:pr review-requested:@me state:open",
    "repositorySearch": "is:pr state:open (review-requested:@me OR reviewed-by:@me)",
    "refreshIntervalMinutes": 5,
    "pageSize": 25
  },
  "reviewCommand": "pi \"review the changes in this pr and report your findings to me: $REVIEW_PR_URL\"",
  "keyBindings": {
    "selectPrevious": ["k", "up"],
    "selectNext": ["j", "down"],
    "openDetails": ["enter"],
    "openInBrowser": ["b"],
    "openDiff": ["d"],
    "runReviewCommand": ["c"],
    "composeReviewSubmission": ["s"],
    "togglePullRequestList": ["m"],
    "toggleRepositoryScope": ["l"],
    "editReviewQueueSearch": ["/"],
    "filterRepositories": ["f"],
    "refresh": ["r"],
    "previousPullRequestPage": ["p"],
    "nextPullRequestPage": ["n"],
    "pagePrevious": ["ctrl+u"],
    "pageNext": ["ctrl+d"],
    "scrollStart": ["g", "home"],
    "scrollEnd": ["shift+g", "end"],
    "showErrors": ["e"],
    "showHelp": ["?"],
    "quit": ["q", "escape"]
  },
  "config": {
    "updateBehavior": "auto",
    "updateCheckIntervalHours": 24
  }
}
```

`github.pageSize` is optional, defaults to 25, and must be an integer from 1 to 100. It bounds the search for one page in either list. `github.search` and `reviewCommand` are required nonblank strings. `github.repositorySearch` is optional; when present, it must be a nonblank string with the same tokenization rules as `github.search`. It replaces `github.search` for the Review Queue while repository scope is on. When omitted, repository scope uses `github.search`. `github.refreshIntervalMinutes` is optional and defaults to 5. It must be an integer from 1 to 35791 minutes (the timer limit). It controls automatic polling of both lists, not details or update checks. The shown list polls its current page; the hidden list polls its first page, which switching lists shows. My PRs uses the fixed search `is:pr author:@me state:open` for the active GitHub account; it does not add or replace configuration. `diffCommand`, `keyBindings`, and `config` are optional. When `diffCommand` is present, it must be a nonblank string. The created example omits `diffCommand`, so `openDiff` uses Lumen. The `config` object retains the updater settings supplied by the application shell.

Each omitted key-binding action gets the value shown in the example. A present action replaces its complete default list; lists do not merge. Each list must contain at least one binding.

## GitHub search tokenization

`github.search` and `github.repositorySearch` are query data, not shell commands and not a place for additional `gh` options. Tokenize it and serialize each term using GitHub CLI's search keyword quoting (quote values containing whitespace or double quotes). Pass the resulting search string as the query argument to `ghp search` as defined by the [GitHub CLI integration contract](./research/github-cli-integration-contract.md).

The tokenizer has three states: unquoted, single-quoted, and double-quoted.

1. Outside quotes, space, tab, carriage return, and line feed end the current argument. Repeated separators do not create empty arguments.
2. A single quote starts or ends single-quoted text. Every character inside it is literal except the closing single quote.
3. A double quote starts or ends double-quoted text. Every character inside it is literal except the closing double quote and backslash.
4. Outside single quotes, backslash removes the special meaning of the next character and adds that character literally.
5. Quoted and unquoted segments with no separator between them form one argument. An empty quoted segment creates an empty argument.
6. An unclosed quote or final backslash is an error. A query that produces no arguments or no nonempty argument is an error. Thus, `""`, `''`, and combinations of only empty quoted arguments are invalid.
7. The tokenizer does not expand environment variables, commands, tildes, globs, redirections, or operators. Characters such as `$`, `*`, `>`, `|`, `(`, and `)` are ordinary query characters.

Examples:

| Configured value                  | Resulting arguments                  |
| --------------------------------- | ------------------------------------ |
| `review-requested:@me state:open` | `review-requested:@me`, `state:open` |
| `label:"needs review" -label:wip` | `label:needs review`, `-label:wip`   |
| `'fix login' in:title`            | `fix login`, `in:title`              |
| `author:octo\ cat`                | `author:octo cat`                    |

These rules preserve intentionally grouped GitHub search terms without evaluating the query as shell text.

The Review Queue query editor uses the same tokenization rules. It opens with the current active query for the current repository scope; `Enter` validates and applies it, then immediately refetches. Invalid input remains in the editor with a diagnostic; `Escape` discards it. The override exists only in memory for the TUI session and is used by every subsequent Review Queue fetch, including manual and automatic refreshes and refresh after a Review Submission. Switching to My PRs and back preserves the override, but My PRs keeps its fixed query and cannot open the editor. When `github.repositorySearch` is configured, the all-repositories query and the repository query are separate: the editor, titled `Repository Review Queue query` while scoped, edits only the query for the current scope, and each scope keeps its own override. Without `github.repositorySearch`, both scopes share one query and one override. The editor does not open while the launch repository is still resolving, because resolution can change the current scope. No configuration file is written; the next startup uses the configured queries again.

Repository scope is a separate session-only toggle, initially off. When enabled, both lists and their manual, automatic, and post-submission refreshes are restricted to the GitHub repository resolved from the launch directory, and the Review Queue uses the repository query described above. Scope does not add a `repo:` term to the saved query or the query editor's text. The raw query, including `repo:` terms and nested Boolean expressions, stays intact. The serialized query is grouped before intersecting `type:pr` and a separate `repo:` qualifier in advanced GraphQL search, preserving the query's Boolean meaning. Resolution requires a Git repository and uses `gh repo view` from the launch directory (ignoring `GH_REPO`); failures leave the list unscoped and show a diagnostic. The canonical repository URL determines the GitHub host for scoped searches, including Enterprise hosts. Turning scope off restores the normal search host. For GitHub Enterprise Server, resolution checks `/meta` and requires version 3.18 or newer: older servers use legacy search that ORs repository qualifiers and cannot safely intersect the intact query, so the toggle remains off with a diagnostic. Restarting restores unscoped queries.

## Repository Filter

`filterRepositories` opens a panel listing every repository in the active list's search, with its matching pull request count, sorted by count and then name. The list covers every page of the search, scope included, and ignores the current Repository Filter. While the list is shown, Review loads it in the background once a minute, so the panel usually opens with data; it shows a loading line otherwise, and an error line if the load failed.

In the panel, the `selectPrevious` and `selectNext` bindings move the panel's cursor. `space` checks or unchecks the repository under it and refetches the list immediately. `enter` shows only that repository and closes the panel. On the `All repositories` row, both clear the filter. `escape`, the `quit` bindings, and `filterRepositories` close the panel and keep the checked repositories. A checked repository that is no longer in the search stays in the panel, with a count of 0, so it can be unchecked.

Each list keeps its own Repository Filter for the session; nothing is saved to configuration. The header shows the filter in place of `All repositories`: one repository's name, or the first name and `+N` for more. The filter is intersected with the grouped query, after any repository scope, as `repo:OWNER/REPO` for one repository or `(repo:A OR repo:B)` for several. Changing the filter resets to page 1. Toggling repository scope clears both lists' filters. The panel does not open while the launch repository is still resolving.

## Key bindings

The configurable bindings apply to the Review Queue and its pull request details modal. The modal owns all input while it is open and uses the navigation actions listed below. A Review Command, a Diff Command, Lumen, the query editor, and the Review Submission editor own their input while active; Review Queue bindings must not intercept that input.

A descriptor is one of:

- one printable ASCII character from `!` through `~`, such as `j`, `?`, or `A`;
- one named key: `up`, `down`, `left`, `right`, `enter`, `escape`, `tab`, `backspace`, `delete`, `home`, `end`, `pageup`, `pagedown`, or `space`;
- a lowercase letter, digit, or named key prefixed by one or more modifiers in canonical `ctrl+alt+shift+` order, such as `ctrl+r`, `alt+enter`, or `ctrl+shift+p`.

Modifier names and named keys are lowercase. Aliases such as `esc`, `return`, `cmd`, and `option` are invalid. Bindings that represent the same terminal key event, including aliases such as `A` and `shift+a`, collide. A descriptor cannot occur twice in one action or resolve to the same event as a descriptor assigned to another queue action. Startup must report both conflicting action names.

The actions have these meanings:

| Action                    | Default          | Effect                                                                    |
| ------------------------- | ---------------- | ------------------------------------------------------------------------- |
| `selectPrevious`          | `k`, `up`        | Move the Cursor to the previous Review Queue row.                         |
| `selectNext`              | `j`, `down`      | Move the Cursor to the next Review Queue row.                             |
| `openDetails`             | `enter`          | Open full-screen details for the pull request under the Cursor.           |
| `openInBrowser`           | `b`              | Open the pull request under the Cursor in the user's default browser.     |
| `openDiff`                | `d`              | Open the Diff Command, or `lumen diff` when no Diff Command is set.       |
| `runReviewCommand`        | `c`              | Start the Review Command for the pull request under the Cursor.           |
| `composeReviewSubmission` | `s`              | Open Review Submission composition for the pull request under the Cursor. |
| `togglePullRequestList`   | `m`              | Switch between the Review Queue and My PRs when a list owns input.        |
| `toggleRepositoryScope`   | `l`              | Toggle launch-repository scope for both lists when a list owns input.     |
| `editReviewQueueSearch`   | `/`              | Edit the active Review Queue query for this session, not My PRs.          |
| `filterRepositories`      | `f`              | Open the Repository Filter for the active list.                           |
| `refresh`                 | `r`              | Refresh both lists, the active one from page 1, or refresh details.       |
| `previousPullRequestPage` | `p`              | Load the previous PR page and reset the Cursor to the first row.          |
| `nextPullRequestPage`     | `n`              | Load the next PR page, if available, and reset the Cursor.                |
| `pagePrevious`            | `ctrl+u`         | Scroll details up by half of the current visible viewport.                |
| `pageNext`                | `ctrl+d`         | Scroll details down by half of the current visible viewport.              |
| `scrollStart`             | `g`, `home`      | Scroll details to the start.                                              |
| `scrollEnd`               | `shift+g`, `end` | Scroll details to the end.                                                |
| `showErrors`              | `e`              | Show complete diagnostics for failed detail sources.                      |
| `showHelp`                | `?`              | Show the queue help, including effective bindings.                        |
| `quit`                    | `q`, `escape`    | Close details, or exit from the Review Queue.                             |

Details page movement uses half of the current visible scroll viewport, rounds odd viewport heights down, and moves at least one rendered line when scrolling is possible. Movement in both directions uses the same distance and clamps at the start and end.

## Opaque Review Command

`reviewCommand` is one POSIX shell command string. It includes the program, flags, pipelines or redirections, and initial input that the user wants. The application must not tokenize, rewrite, template-expand, concatenate selected values into, or evaluate part of this string separately.

The execution boundary passes the exact configured string as the single command operand to `/bin/sh -c`. It inherits the user's environment and adds the pull request under the Cursor as these environment variables:

| Variable               | Source Review Queue field  | Value                              |
| ---------------------- | -------------------------- | ---------------------------------- |
| `REVIEW_PR_URL`        | `url`                      | Canonical pull request URL.        |
| `REVIEW_PR_REPOSITORY` | `repository.nameWithOwner` | `OWNER/REPOSITORY`.                |
| `REVIEW_PR_NUMBER`     | `number`                   | Base-10 number.                    |
| `REVIEW_PR_TITLE`      | `title`                    | Title unchanged.                   |
| `REVIEW_PR_AUTHOR`     | `author.login`             | Login unchanged.                   |
| `REVIEW_PR_IS_DRAFT`   | `isDraft`                  | Lowercase `true` or `false`.       |
| `REVIEW_PR_STATE`      | `state`                    | GitHub CLI state string unchanged. |
| `REVIEW_PR_CREATED_AT` | `createdAt`                | GitHub CLI timestamp unchanged.    |
| `REVIEW_PR_UPDATED_AT` | `updatedAt`                | GitHub CLI timestamp unchanged.    |

The variables replace inherited variables with the same names for this child only. They are not set in the parent process.

The shell, rather than `review`, expands a reference such as `"$REVIEW_PR_URL"`. Thus existing quotes, substitutions, pipelines, redirects, and control operators keep their POSIX shell meaning. Pull request text stays data in the environment and cannot add shell syntax before parsing. Users must quote variable references when they want one argument; an unquoted reference intentionally gets the shell's normal field-splitting and pathname-expansion behavior.

For example:

```json
{
  "github": { "search": "review-requested:@me state:open" },
  "reviewCommand": "pi \"Review $REVIEW_PR_REPOSITORY#$REVIEW_PR_NUMBER ($REVIEW_PR_TITLE): $REVIEW_PR_URL\""
}
```

There is no `{{url}}` or similar template syntax. Text that looks like a template remains literal. This avoids the impossible task of inserting untrusted text safely into every shell quotation context while also preserving an opaque command's semantics.

## Opaque Diff Command

`diffCommand` is an optional POSIX shell command string that replaces Lumen for `openDiff`. It follows every rule of the [opaque Review Command](#opaque-review-command): the application passes the exact string as the single `/bin/sh -c` operand, inherits the user's environment, and adds the same `REVIEW_PR_*` variables for the pull request under the Cursor.

The Diff Command owns its diff source, repository requirements, and output. The application does not check for a Git or Jujutsu repository and does not capture Diff Command stdout. When `diffCommand` is absent, `openDiff` opens Lumen as defined by the [external process execution contract](external-process-execution.md#lumen).

Lumen compares the base branch tip with the head, not the merge base with the head. See [Lumen's base comparison](../research/lumen-diff-launch-contract.md#base-comparison). A Diff Command can show the pull request diff that GitHub shows. For example:

```json
{
  "diffCommand": "gh pr diff \"$REVIEW_PR_URL\" --color always | less -R"
}
```

[^xdg]: [XDG Base Directory Specification](https://specifications.freedesktop.org/basedir/latest/).
