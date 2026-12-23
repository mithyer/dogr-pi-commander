# Dogr Commander: design draft

Draft of 2026-12-23. **Asked** marks what the owner asked for, **Proposed** what this draft suggests and the owner has not
confirmed, **Checked** what was tried or read in the code.

## 1. Requirements (asked)

1. The name is `dogr-commander`. It is made for Dogr Desktop.
2. It is tied to dogr-shell and knows it well: panes, worktrees, starting agents.
3. A space has at most one commander, and the commander works in that space.
4. It can observe other agents and command them.
5. The agents it directs have three roles: planner, coder, debugger. The user assigns an agent and a model to each role.
6. It learns what is wanted by talking with the user, then gets it done through those agents. It produces nothing itself.

## 2. What dogr-shell gives today (checked, `dgrs` 0.2.5)

| Need | State | Consequence |
|---|---|---|
| Put a new pane into a space | Works on herdr-core: `dgrs shell run --label herdr.space=<space> --label herdr.tab=<tab>`. Tried on a scratch herdr-core 0.1.23. | No change to dogr-shell needed. |
| Start in another folder | Works: `--cwd`. Tried in the same run. | An agent can work in a worktree. |
| One commander per space | `dgrs shell doc set <name> --version 0` is an atomic claim: the second one gets `conflict`. Tried. | The claim is a document, not a convention. |
| Know what an agent is doing | The world has an activity per pane (`idle`, `working`, `blocked`, `done`, `unknown`); `watch` streams changes, `wait` holds for one. | Not yet tried with real agents. |
| Read an agent's output | `read` for the screen and some history; `history` and `history-search` on dogr-backend only. | dogr-backend is the better host. |
| Worktrees | **Not in dogr-shell.** They are in the desktop's `dogr-hc` crate. | The commander runs fixed `git worktree` commands through `dgrs shell exec`. |
| A list of agents, their models, how to start them | **Not in dogr-shell.** The desktop has a table of start commands, without models. | The commander needs its own adapters. |
| Limits to one space | **None.** `run`, `exec`, `file write` and `doc set` act on the whole backend. For terminals there is only the rule "made by this tool". | The commander must check the scope itself. |
| Rex | No labels, no programs on `run`, no `exec`, no documents. | Version 1 is for herdr-core and dogr-backend only. |

## 3. Base: a program on pi's SDK, not a fork (proposed)

| Option | For | Against |
|---|---|---|
| **A. Own program on pi's SDK** (recommended) | The SDK has what is needed: `noTools`, `customTools`, an own system prompt, an own `agentDir`, and the exported `InteractiveMode`. pi is a pinned dependency; an update is one version number. | The terminal interface can only be changed as far as pi allows. The name shown comes from pi's own `package.json`. |
| B. A pi extension package | Least code; runs in the pi that is installed. | The user's own extensions, tools and settings load too, so "it cannot write" is not guaranteed. |
| C. A fork of pi | Everything can be changed. | Every pi release has to be merged, for changes that option A does not need. |

Start with A. Move to C only when something needed is proven impossible in A, and write that here.

The commander is a terminal program and runs in a pane of its space, so the desktop shows it with what it has. No chat view is needed.

## 4. Scope (proposed)

In Dogr a worktree is a space of its own. "Only its space" and "works with worktrees" therefore need one definition:

- **Home space:** the space the commander was started in. It observes every pane there.
- **Child spaces:** the worktree spaces it made. They cannot have a commander of their own.
- Every terminal it starts has the label `dogr.commander=<home space>`, plus its role and task.
- It commands only terminals with its label. A pane the user opened is observed only, until the user hands it over.
- One module builds every `dgrs` call and refuses a target outside this scope.

## 5. No output of its own (proposed)

"Produces nothing" is a property of the tool set. The commander writes instructions to agents and its own task ledger, which is
kept outside the repository.

