import assert from "node:assert/strict";
import { test } from "node:test";
import { buildActionView, formatActionTree } from "../src/index.ts";
import { extractTrace } from "../../trace-analysis/src/index.ts";
import { ev } from "./fixtures.ts";

test("a long series of rethrows keeps one failed step and its source location", () => {
  const root = ev({ kind: "user_action", name: "Submit", startMs: 0 });
  const request = ev({
    kind: "http_request", name: "POST /pay", parentId: root.id, startMs: 1,
    http: { method: "POST", url: "/pay", status: 200 },
  });
  const events = [request];
  for (let line = 1; line <= 5000; line++) {
    events.push(ev({
      name: "validate()", kind: "function", parentId: events.at(-1)!.id,
      startMs: line + 1, status: "error", error: { message: "Missing amount" },
      source: { file: "payment.ts", line, precision: "exact" },
    }));
  }
  const action = buildActionView(root, events, true);
  const failures = action.summary.steps.filter(step => !step.ok);
  assert.equal(failures.length, 1);
  assert.equal(failures[0]?.source?.line, 5000);
  assert.equal(action.flags.find(flag => flag.kind === "swallowed_error")?.eventId, events.at(-1)?.id);
  assert.equal(action.summary.steps.at(-1)?.text, "Server replied 200 OK");
});

test("a failed relative request and an aborted navigation leave the later CORS candidate visible", () => {
  const root = ev({ kind: "user_action", name: "Load", startMs: 0 });
  const calls = ["/ping", "https://cancel.example/app", "https://service.example/orders"].map((url, index) => ev({
    name: "GET", kind: "http_request", origin: "browser", parentId: root.id, startMs: index,
    status: "error", http: { method: "GET", url },
    error: index === 1 ? { type: "AbortError", message: "Cancelled" } : undefined,
  }));
  const view = buildActionView(root, calls, true);
  assert.equal(view.flags.find(flag => flag.kind === "blocked_request")?.eventId, calls[2]?.id);
  assert.match(view.summary.headline, /service\.example/);
});

test("query counts are scoped to the database and nearest request", () => {
  const root = ev({ kind: "user_action", name: "Refresh", startMs: 0 });
  const requests = [0, 1].map(startMs => ev({ name: "read", kind: "http_request", startMs, parentId: root.id }));
  const queries = Array.from({ length: 10 }, (_, i) => ev({
    kind: "db_query", name: "read()", startMs: i + 2, parentId: requests[i % 2]!.id,
    db: { system: "postgres", statement: "SELECT * FROM orders WHERE id = " + i },
    place: { kind: "data", name: "orders", id: i < 8 ? "primary" : "replica" },
  }));
  const view = buildActionView(root, [...requests, ...queries], true);
  assert.equal(view.flags.some(flag => flag.kind === "n_plus_one"), false);
  assert.equal(view.summary.stats.queries, 10);
});

test("malformed database URL leaves the recorded failure available for diagnosis", () => {
  const root = ev({ kind: "user_action", name: "Load", startMs: 0 });
  const query = ev({
    kind: "db_query", name: "GET", startMs: 1, parentId: root.id,
    place: { kind: "data", name: "Orders", id: "data:supabase:orders" },
    http: { method: "GET", status: 200, url: "/rest/v1/%zz", resBody: "[]" },
  });
  const error = ev({
    name: "parse()", kind: "function", status: "error", parentId: query.id, startMs: 2,
    error: { message: "Invalid response" }, source: { file: "client.ts", line: 8, precision: "exact" },
  });
  const view = buildActionView(root, [query, error], true);
  assert.equal(extractTrace(view).diagnosis?.eventId, error.id);
  assert.equal(view.flags.some(flag => flag.kind === "empty_result"), false);
});

test("sibling failures with equal messages are separate evidence in agent output", () => {
  const root = ev({ kind: "user_action", name: "Save", startMs: 0 });
  const functions = ["first()", "second()"].map((name, startMs) => ev({
    name, kind: "function", startMs, parentId: root.id, status: "error", error: { message: "Write failed" },
  }));
  const view = buildActionView(root, functions, true);
  const output = formatActionTree(view, { includeIds: true });
  for (const event of functions) assert.ok(output.includes(event.name + " ✕ Write failed [ev " + event.id + "]"));
  assert.equal(view.summary.steps.length, 2);
});

test("a failed cache operation reports its error in the agent trace", () => {
  const root = ev({ kind: "user_action", name: "Load", startMs: 0 });
  const read = ev({
    kind: "cache_op", name: "GET item", parentId: root.id, startMs: 1, status: "error",
    cache: { op: "get", key: "item", hit: false }, error: { message: "Connection reset" },
  });
  const text = formatActionTree(buildActionView(root, [read], true));
  assert.match(text, /cache GET item ✕ Connection reset/);
  assert.doesNotMatch(text, /miss/);
});
