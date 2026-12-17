import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentStep, Finding } from "@traceon/schema";
import { buildSystemPrompt, claudeArgs, createStreamParser, effortFor, fillTemplate, goalWithOptions, PLAN_FIRST, startAgentRun, type UsageInput } from "../src/index.ts";
import { runClaudeCode } from "../src/claude-code.ts";
import type { StepInput } from "../src/steps.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const promptsDir = path.resolve(here, "../../../prompts/agent");
const fixture = (name: string) => fs.readFile(path.join(here, "fixtures", name), "utf8");

function parseAll(text: string, chunk = 7) {
  const steps: StepInput[] = [];
  const usage: UsageInput[] = [];
  const sessions: string[] = [];
  const p = createStreamParser((s) => steps.push(s), { onUsage: (u) => usage.push(u), onSession: (id) => sessions.push(id) });
  for (let i = 0; i < text.length; i += chunk) p.push(text.slice(i, i + chunk));
  p.end();
  return { steps, state: p.state, usage, sessions };
}

test("parses a real Claude Code stream-json run, split across odd chunk boundaries", async () => {
  // Recorded from `claude -p ... --output-format stream-json --verbose --tools "" --allowedTools mcp__traceon` v2.1.280.
  const text = await fixture("claude-stream.jsonl");
  const init = JSON.parse(text.split("\n").find((l) => l.includes('"subtype":"init"'))!);
  assert.deepEqual(init.tools, ["mcp__traceon__get_action"]); // --tools "" leaves only MCP tools

  for (const chunk of [1, 7, 4096]) {
    const { steps, state } = parseAll(text, chunk);
    assert.deepEqual(steps.map((s) => s.kind), ["tool_call", "tool_result", "message", "done"]);
    assert.deepEqual(steps[0], { kind: "tool_call", tool: "get_action", text: "Reading what happened", activity: "Reading what happened", detail: '{"actionId":"abc123"}', usage: { input: 2, output: 24, cacheRead: 0, cacheWrite: 4246 } }); // X1, X6
    assert.equal(steps[1]!.tool, "get_action");
    assert.equal(steps[1]!.text, "Action abc123");
    assert.match(steps[1]!.detail!, /Clicked "Add Todo"/);
    assert.match(steps[2]!.text, /^done\./);
    assert.equal(state.gotResult, true);
    assert.equal(state.resultError, false);
  }
});

test("a not-logged-in Claude Code run becomes one friendly error step", async () => {
  const { steps, state } = parseAll(await fixture("claude-not-logged-in.jsonl"));
  assert.equal(steps.length, 1);
  assert.equal(steps[0]!.kind, "error");
  assert.match(steps[0]!.text, /Sign in to Claude Code/);
  assert.equal(state.resultError, true);
});

test("an offline Claude Code run says why it's still working, once", () => {
  const retry = (attempt: number) => JSON.stringify({ type: "system", subtype: "api_retry", attempt, max_retries: 10, retry_delay_ms: 500, error_status: null, error: "unknown" });
  const { steps } = parseAll([1, 2, 3, 4, 5].map(retry).join("\n") + "\n");
  assert.equal(steps.length, 1);
  assert.equal(steps[0]!.kind, "message");
  assert.match(steps[0]!.text, /can't reach Claude's servers/);
});

