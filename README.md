# Code Review TUI

A personal terminal interface for reviewing GitHub pull requests.

Run `review` inside a Horde tab. The application loads the configured GitHub pull request search into the **Review Queue**. Press `m` to switch to **My PRs**, which shows open pull requests authored by your active GitHub account, and press it again to return. From either list, you can inspect pull request details, open the pull request diff, run a Review Command, and submit a review.

## Requirements

- x64 or arm64 macOS, or glibc Linux. musl Linux is not supported.
- [GitHub CLI](https://cli.github.com/) installed and authenticated with `gh auth login`.
- [ghp](https://github.com/eli0shin/gh-proxy) 0.2.0 or newer installed and available on `PATH`. Review reads GitHub through ghp's cache, which every process on the machine shares, so many Review instances and agent sessions don't exhaust the GitHub rate limit. Install it with `curl -fsSL https://raw.githubusercontent.com/eli0shin/gh-proxy/main/install.sh | bash`.
- herdr-core with `hc` on `PATH`, and a Horde release that reads the `herdr.tab_name` and `herdr.focus_from` terminal labels.
- [Lumen](https://github.com/jnsahaj/lumen) installed and available on `PATH` if you do not configure a Diff Command.

Run `review` in a Horde tab, on this computer or another machine. Diff and Review Command tabs open in its space, and a Horde window that is showing the Review Queue focuses them; when the tab closes, Horde goes back to the Review Queue. Start it in a Git or Jujutsu repository if you want to open Lumen.

## Install

```bash
curl -fsSL https://raw.githubusercontent.com/eli0shin/code-review-tui/main/install.sh | bash
```

The installer puts `review` in `~/.local/bin`. Add that directory to `PATH` when the installer asks you to do so.

Install the bundled user-invoked Agent Skill:

```bash
review skill install
```

This command creates or replaces `~/.agents/skills/review-comments/SKILL.md`. It does not need Review configuration or the external review tools.

## Configure

On the first `review` startup, Review creates `$XDG_CONFIG_HOME/review/config.json` with the editable defaults below. When `XDG_CONFIG_HOME` is not an absolute path, it creates `~/.config/review/config.json`. Existing files must pass strict validation and are never replaced or repaired automatically.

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

`github.pageSize` controls how many PRs are fetched per page in either list. It defaults to 25 when omitted and accepts integers from 1 to 100. `github.search` contains GitHub pull request search terms, not extra `gh` flags. `github.repositorySearch` is an optional second search that the Review Queue uses while repository scope is on; when omitted, scoped lists use `github.search`. Use it in repositories you own, where code owner review requests disappear after you review: `reviewed-by:@me` keeps showing pull requests you already reviewed, so you can see when the author addresses your comments. `github.refreshIntervalMinutes` controls automatic refresh of both lists; it defaults to 5 minutes when omitted. The hidden list's first page loads and refreshes in the background, so `m` shows it without waiting. My PRs always uses `is:pr author:@me state:open` and does not change the configured search. `diffCommand`, `keyBindings`, and `config` are optional. An action that is present in `keyBindings` replaces that action's complete default list.

See the [configuration contract](docs/configuration-contract.md) for all accepted key descriptors and validation rules.

## Use the Review Queue

| Default key  | Action                                            |
| ------------ | ------------------------------------------------- |
| `j`/`down`   | Move the Cursor to the next pull request.         |
| `k`/`up`     | Move the Cursor to the previous pull request.     |
| `enter`      | Open full-screen pull request details.            |
| `b`          | Open the pull request in the default browser.     |
| `d`          | Open the pull request diff in a Herdr tab.        |
| `c`          | Run the configured Review Command in a Herdr tab. |
| `s`          | Compose a Review Submission.                      |
| `m`          | Switch between the Review Queue and My PRs.       |
| `l`          | Toggle scope to the repo where Review launched.   |
| `/`          | Edit the Review Queue query for this session.     |
| `f`          | Filter the current list by repository.            |
| `p` / `n`    | Go to the previous / next PR page.                |
| `r`          | Refresh both lists, the current one from page 1.  |
| `?`          | Show the effective Review Queue keys.             |
| `q`/`escape` | Quit.                                             |

Both lists load one page at a time, with no prefetch of other pages; the hidden list keeps only its first page loaded. The page indicator shows the current page and whether a next page exists. `p` / `n` changes pages and resets the Cursor to the first row. Changing the search, repository scope, or list also resets to page 1. Manual refresh (`r`) starts again at page 1 and also refreshes the hidden list; automatic refresh and refresh after a Review Submission reuse the current page's starting cursor (page 1 has no starting cursor). If that page becomes empty, Review returns to page 1. A page can show more rows than `github.pageSize` when it pulls in Stack layers, and a layer shown on an earlier page is not repeated. GitHub search exposes at most 1,000 results; narrow searches that exceed this limit. GitHub Enterprise Server requires version 3.18 or newer for paged advanced search.

Press `/` in the Review Queue to edit its active GitHub search. `Enter` applies the query and immediately refetches; `Escape` cancels. Manual and automatic refreshes use the edited query, even after switching to My PRs and back. My PRs is unchanged and does not offer query editing. With `github.repositorySearch` configured, `/` edits the query for the current scope (titled `Repository Review Queue query` while scoped), and each scope keeps its own edit. Nothing is saved to configuration: restarting `review` restores the configured searches. Invalid quotes, incomplete escapes, and empty queries keep the editor open with a diagnostic.

Press `l` in either list to toggle between all repositories and the GitHub repository where you launched `review`. Review starts unscoped. The same scope applies to both lists and every refresh. While scoped, the Review Queue uses `github.repositorySearch` when it is configured. Scope never adds `repo:` to the saved or session-edited query and is never saved to configuration. Existing `repo:` restrictions and Boolean queries stay intact. Scoped searches use the launch repository's GitHub host; GitHub Enterprise Server requires version 3.18 or newer. Outside a Git repository, or if its GitHub repository cannot be resolved, the toggle shows a diagnostic and leaves the list unscoped.

Press `f` in either list to open the repository filter. It lists every repository in the list's search, across all pages, with how many pull requests each has. Move with `j`/`k`, press `space` to check or uncheck a repository (the list updates right away, and you can check several), press `enter` to show only the repository under the cursor, and press `q` or `Escape` to close the panel. `All repositories` clears the filter. Each list keeps its own filter for the session, and toggling scope with `l` clears it. The repository list refreshes in the background once a minute, so the panel usually opens immediately.

Each row shows the title, then repository and change details, then the review decision, check status, comment count, and labels. My PRs also marks drafts.

Rows for a layer of a GitHub native stack show `stack 3/4` after the pull request number, where 1 is the bottom layer. Rows stay in search order, except that a stack's layers are listed together where the stack first appears, highest layer first, so you can review from the bottom of the list upward. When a page has one layer of a stack, Review also loads that stack's other layers that match the same search, even if they would be on a later page. Layers that do not match the search, such as drafts excluded by the query or layers you have already reviewed, are not shown. GitHub Enterprise Server does not have native stacks, so its rows have no stack label. Pull request details include reviewers, checks, the rendered Markdown description, and the complete review conversation. Inline review comments are grouped into review threads: each thread shows its location, resolved state, and source context once, followed by its comments, and resolved threads are dimmed. Descriptions, issue comments, submitted review bodies, and inline review comment bodies use OpenTUI's Markdown renderer. Embedded HTML is stripped to its text: tags, link targets, and comments are removed, images in Markdown table rows keep their alt text, other images within text are removed, and fenced and inline code is left unchanged. An image on a line of its own, from Markdown or an HTML `img` tag, is shown inline at up to its natural size, shrunk to fit the width and the screen height. It is drawn with the Kitty graphics protocol in terminals that support it, such as Ghostty and Kitty, with Sixel where that is available instead, and with colored cells elsewhere. Each image is sent at the pixel size of the cells it covers, as a PNG of at most 512 KiB, rather than at its full resolution; herdr-core drops a viewer's backlog past 4 MiB and repaints it without images, so photographs that compress poorly get fewer pixels in the same cells. Images load through GitHub, the way GitHub shows them, so attachments to private repositories work and no other image host sees the request. An image that cannot be loaded shows its alt text. Drag across text to copy the selection to the clipboard. Use the configured previous/next keys to scroll by one line, `Ctrl+U`/`Ctrl+D` to move by half a page, `g`/`Home` and `Shift+G`/`End` to move to the start and end, `r` to refresh, `e` to show complete source diagnostics, and `q`/`Escape` to return to the unchanged list.

The browser (`b`), diff (`d`), Review Command (`c`), and Review Submission (`s`) shortcuts also work in pull request details, including configured replacements for those keys. They act on the pull request shown in details, even if the list refreshes underneath it. Closing or completing a Review Submission returns to details; a successful submission refreshes both details and the list. List-switching, search, scope, and repository filter shortcuts remain list-only.

The Review Command runs as the exact configured POSIX shell command. It receives `REVIEW_PR_URL`, `REVIEW_PR_REPOSITORY`, `REVIEW_PR_NUMBER`, `REVIEW_PR_TITLE`, `REVIEW_PR_AUTHOR`, `REVIEW_PR_IS_DRAFT`, `REVIEW_PR_STATE`, `REVIEW_PR_CREATED_AT`, and `REVIEW_PR_UPDATED_AT`. Quote variable references when one value must stay one shell argument.

A Review Submission can comment, approve, or request changes. Write the message directly in the submission modal, then press `Ctrl+C` to comment, `Ctrl+A` to approve, or `Ctrl+R` to request changes immediately. Press `Esc` to close and discard without confirmation. Comments and change requests need a nonblank message. Approvals can have an empty message. Review submits one top-level GitHub review; inline comments are not supported.

## Open the diff

Without a `diffCommand`, `d` opens the pull request in `lumen diff`. Lumen compares the current tip of the base branch with the head. When the base branch has advanced, Lumen can show base-branch changes as removed code that the GitHub pull request does not contain. See [Lumen's base comparison](research/lumen-diff-launch-contract.md#base-comparison).

Set `diffCommand` to open the diff with a different tool. For example, this command pages the diff that GitHub shows for the pull request:

```json
{
  "diffCommand": "gh pr diff \"$REVIEW_PR_URL\" --color always | less -R"
}
```

The Diff Command runs like the Review Command: as the exact configured POSIX shell command, in a Herdr tab, with the same `REVIEW_PR_*` variables. To call a shell function, start that shell explicitly, for example `fish -c 'pr "$REVIEW_PR_URL"'`. Review does not check for a repository and does not save comments from a Diff Command.

When you send comments from Lumen, Review saves Lumen's exact stdout at `/tmp/review/lumen/<org>/<repo>/<number>.txt`. A successful nonempty send replaces the prior file. Leaving Lumen without a send, or a failed Lumen run, keeps the prior file unchanged. The Review Command is a separate interaction and does not receive these comments.

## Read Lumen Review Comments with an Agent

After you run `review skill install`, use `/skill:review-comments` in agents that expose Agent Skills as commands. The skill tells the agent where Lumen saved the comments for the pull request under review.

Run `review skill install` again to replace the installed skill with the bundled version.

## Update

Run `review update` to install the latest stable native release. The configured update behavior is:

- `auto` (default): check in a detached worker and install a newer stable release.
- `notify`: check in a detached worker and print an available-version notice on a later command.
- `off`: do not check automatically. Manual `review update` still works.

`updateCheckIntervalHours` defaults to `24`. Update state uses `$XDG_STATE_HOME/review-update-state` when `XDG_STATE_HOME` is set, or `~/.review-update-state` otherwise.

## Development

```bash
bun install
bun run dev
bun run build
bun run format
bun run lint
bun run typecheck
bun run test
```
