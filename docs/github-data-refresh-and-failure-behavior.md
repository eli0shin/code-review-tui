# GitHub data refresh and failure behavior

## Decision

The Review Queue is the last complete, successful result from the configured GitHub search. My PRs is a separate result from `is:pr author:@me state:open`. Only the active list is visible, but both lists are kept loaded and refreshed: the hidden list's first page loads and refreshes in the background, so switching lists shows current rows without waiting for a load. The application does not combine either result with local review status, hidden-item lists, or optimistic changes.

The Cursor is temporary interface state. It is a numeric position that highlights one visible Review Queue row and has no pull request identity.

## Review Queue loading

Load the Review Queue in these cases only:

1. when the Review Queue page mounts, the user switches lists with `m`, or changes PR pages with `p` / `n`;
2. when the user requests a refresh with `r` (starting again at page 1);
3. at the configured `github.refreshIntervalMinutes` (default: 5 minutes) while the page is mounted; and
4. immediately after a successful Review Submission.

The hidden list's first page loads when the page mounts, when its query or repository scope changes, at the configured interval, and on `r`. It is the page that switching lists shows. A hidden-list failure appears only after switching to that list, like any other failed load.

The [Repository Filter](configuration-contract.md#repository-filter)'s repository list loads separately: when the list, its query, or repository scope changes, and once a minute while the list is shown. Its failures appear only in the panel and do not affect the list.

Returning from Lumen, a Diff Command, or the Review Command does not imply that GitHub changed, so it does not cause an additional refresh.

Use the paged `ghp search` invocation and JSON shape in the [GitHub CLI integration contract](research/github-cli-integration-contract.md). An explicit refresh (`r`) and the refresh after a Review Submission read fresh data; the page mount, page changes, and automatic refresh accept ghp's shared data up to 60 seconds old. Preserve the order from GitHub CLI, with one exception: list each Stack's layers together where the Stack first appears, highest layer first. Do not otherwise sort or filter results in the application.

When a page contains a Stack layer, also load that Stack's other layers that match the same search. GitHub search has no Stack qualifier, so intersect the search with the missing layers' head branches and keep only results whose URLs are those layers. Never show a layer that does not match the search. Do not page further to find layers.

TanStack React Query owns request deduplication, polling, status, caching, and cancellation. Do not add an application refresh queue, pending-load state, or request coordination.

A load is atomic:

- Keep the current Review Queue visible while a refresh is active.
- Replace it only after every search for the page succeeds and all JSON passes validation. Each row includes its review decision, submitted reviews, and check rollup in both lists. The row's review status summarizes only each reviewer's latest submitted review: current change requests take precedence, otherwise current approvals are shown. Superseded reviews do not contribute. This is a reviewer-feedback summary, not branch-protection eligibility.
- Treat malformed JSON, a non-array result, or any item without a required field as a failed load. Do not display a partial result.
- An empty valid array is a successful load and an empty Review Queue.

Render pending, error, and success from query status. During a refetch, keep the current successful Review Queue usable.

## Cursor after a successful load

Render exactly the latest successful Review Queue result. Keep one numeric Cursor and clamp its rendered position to the current rows.

- The Cursor starts at row `0`.
- Arrow keys move it only within the currently rendered rows.
- A successful queue load replaces the rows without preserving a pull request URL.
- When the Review Queue is empty, no row is highlighted and the details query is disabled.

A failed load does not change the last successful Review Queue. The Cursor is not written to disk and resets when the page mounts.

## Pull request details

Details load only after `openDetails` captures the URL under the Cursor. Keep one React Query details query keyed by that captured URL while the full-screen modal is open. Refetch all independent detail sources on every opening and on the modal refresh action. Cached successful content can remain visible during the refetch. Closing the modal disables the query and returns to the unchanged Review Queue and Cursor.

The adapter returns independent metadata, reviews, checks, issue-comment, and review-thread results. Publish each success or failure without making one failed source hide another. Show only each reviewer's latest submitted review in the Reviewers summary, but retain older reviews in conversation history. Merge every successful conversation source by timestamp. The modal shows concise unavailable markers. Its `showErrors` action opens the existing bounded error surface with complete unchanged diagnostics for all failed sources and returns to the same modal scroll position when closed.

A Review Queue refresh does not invalidate details. Queue and detail loading remain independent. Never remove a pull request because one of its detail sources cannot load.

## Successful Review Submissions

GitHub CLI exit status 0 is the source of truth for submission success. Close the modal without a success notice and start a Review Queue refresh. Do not optimistically remove, mark, or reorder the submitted pull request.

The refreshed GitHub search decides whether the pull request remains in the Review Queue. It can remain because the configured search does not depend on review requests or because GitHub search has not indexed the Review Submission yet. If the refresh fails, keep the prior Review Queue, even though it can still contain the successfully reviewed pull request, and show the same refresh failure as any other Review Queue refresh.

A submission failure does not refresh or change the Review Queue.

## Pagination and result limits

Fetch only the current page, bounded by `github.pageSize` (default 25, integer 1–100), and the hidden list's first page. Do not prefetch any other page. GitHub returns an opaque end cursor and `hasNextPage`; the interface retains the start cursors of visited pages so `p` can go back without fetching every earlier page. Show the current page number, effective `p` / `n` bindings, and the last-page indicator.

Each visited page start also keeps the URLs shown on earlier pages. A later page omits those pull requests, so a Stack layer pulled onto an earlier page does not repeat. A page can therefore show more or fewer rows than the page size. When every row of a GitHub page was shown earlier, load the following GitHub page in its place, so an empty page still means there are no more results.

Page navigation resets the Cursor to the first row. Search, repository scope, Repository Filter, and list changes discard the visited-page cursors and reset to page 1. Manual refresh also starts at page 1. Automatic refresh and post-submission refresh reuse the current page's start cursor; page 1 has no start cursor. An empty successful later page returns to page 1. A failed refresh keeps the last complete successful page, with diagnostics. The query key includes the list, query, repository scope, Repository Filter, page size, and page's start cursor, keeping old-page responses separate and cancelling obsolete requests.

GitHub Search exposes at most 1,000 matches. Narrow the search when more results are needed. Cursor pagination does not bypass GitHub's search limit.

## Failure presentation

GitHub CLI remains responsible for host selection, authentication, authorization, API behavior, and repair instructions. The application reports failures but does not run authentication checks, switch accounts, retry with different arguments, or change GitHub CLI configuration.

Classify failures by operation so the user knows what did not complete:

- Review Queue load;
- pull request detail load; or
- Review Submission.

For each failure, show:

1. the failed operation and pull request identity when one applies;
2. whether the process could not start, exited unsuccessfully, or returned invalid data;
3. GitHub CLI stderr without rewriting it, when stderr is present; and
4. a direct retry action when the operation is retryable.

If the process cannot start, identify `gh` as the executable and include the operating-system error. If GitHub CLI exits unsuccessfully with empty stderr, include its exit status and a fallback message. A parse failure must say that GitHub CLI returned malformed JSON. A validation failure must say that GitHub CLI returned unexpected or incompatible data and identify the missing or invalid required field when possible. Do not display the full response because it can be large or contain unexpected data.

Keep queue and detail diagnostics inline when they fit in the available rendered rows at the current terminal width. Diagnostics that do not fit open a focused, bounded error surface. Arrow keys, Page Up, Page Down, Home, and End make the complete unchanged stderr reachable. Escape returns to the Review Queue. While this surface owns input, Review Queue actions do not run, except that the effective refresh binding retries the Review Queue load.

Keep each failure at its boundary:

- An initial Review Queue failure shows an unavailable state with refresh as retry.
- A refresh failure keeps the last successful Review Queue and marks it as not refreshed.
- A detail-source failure stays in the details modal as a concise marker; complete diagnostics stay in its error surface.
- A Review Submission failure stays in the submission interaction and preserves the user's message. The submission controls do not change, and the application does not start another submission automatically.

A successful retry clears the corresponding failure. Starting a retry can clear an old success notice, but it must not hide the last usable GitHub data.

## State boundary

TanStack React Query keeps temporary Review Queue and detail data, status, caching, cancellation, and operation failures. The page keeps visited-page start cursors, one local numeric Cursor, one temporary modal target, its scroll position, and other local interaction values that do not represent remote data. None of this records review progress.

Do not persist or derive application-owned states such as reviewed, ready, diff viewed, Review Command run, hidden, snoozed, or failed before. GitHub data and the configured search are the only source of Review Queue membership.
