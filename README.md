# Dogr Pi Commander

**An agent that directs other [pi](https://github.com/earendil-works/pi) agents and writes nothing itself.** You talk to
the commander of a space in [Dogr Desktop](https://github.com/mithyer/dogr-desktop); it works out what you want, starts a pi
agent for each role with a model you chose, watches them, and reports back.

> The commander claims its space, tells you what runs there, and takes a goal through planner, coder and debugger with the models you
> set for each role, in worktrees when tasks run at the same time. Dogr Desktop can start it and mark it.
> How it works, and what is not checked yet, is in [docs/design.md](docs/design.md).

## The idea

| Point | Rule |
|---|---|
| Pi only | The commander is a pi extension and every agent it directs is pi. Other coding agents are not supported. |
| One per space | A space has at most one commander, and the commander acts only in that space and in the worktrees it made for it. |
| Beside each other | It sees which tasks commanders of other spaces have in the same repository, and asks you before it lets an agent change a folder that one of them works in. |
| Your panes | The commander lists them and never writes into them. Of a pi in one it reads the last 3 questions and answers, only after you agreed; they then go to the provider of its model. It reads neither the screen nor tool output. |
| Observe | It sees every pane in its space and knows exactly what its own agents are doing. |
| Command | It starts, instructs, interrupts and stops the agents it started. |
| Roles | `planner`, `coder` and `debugger`. Each role, and the commander itself, has a main model and, if you like, a backup. The debugger has two main models, A and B. |
| No output of its own | It has no tool that edits a file or runs a free command, so this does not depend on the prompt. |

Every agent runs in a pane of its own, so you can watch it and take over at any time. The commander works on the panes through
`dgrs`, the command-line tool of [Dogr Shell](https://github.com/mithyer/dogr-shell).

## Try it

You need Node.js 22.19 or newer, pi 1.11.0 or newer with a model you are logged in to, and a pane of a space in Dogr Desktop.

```sh
curl -fsSL https://raw.githubusercontent.com/mithyer/dogr-pi-commander/main/install.sh | sh
dgrm
```

[install.sh](install.sh) puts the program into a folder of its version in `~/.local/share/dogr-pi-commander` and links
`~/.local/bin/dgrm` to it; `dgrm update` brings the newest released version (the highest tag `vX.Y.Z`), or run the script again. The
window of a commander looks for a newer version, too: when it starts and when you use it again after a break. It asks GitHub for the list
of tags then, at most every ten minutes, and sends nothing about you; with `PI_OFFLINE` or `PI_SKIP_VERSION_CHECK`, the variables of pi, it
does not ask. The window installs nothing by itself: a line with the button "Update and restart" appears, or "Restart dgrm" when the version is
installed already. A commander keeps its old files until then, and goes on with the new version in the same terminal, with the same
conversation, the text you had not sent and its agents. Versions that nobody uses any more are removed, except for the last one before that worked. `dgrm --version` tells which one is installed. The script edits no shell
profile. `~/.local/bin` has to be on the `PATH` of your login shell; Dogr Desktop looks for `dgrm`,
`node` and `pi` there, too. From a clone instead: `npm install --omit=dev --ignore-scripts` and link `bin/dgrm.js` yourself.

`dgrm --help` lists the options. Close the commander with Ctrl+D (or Ctrl+C twice) and the space is free again. The start command
runs pi without your own extensions, skills and MCP servers, because any of them could bring a tool that writes. What you want to have
there you switch on yourself: see [Plugins](#plugins).

`dgrm` goes on with the last conversation it had in the space; `dgrm --new`, or `/new` in the window, begins another one, and `/resume`
goes back to an earlier one. On dogr-backend the terminal also starts it again after the backend or the computer restarted, unless you
closed it yourself. It then shows what happened meanwhile and waits for you: nothing is started by itself, and the agents do not come
back. This needs a terminal that the backend keeps, as those of Dogr Desktop are, and `dgrm`, `node` and `pi` on the `PATH` of your login
shell. Variables that you set only in the shell where you ran `dgrm`, such as `DOGR_PI`, are not there then.

The commander is not part of your own pi. Nothing is put into `~/.pi/agent`: `dgrm` loads the extension with `-e` for its own run only,
and `pi install` of this repository adds nothing. Its conversations are kept in `~/.local/state/dogr-pi-commander`, so `pi --continue`
and `/resume` in your project do not show them. The conversation of an agent is in pi's usual folder while the agent is there, so that
other programs can show it, and moves to `agent-conversations` in the folder of its space when the agent ends. Nothing deletes it. To
look at them, run this in the project:

```sh
pi --session-dir ~/.local/state/dogr-pi-commander/<space>/agent-conversations --resume
```

An agent that is closed can come back. Click it below "Closed" (click the line of its goal first when that is folded) and press "Bring back": it is there again as it rested, with its whole
conversation, and no model is called. Or ask the commander to open it again with something to do, also when it was closed in the middle of its
work. You are then asked first when it was not the commander that closed it. This works as long as the files of its task are there, which is
30 days after its last work. When its worktree was removed, the folder is made again from its branch; what git ignores, such as dependencies, is missing there.

The commander has its own window: the conversation, a frame that says what it sees and who it gives what, floating windows with buttons
for questions, and a box for plain text. Click the buttons or choose with the arrows and Enter. Escape stops the commander.
A file or folder that a text names opens with a click while you hold Command, or the key your terminal uses for links.

When the commander needs a decision, it opens a form: one or several questions, each with options, what speaks for and against them, and
the one it recommends. You can also answer in your own words, or press Escape and come back later with Ctrl+G; the work that needs no
answer goes on meanwhile.

The commander can keep several independent goals side by side, each as a thread (`t1`, `t2`) with agents and a timed wake-up of its own. Just
tell it the next goal while the first one goes on, and say so when one has to wait for the other; ask it how they stand, or to park or drop
one. A goal that an older version of `dgrm` had open becomes the first thread. A goal that needs the result of another one waits for it, and two that are open never change files in the same folder: the
second one gets a worktree or another submodule, or its turn. At most three goals have a coder or debugger at work at once;
`"threads": { "writing": 4 }` in the settings file changes that, together with the limit of agents. Before an agent works on top of what another thread left uncommitted, you are asked. `/new`, `/resume` and `/stop` park the
open threads and say which ones: ask the commander to go on with one when you want it back.

A slash in the empty box lists the commands. They belong to the window: pi and the model never see them.

| Command | What it does |
|---|---|
| `/new` | Starts a new conversation. |
| `/resume` | Goes back to an earlier conversation of this space. The agents stay as they are now. |
| `/compact` | Shortens the older part of the conversation, so that the model has room again. |
| `/preset` | Switches this space to another preset of models. |
| `/setting` | Opens the settings in a floating window: models, limits, plugins, permissions and about. Ctrl+O does the same. |
| `/stop` | Interrupts the commander and all of its agents, closes the questions that did not hold up the work, and takes back what you agreed to there and was not done yet. Nothing goes on until you write again. |

`/new`, `/resume` and `/stop` ask first when something is at work. A path such as `/tmp/log.txt` goes to the commander as text.

At the right stands a card for each agent: how long it works, what came of it, and in a sentence each what it was asked (`→`) and what it
answered (`←`), the newest at the bottom. With several goals side by side, the agents of each one stand below a line with its name. When all agents of a goal are closed, only that line is left, with their number (`▸ t1 · CSV export · 3 closed`); a click on it, or Enter, shows them and hides them again. Agents that belong to no goal fold in the same way (`▸ No thread · 3 closed`). This side stays when no agent is at work. Click an agent, or press Ctrl+T and choose, to read everything in a floating window. Drag the line between the two sides to give one of them more room; two clicks on it bring
it back. In a window of less than 100 columns the button "Agents" shows them instead.

The last line shows the numbers of the commander's own session as pi writes them (tokens, cache, cost, context in use) and what plugins tell.

It tells the terminal whether it works, waits for you or is done, and it counts as working as long as one of its agents does. A terminal
that understands the Program Status Protocol (OSC 7501), such as those of Dogr Desktop, can so call you once for all of them.

Then say what you want. A small change goes to one coder; for a larger one a planner writes a plan first and you agree to it before a
coder starts. Each agent opens in a new tab. Before a coder or a debugger starts next to uncommitted changes, you choose
once whether to commit them first or to leave them; next to a working agent of yours the task gets a worktree. Every question begins
with what the step is for. A `git push` of an agent, other risky commands and git commands that rewrite the history are refused, and nobody can allow
reaching for the known places of keys and logins. Git commands beyond the usual work, such as amend, rebase, reset, switching or merging branches, wait
for the commander. So does what throws changes, a branch, a tag or a stash away; the files, except those that git ignores, and the commits
are kept before in the store of git, for about two weeks.
Reading or writing outside the folder and using the network wait until the commander allows the call;
it asks you when it cannot tell. You can [switch these questions off](#when-agents-should-not-ask). That catches mistakes; it is **not a sandbox**, because a shell command or a script can hide what
it does.

An agent's tab is started by the backend of your space, not by your shell. The commander hands on only `PATH` and
`PI_CODING_AGENT_DIR`, because every user of the computer can read a command line. So a key that you exported only in the shell
where you ran `dgrm` does not reach the agents: log in with `/login` in pi, or set it where the backend starts.

The commander waits for its agents, mostly longer than a prompt cache lives. Where pi can refresh the cache, it does so for up to 30
minutes; that costs a small request every 4.5 minutes. Elsewhere the commander asks for a cache of one hour, which costs more to write.
An agent is refreshed only while another one works on something that comes back to it. pi has to know how long the cache lives: for a model
that you added in `models.json`, set `promptCache` (and `cost`, to see what it costs). If you set `PI_CACHE_RETENTION` before
you start `dgrm`, the commander leaves both to pi; `cacheWarming` set to `off` in the settings of pi stops every refresh.

Agents stay open after their work, so that they can go on with what they know. When the limit of agents is reached, the commander closes
the one that has been done for longest; it can open it again. When a goal ends, the commander closes its finished agents and tells you
which ones; "Bring back" undoes that for each. For a check it may also close one whose change nobody checked yet. Three coders at
once take all three places, so their checks wait until one of them is done; with a limit of four or more they need not.

The coder commits on the branch that is checked out, or on a new one the commander agreed on with you. Tasks that change files at the
same time get a worktree each, except the first: a folder `~/.dogr/worktrees/<repository>/<branch>` with a branch of its own. The
commander asks before such a branch goes into the one it started from, and removes the folder and its card in Dogr Desktop afterwards; the branch stays. You see its
commits and what a debugger said, and decide; nothing is pushed by that. Your branch only moves forward to exactly those commits: when it went on meanwhile, the coder first brings
that into its own branch and the checks run again.

A task that changes only a submodule of your folder is done by an agent in that submodule. It follows the rules of that repository, may
read the project around it and changes nothing there. Tasks in different submodules can run at the same time.

Small git steps the commander takes itself, without an agent: push a branch or a tag, commit files that are left over, fetch and move
forward, switch the branch, make a tag and bring a finished branch into the one it started from. Before each push, each commit and each
finished branch you see the commits or files and decide. It never forces a push and never makes a merge itself.

### Checks

The commander checks a plan itself before it asks you to agree. When it is still not sure, it can have a debugger look at the plan, too. That
one runs tests only when nobody else needs the folder. The commander tells you who checked the plan. You can also ask for that check yourself.

What a coder changed is checked once or, when it is small and clear, not at all; the commander decides and shows you the reason when it
leaves a check out. A repair of what a debugger found is checked again only when the problem was a big one or the repair is risky itself.
Tell the commander when you want more checks, or fewer.

A debugger never changes how your program behaves: it reports, and a coder fixes. When it adds a failing test to show a big problem, a
second debugger with the other model (B) judges that test before a coder gets the work. The program holds this, by comparing the files
before and after each run; you are asked before a coder goes on without it. It needs a git repository; elsewhere a debugger cannot
edit files.

Whether a coder's change is checked is up to the commander. The program only makes sure that it decides: it tells the commander which
files and how many lines the coder changed, and reminds it once when it ends its turn without a decision. When the commander leaves a
check out, you are shown why.

### Models and limits

Type `/setting` (or press Ctrl+O) in the commander's window. On the page **Models**, click any place in the preset table to pick directly
from every model pi offers and choose its thinking level (or `none` to clear it):

| Role | Main | Backup |
|---|---|---|
| Commander, planner, coder | one | one, optional |
| Debugger | two, `A` and `B`, with different models | one each, optional |

A **preset** is such a table under a name, for example one for every day and a cheaper one. Make as many as you like with `+ New` or
`Duplicate`, and switch with a click above the table or with `/preset`. Every space has its own choice; the presets themselves are the same
for the whole computer, so a change to one counts in every space that uses it. The commander goes to its new model at once. An agent that is
open goes to its new model with its next instruction, which then reads its whole conversation once without a cache. An agent for which a
model was named when it started keeps that one.

When a model fails, the next one goes on in the same session. `A` checks first and `B` judges what a debugger changed; each falls
back to the other. A debugger also gets another model than the author of the work it checks, if there is one. A role with nothing set
uses the model of the commander. A debugger with only some of its places set is not started. A model that you did not set for the role
is used only after you agreed.

When none of the commander's own models answers, it tries all of them again after 1, 3 and 10 minutes, then every 30 minutes for up
to 24 hours, and after that waits for a message from you. A message from you ends the waiting at any time. After the commander went on
with another of its models, your next message goes to the model from before again. `dgrm` starts with its first model, also when it goes
on with a conversation, unless you name a model or pick a session with `--session` or `--continue`.

The limits are on the page **Limits**, each with a `?` that explains it. Only your clicks and keys change these settings: the commander
has no tool for it. All commanders of a computer share them, except for the choice of a preset.

They are kept in `~/.config/dogr-pi-commander/settings.json`, which you can also edit, for example when `dgrm` runs without a terminal:

```json
{
  "templates": [
    { "id": "m1", "model": "provider/strong-model", "thinking": "high" },
    { "id": "m2", "model": "provider/fast-model" },
    { "id": "m3", "model": "other/fallback-model", "name": "Fallback" }
  ],
  "roles": {
    "commander": { "main": "m1", "backup": "m3" },
    "planner": { "main": "m1" },
    "coder": { "main": "m2", "backup": "m3" },
    "debugger": { "main": "m3", "main2": "m1" }
  },
  "presets": [
    { "id": "p1", "name": "Daily" },
    { "id": "p2", "name": "Cheap", "roles": { "commander": { "main": "m2" }, "coder": { "main": "m2" } } }
  ],
  "limits": { "agents": 3, "rounds": 3, "minutes": 30 }
}
```

The places of the first preset stand in `roles`, where they were before there were presets; the others have theirs beside their name.
`presets` can be left out.

| Limit | Meaning | What happens |
|---|---|---|
| `agents` | Agents that are open at once | No further one starts |
| `rounds` | Agents that could not finish or stopped without a report, and debuggers that found problems, about the same work; for the whole space it is twice as many. A debugger that passes the work clears those of its folder; one that passes a plan clears only those about the plan | You are asked before the work goes on |
| `minutes` | Time an agent works on one instruction | The commander is told and tells you; the agent goes on |

### Plugins

Type `/setting` in the commander's window and go to the page **Plugins**. It lists what you installed in your pi with `pi install`. All of
it is off at first; each plugin has one switch for the commander and one for its agents.

| | Agents | Commander |
|---|---|---|
| A change counts | For those that start from then on | After a restart, which a button on the page does once nothing is under way |
| A call that is asked about | The commander allows or refuses it | You do, with a button |
| "Always allow" | Not there: the commander decides about every call, unless you [switched that off](#when-agents-should-not-ask). Only taps, swipes and typed text on one device, such as a simulator, can it allow until its next instruction | Allows the tool, or the commands and folders of the call, from then on. The page **Permissions** lists them and takes them back |
| "Allow this session" | Not there | Allows a program that runs any code, such as `python3` or `npm`, or `sed` and `awk` when their script may do more than read, until the commander restarts or another conversation is opened |

- These tools were tried with the rules of `dgrm` and run without a question: searching the web and reading pages (`pi-web-access`), and
  finding files and text in the project (`@ff-labs/pi-fff`). A page behind your login, a file of this computer that would be handed to a
  service, or a search outside the project is asked about.
- A shell command that goes through `context-mode` follows the same rules as one in the agent's own shell. For the commander itself that
  means it may read, and you are asked about the rest. Code in another language is asked about.
- With `pi-mcp-adapter` it is not asked about to look up which tools there are, nor for an agent to try out an app with `mobile-mcp` in a
  simulator of this computer: taps, texts, starting apps and pictures of the screen. On a real phone each call is asked about, and so are
  installing and removing apps, their data and web addresses. An app in a simulator can be connected to something real: say in your task
  what the agent must not touch there.
- One simulator or phone belongs to one agent at a time, across all commanders on this computer: a call of a tool that names a `device` takes it
  until the agent comes to rest, and another agent is refused with the name of the one that has it. Shell commands such as `xcodebuild` or `adb`
  are not seen, so there the commander has to name the device when it gives the work. What you do in the pane of an agent is never refused for it.
- Other things there are only one of, such as a server for tests or the release of a project, can be locked by name: tell the commander which. An
  agent then has it while it works, or a goal until it is finished, and whoever comes later waits and is woken. The names are shared by all
  commanders in the project. A lock that a parked goal or a closed commander left is only taken over when you agree.
- Every call of any other tool is asked about first, however harmless it is. What nobody may allow, such as `git push`, is also refused
  in the text of a command that such a tool would run.
- "Always allow" covers one tool with whatever it is called, for every commander on this computer. Behind `pi-mcp-adapter` it covers one MCP
  tool, never all of them.
- For a shell command through `context-mode` it covers exactly the commands and folders that the question lists. `<any>` in a command is any
  path, number or variable; every other word has to be the same. Folders are only read. What runs code, such as `python3` or `npm`, can
  only be allowed for the session. What reaches further, such as `docker` or `curl`, is asked about every time; the question says so.
- "Allow this session" means that nobody looks at the code of that program any more, and code can change files. The commander is told to
  only read with it. What nobody may allow, such as `git push`, stays refused where it stands in the call itself.
- The rules look at what a tool is called with, not at what the plugin does. A plugin is a program with your rights: switch on only what
  you trust. This is no sandbox.
- When a broken plugin keeps pi from starting, the commander starts without plugins and says why.
- Extensions that lie as single files in `~/.pi/agent/extensions` are not listed.

In the settings file it is `"plugins": {"npm:pi-web-access": {"commander": true, "agents": true}}`.

### When you do not answer

Every question waits until you answer it. Some of them do not hold up the commander for longer than 30 seconds: bringing a finished branch
into its base, a commit, a push, taking over a lock, and going on after several failures. Escape puts such a question aside, and a button
below the box brings it back; only "No" refuses it. Meanwhile the commander goes on with other goals. After your "Yes" it checks everything
once more, and when something changed since, it asks you again. `/stop`, a new conversation, a restart and an update close the question
without an answer, and so does the end of the goal that it is about.

If you want the work to go on while you are away, type `/setting` and go to the page
**Permissions**. It has two switches for this, both off at first, each with a time of its own:

| Switch | What happens after the time |
|---|---|
| Confirmations | The answer is the one that lets the work go on: "Yes", but never "Always allow" or "Allow this session". This covers every question of the program, **also a push**, a commit, bringing a finished branch into its base, taking over a lock that another goal left, and, but only once, going on after several failed reports. What you begin yourself (`/new`, `/resume`, `/stop`) waits for you. Changes that are not committed are left as they are |
| Questions in the form | The form is sent with what you filled in and otherwise with what the commander recommends. Where it recommends nothing, it decides itself, but may not take that for a permission |

The time of the confirmations goes down to **at once**: then they are not shown at all, and nobody can stop a push any more. Three
are shown for a minute all the same: whether the work goes on after several failed reports, whether finished work goes into its base branch
when no debugger passed exactly these commits, and whether a goal takes over a lock that another one left. The form always has a time,
because it is how the commander asks what it cannot decide.

Whether the work goes on after several failed reports is agreed to without you only once, so that agents that fail again and again do not use
up your models while you are away. The next such question has no time and waits for you. It counts anew once you have done something
yourself: answered a question or a form, here or on the phone, written to the commander, stopped it, changed the conversation, or brought an
agent back. A restart does not count.

The time that is left stands above the buttons, and any key or the mouse starts it anew. The conversation shows what was answered without
you. What is refused without asking you stays refused, and a form or a question that you put aside waits for you.

In the settings file it is `"unattended": {"confirmations": {"on": true, "seconds": 60}, "form": {"on": true, "seconds": 300}}`.
"At once" is `"seconds": 1, "atOnce": true`, so that an older `dgrm` beside this one can still read the file.

### When agents should not ask

The switch **Calls of agents: do not ask** on the page **Permissions** is off at first and counts for every commander on this computer. While
it is on, a call of an agent that would wait for the commander runs at once, and **nobody looks at it before**. It has nothing to do with
"Confirmations".

| | |
|---|---|
| Lets through | The network, also sending something out; reading and writing outside the folder; throwing away changes, branches, tags and stashes; amend, rebase, merge and switching the branch; installing programs; every tool of a plugin or an MCP server, also on a real phone |
| Stays refused | A push, publishing, the known places of keys and logins (below), rewriting the whole history, steering terminals, and changing the settings and files of `dgrm` itself |
| Still waits for the commander | A planner's call that may change files, and a call that may change a folder with files of `dgrm` in it, the folder of pi, or a file that decides what runs later, such as `~/.zshrc`, the settings of git and `~/Library/LaunchAgents` |
| Stays as it was | What is thrown away is kept before, and a device that another agent uses stays taken |

The known places of keys and logins are a list and not every key: among them `~/.ssh`, `~/.aws`, `~/.netrc`, `~/.git-credentials`, the logins of
cloud programs, package managers and coding agents, the keychain, the histories of `zsh` and `bash`, and the data of the usual browsers. A key
that lies anywhere else, such as in a `.env` file or in another hidden folder of your home folder, can be read while the switch is on. So can
what a command finds in a folder around such a place without naming it, such as `grep -r` in the whole home folder.

Each call that ran this way stands in the exchange with the agent and in the report the commander reads. The switch counts from the next
call, on and off, without a restart. A call that waits already is still answered by the commander, and when you type to an agent in its own
tab, it asks you there as before. Agents that an older `dgrm` started go
on asking until they are opened again.

The rules catch mistakes and are **no sandbox**: a script that an agent writes and runs can do anything you can, also turn this switch on.
A changed test or `package.json` that `npm test` runs is the same as such a script. Without the commander nobody looks at such a call.
In the settings file it is `"allowAgentCalls": true`.

Some ways around the rules have nothing to do with the switch and are there while it is off, too. A command that is hidden on purpose,
behind a wrapper, a pipe, a here-document or an unusual form of `sh -c`, can run without a question and then reach what is refused
otherwise. `~/.local/bin` is not protected: a program that is put there can run in the place of another one.

### Models of Antigravity

When your pi has the extension [pi-antigravity-bridge](https://www.npmjs.com/package/@estebanforge/pi-antigravity-bridge), the page
**Plugins** has a switch for it, off at first. Switched on, its models can be used in presets, for the commander and for every role.
The switch counts for agents that start from then on, and for the commander after a restart. In the settings file it is
`"antigravity": true`.

These models run inside `agy`, a program with tools of its own that pi does not see. `dgrm` therefore starts `agy` behind a lock: its own
tools, and the hooks and servers a repository brings, are switched off, and it works with the tools of pi, under the same rules as every
other model. The lock was tried with `agy` 1.6.4. Your own pi and its settings of the extension stay as they are.

**Read this before you switch it on.** Section 6 of Antigravity's additional terms forbids to use its harness as a mere way to the model
for the agent loop of another program, and allows to run the unmodified `agy` through its supported interfaces with hooks and MCP
servers. The lock uses only the second, but it leaves `agy` none of its own tools. The authors of the extension call a similar mode of
theirs a grey area; the worst case they name is that Google suspends your access to Antigravity. Their README has the details. Whether
you accept that is your decision; this is not legal advice.

## Develop

| Purpose | Command |
|---|---|
| Install the type checker and pi's types | `npm install --ignore-scripts` |
| Check the types | `npm run check` |
| Run the tests (stand-ins for dgrs and the model; no real model is called) | `npm test` |
| Try this checkout with real models, in a throw-away repository with settings and records of its own. Run it in the only pane of a new space; `--dry-run` starts nothing. It takes your models and plugins, and the defaults for all other settings | `node tools/trial.ts` |

## License

Licensed under the [Apache License, Version 2.0](LICENSE).