| Tool | Does | Through |
|---|---|---|
| `space_status` | Lists the panes, agents, roles, activity and tasks in scope | `shell world` |
| `agent_read` | Reads an agent's screen or history | `shell read`, `shell history` |
| `project_facts` | Fixed read-only git questions: status, diff, log, worktrees | `shell exec` |
| `file_read` | Reads a text file below a folder in scope (a plan, a report) | `shell file read` |
| `agent_start` | Starts the agent of a role with a task | `shell run` |
| `agent_send` | Sends an instruction to one of its agents | `shell send` |
| `agent_stop` | Interrupts or ends one of its agents | `shell interrupt`, `shell kill` |
| `worktree_add` | Makes a branch and its folder for a task | `shell exec` with a fixed command |
| `ask_user` | Asks the user to decide | its own pane |

Absent on purpose: a shell, editing or writing files, free `exec`, free `doc set`. Commits are made by the coder on its own branch.
A merge into the user's branch is done by an agent, and only after the user agreed.

## 6. Roles (proposed)

| Role | Gets | Gives back | Changes files |
|---|---|---|---|
| planner | The clarified goal and its limits | A plan file: steps, files touched, how to check each step | Only the plan |
| coder | One step and the path of the plan | Commits on its branch and a short report | Yes |
| debugger | The branch and the way to check it, or a failure | The result of the checks; the cause and a fix when they fail | Yes |

- The debugger also checks work that looks fine. Without that nobody but the author has checked a change.
- A role is configuration, not code: agent, model, thinking level, extra arguments, how many at once, extra instructions. A role holds
  an ordered list, so a second choice exists when the first has no quota left.
- A small job skips the planner. The commander decides and says so.
- Results are handed over as file paths, not retold by the commander, so nothing is lost or invented on the way.

An adapter per agent knows how to pass the model and the first instruction, and how a permission question looks. Version 1: Claude Code,
Codex and pi.

## 7. The loop (proposed)

```text
talk -> goal and acceptance -> user agrees -> plan -> code -> check -> report
                                                ^       |
                                                +-------+  failed: at most 3 rounds, then ask the user
```

- **Waiting costs no tokens.** Plain code follows `dgrs shell watch` and wakes the model only when an agent is blocked, done, gone,
  or silent for too long.
- **"Done" is a claim.** A task is finished when its acceptance check passed, not when the agent stopped.
- **Sending is followed by a check** that the agent started to work. An agent that is still idle would otherwise look finished at once.
- **One writer per folder.** Agents that write at the same time get a worktree each.
- **It survives a restart.** The ledger and the labels on the terminals are enough to find its agents again.

## 8. Safety (proposed)

| Risk | Rule |
|---|---|
| An agent asks for permission | Passed on to the user. The commander never answers it by itself. |
| Text on another agent's screen contains instructions | It is data. Only the user's own messages are orders. |
| Runaway cost | Limits on agents at once, rounds per task and time per task. Reaching one asks the user. |
| The user types into an agent's pane | The user wins: the commander stops sending there and asks. |
| Its claim is left behind after a crash | The claim names the commander's terminal; a claim whose terminal is gone may be taken over. |

## 9. Milestones (proposed)

| Step | Result | Ready when |
|---|---|---|
| M1 observer | Starts in a space, claims it, says what every agent there is doing. Changes nothing but the claim. | A second commander is refused; a pane of another space is never shown |
| M2 command | Starts one coder, instructs it, notices blocked and done | A scripted stand-in agent is driven to the end on a scratch backend |
| M3 roles | Role settings, worktrees, the whole loop with its limits | A small real change goes through all three roles |
| M4 desktop | Start it from the space card, see that a space has one, edit the roles on the settings page | Checked in the window |

## 10. Open decisions

1. Base: A, B or C of section 3.
2. Scope: with child worktree spaces (section 4), or strictly one space, with agents in worktrees shown as panes of it.
3. Permission questions: always to the user (section 8), or allowed per role.
4. Checking: by the debugger (section 6), or by a fourth role, `reviewer`.

## 11. Not checked yet

- How reliable the activity is for each agent, above all `blocked` and `done`.
- Whether pi's `InteractiveMode` shows an own name without changes to pi.
- Packaging as one file, and how the desktop would ship it.
- A space on another machine. Version 1 assumes the commander runs where the backend runs.
