# Dogr Commander

**An agent that directs other coding agents and writes nothing itself.** You talk to the commander of a space in
[Dogr Desktop](https://github.com/mithyer/dogr-desktop); it works out what you want, starts the coding agents you chose
for each role, watches them, and reports back.

> **State: design stage.** There is no program to run yet. The draft is in [docs/design.md](docs/design.md).

## The idea

| Point | Rule |
|---|---|
| One per space | A space has at most one commander, and the commander acts only in that space and in the worktrees it made for it. |
| Observe | It sees every agent in its space: what it is doing, what it printed, whether it waits for an answer. |
| Command | It starts, instructs, interrupts and stops the agents it started. |
| Roles | `planner`, `coder` and `debugger`. You choose the agent and the model behind each one. |
| No output of its own | It has no tool that edits a file or runs a free command, so this does not depend on the prompt. |

It works on terminals through `dgrs`, the command-line tool of [Dogr Shell](https://github.com/mithyer/dogr-shell).

## License

Licensed under the [Apache License, Version 2.0](LICENSE).
