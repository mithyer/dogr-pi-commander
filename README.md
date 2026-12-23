# Dogr Pi Commander

**An agent that directs other [pi](https://github.com/earendil-works/pi) agents and writes nothing itself.** You talk to
the commander of a space in [Dogr Desktop](https://github.com/mithyer/dogr-desktop); it works out what you want, starts a pi
agent for each role with a model you chose, watches them, and reports back.

> **State: second step (M2).** The commander claims its space, tells you what runs there, and directs one coder at a time from the
> instruction to the report. Planner, debugger, several models and worktrees are not built yet. The plan is in
> [docs/design.md](docs/design.md).

## The idea

| Point | Rule |
|---|---|
| Pi only | The commander is a pi extension and every agent it directs is pi. Other coding agents are not supported. |
| One per space | A space has at most one commander, and the commander acts only in that space and in the worktrees it made for it. |
| Observe | It sees every pane in its space and knows exactly what its own agents are doing. |
| Command | It starts, instructs, interrupts and stops the agents it started. |
| Roles | `planner`, `coder` and `debugger`. Each role has one or more models, in the order you prefer. |
| No output of its own | It has no tool that edits a file or runs a free command, so this does not depend on the prompt. |

Every agent runs in a pane of its own, so you can watch it and take over at any time. The commander works on the panes through
`dgrs`, the command-line tool of [Dogr Shell](https://github.com/mithyer/dogr-shell).

## Try it

You need Node.js 22.19 or newer, pi 1.11.0 or newer with a model you are logged in to, and a pane of a space in Dogr Desktop.

```sh
git clone https://github.com/mithyer/dogr-pi-commander.git
cd dogr-pi-commander
./bin/dgrm.ts
```

`dgrm --help` lists the options. Leave pi as usual and the space is free again. The start command runs pi without your own
extensions, skills and MCP servers, because any of them could bring a tool that writes.

Then say what you want. The coder opens in a new tab, uses the model of the commander unless you name another one, and commits on the
branch that is checked out. `git push` and other risky commands are refused, and so are `edit` and `write` outside the folder. That
catches mistakes; it is **not a sandbox**, because a shell command can hide what it does.

## Develop

| Purpose | Command |
|---|---|
| Install the type checker and pi's types | `npm install --ignore-scripts` |
| Check the types | `npm run check` |
| Run the tests (stand-ins for dgrs and the model; no real model is called) | `npm test` |

## License

Licensed under the [Apache License, Version 2.0](LICENSE).
