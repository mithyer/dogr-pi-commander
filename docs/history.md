# History: the first milestones and their checks

What was built first and what was tried then, in the words of that time. It was a part of `docs/design.md` until 2027-01-01. Nothing here is
kept up to date: `docs/design.md` says how the program works now, and the sections named below are sections of that document.

## The milestones

| Step | Result | Ready when |
|---|---|---|
| M1 observer | The start command and the commander extension: it claims the space and says what runs there. It changes nothing but the claim. | A second commander is refused; a pane of another space is never shown |
| M2 command | The worker extension, and one coder that is started, instructed and followed to its report | A real pi is driven to a report on a scratch backend; a write outside its folder is refused |
| M3 roles | Role settings with several models, the worktree decision, the whole loop with its limits | A small real change goes through all three roles without a worktree; of two tasks at the same time the second gets one; a failing first model is replaced by the second |
| M4 desktop | Start it from the space card, see that a space has one, edit the roles on the settings page (moved into the commander's window later) | Checked in the window |

## State of M1 (2026-12-23)

Built. **Checked** on a scratch herdr-core 0.1.23 with dgrs 0.2.5, pi 1.11.0 and a real model: the commander claimed its space and
listed its two panes, a terminal of another space was not shown, a second commander was refused, and leaving pi freed the space.
Asked to write a file, it said that it cannot, and no file appeared. The tests use stand-ins and call no model.

## State of M2 (2026-12-23)

Built: one coder at a time, in the folder of the commander. **Checked** on a scratch herdr-core 0.1.23 with dgrs 0.2.5, pi 1.11.0 and a
real model:

| Case | Result |
|---|---|
| A small change with a test | The coder wrote it, ran the test, committed and reported; the commander woke up, read the report and said what it had not verified |
| `write` outside the work folder | Refused, noted, no file appeared |
| A correction to the same coder | Done in the same session, with a second commit |
| The user typed into the coder's pane | The next instruction waited for the user's yes |
| The user asks the coder something directly | Answered in its pane; the commander is not woken |
| The commander is closed and started again | It finds the coder and its state |
| Uncommitted changes in the folder | Asked first; after a no nothing started, after a yes the coder left the other file alone |
| A coder that does not react to `end` | Its program is ended after 6 seconds |

## State of M3 (2026-12-23)

Built: the three roles, several models per role with `/roles` (removed later, see section 3), the limits, worktrees and new branches.
**Checked** on a scratch herdr-core 0.1.23 with dgrs 0.2.5, pi 1.11.0 and real models. First one small goal from the wish to the result, in
the home folder:

| Case | Result |
|---|---|
| A goal with open questions | The planner wrote the plan outside of the project and changed nothing in it; the commander named the choices and waited for the user |
| The first model of the coder cannot be reached | The second one went on in the same session, wrote the change and committed it |
| The debugger has the author's model first in its list | It got the other one |
| The debugger finds a mistake | It reported `failed`; the commander sent the points to the same coder, which made a second commit; the same debugger looked again and passed it |
| The end | The commander closed its agents and named what nobody had checked |
| `/roles` in the real interface | Saved for that role; the other roles and the limits stayed |

The limits were checked with stand-ins only, not with real models.

Then two small tools that have nothing to do with each other, wanted at the same time and on a new branch:

| Case | Result |
|---|---|
| Where the work goes | The commander made the new branch in the home folder and one worktree, and started a coder in each at once |
| Both are done | It named both commits and asked before the merge |
| "Check one first, then merge" | The debugger worked in the worktree of that coder and began with another model than the author |
| Both models of the debugger failed, because the network was away | The commander sent it on later, said that it now had the author's model, and held the merge back until the check passed |
| Merge | The coder in the home folder merged and ran both tests again |
| The end | The commander closed the agents, removed the worktree and kept the branch |

## State of M4 (2026-12-23)

Built in Dogr Desktop, not in a released version at that time. **Checked** in its window on macOS with a scratch herdr-core: the commander
starts from the card of a space, is marked there, and is offered again after it was killed. A settings page of the desktop was checked too
and removed on 2026-12-24 (section 3, "The window"). The models were made up and none answered, so this says nothing about directing agents.
