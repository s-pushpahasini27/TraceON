import type { ActionView, DebugEvent, TimelineNode } from "@traceon/schema";
import { findFlags } from "./flags.ts";
import { summarize } from "./summary.ts";
import { indexTimeline } from "./traversal.ts";
import { endOf } from "./util.ts";

type SpanIndex = Map<string, DebugEvent>;

// Each span has at most one parent. Remove childless spans
// until only cycles remain. Valid descendants keep their original links.
function cycleMembers(spans: SpanIndex): Set<string> {
  const counts = new Map<string, number>();
  for (const { parentId } of spans.values()) {
    if (parentId && spans.has(parentId)) counts.set(parentId, (counts.get(parentId) ?? 0) + 1);
  }
  const leaves = Array.from(spans.keys()).filter(id => !counts.has(id));
  while (leaves.length) {
    const parent = spans.get(leaves.pop()!)!.parentId;
    if (!parent || !counts.has(parent)) continue;
    const remaining = counts.get(parent)! - 1;
    if (remaining === 0) {
      counts.delete(parent);
      leaves.push(parent);
    } else {
      counts.set(parent, remaining);
    }
  }
  return new Set(counts.keys());
}

function classify(event: DebugEvent, parent?: DebugEvent): DebugEvent {
  if (event.source?.file.includes("node_modules") && !event.framework) {
    event = { ...event, framework: true };
  }
  const cancelled = parent?.error?.type === "AbortError" && (event.http?.status ?? 0) < 500;
  if (cancelled && event.origin === "server" && event.kind === "http_request" && event.status === "error") {
    return { ...event, status: "ok" };
  }
  return event;
}

// A database client and an ORM can report the same operation. Compare
// intervals only within a request and keep distinct failures visible.
function queryKey(event: DebugEvent): string | undefined {
  if (!event.otel || event.kind !== "db_query" || !event.db?.statement) return;
  return JSON.stringify([event.db.system, event.place?.id, event.db.statement, event.db.params, event.status, event.error?.message]);
}

function assemble(root: DebugEvent, spans: SpanIndex): TimelineNode[] {
  const cycles = cycleMembers(spans);
  const children = new Map<string, DebugEvent[]>();
  for (const event of spans.values()) {
    const parent = event.parentId;
    const owner = parent && spans.has(parent) && !cycles.has(event.id) ? parent : root.id;
    const group = children.get(owner);
    if (group) group.push(event);
    else children.set(owner, [event]);
  }

  // Process parents before their children. A folded span routes its children
  // to the retained node so the timeline and exported parent IDs agree.
  const anchor: TimelineNode = { event: root, children: [] };
  const pending = [{ id: root.id, node: anchor }];
  const order = new Map<string, number>();
  for (const id of spans.keys()) order.set(id, order.size);
  const parents = new Set<TimelineNode>();
  while (pending.length) {
    const { id, node } = pending.pop()!;
    const group = children.get(id);
    if (!group) continue;

    parents.add(node);
    const outer = new Map<string, TimelineNode>();
    const parentKey = queryKey(node.event);
    if (parentKey) outer.set(parentKey, node);
    if (group.some(event => event.otel && event.kind === "db_query")) {
      group.sort((a, b) => a.startMs - b.startMs || endOf(b) - endOf(a));
    }
    for (const span of group) {
      const key = queryKey(span);
      const candidate = key ? outer.get(key) : undefined;
      if (candidate && candidate.event.startMs <= span.startMs && endOf(candidate.event) >= endOf(span)) {
        pending.push({ id: span.id, node: candidate });
        continue;
      }

      const event = classify(span, node.event);
      const redirected = event.parentId && event.parentId !== node.event.id;
      const child: TimelineNode = {
        event: redirected ? { ...event, parentId: node.event.id } : event,
        children: [],
      };
      node.children.push(child);
      if (key) outer.set(key, child);
      pending.push({ id: span.id, node: child });
    }
  }
  // Different instrumentation layers can contribute children to the same
  // node. Restore recording order for ties once all layers have reported.
  for (const parent of parents) {
    parent.children.sort((a, b) => a.event.startMs - b.event.startMs || order.get(a.event.id)! - order.get(b.event.id)!);
  }
  return anchor.children;
}

function measure(root: DebugEvent, tree: TimelineNode[]) {
  let last = endOf(root);
  let broken = root.status === "error";
  let rejected = false;
  let dependencyFailed = false;
  const pending = tree.slice();
  while (pending.length) {
    const { event, children } = pending.pop()!;
    last = Math.max(last, endOf(event));
    switch (event.kind) {
      case "error":
        broken = true;
        break;
      case "http_request": {
        const code = event.http?.status ?? 0;
        broken ||= event.status === "error" || code >= 500;
        rejected ||= code >= 400;
        break;
      }
      case "external_call":
      case "db_query":
        dependencyFailed ||= event.status === "error";
        break;
    }
    for (const child of children) pending.push(child);
  }
  return { durationMs: Math.max(0, last - root.startMs), failed: broken || (rejected && dependencyFailed) };
}

export function buildActionView(rootEvent: DebugEvent, events: DebugEvent[], complete: boolean): ActionView {
  const root = classify(rootEvent);
  const spans: SpanIndex = new Map();
  for (const event of events) {
    if (event.traceId === root.traceId && event.id !== root.id) spans.set(event.id, event);
  }

  const tree = assemble(root, spans);
  const { durationMs, failed } = measure(root, tree);
  const action: Omit<ActionView, "summary" | "flags"> = {
    root, tree, complete, durationMs,
    id: root.id,
    label: root.name,
    traceId: root.traceId,
    startMs: root.startMs,
    trigger: root.trigger ?? "click",
    status: failed ? "error" : "ok",
  };
  const spansInOrder = indexTimeline(tree);
  const flags = findFlags(action, spansInOrder);
  if (!failed && flags.some(flag => flag.kind === "slow" || flag.kind === "slow_outside")) {
    action.status = "slow";
  }
  return { ...action, flags, summary: summarize(action, flags, spansInOrder) };
}
