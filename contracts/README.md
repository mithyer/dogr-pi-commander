# Contracts

Samples of the data that other programs read from `dgrm` or write for it. Everything in them is made up. `test/contracts.test.ts` checks that
the code of this repository still writes and reads exactly this; the readers can test themselves with the same files.

| File | What it is | Written by | Read by |
|---|---|---|---|
| `claims.json` | Which spaces have a commander | `src/claim.ts`, `bin/dgrm.ts` | Dogr Desktop, Collie |
| `ask.json` | The open question, how earlier ones ended, and what became of the answers | `src/phone.ts` | Collie, and through it the phone app |
| `reply.json` | Answers from the phone | Collie | `src/reply.ts`, `src/phone.ts` |
| `agent-news.json` | The `details` of the news about agents in the conversation of a commander | `extensions/commander.ts` | Collie, and through it the phone app |
| `labels.json` | The labels on the terminals of agents | `src/scope.ts` | Dogr Desktop, Collie |

Each file has `about`, which explains it, and `samples` by name. The first three also name the document or the file that holds the data.

**A sample that was published with a version is never changed or removed: programs that read it are out there. Only new ones are added.**

- A field that is there only sometimes: add a sample with it.
- A field that is always there from now on: add a sample with it under a new name, let the test of the old name make the new one as well, and
  put the old one on the list `OUTGROWN` in the test. What it holds is still checked then.
- Anything else, such as another name, type or meaning of a field, breaks the readers that are out. It needs another name in `schema`, and
  the owner has to agree first (`AGENTS.md`).