test("maps findings, patches, action ids and friendly tool text", () => {
  const id = "0123456789abcdef";
  const findings: Finding[] = [{ confidence: "observed", claim: "Server read req.body.user", file: "server/todos.controller.ts", line: 18 }];
  const lines = [
    "not json at all",
    JSON.stringify({ type: "assistant", message: { content: [
      { type: "tool_use", id: "t1", name: "mcp__traceon__app_click", input: { name: "Add Todo" } },
      { type: "tool_use", id: "t2", name: "mcp__traceon__read_file", input: { path: "server/todos.controller.ts" } },
      { type: "tool_use", id: "t3", name: "mcp__traceon__send_request", input: { method: "post", url: "/api/todos" } },
      { type: "tool_use", id: "t4", name: "mcp__traceon__run_scenario", input: { steps: [] } },
      { type: "tool_use", id: "t5", name: "mcp__traceon__propose_patch", input: {} },
      { type: "tool_use", id: "t6", name: "mcp__traceon__report_findings", input: { findings, summary: "Wrong field name." } },
      { type: "thinking", thinking: "hidden" },
    ] } }),
    JSON.stringify({ type: "user", message: { content: [
      { type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: `Clicked [e2] button "Add Todo".\nAction ${id} · Clicked "Add Todo" · error` }] },
      { type: "tool_result", tool_use_id: "t2", content: "boom", is_error: true },
      { type: "tool_result", tool_use_id: "t5", content: [{ type: "text", text: "Patch p-9 applied. The app is reloading." }] },
    ] } }),
    JSON.stringify({ type: "result", subtype: "error_max_turns", is_error: true }),
  ];
  const { steps } = parseAll(lines.join("\n") + "\n", 13);
  assert.deepEqual(steps.map((s) => s.text), [
    'Clicking "Add Todo"', "Reading server/todos.controller.ts", "Sending POST /api/todos", "Re-running the steps to check",
    "Proposing a fix", "Wrong field name.",
    'Clicked "Add Todo": something went wrong', "Problem: boom", "Fix applied", "Claude Code stopped (error_max_turns).",
  ]);
  const f = steps[5]!;
  assert.equal(f.kind, "findings");
  assert.deepEqual(f.findings, findings);
  assert.equal(f.summary, "Wrong field name.");
  assert.deepEqual(steps[6]!.actionIds, [id]);
  assert.equal(steps[6]!.tool, "app_click");
  assert.equal(steps[8]!.kind, "patch");
  assert.equal(steps[8]!.patchId, "p-9");
});

