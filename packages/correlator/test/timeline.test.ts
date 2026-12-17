import assert from "node:assert/strict";
import { test } from "node:test";
import { extractTrace } from "../../trace-analysis/src/index.ts";
import { buildActionView } from "../src/index.ts";
import { ev } from "./fixtures.ts";

test("late span updates cannot mix evidence across trace IDs", () => {
  const root = ev({ kind: "user_action", name: "Save", startMs: 0 });
  const call = ev({ kind: "function", name: "save()", startMs: 1, parentId: root.id });
  const foreign = { ...call, traceId: "f".repeat(32), name: "private()", status: "error" as const, durationMs: 500 };
  const view = buildActionView(root, [call, { ...call, durationMs: 8 }, foreign], true);
  assert.deepEqual(extractTrace(view).events.map(event => event.name), ["Save", "save()"]);
  assert.equal(view.durationMs, 9);
  assert.equal(view.status, "ok");
});

test("a folded driver span keeps its failure attached to the query in the AI evidence", () => {
  const root = ev({ kind: "user_action", name: "Buy", startMs: 0 });
  const query = ev({
    parentId: root.id, kind: "db_query", origin: "db", name: "write",
    db: { system: "sqlite", statement: "INSERT INTO orders VALUES (?)" },
    otel: true, startMs: 1, durationMs: 10,
  });
  const driver = ev({ ...query, id: "1".repeat(16), durationMs: 4 });
  const error = ev({
    parentId: driver.id, kind: "error", name: "constraint", startMs: 3, status: "error",
    error: { message: "UNIQUE constraint failed" }, source: { file: "orders.py", line: 52, precision: "exact" },
  });
  for (const events of [[driver, error, query], [query, driver, error]]) {
    const action = buildActionView(root, events, true);
    const trace = extractTrace(action);
    assert.equal(action.summary.stats.queries, 1);
    assert.deepEqual(trace.events.map(event => event.id), [root.id, query.id, error.id]);
    assert.equal(trace.events[2]?.parentId, query.id);
    assert.equal(trace.diagnosis?.line, 52);
    assert.equal(error.parentId, driver.id);
  }
});

test("overlapping queries retain separate databases, failures and parameter values", () => {
  const root = ev({ kind: "user_action", name: "Search", startMs: 0 });
  const db = { system: "sqlite", statement: "SELECT * FROM users WHERE id = ?", params: "[1]" };
  const span = { kind: "db_query", name: "read", otel: true, parentId: root.id, db, startMs: 2, durationMs: 1 } as const;
  const events = [
    ev({ ...span, durationMs: 10 }),
    ev({ ...span, db: { ...db, system: "postgres" } }),
    ev({ ...span, status: "error" }),
    ev({ ...span, db: { ...db, params: "[2]" } }),
  ];
  const action = buildActionView(root, events, true);
  assert.deepEqual(action.tree.map(node => node.event.id), events.map(event => event.id));
});

test("cycle repair keeps valid descendants and produces traversable exported links", () => {
  const root = ev({ kind: "user_action", name: "Open", startMs: 0 });
  const a = ev({ kind: "function", name: "a", startMs: 1 });
  const b = ev({ kind: "function", name: "b", parentId: a.id, startMs: 2 });
  const child = ev({ kind: "function", name: "child", parentId: b.id, startMs: 3 });
  const view = buildActionView(root, [child, b, { ...a, parentId: b.id }], false);
  assert.deepEqual(extractTrace(view).events.map(event => event.parentId), [undefined, root.id, root.id, b.id]);
  assert.equal(view.complete, false);
});
