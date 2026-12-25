#!/usr/bin/env node
// What people start as `dgrm`. An older Node.js cannot read the TypeScript of the start command and would only print a stack trace,
// so this file is plain JavaScript, checks the version and says in one line what is missing. Dogr Desktop shows that line, too.
// Take care: it has to run on old versions itself. Everything else belongs into dgrm.ts.
// TEST:dgrm.test.ts[old Node.js]

import { readFileSync } from "node:fs";

const { version, engines } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
/** The oldest version that works, as `package.json` names it (">=22.19.0"). */
const oldest = engines.node.slice(2);
const need = oldest.split(".").map(Number);
const own = process.version.slice(1).split(".").map(Number);
// The first of major, minor and patch that differs decides.
const differs = need.findIndex((part, at) => own[at] !== part);

if (process.argv[2] === "--version") {
  // Dogr Desktop and install.sh read this line. It needs nothing else, so it is answered on every Node.js.
  console.log(`dgrm ${version}`);
} else if (differs < 0 || own[differs] > need[differs]) {
  await import("./dgrm.ts");
} else {
  // The path tells which of several installations was found: a login shell often finds another one than the terminal in use.
  process.stderr.write(`dgrm: Node.js ${oldest} or newer is needed, but ${process.execPath} is ${process.version}.\n`);
  process.exitCode = 1;
}
