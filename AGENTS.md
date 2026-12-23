# Project guidelines

- **Everything in this repository is English:** code, comments, program texts, prompts, documentation and commit messages. Use Conventional Commits. Run `tools/install-hooks.sh` once per clone; its hooks reject CJK text in comments, documents and commit messages. Never bypass them with `--no-verify`. `python3 tools/check-english.py --all` checks every file.
- Read `docs/design.md` first. It separates what the owner asked for, what is only proposed, and what was checked. Keep it current when a decision changes.
- Every type, field and function gets a comment; public API documents each parameter and the result. Point to the tests with a `// TEST:<file>[<test>]` line.
- **Pi only.** The commander and every agent it directs are pi. Do not add a layer or an adapter for another coding agent.
- The commander must never get a tool that edits project files or runs a free command. Adding a tool that changes anything means updating the tool table in `docs/design.md` in the same commit.
- Every call to `dgrs` goes through the one module that checks the scope. `dgrs` itself does not know about spaces and would act on the whole backend.
- Test against a scratch backend (`dgrs scratch start`) with its own `DGRS_CONFIG_DIR` and `HOME`, never against a session somebody works in. Do not start a real coding agent in a test without permission: use a scripted stand-in.
- Never write secrets, real terminal output or a person's paths into code, tests, documents or commits.
- **Commit and push on your own when it makes sense** (owner's decision of 2026-12-23): when a coherent piece of work is finished and its checks pass, commit it and push `main` without asking. The repository is public, so look through the diff for secrets and personal data first. Never force-push, and never push work that is half done or failing.
- Run `npm run check`, `npm test` and `git diff --check` before committing. `bin/dgrm.ts` is the start command, `extensions/` what pi loads (`commander.ts` in the commander, `worker.ts` in every agent), `src/crew.ts` the life of the agents, `src/tasks.ts` the files between the two, `src/guard.ts` what an agent may not do, `src/snapshot.ts` and `src/review.ts` what a run changed and which change a debugger still has to judge, `src/recovery.ts` what happens when a model does not answer, `src/scope.ts` the one module that calls `dgrs`.
