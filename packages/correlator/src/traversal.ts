import type { DebugEvent, TimelineNode } from "@traceon/schema";
import { errMsg, isFailure } from "./util.ts";

/** Preorder interval [start, end) covers exactly this span and its descendants. */
export interface Span {
  node: TimelineNode;
  event: DebugEvent;
  start: number;
  end: number;
  parent?: Span;
  request?: DebugEvent;
  handler?: DebugEvent;
  cause?: TimelineNode;
  rethrow: boolean;
  sibling: number;
  last: boolean;
}

export function indexTimeline(roots: TimelineNode[]): Span[] {
  const spans: Span[] = [];
  const open: Span[] = [];
  const latestFailure = new Map<string, number>();
  let siblings = roots;
  let offset = 0;

  while (offset < siblings.length || open.length) {
    if (offset < siblings.length) {
      const node = siblings[offset++]!;
      const parent = open.at(-1);
      const span: Span = {
        node, event: node.event, parent,
        start: spans.length, end: 0, rethrow: false,
        sibling: offset - 1, last: offset === siblings.length,
        request: parent?.event.kind === "http_request" ? parent.event : parent?.request,
      };
      spans.push(span);
      open.push(span);
      siblings = node.children;
      offset = 0;
      continue;
    }

    const span = open.pop()!;
    const { event, parent } = span;
    span.end = spans.length;
    if (event.kind === "function" && event.status === "error") {
      const message = errMsg(event);
      span.rethrow = (latestFailure.get(message) ?? -1) > span.start;
      latestFailure.set(message, span.start);
    }
    if (parent) {
      parent.handler ??= event.kind === "function" && !event.framework ? event : span.handler;
      parent.cause ??= span.cause ?? (isFailure(event) ? span.node : undefined);
    }
    siblings = parent?.node.children ?? roots;
    offset = span.sibling + 1;
  }
  return spans;
}
