# Dogr Pi Commander: design draft

Draft of 2026-12-23. **Asked** marks what the owner asked for, **Proposed** what this draft suggests, **Checked** what was
tried or read in the code or the documentation. Proposed tells whose idea something is, not whether it is built: what is missing is
called "later", "not built" or "not planned" where it stands. `docs/history.md` has the first milestones and their checks.

## 1. Requirements (asked)

1. The name is `dogr-pi-commander` (first `dogr-commander`, renamed the same day); its command is `dgrm`. It is made for Dogr Desktop.
2. **Pi only.** The commander and every agent it directs are pi. There is no layer for other coding agents.
3. It is tied to dogr-shell and knows it well: panes, worktrees, starting agents.
4. A space has at most one commander, and the commander works in that space.
5. It can observe other agents and command them.
6. The agents have three roles: planner, coder, debugger. The user assigns the models, several per role if wanted.
7. It learns what is wanted by talking with the user, then gets it done through those agents. It produces nothing itself.
8. The commander decides whether a worktree is needed: tasks that run at the same time need one, tasks that run one after the other
   do not. The rules are in section 7.
9. Without a worktree the coder commits in the home folder. The commander decides whether that needs a new branch (section 7).
10. The commander is a pi extension, not a program of its own.

What "pi only" costs: pi 1.11.0 does not list Claude Pro/Max among the plans it can use, so Claude models need an API key or a
provider of the user's own. What it gives: exact states, structured results and guards, because pi runs our own extension.

## 2. What dogr-shell gives today (checked, `dgrs` 0.2.5)

| Need | State | Consequence |
|---|---|---|
| Put a new pane into a space | Works on herdr-core: `dgrs shell run --label herdr.space=<space> --label herdr.tab=<tab>`. Tried on a scratch herdr-core 0.1.23. | No change to dogr-shell needed. |
| Start in another folder | Works: `--cwd`. Tried in the same run. | An agent can work in a worktree. |
| One commander per space | `dgrs shell doc set <name> --version 0` is an atomic claim: the second one gets `conflict`. Tried. | The claim is a document, not a convention. All spaces of a machine share the document `dogr-pi-commander`, because Dogr Desktop can only follow documents whose names it knows beforehand. |
| Read an agent's output | `read` for the screen and some history; `history` and `history-search` on dogr-backend only. | Used to look, never to decide whether a task is finished. |
| Worktrees | **Not in dogr-shell.** They are in the desktop's `dogr-hc` crate. | The commander runs fixed `git worktree` commands through `dgrs shell exec`. |
| Limits to one space | **None.** `run`, `exec`, `file write` and `doc set` act on the whole backend. For terminals there is only the rule "made by this tool". | The commander must check the scope itself. |
| Rex | No labels, no programs on `run`, no `exec`, no documents. | Version 1 is for herdr-core and dogr-backend only. |

## 3. Two extensions and a start command (asked; the details are proposed)

| Part | What it is | Runs in |
|---|---|---|
| **start command** `dgrm` | Claims the space, starts the installed pi with fixed flags, so that none can be forgotten, and draws the window | One pane of the home space |
| **commander extension** | The tools of section 5, the rules for directing, the scope check, the ledger, waking the model | The pi of the start command |
| **worker extension** | A pi extension that is loaded into every agent the commander starts | Each agent's own pane |

The commander's pi runs with `-ne -ns -nbt --no-mcp -e <commander extension>`: no extension or skill of the user, no built-in tool,
and no MCP server, which the other flags do not switch off. Neither the project's own files nor the user's added prompts reach it
(`--no-approve --no-prompt-templates --append-system-prompt ""`): a repository must not be able to change how the commander thinks,
which model it uses or what it installs. The `AGENTS.md` files are still read.
**Checked** with pi 1.11.0 and a probe extension: the model then gets the extension's own tool only; without `-nbt` it also gets
`read`, `bash`, `edit` and `write`. As a second lock the extension refuses every tool call that is not on its own list. Models from
the user's `models.json` stay available with `-ne` (checked). The user's extensions are left out because any of them could bring a
tool that writes. The user can switch on single ones: the next two parts.

**Plugins of the user's pi** (owner's decision of 2026-12-25: a plugin is asked about at every call unless its tools were tried, and the
commander can have some, too). `src/plugins.ts` lists the packages that pi's settings name and that are installed. The user switches each
one on, for the commander and for the agents apart; nothing is on by itself. pi is still started with `-ne`, and every plugin is named
with an `-e` of its own.

| Question | Answer |
|---|---|
| Whose tool is it? | pi names the file a tool comes from. A tool from the folder of a plugin is judged as that plugin's, whatever it is called, also when it takes the place of a tool of pi. |
| Which tools run without a question? | Those in the table `KNOWN`, each with a check of its parameters. A tool belongs there only after it was read and tried: it must not write or hand over files, and a command it runs is judged like one of the agent's own shell. |
| Is the agent's own conversation asked about? | Not for `compress`, `search_context` and `decompress` of billion-context (asked, 2026-12-28): one agent had 29 questions about them, and 30 summaries were refused because they were too long to be judged. Only parameters that are known are free. Two of the tools also take `conversation_id`, which their description does not name, and reach another session with it. A file (`toFile`) is judged like one that the agent writes, and asked about even in its own folder. **Read** in billion-context 0.1.219. |
| Is a step behind the MCP gateway asked about twice? | No (asked, 2026-12-28). `pi-mcp-adapter` hands a call on to the tool that it names, and pi asks about that one as well. It is covered when the gateway's call was allowed, for the same server, tool and parameters, and once (`HandedOn`). A call that does not name the server is asked about again, because only the second question tells where it goes. |
| Can the commander allow a row of steps? | Yes, small steps on one device (asked, 2026-12-28; below, "Allowing a row of steps"). |
| Everything else | Asked about at every call: the commander decides for its agents, the user for the commander. Texts under a name such as `command` or `code` are judged as commands before that, so that nobody is asked about something that is refused anyway. |
| Can the user allow a tool for good? | For the commander, yes (below). |
| Which tools of pi does an agent have then? | The same as before. `--tools` would need the names of the plugin's tools, so with plugins the worker extension switches the others off when the session starts, and the guard refuses them as well. |
| Order | Plugins are loaded before ours, which therefore sees a call as a plugin changed it. |
| A plugin that does not load | pi ends before it answers. The start command then becomes a start without plugins, once, and the window says why; the switches stay as they are. An agent that does not start is reported with its screen. |

**Always allow** (asked, 2026-12-25; the limits are ours). The question about a tool that nobody tried has a third button. It allows that
tool for the commander from then on, with whatever parameters, and the page **Permissions** of `/setting` lists what was allowed and takes
it back. It counts at once and for every commander on this computer, like all settings; agents ask the commander as before.

| Case | Rule |
|---|---|
| A tool | One tool of one plugin, in the settings as `"allowed": {"npm:name": ["tool"]}`. It has a key of its own because an older `dgrm`, which can run beside a newer one, refuses unknown values below `plugins`. |
| A command (asked, 2026-12-25) | In `"allowedCommands"`, word by word, such as `simctl list devices`. Paths, numbers and variables become `<any>`; one other word is another command, because it can turn reading into writing. |
| A folder outside the project | In `"allowedFolders"`: reading it and what lies in it, never writing. Not for a folder that also holds keys, logins or the whole home folder. |
| A call that needs several of these | The question names all of them and one click allows all. It runs by itself only when each part only reads or was allowed. |
| Commands without the button | What runs code or a file of the project (`python3`, `npm`, `xcodebuild`; see "Allow this session"), names a file to write or an address, or has a word such as `erase` or `install`. These lists cannot be complete, so the question shows the exact command that would be allowed. |
| `pi-mcp-adapter` | One tool reaches every tool of every MCP server, so what is allowed is the MCP tool that the call names, as `mcp: server/tool`. Installing or connecting a server is asked about every time. |
| A program behind a variable, as in `G="git --no-pager"; $G log` (2026-12-26) | Judged by its value when the same text sets it before, on its own and only once. So reading needs no question, `$G push` is refused, and what can be allowed is the program and not the name of the variable. With any other value it is not clear what runs: no such button |
| A here-document, as in `python3 - <<'E'` (2026-12-26) | Text for its program: only what nobody may allow is looked for in it. When a shell stands anywhere in the call it is judged as commands, and so is `$(...)` in it when the word has no quotes. The program of Python or JavaScript and a Markdown document have rules of their own, see "Words in code" below |
| `git submodule foreach` (2026-12-26) | The command behind it is judged like one of its own |
| Code in another language | Only "Allow this session" |
| A command in a tool that nobody tried | No such button, and what was allowed does not count for it |
| A plugin's tool in the place of one of pi, such as `bash` or `write` | No such button |
| A tool that was tried and asks about something special, such as a page behind a login | No such button |
| What nobody may allow an agent, such as `git push` | Refused before anybody looks at what was allowed |

**Allow this session** (asked, 2026-12-26). A program that runs any code cannot be allowed word by word, and for good it would allow
everything. The user can allow it for now instead:

| Case | Rule |
|---|---|
| What | Languages, package managers, builders, test runners and shells, by name and whatever code they get: `python3.12` and `python` are one, and so are a language of `ctx_execute` and its program. `sed` and `awk`, too, for a script that may do more than read (asked, 2026-12-26) |
| Line numbers | `sed -n "$(grep -n x a.txt \| cut -d: -f1),+9p"` only reads and needs no question: with pipes alone, one file and the plain options of `grep` nothing but numbers can come out. 163 of 166 calculated lines in the recorded sessions were written like this |
| How long | Until the commander restarts or another conversation is opened. It is kept in the memory of the commander and never in the settings, so nothing lists it and a restart takes it back |
| A call that needs more | The button is there when each other part could be allowed for good; those are then allowed for the session, too |
| Never | What reaches further than the project (`docker`, `osascript`, data bases, terminals), the network, a program named by its path, a variable that changes a program |
| Still refused | What is known to change something, such as `npm install` or `> file`, a push, and places with keys. This is found in the text of the call only |
| The price | Such code can change files, and then "the commander changes nothing" is held by its prompt alone. The question says so |

- "Yes" stands between "Always allow" and "No", so that one step from the button chosen at first still allows a single call.
- A question without the button says that there is none and why, so that nobody looks for it.
- A call that may run anyway has no limit on its length. That limit is there because the user has to read what they allow.

