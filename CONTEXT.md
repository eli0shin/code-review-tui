# Code Review

## Language

**Review Queue**:
The current GitHub search result containing pull requests that need the user's review.
_Avoid_: Workflow queue, task list

**Repository Search**:
The optional Review Queue search used while repository scope restricts the lists to the launch repository. Without it, repository scope uses the all-repositories search.
_Avoid_: Local filter, repo filter

**Repository Filter**:
The session-only set of repositories that the active list shows. Each list keeps its own. It is chosen in a panel that lists every repository in the list's search, and an empty set shows every repository.
_Avoid_: Repo picker, repository scope

**Cursor**:
The position in the Review Queue that highlights one visible pull request row. The cursor has no pull request identity.
_Avoid_: Selection, selected pull request

**Stack**:
A GitHub native stack of pull requests in one repository, where each layer targets the branch of the layer below it. Layer 1 is the bottom layer. A Review Queue row labels its layer as `stack 3/4`, and the layers that match the search are listed together, highest layer first.
_Avoid_: Stacked PR chain, dependency chain

**Review Command**:
The user-configured shell command that starts an interactive agent review for the pull request under the cursor. The command includes the program, flags, and initial input.
_Avoid_: Review Prompt, Pi command

**Diff Command**:
The optional user-configured shell command that opens the diff for the pull request under the cursor. It replaces the default Lumen diff.
_Avoid_: Diff viewer, Lumen command

**Review Submission**:
A GitHub pull request review with a message and one decision: comment, approve, or request changes.
_Avoid_: Inline comment

**GitHub-authored body**:
A pull request description, issue comment body, submitted review body, or inline review comment body. The Pull Request Details modal renders it as Markdown, and shows each image on a line of its own as a picture. Metadata and inline code context are not GitHub-authored bodies.
_Avoid_: Plain-text body

**Review thread**:
The inline review comments on one location in the diff: the comment that starts it and its replies. The Pull Request Details conversation shows each review thread as one entry at the time of its first comment, with its location, resolved state, and source context shown once. Resolved review threads are dimmed. A comment-only submitted review with no body is not shown, because its review threads already show its comments.
_Avoid_: Inline comment chain, reply chain

**Review Queue Tab**:
The Horde tab showing the Review Queue's terminal (`HC_TERMINAL_ID`), whose `herdr.space` label names its space. Horde goes back to it when a Herdr tab it opened closes.
_Avoid_: Parent tab, caller tab

**Herdr tab**:
A tab Horde adds to the Review Queue Tab's space for a terminal `review` started with `hc run`, to run Lumen, a Diff Command, or a Review Command for the pull request under the Cursor. The terminal's labels name the tab and ask Horde to focus it in a window showing the Review Queue Tab.
_Avoid_: Tool Tab, Cab, embedded terminal

**Check**:
A CI check on a pull request, identified by its workflow and name. GitHub reports every run of a check, including reruns and repeated workflow triggers; the Pull Request Details modal and the Review Queue show only the latest run of each check.
_Avoid_: Status, job
