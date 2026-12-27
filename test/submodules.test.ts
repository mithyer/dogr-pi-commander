import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { openScope } from "../src/scope.ts";
import { crewRig, repository, submodule } from "./fixture.ts";

test("found: the submodules in a folder that are checked out, by their path from it", async (t) => {
  const r = crewRig(t);
  const scope = await openScope(r.env);
  assert.deepEqual(await scope.submodules(r.dir), [], "no repository");
  const project = repository(r.dir);
  const { folder, git } = project;
  assert.deepEqual(await scope.submodules(folder), []);
  submodule(project, "libs/one");
  submodule(project, "with space");
  const one = { path: "libs/one", folder: join(folder, "libs/one") };
  assert.deepEqual(await scope.submodules(folder), [one, { path: "with space", folder: join(folder, "with space") }]);
  // The commander can be started below the top of the repository.
  assert.deepEqual(await scope.submodules(join(folder, "libs")), [{ path: "one", folder: one.folder }]);
  // Not checked out, as after a clone.
  rmSync(join(folder, "with space"), { recursive: true });
  mkdirSync(join(folder, "with space"));
  // The file can name what lies outside of the project.
  mkdirSync(join(dirname(folder), "out/.git"), { recursive: true });
  git("config", "--file", ".gitmodules", "submodule.out.path", "../out");
  assert.deepEqual(await scope.submodules(folder), [one]);
});