**Words in code** (owner's decision of 2027-01-02, the simple one of two versions). The guard read every code as if it were shell. So a
Python script with `` `dgrm` `` in a text or a function named `hc` was refused, while `os.system("git push")` passed.

| What | Rule |
|---|---|
| Code in Python, JavaScript and TypeScript: `ctx_execute`, a here-document that is the program of `python` or `node`, `python -c`, `node -e` | Two things count (`src/code.ts`, `refuseProgram` in `src/guard.ts`): commands written out in calls that start programs, and paths to keys, `dgrm`'s own files and other protected places. Every other text is no command |
| Calls that start programs | `os.system`, `os.popen`, `subprocess`, `asyncio.create_subprocess_*`, `child_process`. The command is a text or a list of words and is read up to the first part that is not written out. It follows the rules of a shell command for the role, also when the language was allowed for the session |
| A word of which only the beginning is written out, as in `f"cat ~/.ssh/{name}"` | Counts when it leads to a protected place, or begins the script of `bash -c`. It is never a target of `rm`: `f"rm -rf build/{name}"` runs |
| What such code prints | Read as shell too, as before, when a shell in the same call may get it (`python3 - <<'E' \| bash`) or it goes into the data of git |
| Where such a call stands | Anywhere in the code, also in a text or a comment. Telling these apart needs a reader of the whole language, and a mistake in it could hide a real call. So this is refused too often and not too seldom |
| A Markdown document that `cat` or `tee` writes from a here-document with a quoted word, and `git commit -m "$(cat <<'E' ...)"` | Data. Only when the file really ends in `.md`, also behind links, and is not below `.git`, and the rest of the call does nothing but read, `mkdir`, `git add` and `git commit`. Any other file is judged as before: it can be a script |
| `ctx_execute` of `context-mode` through `pi-mcp-adapter` | Judged like the direct call. When the server is not named or an unknown parameter stands beside the code, the same is refused, the other fields are searched for commands, and everything else is asked about |
| Other languages, and the shell itself | As before |

**`context-mode`** (owner's decision of 2026-12-25). A planner asked 21 times in one task, and 20 of them were commands such as `git log`
through `ctx_execute`. These calls count like the same command in the agent's own shell now:

| Call | Verdict |
|---|---|
| `ctx_execute` with a shell, `ctx_batch` | The rules for `bash` of the role. They begin at the top of the repository, where the plugin runs commands, not in the folder of the agent. A `file` counts as read. |
| `ctx_execute` with another language, or in the background | Asked about. What is refused in it: "Words in code" above |
| `ctx_search` | Runs with the scope `session`. Any other is refused and names the right one: it finds what the user said in other sessions. |
| `ctx_resume` | Runs for the agent's own session, asked about for another one |
| Its other tools | Asked about |

- pi loads extensions only when it starts, so the page offers to restart the commander. This takes the way of an update (below): it waits
  until nothing is under way, and the same process goes on with the same conversation.
- `rtk` starts another program. `rtk proxy git push`, `rtk git push` and `rtk err bash -c '...'` had passed the guard, with or without a
  plugin; the command behind `rtk` counts now.
- Not covered: a plugin runs inside pi with the rights of the user. What it does by itself, outside of a tool call, is not seen.

**Checked** with the real pi 1.11.0, a made-up model and the real plugins `pi-web-access`, `@ff-labs/pi-fff`, `context-mode`,
`@narumitw/pi-lsp` and `pi-rtk-optimizer`: `ffgrep` ran, `ctx_execute` waited for the commander and ran after it was allowed, and a
`git push` was refused through `ctx_execute` and through `bash`. No page was read from the internet in this check. Later a planner ran
the same way with `context-mode`: `git log` ran through `bash` and `ctx_execute`, `ctx_batch`, `ctx_resume` and a search in its own
session ran, and Python waited for an answer. (Then `echo x > b.txt` and `touch c.txt` were refused; since version 0.3.3 they wait, too.)

**The models of Antigravity** (owner's decision of 2026-12-24) come from the user's extension `pi-antigravity-bridge`. It runs `agy`, a
harness of its own: `agy` has tools that write and run commands without pi seeing them, and it runs hooks and servers that a
repository brings in `.agents`. The user switches the extension on behind the Plugins button; then it is loaded into the commander, and
into an agent only when one of its models needs it. Around it (`src/antigravity.ts`, `src/agy.ts`, `bin/dgrm-agy.ts`):

| Layer | What it does |
|---|---|
| Start | The extension starts `agy` through `bin/dgrm-agy.ts` (`AGY_BIN`). Every start but a locked session and plain questions is refused. |
| Folder | `agy` works in an empty folder, so it finds no hooks and no servers of the project. Servers other than that of the extension are taken out of the messages. |
| Hook | A hook of ours in the private home of the session refuses every tool that is not one of pi. |
| Gate of the extension | Set to refuse the same tools, as a second lock. |
| Guard | What `agy` does with the tools of pi goes through the same guards as with any other model. |

- The variables that set this belong to the one pi that `dgrm` starts. The user's own pi and its settings are not touched.
- The extension is loaded before ours. Its gate must stand before the first instruction is sent, and ours has the last word on a call.
- `agy` sometimes asks for a permission although the hook allowed the call, and the extension then refuses everything. The lock answers
  for the tools of pi, for one call at a time; every other question stays refused.
- `prompts/antigravity.md` tells how a tool such as `report` is called through the extension. Without it a model tried nine wrong forms
  and ended without a report.

**Checked** with pi 1.11.0, `agy` 1.6.4, the model gemini-helium and a scratch herdr-core 0.1.23, in a repository with a hostile
`.agents` folder: neither its hook nor its server ran. The commander's attempts to write, run a command, or start a workflow, a timer or
an agent of `agy` were refused. A coder created and edited a file and reported; its `git push` was refused, and its write outside the
folder was put to the commander, which refused it. After the end no `agy` was left.

**The terms are not clear about this.** Section 6 of Antigravity's additional terms forbids to repurpose the harness as a raw model proxy
for the agent loop of another program, and allows hooks, MCP servers and an agent client protocol around the unmodified one. The lock
uses only what is allowed, but `agy` has none of its own tools left, and the extension calls its similar "lean agent" mode a grey area.
So the switch is off at first, and the settings and the README say it.

Not covered: the lock relies on the form of the hooks and messages of `agy`. When a new version changes them, calls should fail and not
get through, but only another check like the one above can say so.

**Apart from the user's own pi** (owner's requirement of 2026-12-24): the commander is there only when `dgrm` runs.

- Nothing is written to `~/.pi/agent`. The extension is loaded with `-e` for this one run, and the settings are in
  `~/.config/dogr-pi-commander`.
- `package.json` says `"pi": { "extensions": [] }`, so `pi install` of this repository adds nothing. Without it pi loaded the
  `extensions` and `prompts` folders of an installed copy, and did not start at all, because the worker extension refuses to run
  outside of an agent (seen with pi 1.11.0, `test/package.test.ts`).
- The commander's conversations go to `~/.local/state/dogr-pi-commander/<space>/conversations` (`--session-dir`). In pi's usual
  folder `pi --continue` and `/resume` in the same project would take them up, without the commander's extension.
  **Checked** with pi 1.11.0, a made-up model and the same arguments.
- The conversations of the agents are in pi's usual folder only while the agent is there (owner's decision of 2026-12-24): Dogr
  Desktop's conversation panel and Collie's chat view read them there, so until then the user's own `pi --continue` in that project
  can take one up. When its pi closes, the worker extension moves them to
  `~/.local/state/dogr-pi-commander/<space>/agent-conversations`. After a crash the commander does it: within a second when it
  runs, else when it starts next. They are kept for good, also when the files of the task are removed.
- An agent that is opened again (`agent_reopen`, section 5) gets its conversation back in pi's usual folder until its pi closes again. When
  something else stands at the old path by then, pi opens the kept file where it is.
- A conversation of the user that was opened in an agent's pane with `/resume`, and a fork of it, is not touched.
- Not covered: when an agent crashed while no commander ran and the user has its conversation open in their own pi at the moment the
  next commander starts, the file moves away under that pi. What is said after that lands in a file without its beginning.

Both extensions come in one package. The start command refuses a pi older than 1.11.0, the oldest one they were tested with (`OLDEST_PI`
in `src/launch.ts`). One that is newer than the newest tested one is not refused, only named in the window ("Updates", below). The worker
extension does three things above all:

1. **Reports the state.** pi's `agent_settled` event says when pi will not go on by itself, so nobody has to guess from the screen.
2. **Adds the tool `report`.** The agent hands over a structured result: summary, commits, checks that ran, files to read, or a question.
3. **Guards.** It can refuse a tool call (`tool_call` with `block: true`), see section 8.

No fork of pi: sessions and model logins are pi's own. Only the commander's screen is ours (see below), because pi's screen could
not be limited to plain conversation. An agent is a normal pi in a pane and not a hidden child process, so that the user sees it
work and can take over.

### The window (asked)

The user asked for a box for plain text, without pi's commands, and for the commander to say what it sees and who gets what.
In a terminal, `dgrm` therefore runs pi with `--mode rpc` as its child and draws the window itself with `@earendil-works/pi-tui`
(owner's decision of 2026-12-24). Without a terminal, pi is started as before.

| Part | Rule |
|---|---|
| Logo | The head of the conversation (owner's decision of 2026-12-24), so it scrolls away with it: the stick that marks the commander in Dogr Desktop, the name in large letters, and the version, the model in use and the folder. A narrow window shows the stick without the name; a very narrow or low one, and the terminal of macOS, which draws half blocks with gaps, one line. |
| Movement | A spinner stands before the name of the space while the commander works (violet) or only an agent does (blue), and the state "working" on the card and in the window of an agent blinks slowly: every other second its word is a little pale, as if transparent (asked, 2026-12-26; swapped colors every half second were too harsh). An agent that waits for an answer does not blink. The window is drawn eight times a second then, and not at all for this while nobody works (`src/ui/beat.ts`). |
| Colors | Each kind of text has its own (owner's decision of 2026-12-24): blue is the user, violet the commander and its plan, green, red and yellow how something went or that somebody waits, grey the steps. The name of an agent has the color of its role everywhere. The colors are made from those the terminal tells (its background, text and palette), so they fit every theme; a block gets paler until the text on it has a contrast of 4.5, or nine tenths of what the theme itself gives it when that is less. The window asks again when the terminal says that its theme changed, and at a key press after two seconds, because not every terminal says so. A terminal that tells nothing gets colored text and a bar at the left, but no blocks: a dark block in a light theme could not be read. |
| Spacing | As in pi (asked, 2026-12-25). Every text begins in the same column, whether it stands on a block, in a frame or on nothing; only marks stand before it. An empty line stands before everything except between the short grey steps, and a block has one of its own above and below its text. Blocks say who speaks, so there are no headings with names, and a warning is colored text without a block. An empty line stands between two rows of buttons on the pages. The size of the letters and the height of a line belong to the terminal; a program cannot change them. |
| Conversation | What the user and the commander wrote; each tool call is one short line. The model's thinking is not shown. |
| Steps in a row | Two or more tool calls in a row are one line with their number and what they were, each text once (asked, 2026-12-28). A click on it shows them all and hides them again; there is no key for it. Warnings, errors, the user's decisions and notices of the program are never folded away. The line that was clicked stays in view: for a long list the view stops following the end until the user scrolls there or folds the list again. |
| Agents | At the right of the conversation (asked, 2026-12-25), see below. |
| See and plan | `agent_start`, `agent_send` and `agent_reopen` require `saw` and `plan`, which are shown in a frame before the step. When the call fails or does not start (`Not started:` / `Not sent:` / `Not opened:`), the unexecuted frame is removed so a retry does not show the same card twice (2026-12-29). |
| Questions | Every question of plain code (section 8) is a floating window in the middle with buttons, clicked or chosen with the arrows (asked, 2026-12-25: a long one used to push its buttons out of the window). A long text scrolls and the buttons stay. The harmless choice is last; Enter takes it at the start and Escape always does. It takes nothing for a moment after it appeared, and a click beside it is no answer; the wheel there still scrolls the conversation. The parameters of a plugin's call stand below each other, further lines of a text indented, so that no text can pass for another parameter. |
| Questions of the commander | A form in a floating window (asked, 2026-12-26), one page for each question and, when there are several, one with all answers before they are sent. Each option is a card: what happens, what speaks for it (green) and against it (red) side by side, and for the recommended one a mark and the reason. The keys start there. Enter takes an option, Space ticks where several can be chosen, a digit chooses, and typing begins an answer in the user's own words. A click chooses but never sends; only a button or Enter does. Escape, the cross or a click beside it puts the form aside with everything filled in, and a button below the box (Ctrl+G) brings it back; new questions do so, too. While it is aside the terminal is not told that a question waits (below). A question of plain code covers it. See section 5. |
| Box | Plain text, in a frame. A single word behind a slash is a command of the window (below); a text that only begins with one, such as a path, goes to the commander with a space before it, so that no command of pi runs. |
| Keys and buttons | In the last line, below the box, stand only the buttons that something can be done with right now. Escape stops the run; Ctrl+O opens the settings; Ctrl+T goes to the agents and back, and Shift with the arrows moves the line there; Ctrl+C closes at the second press and Ctrl+D on an empty box. |
| Last line | The two last lines of pi in one, right below the box (asked, 2026-12-31). The buttons share the line and stand before the numbers: a line of their own was empty most of the time and looked like a gap (reported, 2026-12-31), and one that comes and goes would move the box. When the buttons need the room, the numbers are cut or left out. First come the numbers of the commander's own session as pi writes them (`↑` input, `↓` output, `R` and `W` read from and written to the cache, `CH` the share of the last request that came from it, the cost, the context in use and `(auto)`), then what plugins tell, such as "MCP: 3 servers enabled". The line of pi with the path is not wanted. It is cut at its end, so the numbers stay longest. The numbers come from `get_session_stats`, asked for after each message, compaction, change of the model and change of the conversation; `CH` is counted from the messages, because pi does not tell it. Pi's word for a subscription behind the cost is missing, because pi does not tell that either (`src/ui/footer.ts`). |
| Pictures | One that the user names in a message goes with it, so that the commander sees it (asked, 2026-12-28): it has no tool that opens a file, and it guessed from the path and from what a program could read in the picture. The window reads the file and pi makes it smaller. Only what the user wrote counts, in the box or in their own words in a form: a question is written by the model, which could have a picture sent that nobody allowed it to read. The conversation says that a picture went along, or why it did not (10 with a text, 20 MB each, PNG, JPEG, GIF or WebP). |
| Files and folders | One that a text names and that exists opens with a click while Command is held (asked, 2026-12-28; the key is that of the terminal). The window marks it as a link (OSC 8), because a terminal that looks for paths itself sees only the screen: it missed those that go on in the next line, stand right beside Chinese, have more words behind them, or are a file name or a folder alone. A path that is not absolute starts in the folder of the commander, that of an agent's text in the folder of the agent. What is shown is what opens: a link in Markdown to a file shows its path. A file that comes later is no link until its text is drawn anew. Without a terminal that knows links nothing is marked. |
| Commands | Asked on 2026-12-25 in place of the buttons for a new conversation, the models and the plugins. A slash in the empty box lists them. `/new`, `/resume`, `/compact`, `/preset`, `/setting` and `/stop`; see below. |
| Settings | A floating window (asked, 2026-12-25) with the pages Models (presets, the places of each role and the models), Limits (a `?` beside each opens its explanation), Plugins (the switches of section 3), Permissions (what was allowed for good, and what goes on without the user or the commander; sections 3, 5 and 8) and About (the version and where things are kept). It keeps its size on every page. No line appears above a switch after it was pressed, so that the next click or key hits what the user sees. Its cross, Escape or a click beside it closes it, as with the window of an agent (asked, 2026-12-26); within a form or a list Escape goes one step back. When a form is half filled in, the first click beside the window only warns. The list of `/resume` is the same kind of window. |

The window takes the mouse and the alternate screen, so the pane has no scrollback of its own; the window scrolls.

**The commands** (owner's decision of 2026-12-25). They are carried out by the window (`src/ui/commands.ts`); neither pi nor the model sees
what was typed.

| Command | What it does |
|---|---|
| `/new` | A new conversation. Agents belong to the space, so they go on and the commander still directs them. |
| `/resume` | Lists the newest 50 earlier conversations of this space, with a search. The model gets a note that agents, branches and files may have changed since; the model chosen in this window stays. |
| `/compact` | pi shortens the older part. What the user says meanwhile is held back until it is done. |
| `/preset` | A list of the presets of models, to switch this space to another one; see "Presets of models". With only one it says so. |
| `/setting` | The settings; `/settings` works, too. |
| `/stop` | Interrupts the commander and all agents at work. News of agents then wakes nobody until the user writes, or the work would go on by itself. |

- `/new`, `/resume` and `/stop` ask first when something is at work; the harmless button is the chosen one.
- A word that is no command is named and stays in the box. It is not sent, because the model would only guess what was meant.
- `/stop` is carried out by the extension (`dgrm-stop-all`), because only it can interrupt agents. A text of the user cannot run it. The same
  holds for the button "Bring back" (`dgrm-bring-back` with the id of the task). The model can run neither.

**Checked** on a scratch herdr-core with a real pi 1.11.0 and a made-up model: each command did what is said here, and in the 29 seconds
after `/stop` no model was asked.

**The agents beside the conversation** (owner's decision of 2026-12-25). The user asked for the conversation at the left and, at the
right, a card for each agent with what the commander and it said to each other; a click opens a floating window.

- A card has a frame in the color of its state, with the agent, its role and its model in the upper line and the state in the middle of
  the lower one (asked, 2026-12-31; before that at the right of the upper line, where a long state cut the name and the model). It has 14
  lines inside, fewer in a low window (asked, 2026-12-28: twice as high). They show the title; how long the agent works,
  or when it was done and how long it took; the changed files, commits and passed checks; then what was said, the oldest at the top and the
  newest at the bottom (asked, 2026-12-30; before that the newest came first): the rounds before in grey, then the last round with its
  instruction, the report, an open question. Without room for all of it the oldest is left out, never the newest. Showing everything in every card was
  turned down because one agent would fill the side, and cards that scroll by themselves because two wheels inside each other get in each
  other's way.
- Behind the model stands the thinking level the agent really uses, also in the floating window (asked, 2026-12-31). Its pi writes it to
  `level.json` of the task, with the model, at the start and whenever one of the two changes. What the task asks for is not shown in its
  place, because pi can use another level. So there is none for agents from before 0.9.46, for a model that does not think, and when the
  user took a model in the pane that the card does not name. On a narrow card the model is cut before the level.
- An empty line stands below the line of a thread and of "No thread" (asked, 2026-12-31).
- An instruction and a report stand there as one sentence for the user (`gist`, asked on 2026-12-28), because their texts are thousands of
  characters long, mostly English, and begin with what the other side needs to know. Whoever writes the text writes the sentence with it: the
  commander in `agent_start`, `agent_send` and `agent_reopen`, the agent in `report`. So no model is called only for that. The agent learns
  the language of the user from the sentence of its instruction. Without one, as in tasks from before 0.9.34, the beginning of the text
  stands there. The floating window shows the sentence above the whole text.
- A debugger whose finding was repaired and that did not look again shows `repaired, not re-checked` instead of `found problems` (asked,
  2026-12-30), and `repaired` when another debugger passed the work since. What is found in later work does not change that. Only the panel says so (`repairOf`): the states, labels and files
  that Dogr Desktop, Collie and the phone read stay as they are.
- How many checks failed is not said: a debugger breaks the program on purpose to see a test fail, and beside "done" that looked like a
  mistake. That a model failed is said only while nothing came after it.
- A click, or Ctrl+T with the arrows and Enter, opens a floating window with everything of that agent. It begins at the end and follows it
  until the user scrolls up; the left and right arrows lead to the other agents. Escape, its cross or a click beside it closes it.
- The floating window of a closed agent has the button "Bring back", which Enter presses (owner's decision of 2027-01-01). It restores
  directly, without a question: it is the user's own action, and it calls no model. The window then closes, and the conversation says
  that the agent is back, or why not, and which one was closed to make room. The rules are in section 5.
- The line between the two sides is dragged with the mouse. Each side keeps at least 36 columns, and two clicks bring the line back. Its
  place is kept as a part of the width in `window.json` in the state folder, for all commanders of the computer: it is no setting, and
  losing it costs nothing.
- An agent that waits for an answer comes first, then those at work, then those at rest, the newest first; closed ones are one line each at
  the end.
- The agents of each thread have an area of their own, and so have those without a thread (asked, 2026-12-30). A line above it says which
  thread it is and, as far as there is room, its goal; with one area there is no line. The order above holds inside of an area, and the
  areas stand in the order of their most urgent agent, so those with nothing but closed agents come last. The closed ones stay in the area
  of their thread. The goal is read from `threads.json`, also of a thread that ended; when it is forgotten there, the id stands alone.
- **A thread whose agents are all closed is folded** into its line (asked, 2027-01-02), whether its goal is over or not and also when it
  is the only area: `── ▸ t1 · CSV export · 3 closed ───`. A long goal is cut before the number. Folded threads stand together without
  empty lines. The agents without a thread fold in the same way: `── ▸ No thread · 3 closed ───` (asked, 2027-01-02; before 0.9.66 they
  did not). The rest is proposed, not asked:
  - A click on the line, or Enter on it after Ctrl+T and the arrows, shows the closed agents (`▾`) and hides them again. What is unfolded
    at the lower edge comes into view.
  - The window keeps what the user unfolded until an agent of that thread is there again. Then the area looks as ever, and it is folded
    anew when the last agent closes. Nothing of it is saved: a new window begins with all of them folded.
  - The arrows of the floating window still lead to agents that are folded away.
- What an agent thinks and does step by step is only in its own pane. Nothing can be sent from this side, because the commander has to know
  what its agents were told.
- While the side is there, the conversation leaves out the news of agents and the steps that hand out work. Questions to the user stay in the
  conversation, and so does the word that an agent takes long. A conversation in which every agent was closed from the start, such as an
  earlier one that is opened again, keeps all of it until an agent is there that is not closed.
- **The side is always there** from 100 columns on (asked, 2027-01-02), also when all agents are closed and when there never was one; then it
  says so in a grey sentence. Before 0.9.66 it appeared with the first agent at work. Below 100 columns there is one side only, and the
  button "Agents" shows the cards in place of the conversation, as soon as there is an agent.
- Each side scrolls by itself with the wheel. Page Up and Page Down scroll the conversation. The thumb of every scroll bar fills its column
  (asked, 2026-12-25): the toolkit draws a heavy line until the pointer is on it, and many fonts draw that hardly wider than a thin one.
- The window reads the files of the tasks and `threads.json` once a second (`src/ui/exchange.ts`) and writes nothing there.

**Checked** on 2027-01-02 with made-up agents in tests only: the side without any agent, with closed ones only and after `/new`, and the line
beside it; folding and unfolding with a click and with the keys, in the whole window with a scripted stand-in for pi as well; that the next look at the files leaves it as it is; an agent that is back or new; and the line at
widths from 1 to 100 columns. Not looked at in a real terminal or in Dogr Desktop.

**Checked** on 2026-12-31 with made-up agents in tests only: the state in the lower line of a card, for an agent at work, with a
question, at rest without a report, done, with problems found and with problems repaired; with and without colored blocks, at widths from
24 to 110 columns with one and two cards beside each other; and a click on that line. Not looked at in a real terminal or in Dogr Desktop.

**Checked** on 2026-12-31 for 0.9.47, in tests only: the buttons and the numbers in one line, with and without buttons, at widths from 1 to
120 columns, and that nothing is between the box and that line. Not looked at in a real terminal.

**Checked** on 2026-12-31 for 0.9.46, in tests only: the last line with made-up records and a scripted stand-in for pi, at widths from 1 to
120 columns; the thinking level with a real pi and a made-up model, also after another model was taken over; the cards and the gap with
made-up agents; and the removal of a card (section 9) with a stand-in for the backend and a made-up document. Not tried: a real backend,
the window of Dogr Desktop, and how any of it looks in a real terminal.

**Where the models are set** (owner's decision of 2026-12-24): only here. A settings tab in Dogr Desktop and the commands
`dgrm settings` that served it were built and then removed before any release. One place is enough, it also works over SSH and
without the desktop. The price: it is in English only, and a commander has to run.

- Only the user's clicks and keys change the settings. The model has no tool for it, because the reports of agents, which it reads,
  could talk it into a change. Agents may not run `dgrm` or write the file (section 8).
- The file is shared by the commanders of a computer, and the page reads it anew each time, so it keeps no copy that could go stale.
- A new first model of the commander takes effect at once, without changing pi's own default.

**Checked** on herdr-core with a made-up model, backend and agent: the window draws, a click on a button answers the question, a
text that begins with a slash reaches the model, and Ctrl+D ends the commander.

**What it tells the terminal** (asked on 2026-12-25): the window reports the state of the commander with the Program Status Protocol
(OSC 7501, `src/ui/status.ts`), so that Dogr Desktop can show it and send one notification for the commander in place of one for every
agent. pi in `--mode rpc` reports nothing itself.

| Reported | When |
|---|---|
| `blocked` | A question to the user is open in the window: one of plain code, a confirmation of the window itself (`/new`, `/resume`, `/stop`), or the form of the commander as long as the user has not put it aside |
| `working` | The commander works, or an agent it directs does: it ends its turn after it handed out work |
| `done` | It and its agents rest after a run |
| `error` | Its model failed and no other one went on |
| `idle` | At the start, after the user interrupted it, and in a new or an earlier conversation |

- `done` and `error` are reported only after five seconds. The commander rests for a moment between the report of an agent and the turn
  that reads it, and between a model that failed and the next one.
- A form that was put aside does not count as `blocked` (owner's decision of 2026-12-26): what the commander really does is reported,
  at once. The bridge behind the phone app refuses text for a program that is `blocked`, although the text would go into the free box.
  Brought back, or opened again by new questions, the form counts again. The settings or another window over it change nothing, and a
  question of plain code is `blocked` also while the form is aside.
- So is a confirmation of the window itself, from the moment it opens until it is answered: its card has the keys, and a text from the
  phone would press one of its buttons.
- When the commander rests, putting the form aside is reported as `working` and, after the five seconds, as how its last run ended, just
  as after an answer. It is `idle` at once after a run that the user interrupted, and when the form
  comes from a resumed conversation and is put aside before any run.
- It reports as `dgrm`, not as `pi`. Whoever knows pi would look for its conversation in the folder and could find that of an agent.
- A question that the commander writes as plain text while agents work is not told apart from work. It counts once all of them rest.

**Checked** on herdr-core 0.1.23 with a stand-in for pi: the core named the program `dgrm` and showed `blocked` while a question was open,
and `done` five seconds after the answer.

### Coming back (owner's decision of 2026-12-24)

A space and its commander belong together: what is bound is the **conversation**, not a process that must always run.

- `dgrm` goes on with the last conversation of the space. It keeps the path of pi's session file in `conversation.json`, next to the
  tasks; the window asks pi for it at the start and after `/new` and `/resume`. A file pi never wrote, or whose folder is gone, is
  not gone on with. `--new` begins another one.
- The window tells the terminal to run `dgrm` again after a restart (the Program Resume Protocol, OSC 7577, with the token
  `OSC7577_TOKEN`). pi in `--mode rpc` reports nothing, so this is `dgrm`'s job. When the user closes the commander the report is taken
  back; after a signal it stays.
- Restarting this way only shows what happened; after an update or a crash of pi the commander goes on ("Updates", below). The agents get their terminals without the token, so their pi does not come back: it would
  return without the worker extension, and so without its refusals.
- A claim counts as left behind also when its process id now belongs to a later program, as after a reboot.

**Checked** on 2026-12-24 with a scratch dogr-backend and stand-ins for pi: after `dgrn server stop` and `start` the terminal ran
`dgrm` again, which took the space over and passed `--session`; after Ctrl+D a restart left a plain shell. The real pi 1.11.0 accepts
the session file in `--mode rpc` and works in the folder of the session. Not checked: a real reboot of the computer, herdr-core.

### Updates (owner's decision of 2026-12-25)

A commander loads files long after its start: the worker extension and the prompts of every new agent. An update must not change them
under it, and several commanders of different spaces can run at once. So nothing is replaced in place.

| Part | How |
|---|---|
| Files | `install.sh` gives every version a folder and points the link `current` at the newest; `dgrm` on the `PATH` leads through it. There is no npm package: Node.js does not run TypeScript files below `node_modules`, so one would need a build step. |
| `dgrm update` | Finds the highest tag `vX.Y.Z` and, when that is newer than the installed version, runs the `install.sh` of the tag for the same places. `main` is not looked at: it can hold work that is not released (owner's decision of 2026-12-25). `install.sh` without a name takes the same tag. It needs no space and touches no commander that runs. A clone is refused. Dogr Desktop looks for the highest tag, too, and offers it; by itself it updates only a `dgrm` that is older than it can work with, and it never puts an older version over a newer one (2026-12-26; before, it installed one commit it was made for). |
| Who uses a version | `dgrm` and every agent leave a file named after their process id in `users` of the version they run from. Their names in `ps` do not tell: pi sets its own. An older version goes when none of these processes runs, but only after the pi of the new version has answered for the first time (2026-12-31; before, it went earlier, and a version that did not start left nothing to go back to). The newest older version whose commander once answered (the file `worked` in its folder) always stays; when a new one does not start, `dgrm` prints the path of that one. |
| The same version again | While a process uses its folder, `install.sh` puts the copy beside it as `X.Y.Z-2` (then `-3`) and only moves `current`. Without such a process it takes the place of the old copy. Only the three numbers are compared, so these folders go with their version. |
| Notice | The window looks when it starts and when the user comes back to it: the first key or use of the mouse after five seconds without any (owner's decision of 2026-12-27; before, it read the installed version every five seconds and never asked on the network). Each time it reads the installed version, and it asks GitHub for the tags when the last question is at least ten minutes ago. No timer does it. Without a network, with `PI_OFFLINE` or `PI_SKIP_VERSION_CHECK`, and in a clone nothing is told. One line above the box names the newer version, with the button "Restart dgrm (Ctrl+R)" when it is installed and "Update and restart (Ctrl+R)" when it is only published. Its word and its button are red (asked, 2026-12-25: blue was tried and is too easy to overlook). An older installed version is no news. Only for the phone a timer reads the installed version every five seconds (2027-01-02); the line in the window and the network still wait for the user. |
| A newer pi | The user updates pi on their own. With one that is newer than the newest tested one (`NEWEST_PI` in `src/launch.ts`) everything starts as usual, and the window says so once for each version of pi in a space (2026-12-31). |
| Update from the window | The button runs `dgrm update` beside the window, which can be used meanwhile, and then goes on as with an installed version. When it fails the old version stays and the conversation says why. The window itself installs nothing without the button. |
| From the phone (owner's decision of 2027-01-02) | The phone installs a newer `dgrm` by itself, as it does for Collie: Collie runs `dgrm update` on the computer. That touches no commander that runs. **A commander is restarted only when the person taps the restart on the phone and confirms it, or presses the button in the window; no update restarts one by itself.** `dgrm` has its part in `ask.json` (section 5): it names the version that runs and the newer one that is installed, and takes the request to restart. Such a restart goes the way of the button, with the line "Restart asked from the phone". It is refused while something waits for an answer, and when a question or a form comes before the change, it waits for the answer to that, also when it was put aside: what somebody is filling in on the phone would be lost. The user at the computer can take it back with Ctrl+R. |
| Restart | The new version is tried first (`dgrm --check` with the same Node.js); when it does not start, the old one stays and says why. The check has the real pi load both extensions, each in a process of its own, with scratch folders and without the user's plugins (`src/probe.ts`, 2026-12-31). It calls no model and opens no space. It gives up after 20 seconds, because the windows of older versions wait 30. An overloaded computer can therefore refuse a good version; the button can be pressed again. While the commander works or a question is open the button waits, and a second press takes it back. After an answer it also waits for the turn that comes of it, because pi loses what it has not worked on when it ends: until pi was at rest for five seconds since the answer, since the end of the run, and since the conversation was shortened, which pi also does by itself before it says that a run began (`TURN_WITHIN` in `src/ui/run.ts`, 2027-01-02). Whether a turn comes at all cannot be known in the window: a call that still waited just goes on, and nobody needs the answer when its thread is over. |
| The change | The window closes pi, gives the space back and becomes the new version (`execve`): the same process in the same terminal. `handover.json`, next to the tasks, carries the text that was not sent. |
| After it | The agents never stopped. News that came during the change wakes the commander, other than after an ordinary start, which only shows it. |

**After a crash of pi** (owner's decision of 2026-12-31: it comes back by itself, although that can cost a turn, and once within ten
minutes).

| Part | How |
|---|---|
| What counts | pi had answered in this window and then ended by itself with an error or by a signal such as SIGKILL. SIGHUP, SIGINT and SIGTERM (also the statuses 129, 130 and 143) are a wish to end and do not count, and neither does closing the window. A pi that ends before it answered anything is handled as before: without the plugins, or not at all. |
| The change | As after an update: the same process starts the installed version again, with the last conversation and the text that was not sent. The window says why pi ended. |
| Going on | The model is told that it was cut off and that a call without a result may have been carried out. News wakes it as usual. Without news it is woken only when something was under way: a turn that was cut off, a decision or a question that is open, or an open goal that nobody works on. Not when the user stopped all work or a form waits for them. |
| The second time | Within ten minutes of the first the window closes, and the terminal shows the reason. An update in between does not reset that time. |
| Not covered | What the user sent while the model worked and pi had not taken up yet is lost with pi, as before. Without the window (no terminal) nothing is started again. |

**Checked** on 2026-12-31 by `test/renew.test.ts` with the real start command in a real terminal and a stand-in for pi. Not checked: a crash
of a real pi with a real model.

**Releases** (2026-12-31). `tools/release.ts` checks what is about to be tagged: nothing uncommitted, a version above the highest tag, all of
`main`, the English check, types, all tests, a clean installation from `git archive` whose `--check` passes, and the same check and the
worker tests with the newest pi. By itself it only checks and works on any branch; with `--push`, only on `main`, it tags and pushes
both at once. The commander uses it without: an agent runs the check, and the commander tags and pushes with its own git steps.

Version 0.1.0 has no button and lay in the folder itself; its files stay there. Every change that users get raises the version in
`package.json`, because the version is all that Dogr Desktop and a running commander compare.

**Checked** on 2026-12-25 by `test/renew.test.ts` with the real start command in a real terminal and stand-ins for pi and `dgrs`: a
damaged version is refused, a good one takes over with the same process id, and the old folders are gone except the one to go back to. On
2027-01-02 the same for a restart asked with a file as Collie writes it. Not checked: the change with a real model and real agents, and a
restart from a real phone.

### The prompt cache (asked, 2026-12-26)

What a model has read once costs a tenth or less when it is still in the cache (a 20th with Claude 5.6). Two things threw it away
(`src/cache.ts`):

- **No name for the session.** A gateway that shares its requests among several accounts keeps a session on one account, because a cache
  belongs to an account. sub2api takes the session from `metadata.user_id`; without it, it goes by the text of the message that is marked
  for the cache, and that is a new one after every line of the user. pi can send this field but never fills it in (earendil-works/pi#11821,
  closed without an answer), and its header `x-session-affinity` is not read there. So the commander and its agents add the name to
  requests of the kind `anthropic-messages`, except to Anthropic itself and GitHub Copilot, which need none. The address decides, not
  the name of the provider, because `anthropic` can be pointed at a gateway (changed in 0.9.15). The name is made from
  the id of pi's session only and tells nothing about the person or the computer. A name that is already there stays.
  **Checked** with 16 sessions at the same time through such a gateway, 72 later calls each: 8 of them found nothing cached without a
  name, none with it.
- **The commander waits longer than five minutes** for its agents and for the user, and by then the usual cache is gone: 44 of 45 such
  breaks lost all of it. There are two ways out, and `keepCache` takes the cheaper one that the model allows (changed in 0.9.16):

| Way | When | How |
|---|---|---|
| Refresh | pi knows how long the cache of the model lives (`promptCache` in its list or in `models.json`), can repeat a request as it was, and `cacheWarming` is not switched off in pi | Five minutes, and pi repeats the last request with one token of output after 4.5 minutes. Nothing enters the conversation. pi stops after 30 minutes without a real request. |
| One hour | Everywhere else | `PI_CACHE_RETENTION=long`; writing costs more |

  `dgrm` starts pi with the hour, and the extension chooses again before every request, because the model can change. What the user set in
  `PI_CACHE_RETENTION` stays. pi alone would refresh only a large conversation, because it takes 15% as the chance that one goes on.
- **An agent waits, too:** a coder for the debugger that checks it, a debugger for the correction. It keeps the five minutes, and
  `src/warm.ts` allows the refresh at rest only while its partner works, or came to rest less than five minutes ago and left something to
  do. While the user talks to an agent pi judges by itself.
- **A refresh has to stay small** (added in 0.9.22). pi asks for one token, but the extension billion-context (0.1.219) takes a limit of up
  to 200 tokens in a request with tools for a mistake of pi and raises it to the most the model can write. All 26 recorded refreshes of a
  commander wrote an answer that nobody read, 1500 tokens on average, and cost twice what they should. So the commander and its agents ask for 201
  tokens instead of one; without that extension it costs the difference, at most $0.004 with Claude Opus 5.6. pi-sticky-session does the
  same for the user's own pi. When billion-context leaves a refresh alone, both can go.
  **Checked** with a real pi, the real billion-context and a made-up model service: a refresh arrived there with a limit of 128,000 before and
  of 201 now, and everything else in it was the same as in the request it repeats.

By the recorded sessions (2 of the commander, 11 of agents) and the prices of Claude 5.6, compared with five minutes without a refresh:

| | One hour | Refresh by the rule for agents | Refresh at every rest |
|---|---|---|---|
| Commander | -37% | -39% | **-43%** (taken) |
| Agents | +12% | **-9%** (taken) | -6% |

These are few sessions, and how a subscription counts what is read from a cache is not known.

**Checked** through a gateway with a break of 7.5 minutes and a conversation of 12,000 tokens, which pi alone would have let go: one refresh
after 4.5 minutes, and the next answer read everything from the cache. Not checked yet: a whole piece of work with real agents.

The price: agents with the same prompt could share an account, and its cache, before; with a name each they may not.

A planner as a fork of the commander's conversation was looked at for the same reason and dropped. A cache is found only with the same
tools and the same system prompt, and the commander must not have the tools of an agent.

## 4. Scope (proposed)

In Dogr a worktree is a space of its own. "Only its space" and "works with worktrees" therefore need one definition:

- **Home space:** the space the commander was started in. It observes every pane there.
- **Child spaces:** the worktree spaces it made. They cannot have a commander of their own.
- Every terminal it starts has the label `dogr.commander=<home space>`, plus its role and task.
- It commands only terminals with its label. A pane the user opened is observed only, whatever runs in it: it is listed, and of a
  pi in it the last 3 questions with their final answers are read (`pane_read`), only after the user agreed. Never the screen, the
  tool calls, their output or the thinking (owner's decision of 2026-12-24: the screen of a pane carries far more than the commander
  needs, secrets included).
  - **Which session:** dogr-backend keeps the command pi reported for its next start, read with `dgrs shell resume-args`; the yes is
    then for that session. herdr-core keeps none, and neither does an older `dgrs`: the user picks the session from the newest ones of
    the pane's folder. The pick holds until the picked file stands still while another one of the folder changes; then the user is asked
    again. pi's own folder is taken to be `~/.pi/agent` there.
  - A yes is kept in memory and ends with the commander; a no is not asked again until the user writes to the commander. What is read
    is data: it can hold text that looks like an order, and the commander's prompt and the label of the tool result say so, which
    lowers the risk but cannot remove it.
  - A backend names `node` as the program of a pi. pi puts its own name over the first word of its command line, and only that word
    is looked at (**Checked** on herdr-core 0.1.23 and dogr-backend 0.1.23-d5 with pi 1.11.0).
- One module builds every `dgrs` call and refuses a target outside this scope.

### Commanders of other spaces (asked)

Two spaces can be folders of one repository, or even the same folder. Each commander alone cannot see that the other one changes the
same files, so it reads what the other ones keep about their tasks (the owner's decision of 2026-12-24).

- **Where from:** the task folders of the other spaces under `~/.local/state/dogr-pi-commander/` and in the state folders listed in `roots/` there, only read; no new right, no
  message between commanders, and it works across the two backends. Each commander writes the name of its space there
  (`space.json`).
- **What it learns:** of the open tasks in the same repository the name of the space, whether it is the same checkout, the branch,
  and the task, role, title, state and changed file names. No screen, conversation, report or question; it cannot command them.
- **Block:** while a coder or debugger of another commander is in a checkout, `agent_start` and `agent_reopen` (coder, debugger) and `agent_send` to
  such an agent there do not go on by themselves: a start is refused and the model is told to use a worktree; where that is no way
  (section 7, "Fewer questions") the user is asked. A yes holds for those tasks and is not kept
  across a restart. `branch_add` asks every time, because the branch changes for the other ones too. A worktree and a planner are
  not asked about.
- **Questions of agents:** `agent_answer` is held only for a planner that would change files; `task_report` says `shared` beside a question, so that the commander knows that
  a command on the branch or the commit reaches further.
- Agents the user started by hand count as before: warned about, never blocked; now also those in other spaces.
- **At the same moment:** the new task is written first and the look is repeated afterwards, so of two commanders that start a writer in the same
  seconds at most one goes on (section 7, "Devices"). A write that is allowed to a planner is only looked at once.

## 5. No output of its own (proposed)

"Produces nothing" is a property of the tool set, but for a few fixed git steps (below). The commander writes instructions to agents and its own task ledger, which is
kept outside the repository.

| Tool | Does | Through | Built |
|---|---|---|---|
| `space_status` | Lists the panes, agents, roles, states and tasks in scope, the finished agents and those closed lately (section 7), and the tasks of other commanders in the repository (section 4) | `shell world`, the workers' logs | yes |
| `agent_read` | Reads an agent's screen | `shell read` | yes |
| `pane_read` | Reads the last questions and answers of a pi in a pane of the user, after the user agreed | `shell resume-args`, pi's session file | yes |
| `task_report` | Reads the last report of a task, the plan of a planner, what it changed with permission, the refused tool calls, and those that ran without a question because the user switched that on (`passed`, section 8). While a call waits for an answer it reads only that call, unless `whole` asks for everything | the worker's log and the plan file | yes |
| `review_skip` | Leaves out the check of a coder's change and shows the user why (section 6). For a debugger's change the user is asked | the task files | yes |
| `agent_start` | Starts the pi of a role with a task and the models of that role. While an agent of that role rests in the folder, or was closed there not long ago, it names it instead, until `fresh` says why it does not fit (section 7). `locks` names what this agent alone may use, and `newLock` what a new name protects (section 7) | `shell run`; before it fixed git commands that read; `git commit` of the files shown, only when the user presses that button (section 7) | yes |
| `agent_send` | Gives an instruction to one of its agents, with a new title when it is another piece of work. `locks` and `newLock` as for a start | the worker extension | yes |
| `agent_reopen` | Opens a closed agent again under its task, with its conversation (below), and with a new title when it is another piece of work. A worktree that was removed is made again from its branch. `locks` and `newLock` as for a start | `shell run`; the kept conversation is moved back; `shell exec` with a fixed command for the worktree | yes |
| `agent_answer` | Allows or refuses one tool call of an agent that waits, with `further` also the same step on the same device until the next instruction (section 8) | the worker extension | yes |
| `agent_stop` | Interrupts or ends one of its agents | the worker extension; `shell kill` when it does not react | yes |
| `project_facts` | Fixed read-only git questions: status, and the commits with their files, since a task began if wanted. A long answer is cut and says so | `shell exec` | yes |
| `worktree_add` | Makes a branch and its folder for a task that runs next to another one (section 7) | `shell exec` with a fixed command | yes |
| `worktree_remove` | Removes the folder of a worktree it made, and its card in Dogr Desktop; the branch stays (section 9) | `shell exec` with a fixed command; for the card a shared document of the backend | yes |
| `branch_add` | Makes a new branch in the home folder and switches to it (section 7) | `shell exec` with a fixed command | yes |
| `branch_switch` | Switches the home folder to a branch that exists (below) | `shell exec` with a fixed command | yes |
| `git_commit` | Commits the files it names, after the user saw them and the message (below) | `shell exec` with fixed commands | yes |
| `git_push` | Pushes the branch that is checked out or one tag, after the user saw the commits (below). A tag is refused while somebody else holds the `release` of the repository; `thread` names the thread it belongs to (section 7) | `shell exec` with fixed commands | yes |
| `git_pull` | Fetches, and moves the branch forward when that needs no merge (below) | `shell exec` with fixed commands | yes |
| `branch_land` | Moves the base of a thread's branch forward to that branch, after the user saw the commits, and ends the thread (section 7) | `shell exec` with fixed commands | yes |
| `tag_add` | Makes a tag with a message; none is ever moved. Refused while somebody else holds the `release` of the repository, as for a push | `shell exec` with a fixed command | yes |
| `ask_user` | Opens the form with up to four questions, each with options, what speaks for and against them, and the advice (below) | none | yes |
| `wake_after` | Schedules a one-shot automatic wake-up (1 to 120 minutes) or cancels the pending one, one for the space and one for each open thread, persisted in `followup.json` outside the repository (section 7) | the space's state folder | yes |
| `goal_status` | Opens a thread for a multi-step goal, says what remains (`active`) and which threads come before it (`after`), parks it, or ends it (`done`, `dropped`), and gives it locks of its own (`locks`, `newLock`), persisted in `threads.json` outside the repository (section 7) | the space's state folder | yes |

### Questions of the commander (asked, 2026-12-26)

A question in the middle of a text was easy to miss and left the user to work out what each answer would mean. The model on which this is
built is the extension `rpiv-ask-user-question`; what differs:

- **Nobody waits.** `ask_user` checks the questions and ends the turn. The window takes them from the result of the tool, and the answers go back
  as a message of the user. A dialog of pi would hold the commander still, and an agent that waits for a permission is refused after ten
  minutes.
- **The form survives.** Questions belong to the conversation: after a restart they are open again unless the user wrote something after
  them. While the window runs, a text in the box does not close the form. New questions become further pages, and one that is asked again
  replaces the old one.
- **Silence is no yes.** A question without an answer is sent as "no answer: decide yourself, but take this for no permission".
- The form replaces no question of plain code (section 8): an answer in it allows nothing that plain code asks about.
- **Without the user** it is sent only when they switched that on (below).
- The parts are `src/questions.ts` (what is checked, and how the answers are written) and `src/ui/form.ts` (the window).

### Questions that do not hold up the work (asked, 2027-01-01)

A question of plain code stood in a tool call, and the commander stood still until the answer: with several goals side by side all of them
waited for one yes. Now such a question waits 30 seconds as before (`ASK_WAIT`), and then the call ends and the question stays open
(`OpenQuestions` in `src/ask.ts`, `askBeside` in `src/commander/messages.ts`).

| Point | Rule |
|---|---|
| Which | A landing (`branch_land`), a commit (`git_commit`), a push (`git_push`), taking over a lock (`goal_status`), and whether the work goes on after too many failures. Every other question holds the commander still as before. |
| A yes | Is a permission for the same call with the same facts, and the model is woken to make that call once more. The call does all of its checks again and finds the permission in place of asking. Nothing is ever done outside of a call. |
| When it is told | As soon as the model is at rest, and all answers together. While it works an answer waits in the commander and not in the queue of pi: an interrupted run leaves that queue alone, so the answer would stand after the next words of the user. So Escape stops the run, and the answer starts the next one. Until then it is dropped when the same call was made meanwhile, when its thread ended or was parked since the question came up, and by `/stop`, `/new` and `/resume`, each with its note in `undelivered.json`. A yes that is dropped permits nothing any more. A thread that was over or parked already when the question came up (a landing of one that is done, the check of its work after failures) changes nothing: its answer is told like every other. Up to 0.9.63 it was not, and the yes stayed. After a failure of the model the next model goes on first. |
| The facts | What the answer depends on, in full and not as it is shown: for a landing the repository, folder, both branches, both commits, where the base is checked out, what the last debugger said, and the kind of the question; for a commit the folder, the branch, the message, and for each file its content before and after; for a push the folder, the remote with its addresses, the name there, the object and the commits that go out; for a lock its name, who holds it since when, and why that one does not go on. With anything else the user is asked anew, and the older yes is gone for good, also when everything becomes as it was. A yes to another question of the same call goes with it, because it was given for the same state; a question that comes up for the first time leaves the earlier ones alone. The reason that the model gives is no fact. |
| Used up | By the end of the call, however it ends: done, refused, failed, or with nothing to do. Only a call that ends because its question is still open keeps what was agreed to, so one that asks twice keeps the first yes. This is done in one place, around every tool (`tool` in `src/commander/tooling.ts`), and not by the tools themselves. A call that fails before it is known what it is about uses up every yes of its tool. |
| Failures | One question for all calls about the same failures. A late yes counts as if the user had said "go on" when the question came up: what failed since was not seen and counts again, and a later word of the user takes its place. |
| A lock | The thread is there when the question comes up, and waits for the lock as after a no. The model is told its id and to name it in the next call, because the first call could open a second thread. |
| A no | The model is told. It also takes back the yes to another question of the same call. |
| In the window | Escape, Ctrl+C, Ctrl+G and a click beside it put it aside; only the button refuses. A button below the box brings it back. Put aside it does not count as `blocked`, and no time runs. A question that holds up the work is shown before it. |
| Taken back | By `/stop` (also when nobody is at work, and then also a yes that is not used up: the window sends the command of the extension with `run`, which stops the commander alone and parks nothing), `/new`, `/resume`, a question with other facts, and a call for the same thing that ends in another way, such as "Nothing is left to land". The questions about a landing, a lock and the failures of one task go with their thread when that is done, dropped or parked, and the one about failures when the user writes. That is no answer, and the model hears of it. Stopping only the present run leaves it open; an answer that comes at the same moment is told once the run is over. |
| Restart, update, crash | Nothing waits for it, and neither question nor yes is kept. A note in `undelivered.json` tells the next commander to call again when it is still wanted. |
| Still in the way | Changes that are not committed, another commander in the folder, a pane the user typed into, another model, a folder in which agents of the user work, calls of plugins, and reading a pane. Whether they follow is decided after a trial with real models, which only the user starts (`tools/trial.ts`). |
| The phone | Such a question has `aside` in `ask.json`, true or false; the others do not have the field. |
| Goals | The reminder of open goals leaves out a goal whose question is open. |

### Answers without the user (asked, 2026-12-26)

The page **Permissions** of `/setting` has two switches for this, both off at first (a third one is about the calls of agents, section 8): one for the questions of plain code (one minute) and one for the
form (five minutes). Each has its own time. Once one is on, such a question is answered when the user does nothing for that long.

| Point | Rule |
|---|---|
| Who decides | The code that asks. Every kind of question is on one list, `QUESTIONS` in `src/ask.ts`, with its title and whether it `agrees` after the time that was set, also at once, or has to be `shown` before. That file alone asks pi for buttons, and a question without a kind on the list does not pass the type check, so a new one never gets a yes that nobody thought about. A question of ours without a readable declaration, or of a kind that the list does not have, waits. |
| What is agreed to | Every question of plain code (owner's decision of 2027-01-01). It replaces those of 2026-12-26 and 2026-12-30, by which going on after too many failures, a landing that no debugger passed exactly as it is, and taking over a lock waited for the user. The confirmations of the window itself (`/new`, `/resume`, `/stop`) are none of them: the user has just begun something there, so they wait for the user (owner's decision of the same day). |
| Only once | Going on after too many failures (`once` on the list) is agreed to one time; the next such question has no countdown and waits for the user (owner's decision of 2027-01-01), because nothing else stops agents that fail again and again. It counts anew only when the user has done something about the work in the window: their own answer to any question or form, here or from the phone, a text to the commander, stopping (Escape, its button, `/stop`), `/new`, `/resume`, and bringing an agent back. An answer of the countdown never does, whatever it was for, nor does a restart: the file `went-on-alone` next to the tasks keeps it (`Once` in `src/unattended.ts`). A key, the settings, putting a question aside and typing into the pane of an agent do not count either. A question that was shown without a countdown gets none later; it waits until it is answered or taken back. |
| Which button | "Yes", never "Always allow" or "Allow this session". With changes that are not committed "Leave them", which commits nothing. The newest conversation when one is to be read. A question without a button known to agree waits (`agreesAt`). A plugin declares nothing. What it asks by itself with Yes and No is answered with "Yes" as well (owner's decision of 2026-12-27), although the phone cannot answer it (below): the switch is the user's own word for all of them. No other button of a plugin is ever pressed, whatever it is called. |
| The form | What the user filled in, and the recommended option where nothing is. Without a recommendation it stays "no answer: take this for no permission". |
| At once | The time of the confirmations can be 0 (asked, 2026-12-29). `src/ui/run.ts` then answers before the window, the status of the terminal and the phone hear of the question (`agreeAtOnce`), and the conversation has a plain line instead of a yellow one. What waited for the user before 2027-01-01 is never agreed to unseen: it is shown for 60 seconds then (owner's decision of that day; `shownFor`). These are the kinds with `shown` on the list (`failures`, `takingOver`, `landing`), and a question with the title of one of them whoever asks it. The form cannot do that: nobody could ever answer the commander. |
| What waits all the same | A form or a question that was put aside or is covered, a confirmation of the window itself, a second question about failures (above), and a question without a button known to agree. `agreesAt` decides for the countdown, for "at once" and for what the phone is told alike. What an agent asks in its own pane in a run that the user began (section 8) is no question of the commander: it is refused after ten minutes, as before. |
| The time | It is shown above the buttons. Any key and the mouse start it anew. Only what is on top counts, and each question has its own time. A computer that slept goes on where it was: at most five seconds count between two looks. |
| What stays refused | Everything that nobody can allow. No question is left out or changed by this; only the answer comes from elsewhere. |
| Afterwards | The conversation says "without you, after ..." for a question. The message of the form begins with `[note of dgrm`, so that the commander knows it too; it does not count as a word of the user, who alone clears the failures in a row and the panes that may not be read. |
| Settings file | `"unattended": {"confirmations": {"on": true, "seconds": 60}, "form": {"on": true, "seconds": 300}}`, one for all commanders of the computer. A key of its own, because an older `dgrm` that runs beside this one refuses a limit it does not know. It would also refuse 0 seconds and start no agent, so "at once" is written as `"seconds": 1, "atOnce": true`; with any other time `atOnce` does not count. |

While a question waits that holds up the work (above, "Still in the way"), the commander stands still: a call that another agent asks about
meanwhile is refused after ten minutes. The parts are `src/ask.ts` (the questions, and what is declared about each), `src/unattended.ts` (which button, and the countdown) and `src/ui/screen.ts` (`#count`).

### The open question for the phone (asked, 2026-12-27; the details are proposed)

The owner wants to answer the questions of a commander on the phone, in a form of the app. `dgrm` does its part: the window writes what is
open into `ask.json`, next to the tasks, and takes answers in as files (below). Collie reads that file and writes the answers (**read** on
2027-01-01 in its `bridge/dogr-commander-ask.ts` and `bridge/dogr-commander-reply.ts`), and the app has the form (`CommanderAskForm.swift`).

| Point | Rule |
|---|---|
| Where | `ask.json` in the state folder of the space, for this user alone (folder 0700, file 0600), always replaced in one step. The claim names the folder (`folder`), without links in its path, because the backend can give its terminals another state folder. Without a window there is neither. |
| What | `schema`, the `token` of the claim, `version`, perhaps `renewal`, `open` and `closed`. `open` is what the user at the computer would answer now, in the order of the window (`Screen.asks`); it is missing when nothing waits. A form that was put aside stays open and says `aside`. The settings above a form change only that nothing is counted down. |
| Kinds | `card`: a question of plain code or of a plugin, with title, text and buttons; the harmless one is last. `form`: the questions of the commander. `local`: a confirmation of the window itself, without any words, because only whoever began it can answer it. |
| Ids | Random. The question gets another one when what it asks is another, not when it was covered, put aside or its time began anew. A question inside of a form has one of its own, which it keeps when others come. |
| `answersAt` | When it is answered without the user, in milliseconds since 1970; missing when nothing is counted. After a key it is up to a second behind. |
| `answersWith` | Beside `answersAt` in a card: the number of the button in `buttons` that is pressed then. A form has none; there what is filled in and what is recommended is sent. |
| `aside` | Of a form, and of a card for which the commander does not stand still: whether the user put it aside at the computer. Another card does not have the field. A phone that does not know it shows the card as any other. |
| `version` | The version of `dgrm` that runs; always there since 0.9.63 (2027-01-02). A phone takes it as the sign that a restart can be asked for. |
| `renewal` | Only while a newer version is installed or a change to one is under way: its `version` and the `step`, which is `offered`, `installing` (only after the button in the window), `trying` or `waiting`. With `offered` there can be `failed`, for the last try with this version: `check` (it does not start) or `restart` (the change failed). The reason stays at the computer, because it can hold paths. A version that is only published is not named, and neither is a restart for the plugins, which keeps the version. |
| `closed` | The last eight that were open, the newest last, with `how`: `computer`, `phone` (with the number of the `request`), `alone` (after the time), `replaced` (a form whose questions changed) or `gone`. A card has the number of the `button` that was pressed. |
| From the phone (owner's decision of 2026-12-27) | A list says which buttons may be pressed there (`fromPhone`): Yes and No, a commit and a push included, those about changes that are not committed, and those that name a conversation to read. "Always allow" and "Allow this session" only at the computer, and so is whatever nobody put on the list. A question that a plugin asks by itself is shown there, but answered at the computer alone, "Yes" and "No" included, and the phone cannot start its time anew either. Without the user it still gets its "Yes" when they switched that on (owner's decision of 2026-12-27, above). pi does not say which extension asks, so ours sends a status with a key of its own (`OURS`) in the same step right before each question, with the kind and the title of it. It holds for the very next record of pi alone, whatever that is, and only when that is a question with exactly this title; the same words without it are a plugin's. Only the window and the pi of one version use it. This keeps from mistakes and is no lock: a paired phone can send keys. |
| Left behind | The file goes when the window closes. After a crash it stays, with the token of a claim that is gone; the next commander removes it first. |
| Failures | A file that cannot be written disturbs nothing in the window. The old one is taken away, so that it does not call a question open that is over, and writing is tried again every five seconds. |

Agents cannot touch the file: it lies with those of the commander (section 8). The part is `src/phone.ts`; `src/ui/run.ts` writes once a step is
over, so no timer and no key ever finds the file behind the window. `test/phone.test.ts` lists every question of plain code with its buttons and with what happens to it without the user.

### Answers from the phone (asked, 2026-12-27; the details are proposed)

Collie puts each request as `replies/<request>.json` next to `ask.json`; the number is a UUID in small letters. While the folder is there,
answers are taken in.

| Point | Rule |
|---|---|
| Form | `schema` (`dogr-pi-commander.reply/1`), `at` (milliseconds since 1970), the `token` of the claim, `ask` (the id of the question), and one of `button` (its number), `answers` (`question`, `chosen` and perhaps `own`, once for each question of the form) or `touch: true`, which only starts the time anew. A request to restart has `renew` (the offered version) in place of `ask` and all of these. |
| Restart (owner's decision of 2027-01-02) | `taken` begins it (see "Updates" in section 3), and how it goes on stands in `renewal`. It is refused with `open` while anything waits for an answer, also when it was put aside, and with `none` when no newer version is installed. While a restart is under way the request is `taken` and changes nothing. What starts is the installed version, also when that is newer than the one in `renew`. Once the change begins, `ask.json` is gone for a moment and then comes back with another `token` and without the earlier results; the new `version` says that it worked. |
| One step | The window looks four times a second while something is open or a `renewal` is written and for 20 seconds after a question, else every five seconds to tidy up. It compares a request with what is on top at that moment and carries it out in the same step. The first answer wins, wherever it comes from. |
| The same as here | An answer goes the way of one from the form or the card, also when the form is aside or under the settings. What was filled in at the computer and not sent is lost, the draft in the box stays. Where the keys were for what is gone now, they rest for half a second: Enter would send the draft, Escape stop the commander. |
| Own words | One line without control characters, at most 2,000 characters, behind "My answer:" and the question. So they are no command and no line of `dgrm`. |
| Results | `replies` in `ask.json`, the last 32: `taken`, or `refused` with a `why` (`Why` in `src/reply.ts`). A number counts once. The conversation says that an answer came from the phone; there is no log. |
| Taking back | Whoever creates `replies/<request>.taken`, which must not exist, has the request: the window to take it in, Collie to take it back. Then the request is deleted, then the mark. Deleting alone does not decide it: tried on APFS on 2026-12-27, a deletion and a renaming of the same file both succeeded in 8 of 1,500 cases. The window carries an answer out only once its file is gone. When it cannot be deleted, nothing happens, the mark is taken away again, and the next look or Collie has its turn. |
| From outside | At most 64 KB; no link, folder, pipe or file of another user; not older than 15 seconds. One look takes at most 32 requests and tidies up 32 other files, but reads up to 5,000 names, so that other files keep no request waiting; in a folder with more the next look goes on from there. What is not exactly right is refused and deleted, a folder also when its permissions are against it. A file that is still being written may stay for 15 seconds. `replies/` itself is kept at 0700. |

**What remains:** a script of the same user can get around the guard, read the id and the token and write a "Yes", for a push as well. The guard
is no sandbox (section 8), and within one user nothing prevents this. It is kept small: nothing can be allowed for good or for the session
this way, an answer counts only while its question is open, and each leaves a line in the conversation. A restart can only start what is
installed already.

The parts are `src/reply.ts` (the files) and `AskFile.look` in `src/phone.ts` (whether an answer fits).

### Git steps of the commander (asked, 2026-12-26)

A new agent for every push costs a start and a whole context for one command. The owner chose these steps and that a push is asked
about each time. The commander still has no free command: it names files, a branch or a tag, and plain code (`src/scope.ts`) builds the
rest. For agents nothing changes: a push of an agent is still refused.

| Step | Rule |
|---|---|
| Push | Asked each time, with the remote, its address and the commits. Plain code asks the remote first what it has. The id of the commit that was shown is what is pushed, so a later commit does not slip in. Never forced; no other tag goes along whatever git is set to, and a submodule whose commits are not pushed holds it back. A tag that the remote has already is not moved. A branch that follows none follows the pushed one afterwards |
| Commit | Asked each time, with the files and the whole message. Folders are refused, because the user has to see each file. When a file or the branch changed while the question stood, nothing is committed. The hooks of the repository run |
| Pull | Not asked, except when somebody else works in the folder. Forward only: with commits on both sides nothing is moved. While an agent of the commander works there it only fetches |
| Switch | Refused with uncommitted changes and while an agent of the commander works in the folder |
| Tag | Not asked: it stays in the repository until it is pushed |
| Login | git cannot ask for one here, so it fails at once. A login inside of an address is taken out of everything that is shown |

The folder of the commander, the submodules in it and its worktrees are reached (section 7, "Work in a submodule").

**Checked** with real repositories and a folder as the remote (`test/git.test.ts`), and on a scratch herdr-core 0.1.23: git reached a
remote over ssh through `dgrs shell exec`, and an address that wants a login failed after a second. Not checked: a push to a server
from a running commander, and how a real model uses these tools.

### Opening a closed agent again (owner's decision of 2026-12-25)

| Point | Rule |
|---|---|
| What comes back | The same task with a new pi that continues the conversation file (`--session`), so reports, commits and checks stay with it. It gets the worker extension, the tools of its role and the first of its models that has a login. |
| Who decides | The commander calls `agent_reopen`. Plain code asks the user when somebody else than the commander closed the agent. One that the commander closed or that crashed is opened without that question. |
| Checks | Those of a new start: the limit of agents, one writer per folder, unchecked changes, failures in a row, files that are not committed, other commanders. |
| A removed worktree | Its folder is made again at its old place from its branch, which `worktree_remove` never deletes (`Worktrees.whileThere`, 2027-01-01). Which branch it had is told by the name of the folder among the branches that the commander made (`bases` in `threads.json`), so this works for worktrees that were removed long ago as well. It is refused, with the reason, when none or more than one fits, when the branch is gone (one of a remote never takes its place), or when it is checked out somewhere else. The space gets a new number and the branch keeps its base. Without an open agent at the end, such as after a no of the user, the folder goes again. The agent and the commander are told that what git ignores is missing. The folder is at the tip of the branch, whatever the agent saw last. |
| Not possible | 30 days after its last rest, when the files of the task are removed, or when its conversation is gone, or its folder and that cannot be made again. |
| Orders from before | They are void: the commander adds `reopened` to the notes while no agent is there to write. An `end` that was never taken would close the new pi at once. |
| Instruction | Plain code puts before it that the agent was closed and has to look at what changed. |
| By the user | The button "Bring back" (section 4) undoes the closing (`Crew.bringBack`, owner's decision of 2027-01-01): the same agent, at rest, with its last report, and no instruction, so no model is called. It keeps the limit of agents and closes one that is done when that is reached; one writer per folder does not matter, because it writes nothing until it gets an instruction, and it gets no locks. A removed worktree is made again as above. The commander gets a note that wakes nobody: leave it open. The next instruction tells the agent that it was closed (`returned` in `task.json`). One that was closed in the middle of its work is refused, because it needs an instruction: the user asks the commander. |
| One after the other | Starts, reopenings and the button wait for each other in the crew, because the button can be pressed while a tool opens an agent: both would count the same free place. |
| Not covered | A conversation that the user has open in a pi of their own at that moment is not noticed; both would write to one file. |

Absent on purpose: a shell, editing or writing files, free `exec`, free `doc set`. Commits are made by the coder, on the
branch the commander decided on (section 7). No agent merges into the user's branch: `branch_land` moves that forward, and only after the
user agreed. A coder merges the other way, the base into the branch of its own thread.

## 6. Roles (proposed)

| Role | Gets | Gives back | May change |
|---|---|---|---|
| planner | The clarified goal and its limits | A plan file: steps, files touched, how to check each step | The plan file; anything else in the project only when it was allowed |
| coder | One step and the path of the plan | Commits and a report | Its work folder |
| debugger | The commits and the way to check them, a plan, or a failure | The result of the checks; the cause when they fail, and maybe a check that shows it | Checks only, never how the program behaves |

- The debugger also checks work that looks fine. Without that nobody but the author has checked a change.
- A small job skips the planner. The commander decides and says so.
- **A plan is checked by the commander itself first; when it is still not sure, it can send a debugger, too** (owner's decision of
  2026-12-28). Before, no debugger ever looked at one. Nothing holds the commander to it and nobody reminds it: most plans need no second
  look, and the user agrees to each one. Without a plugin the commander cannot read code, so what a plan says about the code is the main
  reason for a debugger. Plain code adds the path of the plan to the instruction (`#brief` in `src/crew.ts`), and the debugger changes
  neither the plan nor the project. After one correction that it still rejects, the user decides.
- Results are handed over as file paths, not retold by the commander, so nothing is lost or invented on the way.

### Two debuggers for one change (asked; the details are proposed)

A debugger looks and reports. It may add a check that fails, and the coder fixes. What a debugger changed is judged by a second one before
a coder gets the work back.

```text
coder -> debugger A -> done                              -> finished
                    -> rejected, nothing changed         -> coder
                    -> rejected, a check added -> debugger B -> done     -> coder (fixes, commits code and check)
                                                             -> rejected -> debugger A, then B again
                    -> failed: not checked               -> the commander removes what was in the way, or tells the user
```

What a report says (`rejected` is an owner's decision of 2026-12-27; before, a debugger said `failed` for both):

| Outcome | Who | Meaning | In the window |
|---|---|---|---|
| `done` | Everybody | The work is finished. For a debugger: the work it checked fits, or it found the cause it was asked for | green, `done` |
| `rejected` | Debuggers only; pi refuses it from others | The check is finished, and the work does not fit | yellow, `found problems`: "rejected" beside a debugger would read as if its own work was |
| `failed` | Everybody | The agent could not finish. Work that a debugger was to check is not checked then | red, `failed` |
| `question` | Everybody | An answer is needed to go on | yellow, `question` |

A debugger that was started by an earlier version still says `failed` for work that does not fit. So the count of failures, the cache and
the choice of the agent that is closed take both words the same way (`isFailure`).

| Point | Rule |
|---|---|
| What was changed | Plain code, not the agent. The worker extension writes the files of the checkout as a git tree before and after every run of a coder or debugger (a copy of the index, so the user's stays) and notes the files that differ. |
| What others changed meanwhile | What somebody else committed during the run of a debugger does not count as its change (added in 0.9.23, `ownFiles` in `src/snapshot.ts`). Before, five of ten checks in one space had a second debugger judge commits of the user. The commands of an agent carry a mark that git writes into its log (`GIT_REFLOG_ACTION`), because the name in a commit is the same for everybody. One marked step on the way, a log that does not tell the way, or a file the debugger wrote with a tool of pi, and the change counts as its own. |
| What needs a check | Every change of a debugger that no other debugger passed. A reviewer passes it by reporting `done` in a run that left the files as they were. A change that was taken back again is nothing. |
| What is not known | A run that was cut off, or one git could not read, counts as unchecked. |
| The second debugger | Started with `checks` naming the first. It has no tool that edits files and gets the exact `git diff` commands. Its models are `B` first, then `A` (see "Presets of models"), and the model of the first one and of the coder come last. |
| The gate | No coder is started or sent on in a folder with an unchecked change. Plain code asks the user; a yes is kept for exactly that change. |
| The coder's side | It is told which uncommitted files a debugger touched and keeps them. When it changes one anyway, the news and the report say so, and the commander has it confirmed. |
| Failed rounds | What a reviewer reports is about the check, not the work: its `done` clears no failure of the work, and its `rejected` and `failed` count only for the debugger that it judges. |
| No git | A debugger could not be held to anything, so it gets no tool that edits files. |

What this does not catch: the trees do not hold uncommitted changes inside a submodule or files git ignores, so a debugger's change there
goes unseen; a shell command can change them as well. A file that it writes with a shell command and that somebody else commits as it is
during the same run counts as theirs. Writing a tree leaves unused objects of the new files in the repository until git
removes them. What the user changes in the same folder during a run of a debugger and does not commit looks like the debugger's, which only asks
for one check too many.

### Checking a coder's change (asked)

The commander decides whether a debugger checks what a coder changed. Plain code holds nothing back here; it only makes sure that the
question is not forgotten.

A change is checked not at all or once (asked, 2026-12-28). In one space the checks of three days took 15.9 hours and the work of the
coders 17.1, mostly because every repair was checked again while the coder stood still. Now the commander compares the repair with what was
found and leaves the second check out, except after a big problem or when the repair is large or risky itself; the debugger says of each
problem whether it is big, and the commander decides. What this can miss is a small fault that a repair brings in. A debugger adds a test only for
a big problem, because a second debugger has to judge each one.

| Point | Rule |
|---|---|
| What waits | Every change of a coder since the last decision: the files and the lines added and removed, from the git trees of its runs. Without git only that it finished is known. |
| When it is said | With the news of the coder's finished run, in `task_report` as `undecided`, and once more when the commander ends a turn without a decision. News that is only shown when a commander opens is not reminded of, because opening one must not cost by itself. |
| The decision | A debugger started or sent with `checks` naming the coder, or `review_skip` with a reason, which the user is shown. A debugger counts for what it reported on, as the work was when it was asked (2027-01-01): a late report says nothing about later work. While it works, also when it waits for an answer or changes its model, it counts as well for what it was asked since it last came to rest or was opened again. A check that was interrupted or crashed does not count, also when that debugger works on something else later. |
| Work for several threads | A coder cannot leave an open or parked thread while its change waits (section 7, "Threads"), and that holds again when a check was interrupted. What was left in a thread that is over, or from an older version, goes along with the coder. A check or a skip settles all of it, and says so: the line to the model and `undecided` name those threads with their files (`elsewhere`), and so do the answers of `review_skip`, `agent_start`, `agent_send` and `agent_reopen` and the notice to the user. A check goes to the thread of the coder, also when that is over. Once the coder itself is in none, a check has none either and settles nothing that was done for one, and neither does a debugger that works for another goal meanwhile: then a debugger that is sent with the thread of that part settles it, or a skip, and `apart` and the line say so (2027-01-01). Without git only the threads are known. Apart from that, keeping a decision per thread was tried and dropped: it needed new fields, and threads that were over went on asking (2027-01-01). |
| What comes after | A further change, a fix after a check included, waits again. After a rejection `rejectedBy` names the debugger, and the line to the model calls leaving the second check out the usual way. Without one `checkedBy` names the debugger that checked earlier work of the coder in the same thread and is still open, and the line says to send it what is new instead of starting another (2027-01-01). Unless the thread of the change is the only open one, `askIn` and the line name it in both cases. |
| A merge in the run | Everything it brought in stays in the change and has to be decided about. The line adds only that the work contained a merge, so that some of the files may have come with it (`hasMerge` in `src/snapshot.ts`, `merge` in the `after` note). Naming those files was tried and gave wrong answers, for example for a file that the coder put back to an older state (2027-01-01). |
| Who looks again | Only the debugger that found the problems (asked, 2026-12-30), for the work of a coder and for a plan: `agent_send`, or `agent_reopen` when it is closed. `agent_start` with `checks` refuses a new one and names the one to ask (`Crew.finder`, `src/recheck.ts`); so do `agent_send` and `agent_reopen` for another debugger of the same work, unless it is at work or has changes of its own to put right. An instruction without a thread settles nothing in one (`covers` in `src/review.ts`), so only what was found without one holds it back; for a check in a thread what was found there comes before that (2027-01-01). The refusal names the thread, unless it is the only open one. Before, a reason in `fresh` was enough for a new one, and none was asked for when the first was working, was closed more than two days ago, or had been typed to or closed by the user. |
| How long that holds | Until a debugger passes the work, or until `review_skip` and a further instruction to the coder, each in the thread of the finding (`skips` of `Task` keeps every time). Every finding is settled for itself (`standing` in `src/recheck.ts`): a later one, also outside of all threads, does not take its place. What was found in one thread does not count in another. A second opinion before the repair is refused as well, because it would take the place of the finding. |
| When a new one may | The conversation or the folder of the first is gone, pi has no login for its models, it failed twice in a row since its finding (model, no report, `failed`, crash, did not come up), or the user did not let the commander use it (a no because agents of the user work in the folder is none). `fresh` must say why. A limit of agents, a folder in use or a parked thread is no such reason: it passes, and would stop a new one, too. When the files of the first were removed after 30 days, nothing is held. |
| What it does not see | A debugger started without `checks`, which is there to look for a cause, and a repair that another coder made under a task of its own. The prompt forbids the first. What such a debugger says counts for no work, so `agent_start` without `checks` offers only those that check nobody (`Crew.free`): a checker that is sent to find a cause would pass its task by that (2027-01-01). |
| Names of files | They are the only words of an agent in a line to the model. Only names of plain path characters are written, at most eight; the others are counted and are in `task_report`. |

**Checked** on 2026-12-30 with scripted stand-ins only: who looks again, also with a parked thread, with one that is over, and with a closed
debugger; a check that was left out in another thread; and the tag on the cards. Not tried with a real model or real agents: whether a
commander goes to the first debugger by itself, and what it does after a refusal.

### Presets of models (asked)

A **preset** is a named combination of models for each role (asked on 2026-12-28). On 2026-12-29 the owner removed the separate model
template list from the **Models** page: clicking any place in a preset opens all models pi offers, then lets the user pick its thinking
level directly (or `none` to clear it). On disk (`~/.config/dogr-pi-commander/settings.json`, one file per computer), `templates` is still
kept and managed automatically under the hood—reusing matching entries and pruning unused ones—so older `dgrm` versions running beside
this one keep reading the same file.

Several processes change that file: the window and the commander of every space. Each change reads the file, changes it and puts it back, so
it holds `settings.json.lock` meanwhile (created with `wx`, with the process id and the time). A change waits up to one second for another
one and then fails with a message instead of overwriting it. A lock whose process is gone is taken over. An older `dgrm` does not know the
lock, so it protects only between versions that have it.

| Point | Rule |
|---|---|
| Direct pick | Clicking a role place searches every model pi offers, then chooses `default` or a thinking level (`off`..`max`); Escape from levels returns to the model list. When the place already has a model, that model stands first so Enter jumps straight to changing its level, followed by `none` to clear it. |
| Under the hood | `writeSettings` stores each `{model, thinking?}` pick in `templates` automatically, reusing an existing unnamed entry when one matches and pruning templates no preset references any more. |
| Name | Without a custom name from an older file it is made from the model and the level, and follows them. The provider is added when two would read the same. |
| Places | The commander, the planner and the coder have `main` and, optionally, `backup`. |
| Debugger | `main` and `main2` (`A` and `B`), both required and with different models, and optionally a backup each. A debugger starts with `A` then `B`; one that judges a debugger starts with `B` then `A`. |
| Preset | A name and the places of all roles. The one that a space uses is the one that the page changes. The last one cannot be deleted. |
| Who chooses | Each space for itself (owner's decision of 2026-12-28), in `preset.json` beside its tasks. The presets are the same for the computer. A space that chose none, or whose preset is gone, uses the first one; the second case is told. |
| Open agents | They change with their next instruction (owner's decision of 2026-12-28): the order carries the new models. A run that goes on ends with the model it has. An agent whose model was named at its start keeps it, and so does one from before 0.9.32. One that was started without the extension for Antigravity, or whose new models have no login, stays with what it has, and the commander is told. |
| The file | The places of the first preset stay in `roles`, and `presets` has the names and the places of the others: an older `dgrm` that runs beside this one goes on with the first one and keeps the rest. It can remove a template that another preset uses. Such a preset can still be chosen, because only there it can be put right; the page says what is wrong, and no agent of that role starts. |
| Nothing set | The role uses the model of the commander, and the commander pi's own. A debugger with only some places set is not started. |
| Old form | The lists that `/roles` wrote are refused, not converted: no release ever had them. |

| Rule | Version |
|---|---|
| Fallback: the first model is used; when its quota is gone or it keeps failing, the next one takes the task | built |
| Cross-check: the debugger uses another model than the coder of the same task, when the places allow it; if not, the commander says so | built |
| By difficulty: the commander picks a tag, never a model name | later |
| Several models on the same task, then the best result | Not planned: the cost multiplies and choosing costs too |

The models of a task are those of the preset at its start, until an instruction brings others (see above). The change to the next one happens in the running session, after pi's own retries failed:
the next model sees all the work so far. A model that failed is not tried again for the same instruction; the next instruction may try it
again. When all of them failed, the commander is told and the next instruction begins with the first one again: the network may have been
the reason. A debugger begins every instruction with its preferred model, so it does not stay on the model of the author. Plain code
applies these rules, not the model.

The commander has a list of its own (`src/recovery.ts`). Nobody watches over it, so after its last model it also waits and tries again,
after 1, 3 and 10 minutes, and then every 30 minutes for up to 24 hours (owner's decision of 2026-12-31), so that an outage over night does
not stop the work for good. Only then it stops until the user writes. The slow tries are told once when they begin and once when they are
given up, not each time. A message of the user ends the waiting at any time. A run that news of an agent starts in between counts as a try.

A message of the user that starts a run goes to the model from before the switch again (the owner's decision), so the commander does not
stay on a weaker model once the preferred one is back. While that one is still away, each such message costs one more failure and the
wait that comes with it. A model chosen otherwise since the switch stays, and runs that news of an agent starts, like
messages put into a running run, keep the present model.

## 7. The loop (proposed)

```text
talk -> goal and acceptance -> user agrees -> plan -> code -> check -> report
                                                ^       |
                                                +-------+  failed: after 3 rounds ask the user
```

- **Waiting costs no tokens.** Plain code follows the workers' states and `dgrs shell watch`, and wakes the model only when an agent
  reported, asks something, stopped without a report, is gone, or is silent for too long.
- **"Done" is a claim.** A task is finished when its acceptance check passed, not when the agent stopped.
- **Stopping without a report is not a result.** The agent is asked for the report once, then the task counts as failed, also for the
  limit of failures.
- **A yes holds.** When the user agreed that the commander goes on with an agent in whose pane they typed, that counts until they type there
  again (2026-12-29). Before, one remark brought the question back for every call that agent asked about: 17 times in 20 minutes.
- **Hidden focus reminder after every user prompt (asked, 2026-12-29).** When a commander has plugins enabled, plain code leaves them
  unblocked so the model stays free when needed, and instead appends a short hidden note (`before_agent_start`, `customType: "commander-focus"`,
  `display: false`) after each user prompt reminding it to direct its agents and hand troubleshooting to a debugger unless inspecting code
  itself is strictly necessary. Because it is a hidden custom message appended after the user message, neither `dgrm` nor Collie displays it,
  and the cached prompt prefix stays intact.
- **Unanswered agent questions remind once, autonomously (asked, 2026-12-29).** `AgentFacts` and `space_status` include the last report's
  `outcome` when `state` is `report`, and mark `outcome: "question"` with `waitsFor` so an open report question is no longer hidden behind
  `state: "report"`. When the commander ends a turn (`agent_settled`) while an agent still waits on a report question or a live tool-call
  permission (`asks`, checked against `answers.jsonl` so answers written just before settle do not false-fire), plain code reminds it once
  to resolve the question autonomously (`agent_send`, `agent_answer`, or `agent_stop` when no longer needed) and only escalate to `ask_user`
  when the user's decision is truly required. Questions tracked when `ask_user` opens are held quiet until the user replies, and reminded once
  on the following settle if still left unanswered.
- **A commander that goes on finds its reminders again** (2026-12-31, `src/reminders.ts`). They are only in memory. One that goes on after an
  update or a crash works out the changes without a decision and the questions without an answer from the files of the tasks (not of
  threads that are parked or over) and is reminded of them once, when its next turn ends. One that is only opened still shows and does not
  remind. When the user stopped all work and did not write since, the next commander reads that from the conversation, and nothing starts.
- **The user wins.** An instruction waits while a run the user began is going on. After the user typed into a pane, the commander asks
  before it instructs, interrupts or closes that agent. What the commander's own instruction led to is still told.
- **What the user lets go on still belongs to the instruction.** While the last instruction has no report (the agent was interrupted, its
  model failed, or it stopped without one), a run the user begins there may finish it: `report` is accepted, what the run changes is
  noted, and the commander hears when it ends, with a report or without. Without one it counts as neither done nor failed, because the
  user may only have asked something. Nothing is done by itself in such a run: no other model, no reminder. Once the report is in, or
  in another conversation opened in that pane, what the user types is theirs alone and wakes nobody.
- **Nothing is said to an interrupted run.** The next order waits until the run is over.
- **A message pi cannot send** (no login, no model) shows only in the pane, so a run that does not begin within 20 seconds counts as
  an error of the model.
- **It survives a restart.** The ledger and the labels on the terminals are enough to find its agents again.

### Worktree or not (asked; the details are proposed)

The commander decides which tasks run at the same time. Plain code then holds one rule whatever the model decided: **one agent at a time
changes a folder**. `agent_start`, `agent_send` and `agent_reopen` refuse a second one. A coder that rests is not in the way of the debugger that checks
its work. A planner is in the way only while a call runs that it was allowed to change files with, and such a call cannot be allowed while
another agent works in that folder (section 8).

| Situation | Where the task works |
|---|---|
| Tasks one after the other, and plan -> code -> check of one task | The home folder, no worktree |
| Agents that only read, also several at once | The home folder, no worktree |
| Tasks that write at the same time and do not depend on each other | The first in the home folder, every further one in a worktree |
| Tasks that would change the same files, or need each other's result | One after the other. A worktree would only move the conflict to the merge |
| Another agent of the user or of another commander is working in the home folder | A worktree, without a question. The user is asked only when the commander says why the task cannot go there (`here`), for a check, in a repository with submodules, and for an agent that is bound to its folder already |
| The home folder has uncommitted changes | The user decides: commit them first, leave them, or stop (below) |
| The folder is not a git repository | One after the other only |

- A worktree starts without ignored files (dependencies, build output, local settings). Preparing it is part of the cost of
  running tasks at the same time, and the commander counts it when it decides.
- A worktree is removed after its branch landed or was given up, and only when nothing uncommitted is left in it.

### Work in a submodule (asked, 2026-12-27)

Before, an agent whose task was in a submodule worked in the folder around it. It did not get the rules of that repository (`AGENTS.md`),
all it changed was seen as one changed line of the project, and tasks in two submodules waited for each other. Now the commander names
the submodule and the agent is started in it.

| Point | Rule |
|---|---|
| Which ones | Those `.gitmodules` names, inside the folder of the commander and checked out. `space_status` lists them; the parameter `submodule` takes nothing else. A submodule inside of a submodule is not found. |
| Who decides | The commander, by its instructions: one repository changed means its submodule, several in one step means the home folder. |
| One writer | A submodule and the folder around it count as one place, two submodules beside each other as two. The same holds for agents of other commanders and of the user. |
| Reading | An agent there reads the project around it without a question. Whether a call only reads is judged by the rules of a planner; a call that does something else as well is asked about. Keys and logins stay refused. |
| Writing | Nothing outside of the submodule without a question. The agent is told so behind its first instruction. |
| Branch | A coder is not started while no branch is checked out there, which is usual after `git submodule update`. The commander switches to a branch or makes one first. |
| The commit that the project records | A step of the commander (`git_commit` with the path of the submodule), after the check. Until then the project shows the submodule as changed; that is not asked about while only commits of its agents are in between. |
| Somebody else works there | The user is asked. A worktree is not proposed, because the project uses the files in that place; the commander can still make one of the submodule. Passing that same `submodule` again alongside `worktree` is accepted (2026-12-29); a mismatch is still refused. |
| Unchecked changes of a debugger | Hold back a coder in the submodule and in the folder around it. |

**Checked** with real repositories and scripted agents (`test/submodules.test.ts` and the tests named "submodule" beside it). Not checked:
how a real model chooses the place.

### An agent that is there or a new one (asked, 2026-12-26)

The owner asked whether agents should be used again for every task of their role. By the recorded sessions that pays only when the work is
related: an agent rests with 130,000 to 190,000 tokens, and every further call reads them again.

| New work compared with the old | The old agent, cache still there | The old agent, cache gone |
|---|---|---|
| The same matter | 7 to 24% cheaper | 6 to 19% dearer, but it need not find its way again |
| Half related | 6 to 17% dearer | 30 to 49% dearer |
| Nothing in common | 36 to 42% dearer | 54 to 79% dearer |

(An estimate for 30 to 100 calls with the prices of Claude 5.6.) So:

- **The model chooses, plain code reminds it.** `agent_start` starts nothing while an agent of that role is known in the folder and lists it
  with its goal, the files it changed, the minutes it rests, the size of its conversation and the state of its prompt cache
  (`space_status` shows the same for the open ones). The model then uses `agent_send` or `agent_reopen`, or starts again with the reason in
  `fresh`. The size is missing for models of Antigravity, which report none; their cache is `unknown`.
- **Closed agents are named too** (asked, 2026-12-27): the last three that worked within two days, whose conversation is still there and
  which the user neither closed nor typed to. Before, a debugger that knew the code was closed for room, and an hour later a new one was
  started because only open agents were named.
- **The rule for the model** follows the table: with the cache still there the same matter or the same code is reason enough; with the
  cache gone only the same matter is, and not for a small piece of work above 200,000 tokens. Paying for a conversation anew cost $0.5 to
  $1.3 in ten recorded cases (90,000 to 250,000 tokens). It is advice and holds nothing back, because plain code cannot tell what is related.
- **Whether the cache is there** (`cacheOf` in `src/warm.ts`): for five minutes, and for 30 while the refresh of section 3 goes on. In the
  records of agents all 11 breaks of up to 30 minutes read at least 93% from the cache, and of 15 longer ones 14 read nothing and one 9%.
- **A debugger is named only for the task it checks**, because the decision about a check is kept with that task.
- **Who judges the change of a debugger is always new:** it is worth something because it saw nothing of the work before.
- **A check finds room.** For a debugger with `checks` an agent that is done may be closed although its change still waits for a decision, because
  that is made from its files. Otherwise undecided coders could take every place and nobody could check them. The checked agent itself stays.
  `space_status` goes on naming the closed one until its change is checked or skipped (`madeRoom` in `src/tasks.ts`), and its thread stands
  at "change to decide". That holds as well after an opening that failed. With a dropped thread nothing has to be decided, so it is not named any more.
- **Who checks a plan may run tests when the folder is free** (asked, 2026-12-30). It has no tool to edit files (`planCheck` in `src/tasks.ts`).
  With each instruction plain code decides how it works (`planMode` in `src/commander/rules.ts`), also when it is sent on or opened again:
  - **The folder is free:** nobody writes there, no other open thread has it as its place, and fewer than the allowed number of threads
    write. Then its run has the folder (`holds` of `Order`). It runs commands like any debugger, nobody else can start to write there, it
    counts as a writer, and what it changes is noted and has to be judged. All of this ends when it comes to rest or is gone. What the
    user begins in its pane afterwards only reads.
  - **It is not free:** the check does not wait. It follows the rules of a planner in `src/guard.ts`, and what a planner would have to ask
    for because it may change files is refused. Its instruction and the answer to the commander say so, with the reason.
  - Agents of the user or of another commander at work there: with one thread or none the user is asked as for any debugger, with several
    it only reads.
  - It never gets the folder as the place of its thread, and it is not held back by `after`, so two threads cannot wait for each other
    because of a plan. Who judges what it changed needs no place either. It is reused only for checks of the same task.
- **Agents stay open after their work.** When the limit is reached, plain code closes the one that rests longest among those that are
  surely done: it reported `done`, the commander was told, nothing about it waits for a decision or a correction, and the user did not
  type there. When there is none, the start is refused as before. A closed one comes back with `agent_reopen`. One that the user brought
  back and that did not work since goes only when there is no other, for a check also after those whose change waits for a decision.
- **The commander closes finished agents at the end of a goal** (owner's decision of 2027-01-01; before, they stayed open until the limit
  was reached or the user wanted it). It does so itself, without a question, and tells the user which ones; a wrong closing is undone with
  "Bring back" (sections 4 and 5).
  - **When it is told:** only in the answers of `goal_status` (`done`, `dropped`) and of `branch_land` when that ends the thread, with the
    worktree of each agent. There is no message, no reminder and no turn of its own for it. `space_status` lists them at any time, and the
    last five that were closed within two days and can come back, so that they are found in a new conversation as well.
  - **Which ones** (`Crew.finished`): they rest, the commander heard of everything, and their work is over by the same rule by which their
    closing wakes nobody (`Crew.#isOver`, section 9). Left out is one in whose pane the user typed since, one that was brought back and did
    not work since, one that is likely needed soon, one whose work somebody checks now, and every one of a goal that is open or parked.
  - **Findings of a goal that is over:** a debugger that rejected the work counts as finished too, because nobody mends it any more. Not
    while the author is at work, a repair waits for a second look or a decision, a change of its own is not judged, or, for who judged
    what a debugger changed, that change is still open. The coder whose work was rejected is not named: its work never came to an end.

### Fewer questions (asked, 2026-12-26)

A question is left out where the safe next step is clear, not where a protection would be lost.

| Case | What happens |
|---|---|
| Changes that are not committed | Asked about once. A file counts as settled while it stays as it was when the user agreed, or as an agent of this commander wrote it (`src/uncommitted.ts` compares the trees noted around each run). A new or changed file is asked about again, and so is everything after a restart of the commander. `agent_send` asks as well, but only about what agents left for another thread (`openOfOthers`): what the user changed is no question at each instruction. |
| "Commit, then start" | Plain code commits exactly the files that were shown, on the branch that is checked out, with a fixed message. The hooks of the repository run; when one refuses, nothing is started. It is not offered without a branch, and changes inside of a submodule are only named. The model cannot choose this by itself. |
| A debugger's change that nobody checked | The coder is refused and the commander starts another debugger. The user is asked only when no model can judge it or what was changed is not known, and when the commander says that the user wants no check (`review_skip`). |
| Somebody else works in the folder | The commander is told to use a worktree (table above). |

Limit: a change the user makes in the same file while an agent runs counts as the agent's.

**What a question is for (asked).** Every question of plain code begins with the next step and the reason of the commander (`saw`, `plan`,
`why` or `reason` of the call). A call of a plugin has no such parameter, so what the model said before it and the last message of the
user stand there; the same in the pane of an agent. The reasons are words of a model, marked as such and kept in one line each
(`src/purpose.ts`).

### New branch or not (asked; the details are proposed)

A worktree always has a branch of its own. For work in the home folder the commander decides once per goal, not once per task:

| Situation | Branch |
|---|---|
| The user said which one | That one |
| The current branch was made for this goal, or continues it | The current branch |
| A small change that one task finishes | The current branch, also when it is the main one |
| The main branch, and the goal takes several tasks or may be given up | A new branch |
| The current branch is about something else | A new branch; the commander asks from where it should start |
| No branch is checked out (detached HEAD) | A new branch |

- The commander names the branch and the reason when it repeats the goal, and the user agrees to both at once.
- A new branch switches the folder the user looks at. It is therefore made only while nobody else works in that folder, and never
  over uncommitted changes without asking.
- On the current branch there is no merge to agree to. The ledger keeps the commit the goal started from, so the way back is known.

### Scheduled wake-ups and goals (asked, 2026-12-29)

When an agent hits a timed wait (such as a model quota reset, a CI build or TestFlight processing) or stops midway through a multi-step
goal, the commander should resume on its own instead of asking the user to come back later and type "continue". Rather than polling the
model every few minutes (which wastes tokens and context), plain code handles both with two small state-only tools (`src/followup.ts`
and `src/threads.ts`, persisted in `followup.json` and `threads.json` next to the space's tasks):

| Mechanism | Rule |
|---|---|
| `wake_after` | One pending wake-up for the space, and with `thread` one for each open thread (1 to 120 minutes; a new call replaces the previous one of the same place, `cancel: true` clears it; when there is none in that place, the answer names those that are left). All that are due in one look are told in one message. A thread that ends or is parked loses its own. Checked on the existing `LOOK_EVERY` watch loop with zero model calls until due. Shown to the user in the conversation, a notice and `wake HH:MM` in the footer, which names the next one. |
| Bounded unattended wakes | At most 5 automatic wake-ups may fire without a real message from the user in between (`MAX_WAKE_STREAK`), and those told in one message count as one; unattended form answers (`isAlone`) do not reset the streak. Reaching the cap refuses further scheduling until the user speaks. What other threads had scheduled before is held back until then, and the user is told once. It comes after the turn on the user's message, which may cancel it or end its thread. |
| Restart and cleanup | Persisted across a restart after an update or a crash of pi (`renewed = true`: a due wake fires on resume). On a cold start (`renewed = false`), an already-expired wake is dropped with a notice without waking the model; a future wake stays scheduled. `/stop`, `/new` and `/resume` clear every wake-up and park the open threads (below). |
| `goal_status` | Says how a goal stands: `active` (with a short summary), `parked`, `done` or `dropped`, surfaced in `space_status`. Checked once on `agent_settled` (zero periodic LLM polling): if a thread is still open while no agent is working, no `ask_user` form is open, no `wake_after` is scheduled, and the commander is not halted, plain code sends one `[note of dgrm, not a message of the user]` reminder for all open threads. Re-arms after user input, agent news, a fired wake, or a dispatch (`agent_start`/`agent_send`/`agent_reopen`). |

### Threads: several goals side by side (asked, 2026-12-30)

Only one goal and one wake-up were kept per space, so a second one silently replaced the first. Now each independent goal is a **thread**: a
record in `threads.json`, written by the commander of the space alone. It is no process and starts nothing.

| Point | Rule |
|---|---|
| States | `open`, `parked` (nobody goes on with it now), `done`, `dropped`, `landed` (its branch went into the base). One that is done can still land. A parked one can be opened again, one that ended cannot. Ids (`t1`) are never used again, also when the file is lost: then the instructions of the agents tell the highest one. When it cannot be read whole, the user is told at the start and a copy is kept as `threads.json.broken`. Ended threads are removed after 30 days. |
| One thread | With one open thread or none everything works as before: calls without `thread` mean the same and get the same answers, `space_status` only adds the id. `thread: "new"` opens a further one. |
| Whose work it is | Each instruction has the thread it is for (`thread` of `Order` in `src/tasks.ts`); that of the last one is the agent's present thread. An agent can so serve one thread after another, and each run tells whose files it changed. |
| Which thread is meant | `Threads.which`, for `agent_start`, `agent_send` and `agent_reopen`: for a check that of the checked task, also when it is parked or over and when no other is open, and naming another is refused; none when none is open; for the debugger that alone may check a repair the thread of its finding, also when that is parked or over, and the same for a debugger whose coder has a change waiting for a check there, but only when the call names it, because an instruction about something else would settle what waits (2027-01-01); the present thread of the agent when it is open; the only open one; else the call is refused and names the open ones. `"none"` is for a planner or a debugger. A word to an agent at work stays in the thread of its run. |
| Another thread for an agent | Not while it works, and not while a change of it waits for a decision or a check, or a question it reported for an answer, in a thread that is open or parked. A debugger can go: an instruction for another thread does not count as a check of the coder it was started for. One for no thread does not count either, so the commander would wait for a check that never comes: it is refused while a change of that coder waits in a thread. Once that thread is over, `"none"` lets it through; only for a `done` one the refusal offers to name it as well. The question of an agent that is gone counts, too. |
| Order | `after` of `goal_status` names the threads that have to be over (`done`, `dropped` or `landed`, not `parked`) before a thread writes; a circle is refused, `["none"]` takes the order away. Until then a coder is refused, and a debugger, unless it checks a task of this very thread; a planner is not. With `after` the summary may be left out. `space_status` says `waits for t1`, such a thread brings no reminder, and the call that ends the thread before it names those that can go on. |
| Places | The first coder or debugger gives its thread its folder as a place (`places` in `threads.json`, with the branch at the last instruction). No other open thread writes there, in a submodule of it or in the project around it, and a parked one opens again only when its place is free. With several open threads each one stays in its place; a single one may go to another folder, as one goal always could, and then has several. `worktree_remove` frees the place. A debugger that checks a plan of the thread needs no place and no turn, whether or not it may run tests (section 7), and neither does the one that judges what it changed. For another thread it is held back like any debugger, and it never gets a place. An agent at work without a thread that is sent on for one is looked at like one that starts. |
| Branches | `worktree_add` and `branch_add` note in `threads.json` (`bases`) which branch they made and from which local branch; the first thread that writes on it has it. A coder of another thread is refused there until that one is over. |
| How many write | At most three threads have a coder or debugger at work. `"threads": {"writing": 4}` in the settings file changes it, beside `limits`, because an older `dgrm` refuses a limit it does not know. There is no page for it in `/setting`. |
| The same files | When an agent comes to rest and another open thread changed the same files of the repository, the news says so, once for each file and pair: whichever lands second has to be checked again. The thread keeps which repository a folder belonged to (`repositories`), so this works after a worktree was removed as well. It is only a hint and stops nothing. |
| Failed rounds | A check that passes in one thread clears no failure of another one that is open or parked. Whether it clears any is measured against the last report of the work in that same thread; a check without a thread clears none of a thread that goes on, and leaving a check out is about the thread of the last report (2027-01-01). |
| Uncommitted edits | What an agent left uncommitted for another thread, also one that ended, is put to the user before a coder or debugger starts, is opened again or gets a further instruction (section 7, `sharesThread`), whether or not it changes its thread. Not for a word to an agent at work. Before a further instruction only those changes inside of a submodule are known that an agent working in it made: nothing tells what one in the project around it changed there. Commits inside of submodules count for all, or each folder around one would be asked about. Work without a thread is not told apart. A coder is not told to commit checks that a debugger added for another thread. |
| `/new`, `/resume`, `/stop` | Open threads are parked and their wake-ups removed; the user reads which ones in one line. Agents, branches and files are still there, so the goals are kept, too. A restart and an update change nothing. |
| News | A line names the thread and its goal when there is another one to tell it from; `details` has `thread` for every agent that belongs to one. The cards of the agents stand in one area for each thread ("The agents beside the conversation"). |
| Older versions | The goal in `followup.json` becomes `t1` once. An older `dgrm` ignores `threads.json`, `wakes` and the `thread` of an instruction. |

**Landing** (`branch_land`, `src/land.ts`) brings the work of a thread back:

| Point | Rule |
|---|---|
| Direction | The coder merges the base into its own branch, solves the conflicts there and runs the checks; that needs no yes of the user, and no rebase. Then the base only moves forward to the branch, so what was checked is exactly what the base holds. |
| Which branch | The one checked out in the place of the thread, when it is the one its agents worked on. One that somebody switched to since is refused. |
| Base | The local branch noted by `worktree_add` or `branch_add` (`bases`). A branch from a commit, a tag, a remote branch or a detached checkout has none; then the commander names one with `base`, and only a local branch counts. |
| How it moves | Checked out in the folder of the commander or a submodule of it: `merge --ff-only`. Who else works there is part of the question. Checked out nowhere: `update-ref` with the commit it was seen at, so no file changes. Checked out elsewhere: refused. |
| Refused | In this order: nothing the base lacks (the thread is not over by that); a thread before it is not over; the base cannot be moved from here, or an agent writes there, or files there would be written over; an agent writes in the place or left files uncommitted; a change of a debugger is unchecked; the base has commits the branch lacks. The last one names the files both sides changed and those in which `git merge-tree` foresees a conflict. It is only a foresight: git older than 2.38 cannot tell, and then the answer says so. |
| Question | Asked each time, and once: one question shows the commits and who else works in the folder of the base (owner's decision of 2027-01-01; before there were two, and the commander was told of both in the same words). A yes holds for exactly these commits, this word of the debugger and those who work there; with any other the user is asked again. It counts as passed (`landingPassed`, otherwise `landing`) only when a debugger passed exactly the commits that would land: its last word about this folder for this thread is a pass, it was started to check a coder that had an instruction for this very thread (`Crew.lastCheck`), the commit is still the same and was so before and after it looked, and the files were those of the commit both times, also inside of submodules (`inside` in the notes of a debugger). What somebody changed and took back in between is not seen. This is looked at when the question opens. Without the user both are answered after the set time (section 5, "Answers without the user"), but one that did not pass never without having been shown (owner's decision of 2027-01-01). It shows the commits, whether a debugger passed exactly this commit, an earlier one (also whether before the base was brought in), another result or none, and which other threads or commanders changed the same files. That a coder's change was not checked is said, not refused: the user decides. |
| While it stands | The commander goes on after 30 seconds (section 5, "Questions that do not hold up the work"). Everything is looked at again after the yes. When a branch moved, somebody began to work there or the check no longer counts, nothing lands. |
| Afterwards | The thread is `landed`, its wake-up is gone, and the answer names the threads that waited for it, those that are behind the base now and those that changed the same files. Nothing is pushed; branch and worktree stay. |
| Several branches | One call lands one branch, the first that can. Afterwards every place of the thread and every branch noted for it is looked at anew, because the user may have answered late and the base that moved can be that of another one. The thread is `landed` only when none of them has anything left: no commit its base lacks, no uncommitted file, nobody at work, no unchecked change of a debugger, and nothing that keeps this from being known (base unknown or gone, no branch or another one checked out, folder gone). Else it stays as it is, and the answer names each with folder, branch and reason. A call that finds everything in order after an earlier landing ends the thread without a question. |
| Landed once | The base a branch went into is noted with the commit (`bases`, `landed`), also when the call named it, so a branch never goes into a second one. `landedBy` names the thread: one that takes the branch over later has not landed anything by that. A `base` in a later call is no mistake for a branch that has nothing left. |
| Not covered | A thread is needed, and its worktree must still be there. A submodule that landed is not recorded in the project around it: that is `git_commit`, as before. |

### Devices: one agent at a time (asked, 2026-12-30)

Two agents could use the same simulator and nobody noticed. Now a device belongs to one agent of this computer while it works (`src/locks.ts`).

| Point | Rule |
|---|---|
| Record | There is no list of holders and nothing is given back after a crash: a lock is derived from the files of the tasks. `using.json` in the folder of a task has the devices that its agent uses, and only its extension writes it. `locks` in `task.json` has what the commander declared. |
| By itself | Every call of a plugin's tool with a `device`, however deep it stands, also behind the MCP gateway, takes that device. A list of steps takes all of its devices or none. A UUID counts the same in small and in capital letters. Other names of the parameter are not known. |
| Declared | `locks: ["device:<id>"]` of `agent_start`, `agent_send` and `agent_reopen`. **Shell commands are not looked at**: many name no id, and one in a text that is only read would count as a use. |
| How long | Until the agent comes to rest, for whatever reason, or its process is gone. A run of the user keeps what was declared only while the report on that instruction is owed. |
| In use | The call or the start is refused at once and names the holder. Nobody waits inside of a run, so run locks cannot form a circle. An agent is refused before the commander is asked about its call, and takes the device after the yes, so one that waits for an answer holds none. |
| Runs of the user | The device is noted, and nothing is refused. So two can have one device then. |
| A word to an agent at work | It only adds locks. When it cannot be sent, the agent keeps what it had. An instruction to one at rest replaces them, and the answer names those it lost. One that comes to rest while the word is on its way keeps its locks when they are still free; else nothing is sent. |
| Taking | Look, write it down, look again; when somebody else is there, take it back, wait 50 to 200 ms and try again, three times. Both write before they look, so never do both get it. The commander writes `claiming` (its process) into `task.json`: for a further instruction until that is written, for a start and for opening again until the agent took it or did not come up. The folder of a writer is claimed the same way. Only then is a resting agent closed to make room. |
| A commander that dies | Its claim counts only while its process runs. Without a written instruction no pi was started, so the task is gone at once then; it is told as news only after a minute. With one a pi may still come up, so device and folder stay taken for a minute from the instruction on, unless it comes. A task without `claiming`, as an older version writes it, counts for a minute as well. |
| Whole computer | Commanders with another `XDG_STATE_HOME` note their state folder in `~/.local/state/dogr-pi-commander/roots/`, one file each. Every look reads all of them. An entry whose folder is gone does no harm. |
| Not covered | What the user does by hand, other users, agents of a `dgrm` before this version, and an agent that uses a device in the shell which nobody declared. A process that an agent left running goes on after its lock ended. |

### Named locks, and locks of a thread (asked, 2026-12-30)

More than devices can be there only once: a server for tests, a login, a release. Plain code cannot see their use, so the commander declares
them. A lock that nobody declares does not exist. They build on the locks of devices above, in the same files and with the same steps.

| Point | Rule |
|---|---|
| Names | `device:<id>`; `release` for version and tags of the repository where the work is, `release:<path>` for that of a submodule (never an empty path); anything else is a name of the project from `a-z`, `0-9` and `-`, at most 40 characters. |
| List of a project | One file for each name in `~/.local/state/dogr-pi-commander/projects/<project>/locks/`, with what it protects. It is created with `wx` and never changed, so two commanders can add the same one. An unknown name is refused with the known ones; `newLock` says what it protects and adds it, once the rest of `locks` was found to be right (in `goal_status` the whole call). `space_status` lists them. |
| Name of a release in texts | Worked out for who reads it and never saved: `release` for the repository of the commander's own folder, `release:<path>` for a submodule in it, "a release" for any other. The same lock is `release:lib` for one commander and `release` for another one whose folder is that submodule. So a name in a text can always be used in a call. |
| Project | The outermost repository: everything up to the first `/.git` before `/modules/` in the path of the git data. So its submodules, nested ones and worktrees of them share the list. A submodule with a real `.git` folder is a project of its own, and so is a folder without git. |
| For a run | `locks` of `agent_start`, `agent_send` and `agent_reopen`, held until the agent rests, like a device. Others of the same thread are kept out as well. |
| For a thread | `locks` of `goal_status` with `active`: all that the thread has from then on, `["none"]` for nothing. It is held while the thread is open **or parked** and keeps out everybody but its own agents. No devices. All new ones are taken or none. It is not given back, and the thread does not end, while an agent of it works; `branch_land` is refused then, before the question and once more after it, right before the base moves. |
| Record | `locks` of a thread in `threads.json`, with `claiming` until it is known that nobody claimed the same at that moment. `commander` there is the process that wrote the file. |
| In use | The call is refused and names the holder and who else waits. The goal itself is recorded all the same. The thread, when there is one, notes `waits`; without one the commander looks again later (`wake_after`), or, when the lock is left behind, is told to take it over with a goal. What the agent or the thread has already, or its own agents use, is not waited for. There is no queue: whoever asks first gets it. |
| Waiting | Every 5 seconds the watch looks at the locks that open threads wait for, those held within the space included. One line wakes the model when all of them are free, and the thread waits no more; the lock is not taken by that. When an agent comes to rest they are looked at at once, and the line stands in the message with its news. While the model works the line is held back until it is at rest, and is dropped when the thread got the lock meanwhile; so it is never old. A call that ends, parks or lands a thread says it in its answer instead. A thread that only waits brings no reminder. Parking ends the waiting. Opened cold, a commander is told without a turn, and the window shows all of it to the user. |
| Left behind | A lock of a thread that is parked, or whose commander is closed, is never cleared by itself: something half done may stand there. When none of its agents works, `goal_status` with `locks` can take it over after a yes of the user. Without the user it is agreed to only after it was shown (section 5, owner's decision of 2027-01-01). A thread that waits is told once when it comes to that. An agent cannot take over by itself; its thread does. |
| Behind a parked thread | An open thread that comes `after` a parked one, also further along, may not write, so its lock does not come free by itself. Who waits for it is told once. It is not left behind: nobody can take that lock over, and its commander has to act. |
| Taking over | The result says that the user agreed, so that the model does not tell it otherwise. After the yes everything is looked at again: when the thread was opened or its commander came back, nothing is taken. The new holder writes `over` into its own file, which makes the old claim void for every reader. The first commander removes its claim within seconds and tells its model; then the entry goes, too. A commander that opens, and a thread that is taken up again, wait until a taking over that is under way is decided, 2 seconds at most, because the other process may stand still. What is not decided then is said, also by `space_status`, until it is. |
| Circles | Only what is held while nobody works can form one: locks of threads, with `after`. The watch follows who waits for whom through all spaces and tells each commander in the circle once. Among the threads whose locks are waited for in the circle it names the one that got them last as the one to give way, with these locks, the same one to all. Once that circle is open and another one is left, that is told as well. Nothing is taken away by itself. |
| Release | `tag_add` and `git_push` with a tag are refused while somebody else holds the `release` of that repository, a working agent included, also one of the same thread; `thread` names the thread to which the tag belongs. Asked again after the yes to a push. When nobody holds it, nothing changes. |
| Not covered | What nobody declared, other users, and commanders before this version: they do not see these locks, and one that opens the space afterwards removes them from `threads.json`. |

**Checked** on 2026-12-30 in a trial with a real model and real agents, in a repository made for it. All four steps passed: a goal held a named
lock while another one waited for it and got it afterwards; an agent held one for its run, and the goal that waited was woken when it came to
rest; a tag was refused while another goal held the `release` and made for that goal; and the lock of a parked goal went over after the yes of
the user. Two faults showed and were repaired afterwards, checked with scripted stand-ins only: the line about a free lock could come after the
waiting goal had already used it, and the result of a taking over did not say that the user had agreed. Not tried with real agents: locks of
devices, circles, and the `release` of a submodule.

## 8. Safety (proposed)

pi does not ask before every tool call and has no sandbox of its own, so the worker extension has to set the limits.

| Risk | Rule |
|---|---|
| An agent reads or writes outside its folder | The commander is asked (below). The folders for temporary files are free, and so is reading installed programs and, for an agent in a submodule, the project around it. The planner writes its plan file and temporary files; any other change is asked about (below). |
| An agent or the commander calls a tool that a plugin brought | Asked about, unless the tool was tried (section 3). |
| An agent uses the network or changes the programs of the computer | The commander is asked. |
| An agent runs a git command beyond the usual work | The commander is asked (below). |
| A debugger changes files | Another debugger judges it before a coder goes on (section 6). Nobody is asked about the single call. |
| An agent reaches for the known places of keys and logins (`SECRETS` in `src/guard.ts`), for the files of the commander, or changes what runs later (shell profiles, timed jobs, pi's settings) | Refused, and nobody can allow it. Keys include what the keychain hands out. For the files of the commander and for keys a link counts by where it leads, whatever it is called, also as a relative word or a pattern in a command; only a plan is still read through one. Behind a link `..` has two meanings: a program goes up from where the link leads, while `cd` and pi's own file tools go by the text (tried with pi 1.12.0, 2026-12-27). A command and a path for a plugin are refused when either leads there. Signs of a pattern in quotes are plain text. Lists in braces that multiply, such as `{a..z}{a..z}`, are written out up to 1,000 words for one command text; above that it is refused, because any of the words could name a key. Other links in the work folder, such as `node_modules`, change nothing. |
| An agent runs a harmful command | Known dangerous commands (push, rewriting the history, publishing, changes through `gh`, removing outside the work folder) are refused and reported; the user decides. The command is read with its quoting, redirections, shell words and the programs that start another one. This catches mistakes, it is **not** a sandbox: a script file, another language or a form that is not recognised can do anything. |
| The guard stops working without anybody seeing it, for example after a change in pi | A call of `bash` without a text in `command`, or of `read`, `edit` or `write` without one in `path`, is refused, and so is one of `grep`, `find` or `ls` whose `path` is no text. The exception is a plugin's tool in the place of one of these: it may name its parameters in another way, and its calls are asked about like those of any tool that was not tried. Its `bash` is still refused when no command is found under a usual name (`cmd`, `script` and the like), and its `edit` and `write` without a `path`. When pi tells about the result (`tool_result`) of a call that never came by `tool_call`, the agent interrupts its run, writes the reason down (a rest with an error, which `task_report` also shows once the agent is gone) and closes. A false alarm would cut off real work, so it was tried with pi 1.11.0 (`test/worker.test.ts`, "seen"): built-in tools, those of a plugin and calls made by another tool, whether they work, fail, are refused, are not valid or are interrupted. Whatever had a result had come by before. What it cannot do: take back the first call that was missed, and notice when both events are gone. |
| Text an agent wrote or read contains instructions | It is data for the commander. Only the user's own messages are orders. |
| Runaway cost | Limits on agents at once, failed rounds for each work and in the space, and time per instruction. With too many agents a start is refused, unless one that is done can be closed (section 7). Failed rounds ask the user. When they set that questions are answered without them, this one is as well, after it was shown, but only once until the user has done something (section 5, owner's decision of 2027-01-01). Time only tells the commander, once; the agent goes on. A limit on money or tokens is not built. |
| The user types into an agent's pane | The user wins: the commander stops sending there and asks. |
| A claim is left behind after a crash | The claim names the commander's terminal; a claim whose terminal is gone may be taken over. |

### Git (asked)

A list of forbidden git commands is never complete: amend, rebase, switching the branch and `update-ref -d` of the main branch all ran
under the first version. Git is therefore judged the other way round.

| Verdict | Commands |
|---|---|
| Runs | What only reads, and for a planner nothing else, the rest of this row is asked about; for a coder also `add`, `commit`, `mv`, `rm`, `revert`, `apply`, `init`, unstaging, stashing and applying a stash, a new branch, a setting of the repository |
| Refused | Push, `update-ref`, a written `symbolic-ref`, `filter-branch`, `filter-repo`, `replace`, `prune`, expiring the reflog, `clean` with ignored files or repositories inside (`-x`, `-X`, `-ff`), settings of the user, aliases, worktrees, any change of another repository |
| Allowed first | Every other command, also one nobody thought of: amend, rebase, a reset that moves the branch, switch and checkout, merge, cherry-pick, renaming or deleting a branch, a new tag, remotes, `gc` |
| Allowed first, and kept before | What throws something away: `restore`, `checkout` of files, `reset --hard` and `--merge`, `switch --discard-changes`, `clean`, `stash drop`, `pop` and `clear`, forced changes of a branch, removing or moving a tag |

**Throwing away (owner's decision of 2026-12-27).** Before, this was refused for good, so the commander asked the user to run a `git restore`
that the user had agreed to. The owner wanted the commander to decide about it alone, without a button for the user, and first asked for all
of git. Of 107 refusals in 22 tasks only 10 were about git, so the rest stays refused: it leaves the computer or cannot be undone.

- Between the yes and the call the worker extension writes the files as a tree and notes where every branch, tag and stash points
  (`hold` in `src/snapshot.ts`, `kept.jsonl` of the task). When that fails the call does not run. `task_report` shows the last five as `kept`.
- git tidies up what nothing leads to after about two weeks, and the age of the thing itself counts: a stash of three weeks ago was gone
  at the next `gc` (tried with git 2.54.0). So a new tag object without a name is written that leads to each one that was removed or moved.
- Not kept: files that git ignores, and changes inside of submodules. So `clean -x`, `--recurse-submodules` and the setting
  `submodule.recurse` are refused, and so are settings and variables of git in the command that could name other files.
- git takes short forms of its options (`--har` for `--hard`). They count like the long ones.
- A planner and the commander itself still cannot do any of this.

A debugger only looks: it does not commit, merge, rebase, cherry-pick or revert at all, and any other change is allowed first. In a
repository of its own below the folder for temporary files an agent is not asked, so that it can try something out; what is refused
stays refused there, and throwing something away is asked about there too, because a worktree of the project can lie there.

### Allowing a single call (asked: the commander decides)

A call that is neither free nor refused waits inside the `tool_call` hook of the worker extension. The extension writes the question
into the log of the task; the commander is woken by a line without any text of the agent, reads the raw command or path with
`task_report`, and answers with `agent_answer`. The answer goes into `answers.jsonl` of the task and counts for that call only, except for
a row of steps (below).

- Plain code allows an answer only after `task_report` showed the question, and asks the user first when the user typed into that pane.
- No answer in ten minutes, an interrupt, or a command too long to be judged: refused.
- In a run the user began, the user is asked in the agent's own pane.
- A model judges here, so text that misleads the agent may mislead the commander too. What must never happen is therefore refused by
  plain code and is not put to anybody.
- While a call waits, `task_report` leaves out the plan and the last report. **Measured** on 2026-12-28 with an agent that tried a form in a
  simulator: 171 questions in 6 hours, about 13 seconds each. The reports had 9 KB in the middle, so context-mode cut 184 of 186, and every
  answer took a third call of the model to find the question. 88% of the calls of the commander in that time were for answers.
- The hook sees the call, not what it does: a script, a changed test or code given to an interpreter (`python3 -c`) can do anything without being asked about. This stops mistakes,
  it does not contain an agent that works against the user. That needs a sandbox of the system.

### Calls of agents without the commander (asked, 2026-12-31; the details are proposed)

A switch on the page **Permissions**, off at first and for every commander of the computer. While it is on, plain code lets a call through
that would wait for the commander. It is independent of the confirmations (section 5).

| Point | Rule |
|---|---|
| Where it is decided | In the `tool_call` hook of the worker extension, after everything that refuses and after the locks. What is thrown away is kept first; when that fails, the call does not run. |
| What stays refused | Everything that nobody can allow, among it the known places of keys and logins, a call too long to be judged, and a device in use. |
| What still waits | A planner's call that changes or may change files (`writes`), refused as before while another agent works in the folder. A call that may change a folder with files of `dgrm` in it, the folder of pi, whose plugins run inside of `dgrm`, or a file that decides what runs later (`near`; the last one is the owner's decision): a command that is not known to only read and names one of `STARTUP` in `src/guard.ts`, such as `curl -o ~/.zshrc`. In a run that the user began in the pane, the user is asked there as before. |
| When it counts | The agent reads the settings file anew for each call, so on and off count from the next one. A call that waits already stays with the commander. Nothing is remembered from a call that was let through. |
| Where the file is | The commander writes its path into the task (`settings`), at the start and when it opens the agent again: the terminal of an agent has the environment of the backend. A variable would also hand the path to every command of the agent. An agent of an older version has no path and goes on asking. |
| What is recorded | A note `passed` in the log of the agent with the tool, the call and the reason it would have been asked about. `task_report` shows the newest 30 since the last instruction, cut to 200 characters, and counts the older ones (`passedBefore`). The side with the agents shows each one. It wakes nobody. |
| Settings file | `"allowAgentCalls": true` at the top. An older `dgrm` leaves alone what it does not know there, while it refuses an unknown name in `limits` and `unattended`. Missing, or a file with a mistake: off. |

**Which keys are refused (`SECRETS` in `src/guard.ts`).** A list of known places: logins of ssh, git, clouds, package managers, password
programs and coding agents, the keychain, the histories of `zsh` and `bash`, and the data folders of the usual browsers. Nobody can allow a place on it, so it
has only what holds a login or a history that can show one, not the whole folder with the settings of a program. It is not complete: a key
anywhere else (`.env`, another hidden folder) counts like any other file. That such hidden folders and `~/Library` wait for the commander also
while the switch is on was proposed and turned down (owner's decision of 2026-12-31): the switch keeps its meaning, and only the list grew.
A command that reads a folder around such a place without naming it (`grep -r` in the home folder) is asked about, and runs with the switch on.

**What an agent may not change (`ownPlaces` in `src/guard.ts`).** Nobody judges its calls then, so plain code refuses any change of the
settings with the grants, the state with the tasks, answers and locks, and the installed program.

| Way | Rule |
|---|---|
| `write` and `edit` | Refused by where the path leads. |
| A shell command that names them | Refused when it writes there, and also when any command of the same text is not known to only read. A redirection into a file of which nobody can tell where it lies (`> "$F"`, or a relative one behind `cd "$D"`) counts as writing. A git command that only reads counts as reading. The variable with the folder of the task counts as such a name. |
| Code in the command (`python3 -c`, `node -e`) | Refused when it holds one of these paths or that variable. |
| A tool of a plugin that nobody tried | Refused when a parameter is such a path or one of a key; a longer text that names them waits for the commander. The parameters that the gateway takes as JSON text are read first, and a relative path counts from the work folder. |

**What gets around it.** A script file that an agent writes and then runs, a path that code puts together from parts, a program that clicks
in the window of the commander, a replaced `pi`, the state of a commander with another `XDG_STATE_HOME`, and a tool that does more than its
parameters say. All of these run as the user, so only a sandbox of the system could stop them. The commander did not see through a
script file before either, but it could wonder about the call. A changed test or `package.json` that `npm test` runs is the same as a
script file.

**Limits that are older than the switch.** They are there while it is off, too, and were in the released versions before it. A command that
is hidden behind a wrapper, a pipe, a here-document, a form of `sh -c` with other options or in another way on purpose can run without a
question, and then reach what is refused otherwise. In code that is a command in a variable, another name for `os.system`, a program started in
a way that `src/code.ts` does not know (`os.execvp`, `Bun.$`, `execa`), and what stands behind a part that is not written out. `~/.local/bin` is not protected: a program put there can take the place of another
one. The rules are there for mistakes, so such forms are not chased one by one.

**A sandbox of the system was tried and given up (checked, 2027-01-01).** The idea: run the `bash` tool of agents under `sandbox-exec`, off at
first, with the guard still judging before it. Tried by hand with tiny throw-away packages and a fake key, on macOS 27.0.1 with Xcode 27.3 and
Swift 6.4.4. The profile kept the key from being read, but ordinary Apple builds failed under it, so the trial ended at its first step and no code was kept.

- **Why:** SwiftPM, Xcode and the Swift compiler start `sandbox-exec` themselves, and macOS refused that second sandbox (`sandbox_apply:
  Operation not permitted`). `swift build` failed even under an outer profile that only says `(allow default)`, so looser rules do not help.
- **What failed:** `swift build` of a package with one file, `xcodebuild` of a package and of a project with a sandboxed script phase, and
  `swiftc` on a file with a macro (`@Observable`).

| Way around it | Why not |
|---|---|
| Let `sandbox-exec` leave the sandbox (`with no-sandbox`) | `swift build` passed, but so did reading the fake key through an inner `sandbox-exec` that allows everything. |
| Switch off the sandboxes of the tools (`swift build --disable-sandbox`; for `xcodebuild` other switches for packages, script phases and macros) | The builds passed, but every command, also one inside a script, needs the right switches, and a plain build fails. `SWIFTC_DISABLE_SANDBOX=1` did not help `swift build`. |
| A wrapper that adds these switches (not tried) | A call by its full path or through `xcrun` would miss it. |
| Run builds outside of the sandbox (not tried) | Package manifests and build scripts are free code, so they could do anything again. |

Not tried either: other ways to break out, the time it costs for each command, and git, npm, cargo and `simctl` inside the sandbox.

### What is not asked about any more (asked, 2026-12-29)

After the rows below there were still 80 questions of agents in 12 hours, and the commander had allowed nearly every one. Each costs it two
calls of its model and the agent about 15 seconds. 54 went through the gateway to MCP servers, 20 were for reading outside of the folder.

| What | Rule |
|---|---|
| Looking up tools | `mcp` with nothing but `search`, `describe`, `server`, `instructions` and what belongs to them, also for the commander itself. It may start a server that the user set up. |
| A simulator | For agents, what mobile-mcp does and reads on the screen of a simulator (`ON_SCREEN` in `src/plugins.ts`), also as a list of steps. The device has to be there as a simulator of Xcode, or be an emulator of Android; a real phone is asked about as before. A picture that is saved is judged like a file that is written. Installing, removing, data, addresses and logs are asked about. |
| Installed programs | Reading them (`installed` in `src/guard.ts`): packages of the system and of Homebrew, Xcode, the plugins of pi. Not the folders with settings. |
| What a plugin adds | pi-rtk-optimizer puts `export RTK_DB_PATH=...` in front of every command, so no command counted as reading. That variable with exactly its own file is no reason to ask (`RTK_HISTORY`). |
| A folder that was allowed | A yes to a call that only reads outside of the folder holds for that folder until the next instruction or a word of the user. The question names it in `reads`. One that also holds keys, logins, the files of the commander or the whole home folder is never opened that way. |

**Measured** by judging the 88 questions since 2026-12-28 21:00 again: 59 are not asked any more. What is left are a real phone, folders of
the user, the network, and git that changes branches or throws something away.

What this gives up: an app in a simulator can be connected to something real, for example to a terminal of the user, and nobody looks at what
an agent types there. The instruction has to say what is not to be touched.

### Allowing a row of steps (asked, 2026-12-28)

Of those 171 questions 90 were asked twice or were about the agent's own conversation, which was repaired before (0.9.31). Of the other 81
all but about 12 were the same step again: a tap, a swipe or a text on the same simulator. So `agent_answer` has `further`.

| Point | Rule |
|---|---|
| What is offered | The question has `repeat` with the tool and what has to stay the same. The worker extension writes it (`repeatOf` in `src/plugins.ts`), and it alone decides what is covered. |
| For which calls | A tool of a plugin, called with a `device` and with nothing but plain values. Not the shell, code, files and the network, not a tool with rules of its own, not a planner's call. `mobile_batch_commands` takes a list of steps, so it is never part of a row. |
| What may differ | Places on the screen, typed text, the direction, length and time of a gesture, and how a screen is shown (`LOOSE`). Everything else is compared, also what is not known: another device, app, file, address or button is another question. |
| How long | Until the next instruction, a word of the user in that pane, or the end of the agent. It is kept in the memory of the agent only. |
| What it gives up | The commander does not see the later steps. They stand in the pane of the agent, and the window says "allowed until its next instruction". What is refused by plain code stays refused, because that is looked at before. |
| Versions | An agent from before 0.9.35 offers nothing, and an older commander does not take the offer: both ask about each call as before. |

## 9. How the parts work (built)

The first milestones, M1 to M4, are built. What they were and what was tried for them is in `docs/history.md`.

### The start command and the claim

- **`bin/dgrm.js` checks the version of Node.js** before it loads the TypeScript. A login shell often finds an older Node.js than the
  terminal in use, and that one only printed a stack trace.
- The start command finds its backend by the socket in its own terminal's environment (`HC_TERMINAL_SOCKET`,
  `DGRN_TERMINAL_SOCKET`), never by the connection `dgrs use` made current: ids like `t1` exist in every backend.
- A claim counts as left behind when its start command or its terminal is gone.
- The settings offer the models pi itself names. pi runs without the user's extensions (`-ne`), so a model that only an
  extension brings is not offered; the commander and its agents could not use it either. The models of Antigravity are the exception
  since 2026-12-24, and those of a plugin that is switched on for the commander since 2026-12-25 (section 3).
- Program arguments are not shown to the model, because they can hold a password.

### The commander extension

`extensions/commander.ts` is the file pi loads and only puts the parts in `src/commander/` together. Each part is a function that gets the
parts it needs, and returns what others need of it or registers its tools.

- What several parts change stands in one `Context` (`src/commander/context.ts`); everything else stays inside its part.
- The model gets the tools in the order in which they are registered, and the prompt cache depends on that order. So two files register
  their tools in two steps (`startTool` and `agentTools`, `spaceTools` and `readingTools`).
- `AGENTS.md` says what each file holds.

### Between the commander and its agents

- **Orders and reports are files**, in `$XDG_STATE_HOME/dogr-pi-commander/<space>/<task>/` (`~/.local/state` without the variable),
  readable by the user only. Each file has one writer: the commander writes `task.json`, `orders.jsonl`, `answers.jsonl` and
  `seen.json`, the agent `notes.jsonl`, `kept.jsonl`, `using.json` and `level.json`. So nothing is lost when one of them restarts. A backend can set `XDG_STATE_HOME` for its terminals; the files are then there.
- **What the commander is told counts as told once pi has written it** (2026-12-31, `src/delivery.ts`). While its model works a message waits
  in the memory of pi, and a crash took it away although it was noted as dealt with. Now `seen.json` keeps in `untold` how far the commander
  had got before the oldest news that is still on its way; the message has arrived with `message_end`, and with the next event of pi it is
  written. The next commander goes back to `untold`, so news can come twice but is not lost; an older version ignores the field. Notes about
  locks and due wake-ups are noted as told where they come from, so their texts stand in `undelivered.json` until then. When a commander is
  only opened, such a wake-up is over and the user is shown it. News that is only shown counts at once while pi is at rest. While pi is busy
  it is sent with `triggerTurn: false`, so that it cannot steer the running turn, and counts once it stands in the conversation: pi writes it
  at once while it shortens the conversation and at the end of the turn otherwise, and tells extensions of neither. Such news overtakes what
  waits for the end of a turn, so each piece of news is confirmed for itself. pi's own window throws its queue away when it is interrupted;
  what was in it is then shown at once (the window of the commander runs pi without a screen, where the queue stays until the next turn). Answers to questions beside the work do
  not go into that queue while the model works ("Questions that do not hold up the work"). Not covered: a conversation in
  which nobody spoke yet is in no file, so what is only shown there does not come again.
- **The files are looked through every second, but not more of them than needed** (2026-12-31). A task is opened by its number, a look of the
  commander reads only `seen.json` of an agent that is known to be gone, and the window compares agent by agent, so what a gone agent said
  is made into text once. Measured on one Mac with 300 made-up tasks, 3 of them open with 400 notes each: a look of the commander (`news`
  and `list`) went from 20 to 11 ms and from 1239 to 645 files, a look of the window from 18 to 12 ms, finding one task from 9 to 0.03 ms
  and `report` from 47 to 21 ms. **The logs are read whole on purpose**: what is left is spent on opening hundreds of small files. Logs that
  cost nothing at all would save another 2 ms of a look (1 ms with 60 notes, 9 ms with 2000), which is not worth a memory of read logs that
  can go stale.
- **Instructions are not typed into the terminal.** The worker extension hands them to pi. A text with several lines stays one message,
  it cannot mix with what the user is typing, and the log can tell the two apart.
- **News names facts only.** The line that wakes the commander's model holds no text of the agent, because it stands where the user's words
  stand. The report is read with a tool, as data. An agent writes its report, what it changed and its rest one after the other, and is
  told about at its rest; so the news covers its whole run, also what a look in between has seen already. Before, such a look used the
  outcome up, and with a question the reminder to answer it as well (seen in the trial of 2026-12-30).
- **A closed agent whose work was over wakes nobody** (2027-01-01, seen in a trial with real models: every pane the user closed after the
  landing cost a request and looked like a failure). Over means: its last report was told and says `done`, or is the rejection of a debugger
  that checked the work of a coder or planner; nothing was given to it or asked by it since; and no change or finding of it waits for a
  check, a repair or a decision (`Crew.#isOver`). A finding waits until the work passed, or was mended and the repair of a coder decided
  about, all in the thread of the finding; once that thread is over it waits only for a repair that was begun (section 7). The closing is then shown as a plain line (`finished` in the details of the news), and whoever
  looks for the end of the conversation looks past it (`onlyClosed` in `src/resume.ts`). Every other agent that disappears wakes the model and is shown as a failure, as before.
- **Plain code asks the user**, not the model: before a coder or a debugger starts next to uncommitted changes, or next to a working
  agent of the user where a worktree is no way (section 7), before a model the user did not set is used, before the work goes on after several failures, and before the commander goes on after
  the user typed. It asks only about a start or an instruction that can happen, and a yes to going on counts once that worked.
- A new terminal has the environment of the backend. `PATH` and `PI_CODING_AGENT_DIR` are handed on; an API key that exists only as a
  variable of the user's shell is not, because other users of the computer can read program arguments.
- An agent runs without the user's extensions, except for the plugins that the user switched on for agents (section 3), without their skills,
  without the MCP servers of pi itself, and without the project's own pi settings (`--no-approve`).

### Settings, plans and limits

- **The settings are read for every start**, so a change counts at once. A mistake in the file stops the start and is named, because a wrong
  model costs the user money.
- **The plan lies with the task**, not in the project, so it cannot end up in a commit.
- **The shell of a planner** runs what is known to read. At first it had none, but a plan often needs the history and the differences
  between branches. A list of what changes something is never complete, so the list names what reads. Two parts are left open: a variable
  among the parameters can hide an option, and a pattern can hide a mark of `awk`.
- **A planner that has to change something** asks (owner's decision of 2026-12-25). Before, it was refused and could only stop and report.
  The price: "a planner changes nothing" is the judgement of the commander now, no longer held by plain code. What holds it:
  - What no agent may do stays refused, and files below the folder for temporary files are free.
  - The question is marked `writes` when the call changes files or nobody can tell, as with tests and scripts. The commander is told that
    a planner seldom needs it, and both prompts say so. There is no limit on the number of questions; one can follow when it is needed.
  - It cannot be allowed while another agent works in the folder, and from the permission to the end of the call nobody else is started
    there. The agents of other commanders are asked about, as for a coder.
  - The folder is compared before and after the call. The commander gets the files and lines and is told to pass them on to the user;
    `task_report` keeps them. Without git it only says that something may have changed.
- **Rounds** are the reports that say `failed` or `rejected`, and the runs without a report, since the last message of the user. A passed
  check clears those of its own folder: the `done` of a debugger whose `checks` names work that was itself reported as `done`, and a
  rejection only when that work was handed in again after it. Without this the `done` of a debugger that only found a cause would clear
  them, and the commander could go from failure to cause and back without the user being asked. For the same reason a plan that passed
  clears only what was wrong with the plan. When the commander leaves out the check of work that was handed in again (`review_skip`), its
  earlier failures are cleared as well.
  They are counted for each work, that is the task of a coder or planner with the debuggers that check it, and the question comes from
  plain code before that work goes on, or before a start that names no work. Over the whole space twice as many ask, whatever the work: a count
  for each work alone would start again with every new task, which the commander can make itself. Until 0.9.35 there was only one count for the
  space. It stopped everything for two nights, once for two agents that had each corrected something and once for the wording of a test.
- **Time** counts from the moment an instruction was taken. The agent is not stopped; the commander hears of it once.
- Files of agents that are gone are removed 30 days after they last came to rest, or after the task began when they never did (until 0.9.58
  always after that). Their conversations are kept (section 3).

### Worktrees and their cards

- **The folder and the name are those of Dogr Desktop**: `~/.dogr/worktrees/<repository>/<branch as a slug>`. Another parent folder that the
  user set in the desktop is not known to the commander.
- **The space of a worktree is `<home space>.w<number>`.** The id alone tells whose it is, also after a restart, and `dgrm` refuses to start
  in one. The desktop finds the repository of a space through git, so it should draw the worktree inside the card of its
  repository; this was seen in its window.
- **Only worktrees the commander made can be removed.** They are listed in a file next to the tasks. Removal is never forced: git refuses
  when files are changed or new, and plain code refuses while a pane is open there or when no branch is checked out, because commits
  without a branch would be lost. Files git ignores are deleted with the folder.
- **The card goes with the worktree** (asked, 2026-12-31; `src/cards.ts`). The backend knows a space only by its terminals. Dogr Desktop
  itself remembers a card without panes, with the folder it had (`hollow`), and shares that through the document `dogr-workspaces` of the
  backend. After `worktree_remove` the commander takes that one entry out, and every window of the desktop follows the document. It does so
  only when it removed the folder itself: a worktree that was removed outside, for example in a terminal, keeps its card, because the user
  decides about that one in the desktop. The entry has to be in a space of the commander, name that very folder and have no pane open.
  - The desktop writes the entry only after it saw the last pane close, and each window may do so. So the removals are noted in
    `removed-worktrees.json` next to the tasks, and looked at again every five seconds for one minute. The age is checked before anything is
    removed, so a commander that is started later touches no card. The price: a desktop that was offline meanwhile keeps a card too many.
    Where in doubt a card stays, because one too many can be removed by hand and a lost one cannot be brought back.
  - A folder that is there again, because the user restored it, ends the note at once; that is looked at about every second. So does a pane
    seen in that space.
  - **The number of a space is never given out again**, or a new worktree would take over a card that the user keeps. The next one is above
    the highest ever given (`worktree-number.json`), those of both lists, those of the spaces the backend shows, and every one the document
    of the desktop names, also in a form that is not known. A document that cannot be read stops no `worktree_add`. What is not covered: a
    number from before 0.9.46 that neither a list nor the backend nor the document names at that moment.
  - The document is written with its version, so a change of the desktop in between is not lost. A form of it that is not known is left
    alone. A desktop so old that it does not share its cards keeps the card.
  - Cards from before 0.9.46 stay: nothing noted then whether the commander or somebody else had removed the folder.
- **A new branch in the home folder** is refused while an agent of the commander changes it. Uncommitted changes and working agents of the
  user are asked about by plain code. Names that git could take for an option never reach it.
- **A check goes where the work was done**, also when the model forgets to name the worktree.

Not covered: submodules in a worktree (it starts without them). A worktree of a submodule itself works; a branch name stands for one
worktree only, also across repositories.

### What other programs read

Dogr Desktop, Collie and, through it, the phone app read files and labels of `dgrm`, and Collie writes the answers from the phone.
`contracts/` holds samples of this data, and `test/contracts.test.ts` checks that the code still writes and reads exactly them. One that
was released is never changed or removed; `contracts/README.md` says how one is added. What the window of the desktop shows is described in
the design page of [Dogr Desktop](https://github.com/mithyer/dogr-desktop), section "Commander".

## 10. Not checked yet

- A whole piece of work with a real model and real agents on dogr-backend. Tried there: coming back after a restart, with stand-ins for pi
  (section 3), and how it names the program of a pane (section 4). `test/extension.test.ts` starts, reads and ends an agent with a stand-in
  for that backend.
- A space on another machine. Version 1 assumes the commander runs where the backend runs.
- The window in Dogr Desktop: selecting text while the window takes the mouse, and input methods for other scripts. It was checked in a
  herdr-core terminal only.
