import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createFixWorkspace, parseFix, stageFix, runIsolatedTests, validateTestedFix, checkSourcePath, verificationCommand } from "./isolated-fix.ts";
import { proposePatch, type PatchDeps } from "./patches.ts";

test("an actual source fix is staged and tested in a copy, then requires approval and a matching main file", async () => {
  const root = await mkdtemp(join(tmpdir(), "traceon-fix-test-"));
  const before = "module.exports = (a,b) => a - b;\n";
  const after = "module.exports = (a,b) => a + b;\n";
  await writeFile(join(root, "sum.cjs"), before);
  await writeFile(join(root, "package.json"), JSON.stringify({ scripts: { test: "node --test test.cjs" } }));
  await writeFile(join(root, "test.cjs"), 'const test=require("node:test"),assert=require("node:assert/strict");test("sum",()=>assert.equal(require("./sum.cjs")(2,3),5));');
  await writeFile(join(root, ".env"), "API_KEY=secret");
  await mkdir(join(root, "data"));
  await writeFile(join(root, "data", "private.db"), "private data");
  const workspace = await createFixWorkspace(root);
  assert.equal(existsSync(join(workspace, ".env")), false);
  assert.equal(existsSync(join(workspace, "data")), false);
  assert.equal((await runIsolatedTests(workspace, "node --test test.cjs")).ok, false);
  const files = [{ path: "sum.cjs", edits: [{ oldText: "a - b", newText: "a + b" }] }];
  const proposal = parseFix(JSON.stringify({ explanation: "Use addition", files }), [{ path: "sum.cjs", startLine: 1, text: before }]);
  const changes = await stageFix(root, workspace, proposal.files, new Map([["sum.cjs", before]]));
  assert.equal(await readFile(join(root, "sum.cjs"), "utf8"), before);
  assert.equal(await readFile(join(workspace, "sum.cjs"), "utf8"), after);
  assert.equal((await runIsolatedTests(workspace, "node --test test.cjs")).ok, true);
  await validateTestedFix(workspace, changes);
  const deps: PatchDeps = { root, requestApproval: async () => false, waitForServerHello: async () => true, onUpdate() {} };
  assert.equal((await proposePatch(deps, files, "Tested fix")).status, "rejected");
  assert.equal(await readFile(join(root, "sum.cjs"), "utf8"), before);
  const accepted = await proposePatch({ ...deps, requestApproval: async () => true }, files, "Tested fix");
  assert.equal(accepted.status, "applied");
  assert.equal(await readFile(join(root, "sum.cjs"), "utf8"), after);
  await writeFile(join(root, "sum.cjs"), before);
  await assert.rejects(proposePatch({ ...deps, requestApproval: async () => { await writeFile(join(root, "sum.cjs"), "user edit"); return true; } }, files, "Tested fix"), /changed while/);
  assert.equal(await readFile(join(root, "sum.cjs"), "utf8"), "user edit");
});

test("unapproved paths, private replacements, and test changes are rejected", () => {
  for (const path of ["../outside.py", ".env", "node_modules/a.js", "tests/test.py", "sum.test.js"]) assert.throws(() => checkSourcePath(path));
  assert.throws(() => parseFix(JSON.stringify({ explanation: "x", files: [{ path: "not-approved.js", edits: [{ oldText: "a", newText: "b" }] }] }), []), /approved source/);
  assert.throws(() => parseFix(JSON.stringify({ explanation: "x", files: [{ path: "sum.cjs", edits: [{ oldText: "[redacted:password]", newText: "x" }] }] }), [{ path: "sum.cjs", startLine: 1, text: "[redacted:password]" }]), /private value/);
});
test("Python verification uses the project's declared test framework", async () => {
  const root = await mkdtemp(join(tmpdir(), "traceon-python-command-"));
  await mkdir(join(root, "tests"));
  await writeFile(join(root, "requirements.txt"), "starlette\n");
  assert.match(verificationCommand(root)!, /unittest discover/);
  await writeFile(join(root, "requirements-dev.txt"), "pytest>=8\n");
  assert.match(verificationCommand(root)!, /pytest -q tests/);
});
