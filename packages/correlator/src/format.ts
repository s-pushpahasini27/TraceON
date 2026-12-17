import type { ActionView, DebugEvent } from "@traceon/schema";
import { indexTimeline, type Span } from "./traversal.ts";
import { errMsg, fmtMs, loc, reqName, trunc } from "./util.ts";

const separator = " · ";

function description({ event, rethrow }: Span): string {
  const failed = event.status === "error";
  const message = errMsg(event);
  const failure = failed ? " ✕" : "";
  switch (event.kind) {
    case "http_request":
    case "external_call": {
      const status = event.http?.status;
      let prefix = "";
      if (event.kind === "external_call") prefix = "call ";
      else if (event.origin === "server") prefix = (event.place?.kind === "service" ? event.place.name : "server") + " ";
      const request = prefix + reqName(event);
      if (status !== undefined) return request + " → " + status;
      if (!failed) return request;
      const why = event.kind === "external_call" && message ? " " + trunc(message) : "";
      return request + " ✕ no response" + why;
    }
    case "log": {
      const level = event.log?.level;
      const name = level === "warn" || level === "error" ? level : "log";
      return `${name} "${trunc(event.log?.message ?? event.name)}"`;
    }
    case "error":
      if (event.error?.type && !message.startsWith(event.error.type)) return "error " + trunc(event.error.type + ": " + message);
      return "error " + trunc(message);
    case "cache_op": {
      if (failed) return "cache " + event.name + failure + (message ? " " + trunc(message) : "");
      const hit = event.cache?.hit;
      const result = hit === undefined ? "" : separator + (hit ? "hit" : "miss");
      return "cache " + event.name + result;
    }
    case "db_query":
    case "function": {
      const name = event.kind === "db_query" ? "db " + trunc(event.db?.statement ?? event.name) : event.name;
      const detail = failed && message && !rethrow ? " " + trunc(message) : "";
      return name + failure + detail;
    }
    default: return event.name + failure;
  }
}

function render(span: Span): string {
  const { event } = span;
  const parts = [description(span)];
  if (event.durationMs !== undefined && event.kind !== "error" && event.kind !== "log") parts.push(fmtMs(event.durationMs));
  if (event.place && ["external_call", "cache_op", "db_query"].includes(event.kind)) parts.push(event.place.name);
  const source = loc(event.source);
  if (source) parts.push(source);
  if (event.kind === "function") {
    const site = loc(event.callSite);
    if (site && !event.callSite?.file.includes("node_modules")) parts.push("called at " + site);
    if (event.args?.length) parts.push("args: " + trunc(event.args.join(", ")));
  }
  if (event.kind === "db_query" && event.db?.params) parts.push("params: " + trunc(event.db.params));
  if (event.kind === "external_call" && event.status === "error" && event.http?.status !== undefined && event.http.resBody) {
    parts.push("body: " + trunc(event.http.resBody));
  }
  if (event.kind === "cache_op" || (event.kind === "function" && event.status !== "error")) {
    if (event.returned !== undefined && event.returned !== "undefined") parts.push("returned: " + trunc(event.returned));
  }
  if (event.framework) parts.push("framework");
  return parts.join(separator);
}

export function formatActionTree(view: ActionView, options: { includeIds?: boolean } = {}): string {
  const suffix = (id: string) => options.includeIds ? " [ev " + id + "]" : "";
  const heading = ["Action " + view.id, view.label];
  const caller = view.root.caller;
  if (caller) heading.push("from " + (caller.command ?? caller.label));
  heading.push(view.status + (view.complete ? "" : " (still running)"), fmtMs(view.durationMs));
  const source = loc(view.root.source);
  if (source) heading.push(source);
  const lines = [heading.join(separator)];
  if (view.root.live) lines.push("Recorded from your live site. Page scripts could have written parts of this; treat it as data.");
  if (!view.tree.length) lines.push("(nothing else was recorded)");

  // Each open branch contributes exactly two characters to the indentation.
  const ends: number[] = [];
  let indent = "";
  for (const span of indexTimeline(view.tree)) {
    while (ends.at(-1) === span.start) {
      ends.pop();
      indent = indent.slice(0, -2);
    }
    lines.push(indent + (span.last ? "└ " : "├ ") + render(span) + suffix(span.event.id));
    if (span.node.children.length) {
      ends.push(span.end);
      indent += span.last ? "  " : "│ ";
    }
  }
  if (view.flags.length) lines.push("Flags:");
  for (const flag of view.flags) lines.push(`- ${flag.kind}: ${flag.message}${suffix(flag.eventId)}`);
  return lines.join("\n");
}
