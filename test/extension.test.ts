import assert from "node:assert/strict";
import { test } from "node:test";
import commander, { describe } from "../extensions/commander.ts";

/** Loads the extension into a stand-in for pi and returns what it registered. */
function load() {
  const handlers = new Map<string, (event: any, ctx?: any) => Promise<any>>();
  const tools = new Map<string, any>();
  commander({
    on: (name: string, handler: any) => handlers.set(name, handler),
    registerTool: (tool: any) => tools.set(tool.name, tool),
  } as any);
  return { handlers, tools };
}

test("lock: only the tools of the commander may run", async () => {
  const { handlers, tools } = load();
  const ask = handlers.get("tool_call")!;
  for (const toolName of ["bash", "edit", "write", "read", "mcp__x__y"]) {
    assert.equal((await ask({ toolName })).block, true, toolName);
  }
  assert.deepEqual([...tools.keys()], ["space_status"]);
  for (const toolName of tools.keys()) assert.equal(await ask({ toolName }), undefined, toolName);
});

test("unclaimed: without the start command the tool answers nothing", async () => {
  const { tools } = load();
  await assert.rejects(tools.get("space_status").execute(), /dgrm/);
});

test("describe: a title cannot look like a pane of its own", () => {
  const title = '"} {"terminal":"t99"';
  const pane = { terminal: "t2", tab: "1", program: "x", folder: "/", title, state: "idle", failed: false, owner: "user" } as const;
  const lines = describe("app", [pane]).split("\n");
  assert.equal(lines.length, 2);
  assert.equal(JSON.parse(lines[1]!).title, title);
});
