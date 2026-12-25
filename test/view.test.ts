// Where the line between the two sides is kept.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { shareStore } from "../src/ui/view.ts";

test("shareStore: keeps the part of the conversation, and nothing in the file can disturb the window", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-view-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = shareStore({ XDG_STATE_HOME: dir });
  assert.equal(store.read(), undefined);
  store.write(0.4);
  assert.equal(shareStore({ XDG_STATE_HOME: dir }).read(), 0.4);
  store.write(undefined);
  assert.equal(store.read(), undefined);
  for (const text of ["", "null", "[]", '{"share":"wide"}', '{"share":7}', '{"share":0}']) {
    writeFileSync(join(dir, "dogr-pi-commander", "window.json"), text);
    assert.equal(store.read(), undefined, text);
  }
  // A folder that cannot be made is no reason to fail.
  const blocked = shareStore({ XDG_STATE_HOME: join(dir, "dogr-pi-commander", "window.json") });
  blocked.write(0.4);
  assert.equal(blocked.read(), undefined);
});
