# Dogr Pi Commander

**An agent that directs other [pi](https://github.com/earendil-works/pi) agents and writes nothing itself.** You talk to
the commander of a space in [Dogr Desktop](https://github.com/mithyer/dogr-desktop); it works out what you want, starts a pi
agent for each role with a model you chose, watches them, and reports back.

> **State: design stage.** There is no program to run yet. The draft is in [docs/design.md](docs/design.md).

## The idea

| Point | Rule |
|---|---|
| Pi only | The commander is built on pi's SDK and every agent it directs is pi. Other coding agents are not supported. |
| One per space | A space has at most one commander, and the commander acts only in that space and in the worktrees it made for it. |
| Observe | It sees every pane in its space and knows exactly what its own agents are doing. |
| Command | It starts, instructs, interrupts and stops the agents it started. |
| Roles | `planner`, `coder` and `debugger`. Each role has one or more models, in the order you prefer. |
| No output of its own | It has no tool that edits a file or runs a free command, so this does not depend on the prompt. |

Every agent runs in a pane of its own, so you can watch it and take over at any time. The commander works on the panes through
`dgrs`, the command-line tool of [Dogr Shell](https://github.com/mithyer/dogr-shell).

## License

Licensed under the [Apache License, Version 2.0](LICENSE).
