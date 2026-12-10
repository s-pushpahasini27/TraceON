import { test } from "node:test";
import assert from "node:assert/strict";
import type { ActionView } from "../../schema/src/index.ts";
import { analysisPayload, approvedGeminiRequest, extractTrace, maskForAI, diagnoseTrace, selectAnalysisTrace, DEFAULT_GEMINI_MODEL } from "../src/index.ts";

const traceId = "12345678901234567890123456789012";
const action = {
  id: "aaaaaaaaaaaaaaaa", traceId, label: 'Clicked signup', trigger: "click", complete: true, status: "error", startMs: 0, durationMs: 20,
  root: { id: "aaaaaaaaaaaaaaaa", traceId, kind: "user_action", origin: "browser", name: "Click", startMs: 0, status: "error" },
  tree: [{
    event: { id: "bbbbbbbbbbbbbbbb", parentId: "aaaaaaaaaaaaaaaa", traceId, kind: "http_request", origin: "server", name: "POST /signup", startMs: 1, status: "error", http: { method: "POST", url: "/signup", status: 500, reqBody: '{"password":"private-password"}' } },
    children: [{
      event: { id: "cccccccccccccccc", parentId: "bbbbbbbbbbbbbbbb", traceId, kind: "function", origin: "server", name: 'createUser token="secret-value"', startMs: 2, status: "error", source: { file: "api.py", line: 4, precision: "exact" }, error: { message: "UNIQUE constraint failed password=998877 email=user@example.com" } },
      children: [],
    }],
  }], flags: [], summary: { headline: "", steps: [], stats: { files: 1, functions: 1, requests: 1, queries: 0, logs: 0, errors: 1, totalMs: 20 } },
} satisfies ActionView;

test("outbound masking is independent of local keep settings and preserves event correlation", () => {
  const payload = analysisPayload(extractTrace(action), 'api_key="private-key" user@example.com', { keep: ["password", "token"] }, ["private-key"]);
  for (const value of ["private-password", "private-key", "secret-value", "998877", "user@example.com"]) assert.ok(!payload.includes(value), value);
  const parsed = JSON.parse(payload);
  assert.equal(parsed.events[2].parentId, "bbbbbbbbbbbbbbbb");
  assert.equal(parsed.traceId, traceId);
  assert.match(maskForAI('password="short" api_key="hello"'), /redacted/);
});

test("local diagnosis identifies the underlying failing node and source", () => {
  const diagnosis = diagnoseTrace(action)!;
  assert.equal(diagnosis.eventId, "cccccccccccccccc");
  assert.equal(diagnosis.file, "api.py");
  assert.equal(diagnosis.line, 4);
  assert.match(diagnosis.possibleCause, /uniqueness/);
});

test("an AI request requires approval of the exact masked payload and honors cancellation", async () => {
  const original = globalThis.fetch;
  let calls = 0;
  const payload = analysisPayload(extractTrace(action));
  globalThis.fetch = async (_url, options) => {
    calls++;
    assert.equal(JSON.parse(String(options?.body)).contents[0].parts[0].text, payload);
    return Response.json({ candidates: [{ content: { parts: [{ text: "Observed failure at event cccccccccccccccc" }] } }] });
  };
  const options = { payload, instructions: "Analyze", key: "local-key", model: DEFAULT_GEMINI_MODEL, approve: async (text: string) => { assert.equal(text, payload); return false; } };
  try {
    await assert.rejects(approvedGeminiRequest(options), /declined/);
    assert.equal(calls, 0);
    const controller = new AbortController();
    await assert.rejects(approvedGeminiRequest({ ...options, signal: controller.signal, approve: async () => { controller.abort(); return true; } }));
    assert.equal(calls, 0);
    assert.match(await approvedGeminiRequest({ ...options, approve: async () => true }), /Observed/);
    assert.equal(calls, 1);
  } finally { globalThis.fetch = original; }
});

test("transient Gemini failures retry identical approved evidence and then recover", async () => {
  const original = globalThis.fetch;
  let calls = 0, approvals = 0;
  const bodies: unknown[] = [], retries: number[] = [];
  globalThis.fetch = async (_url, init) => {
    bodies.push(init?.body);
    return ++calls === 1 ? new Response("Busy", { status: 503, headers: { "Retry-After": "0" } })
      : Response.json({ candidates: [{ content: { parts: [{ text: "Recovered analysis" }] } }] });
  };
  try {
    assert.equal(await approvedGeminiRequest({ payload: "masked", instructions: "Analyze", key: "test", model: "test", approve: async () => { approvals++; return true; }, onRetry: n => retries.push(n) }), "Recovered analysis");
    assert.equal(approvals, 1);
    assert.deepEqual(retries, [2]);
    assert.equal(bodies[0], bodies[1]);
  } finally { globalThis.fetch = original; }
});

test("Gemini outages are bounded; permanent errors and cancelled retries stop", async () => {
  const original = globalThis.fetch;
  const opts = { payload: "masked", instructions: "Analyze", key: "test", model: "test", approve: async () => true };
  let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response("Busy", { status: 503 }); };
  try {
    await assert.rejects(approvedGeminiRequest(opts), /HTTP 503.*Automatic retries/);
    assert.equal(calls, 3);
    for (const status of [400, 401, 403, 404, 429]) {
      calls = 0;
      globalThis.fetch = async () => { calls++; return new Response("Refused", { status }); };
      await assert.rejects(approvedGeminiRequest(opts));
      assert.equal(calls, 1);
    }
    calls = 0;
    const controller = new AbortController();
    globalThis.fetch = async () => { calls++; return new Response("Busy", { status: 503 }); };
    await assert.rejects(approvedGeminiRequest({ ...opts, signal: controller.signal, onRetry: () => controller.abort() }));
    assert.equal(calls, 1);
  } finally { globalThis.fetch = original; }
});

test("Ask matches named functions, respects focus, and never substitutes unrelated traces", () => {
  const challenge = structuredClone(action);
  challenge.tree[0]!.children[0]!.event.name = "challenge()";
  const background = { ...action, id: "dddddddddddddddd", label: "Background request", startMs: 100 };
  assert.equal(selectAnalysisTrace([challenge, background], "what is the error in the challenge()", background.id)?.id, challenge.id);
  assert.equal(selectAnalysisTrace([challenge, background], "what is the error in challenge")?.id, challenge.id);
  assert.equal(selectAnalysisTrace([challenge, background], "Explain this", challenge.id)?.id, challenge.id);
  assert.equal(selectAnalysisTrace([challenge, background], "Explain this")?.id, background.id);
  assert.throws(() => selectAnalysisTrace([background], "what is the error in challenge()"), /No recorded trace contains/);
  assert.equal(selectAnalysisTrace([challenge, background], "Explain trace " + background.id)?.id, background.id);
});