test("system prompt: every {{var}} filled, or a loud failure", async () => {
  const vars = { frontend: "vite-react", backend: "express", appUrl: "http://localhost:5173", routeCount: "3", autonomy: "fix", recentActions: "  - x", memory: "- userId must be a number", skills: "  - bad-value: A value is wrong", goal: "Fix Add Todo" };
  const filled = await buildSystemPrompt(promptsDir, vars);
  assert.doesNotMatch(filled, /\{\{/);
  assert.match(filled, /<memory>\n- userId must be a number\n<\/memory>/);
  assert.match(filled, /- bad-value: A value is wrong/);
  assert.match(filled, /call `plan`/);
  assert.match(filled, /Frontend: vite-react · Backend: express/);
  assert.match(filled, /Fix Add Todo/);
  const { goal: _, ...noGoal } = vars;
  await assert.rejects(buildSystemPrompt(promptsDir, noGoal), /unfilled variables: \{\{goal\}\}/);
  assert.equal(fillTemplate("a {{x}} b", { x: "$& {{y}}" }), "a $& {{y}} b");
});

test("claude args match the contract", () => {
  const args = claudeArgs("why?", { url: "http://127.0.0.1:1/mcp", token: "t" }, "SYS");
  assert.deepEqual(args, [
    "-p", "why?", "--output-format", "stream-json", "--verbose",
    "--mcp-config", '{"mcpServers":{"traceon":{"type":"http","url":"http://127.0.0.1:1/mcp","headers":{"Authorization":"Bearer t","x-traceon-internal":"1"}}}}',
    "--strict-mcp-config", "--tools", "", "--allowedTools", "mcp__traceon", "--append-system-prompt-file", "SYS",
  ]);
  assert.deepEqual(claudeArgs("fix it", { url: "u", token: "t" }, "S", "sess-1").slice(0, 4), ["--resume", "sess-1", "-p", "fix it"]);
  assert.deepEqual(claudeArgs("x", { url: "u", token: "t" }, "S", undefined, "xhigh").slice(-2), ["--effort", "xhigh"]);
});

test("Ask pill options: think harder maps to effort, plan first and context go in the goal", () => {
  assert.equal(effortFor("quick"), "low");
  assert.equal(effortFor("normal"), undefined);
  assert.equal(effortFor("deep"), "xhigh");
  assert.equal(goalWithOptions(" why? "), "why?");
  assert.equal(goalWithOptions("why?", { planFirst: true, skillId: "bad-value", context: ["Context:  a\n b", " "] }), `why?\nLoad the bad-value playbook with load_skill first and follow it.\n${PLAN_FIRST}\nContext: a b`);
});

test("usage and session id from a real stream: per message, then the result's totals", async () => {
  const { usage, sessions } = parseAll(await fixture("claude-stream.jsonl"), 13);
  assert.deepEqual(sessions, ["40828fcb-1ded-4fc7-ac24-04029ab31e1d"]);
  // 1st message: 2 + 4246 cache write; 2nd: 2 + 109 + 4246 cache read. Model "[1m]" means a 1M window.
  assert.deepEqual(usage[0], { inputTokens: 4248, outputTokens: 24, contextTokens: 4272, contextLimit: 1_000_000 });
  assert.equal(usage.find((u) => u.rateLimitResetsAt)?.rateLimitResetsAt, 1791396000_000);
  assert.deepEqual(usage.at(-1), { inputTokens: 8605, outputTokens: 109, contextTokens: 4407, contextLimit: 1_000_000, costUsd: 0.0378852, rateLimitResetsAt: 1791396000_000 });

  // A message split over two lines counts once (the later usage wins).
  const msg = (out: number) => JSON.stringify({ type: "assistant", message: { id: "m1", content: [], usage: { input_tokens: 10, output_tokens: out } } });
  const twice = parseAll([msg(1), msg(5)].join("\n") + "\n");
  assert.deepEqual(twice.usage.at(-1), { inputTokens: 10, outputTokens: 5, contextTokens: 15 });
});

test("plan, load_skill and remember become narration steps, not probe steps", () => {
  const line = JSON.stringify({ type: "assistant", message: { content: [
    { type: "tool_use", id: "a", name: "mcp__traceon__plan", input: { checks: ["check what the page sent", " check what the server saved "], stationLabels: ["createTodo()"] } },
    { type: "tool_use", id: "b", name: "mcp__traceon__load_skill", input: { skill: "Bad-Value" } },
    { type: "tool_use", id: "c", name: "mcp__traceon__remember", input: { text: "userId must be a number", file: "server/todos.controller.ts", line: 18 } },
    { type: "tool_use", id: "d", name: "mcp__traceon__propose_skill_update", input: { skillId: "bad-value", reason: "Check the port first", after: "1. x" } },
  ] } });
  const { steps } = parseAll(line + "\n");
  assert.deepEqual(steps.map((s) => [s.kind, s.tool, s.text]), [
    ["message", "plan", "My plan: check what the page sent, then check what the server saved"],
    ["message", "load_skill", "Using the bad value playbook"],
    ["message", "remember", "Noting for next time: userId must be a number"],
    ["message", "propose_skill_update", "Suggesting a better playbook: Check the port first"],
  ]);
  assert.deepEqual(steps[0]!.plan, ["check what the page sent", "check what the server saved"]);
  assert.match(steps[0]!.detail!, /stationLabels/);
  assert.equal(steps[1]!.skill, "bad-value");
});

const made: string[] = [];
after(() => Promise.all(made.map((d) => fs.rm(d, { recursive: true, force: true }))));

const fixtureBin = { path: process.execPath, version: "test" };
function runFake(script: string, silence?: { noteMs: number; stopMs: number }) {
  return new Promise<{ steps: StepInput[]; failed: boolean }>(resolve => {
    const steps: StepInput[] = [];
    runClaudeCode({ bin: fixtureBin, args: ["-e", script], cwd: os.tmpdir(), emit: s => steps.push(s), onExit: failed => resolve({ steps, failed }), silence });
  });
}

test("spawned process: stream, stderr on failure, env and cwd", async () => {
  const fx = path.join(here, "fixtures/claude-stream.jsonl");
  const ok = await runFake(`if (process.env.MCP_TOOL_TIMEOUT !== "600000") process.exit(9); process.stdout.write(require("fs").readFileSync(${JSON.stringify(fx)}))`);
  assert.equal(ok.failed, false);
  assert.equal(ok.steps.at(-1)!.kind, "done");

  const bad = await runFake('console.error("Error: something broke"); process.exitCode = 3');
  assert.equal(bad.failed, true);
  assert.equal(bad.steps.length, 1);
  assert.match(bad.steps[0]!.text, /quit before finishing \(exit code 3\)/);
  assert.match(bad.steps[0]!.detail!, /something broke/);

  const missing = await new Promise<StepInput[]>((resolve) => {
    const steps: StepInput[] = [];
    runClaudeCode({ bin: { path: "/nonexistent/claude", version: "0" }, args: [], cwd: os.tmpdir(), emit: (s) => steps.push(s), onExit: () => resolve(steps) });
  });
  assert.match(missing[0]!.text, /Couldn't start Claude Code/);
});

test("reliability: every way a Claude Code run can go wrong ends in one plain error, never a spinner", async () => {
  // Result lines Claude Code 2.1.280 printed against a local stand-in for Claude's API (401, expired OAuth, 429, 529, billing, refused, hang).
  const result = (text: string) => JSON.stringify({ type: "result", subtype: "success", is_error: true, result: text });
  const plain = (text: string) => {
    const { steps } = parseAll(result(text) + "\n");
    assert.deepEqual(steps.map((s) => s.kind), ["error"]);
    assert.equal(steps[0]!.detail, text); // the CLI's own words stay in detail
    assert.doesNotMatch(steps[0]!.text, /—/);
    return steps[0]!.text;
  };
  assert.match(plain("Invalid API key · Fix external API key"), /API key was refused/);
  assert.match(plain("Failed to authenticate. API Error: 401 OAuth token has expired. Please obtain a new token or refresh your existing token."), /Sign in to Claude Code again/);
  assert.match(plain("API Error: Request rejected (429) · Number of request tokens has exceeded your per-minute rate limit"), /usage limit/);
  assert.match(plain("API Error: Repeated 529 Overloaded errors. The API is at capacity — this is usually temporary."), /servers are busy/);
  assert.match(plain("Credit balance is too low"), /out of credit/);
  assert.match(plain("API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)"), /couldn't reach Claude's servers/);
  assert.match(plain("Request timed out"), /couldn't reach/);

  // A rejected sign-in: Claude Code would retry it for ~3 minutes. One error after the second try, and the process is stopped.
  const retry = (attempt: number, status: number | null, error: string) => JSON.stringify({ type: "system", subtype: "api_retry", attempt, max_retries: 10, retry_delay_ms: 500, error_status: status, error });
  const auth = parseAll([1, 2, 3].map((a) => retry(a, 401, "authentication_failed")).join("\n") + "\n" + result("Invalid API key · Fix external API key") + "\n");
  assert.deepEqual(auth.steps.map((s) => s.kind), ["error"]);
  assert.equal(auth.state.giveUp, true);
  const t0 = Date.now();
  const signIn = await runFake(`console.log(${JSON.stringify([1, 2].map(a => retry(a, 401, "authentication_failed")).join("\n"))}); setTimeout(() => {}, 30000)`);
  assert.ok(Date.now() - t0 < 5000, "stopped, not left retrying");
  assert.equal(signIn.failed, true);
  assert.equal(signIn.steps.length, 1);
  assert.match(signIn.steps[0]!.text, /Sign in to Claude Code again/);
  // A rate limit says so on the third try, not "busy".
  assert.match(parseAll([1, 2, 3].map((a) => retry(a, 429, "rate_limit")).join("\n") + "\n").steps[0]!.text, /rate limit/);

  // An older or newer CLI: flags it doesn't know, or output it no longer prints as stream-json.
  const flags = await runFake(`console.error("error: unknown option '--tools'"); process.exitCode = 1`);
  assert.match(flags.steps[0]!.text, /doesn't accept what TRACEON asks of it\. Update Claude Code/);
  const format = await runFake('console.log("Hello from a plain text run")');
  assert.match(format.steps[0]!.text, /answered in a way TRACEON can't read\. Update Claude Code/);
  // Crashed mid-run: in words, with a way on.
  const crash = await runFake('process.kill(process.pid, "SIGKILL")');
  assert.equal(crash.failed, true);
  assert.match(crash.steps[0]!.text, process.platform === "win32" ? /quit before finishing/ : /was stopped \(SIGKILL\) before finishing\. Try again/);

  // Silent: a note after a while (not during a tool call), then stopped with a reason.
  const quiet = await runFake("setTimeout(() => {}, 30000)", { noteMs: 400, stopMs: 1500 });
  assert.equal(quiet.failed, true);
  assert.deepEqual(quiet.steps.map((s) => s.kind), ["message", "error"]);
  assert.match(quiet.steps[0]!.text, /No word from Claude Code/);
  assert.match(quiet.steps[1]!.text, /stopped answering/);
  const busyTool = JSON.stringify({ type: "assistant", message: { id: "m1", content: [{ type: "tool_use", id: "t1", name: "mcp__traceon__run_scenario", input: {} }] } });
  // A tool call open (an approval card waiting on lunch): never a note, never stopped.
  const steps: StepInput[] = [];
  const r = runClaudeCode({ bin: fixtureBin, args: ["-e", `console.log(${JSON.stringify(busyTool)}); setTimeout(() => {}, 30000)`], cwd: os.tmpdir(), emit: (s) => steps.push(s), onExit: () => {}, silence: { noteMs: 1000, stopMs: 1500 } });
  await new Promise((res) => setTimeout(res, 3500));
  assert.deepEqual(steps.map((s) => s.kind), ["tool_call"]);
  r.kill();
});

test("stop() kills the process", async () => {
  const stopDir = await fs.mkdtemp(path.join(os.tmpdir(), "traceon-stop-"));
  made.push(stopDir);
  const ready = path.join(stopDir, "ready");
  const script = `process.on("SIGTERM", () => {}); require("fs").writeFileSync(${JSON.stringify(ready)}, ""); setTimeout(() => {}, 30000)`;
  let t0 = 0;
  await new Promise<void>((resolve) => {
    const r = runClaudeCode({ bin: fixtureBin, args: ["-e", script], cwd: os.tmpdir(), emit: () => {}, onExit: () => { clearInterval(poll); resolve(); } });
    const poll = setInterval(() => fs.access(ready).then(() => (clearInterval(poll), (t0 = Date.now()), r.kill()), () => {}), 50);
  });
  const ms = Date.now() - t0;
  assert.ok(t0 > 0 && ms < 6000, String(ms));
  if (process.platform !== "win32") assert.ok(ms > 2900, String(ms)); // TERM ignored, SIGKILL after 3s
});


test("saved requests for retired providers point to Gemini trace analysis", async () => {
  const steps: AgentStep[] = [];
  const status = await new Promise<string>(resolve => {
    startAgentRun({
      goal: "Explain this recording", brain: "builtin", cwd: os.tmpdir(),
      mcp: { url: "http://127.0.0.1:1/mcp", token: "t" },
      context: { routeCount: 0, recentActions: "" }, promptsDir,
      onStep: step => steps.push(step),
      onStatus: info => { if (info.status !== "running") resolve(info.status); },
    });
  });
  assert.equal(status, "failed");
  assert.match(steps[0]!.text, /Analyze with Gemini/);
});
