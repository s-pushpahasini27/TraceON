import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TraceonHost } from "@traceon/schema";
import { startMcpServer } from "@traceon/mcp-server";
import { addCommand, configCommand, denySettings, readSaved, saveConfig } from "./connect.ts";

const host = {} as TraceonHost; // nothing connects, so no tool runs

test("connect: the saved port and token come back after a restart; a taken port falls back and the file is rewritten", async (t) => {
  const file = join(mkdtempSync(join(tmpdir(), "traceon-connect-")), "mcp.json");
  assert.equal(await readSaved(file), undefined);

  const first = await startMcpServer(host);
  t.after(() => first.close().catch(() => {}));
  await saveConfig(file, first.url, first.token);
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600); // POSIX mode bits
  await first.close();

  const saved = await readSaved(file);
  assert.equal(saved?.token, first.token);
  const again = await startMcpServer(host, saved);
  t.after(() => again.close());
  assert.equal(again.url, first.url);

  const other = await startMcpServer(host, await readSaved(file)); // the port is taken by `again`
  t.after(() => other.close());
  assert.notEqual(other.url, again.url);
  chmodSync(file, 0o644);
  await saveConfig(file, other.url, other.token);
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600); // POSIX mode bits
  assert.equal((await readSaved(file))?.port, Number(new URL(other.url).port));
  assert.equal((await readSaved(file))?.token, first.token);


  writeFileSync(file, JSON.stringify({ mcpServers: { traceon: { url: "http://evil.example:80/mcp", headers: { Authorization: `Bearer ${"a".repeat(64)}` } } } }));
  assert.equal(await readSaved(file), undefined, "only a 127.0.0.1 address is reused");
  writeFileSync(file, "{ broken");
  assert.equal(await readSaved(file), undefined);
});

test("connect: the copy-paste command, the --mcp-config form and the settings snippet", () => {
  const t = "f".repeat(64);
  assert.equal(addCommand("http://127.0.0.1:4100/mcp", t), `claude mcp add --transport http --scope user traceon http://127.0.0.1:4100/mcp --header "Authorization: Bearer ${t}"`);
  assert.equal(configCommand("/Users/a b/Library/Application Support/TRACEON/mcp.json"), "claude --mcp-config '/Users/a b/Library/Application Support/TRACEON/mcp.json'");
  assert.equal(configCommand("/x/it's/mcp.json"), `claude --mcp-config '/x/it'\\''s/mcp.json'`);
  assert.deepEqual(JSON.parse(denySettings()), { permissions: { deny: ["Edit", "Write", "MultiEdit", "NotebookEdit", "Bash"] } });
});
