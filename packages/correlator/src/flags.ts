import type { ActionView, DebugEvent, Flag, TimelineNode } from "@traceon/schema";
import { indexTimeline, type Span } from "./traversal.ts";
import { callPath, endOf, errMsg, fmtMs, loc, reqName, targetName, trunc, withWord } from "./util.ts";

type View = Omit<ActionView, "summary" | "flags">;

function flag(kind: Flag["kind"], event: DebugEvent, message: string): Flag {
  return { kind, eventId: event.id, source: event.source, message };
}

function location(event: DebugEvent): string {
  const text = loc(event.source);
  return text ? " at " + text : "";
}

function label(node: TimelineNode): string {
  const event = node.event;
  switch (event.kind) {
    case "db_query": return `The query "${trunc(event.db?.statement ?? event.name, 60)}"`;
    case "cache_op": return "The cache call " + event.name;
    case "external_call": return `The call to ${targetName(node)} (${callPath(event)})`;
    case "http_request": return reqName(event);
    default: return event.name;
  }
}

// Normalize literal values and bind parameters together, preserving PostgreSQL casts.
export function normalizeSql(sql: string): string {
  const values = /'(?:''|[^'])*'|\$\d+|(?<!:):\w+|@\w+|\b\d+(?:\.\d+)?\b/g;
  return sql.trim().replace(values, "?")
    .replace(/\(\s*\?(?:\s*,\s*\?)*\s*\)/g, "(?)")
    .replace(/\s+/g, " ").replace(/\s*;$/, "").toLowerCase();
}

function slowSteps(spans: Span[], total: number): Flag[] {
  const results: Flag[] = [];
  let nextSlow = spans.length;
  for (let i = spans.length - 1; i >= 0; i--) {
    const span = spans[i]!;
    const elapsed = span.event.durationMs ?? 0;
    const budget = span.parent ? span.parent.event.durationMs ?? 0 : total;
    if (budget <= 0 || elapsed <= 100 || elapsed <= budget * 0.3) continue;
    // A later slow step inside this interval already explains the delay.
    if (nextSlow >= span.end) {
      const owner = span.parent ? label(span.parent.node) : "the whole action";
      const percent = Math.round(100 * (elapsed / budget));
      results.push(flag("slow", span.event,
        `${label(span.node)} took ${fmtMs(elapsed)}, ${percent}% of ${owner}${location(span.event)}.`));
    }
    nextSlow = i;
  }
  return results.reverse();
}

function repeatedQueries(spans: Span[]): Flag[] {
  const requests = new Map<DebugEvent | undefined, Map<string, { first: DebugEvent; shape: string; count: number }>>();
  for (const { event, request } of spans) {
    if (event.kind !== "db_query" || !event.db) continue;
    let queries = requests.get(request);
    if (!queries) {
      queries = new Map();
      requests.set(request, queries);
    }
    const shape = normalizeSql(event.db.statement);
    const key = JSON.stringify([event.place?.id, event.db.system, shape]);
    const group = queries.get(key);
    if (group) group.count++;
    else queries.set(key, { first: event, shape, count: 1 });
  }

  const warnings: Flag[] = [];
  for (const [request, queries] of requests) {
    const context = request ? " during " + reqName(request) : "";
    for (const { first, shape, count } of queries.values()) {
      if (count >= 5) warnings.push(flag("n_plus_one", first,
        `The same database question was asked ${count} times${context}: ${trunc(shape, 80)}${location(first)}.`));
    }
  }
  return warnings;
}

function sequentialCalls(siblings: TimelineNode[], warnings: Flag[]): void {
  let previous: DebugEvent | undefined;
  for (const { event } of siblings) {
    if (event.kind !== "function" || (event.durationMs ?? 0) <= 100) continue;
    const earlier = previous;
    previous = event;
    if (!earlier || endOf(earlier) > event.startMs) continue;
    const value = earlier.returned?.trim();
    if (value && value.length >= 3 && value !== "undefined" && event.args?.some(arg => arg.includes(value))) continue;

    const where = loc(event.callSite ?? event.source);
    const total = fmtMs(endOf(event) - earlier.startMs);
    const durations = `${fmtMs(earlier.durationMs!)} + ${fmtMs(event.durationMs!)}`;
    warnings.push(flag("sequential", event,
      `${earlier.name} and ${event.name} ran one after the other (${durations}, ${total} total) and look independent, so they could run at the same time${where ? " at " + where : ""}.`));
  }
}

function networkWarning(event: DebugEvent): Flag | undefined {
  const http = event.http;
  if (!http || http.status !== undefined || event.origin !== "browser" || event.status !== "error") return;
  if (event.error?.type === "AbortError" || !/^https?:\/\//i.test(http.url) || !URL.canParse(http.url)) return;
  const url = new URL(http.url);
  if (/(^|\.)(google-analytics\.com|googletagmanager\.com|segment\.com|segment\.io)$/i.test(url.hostname)) return;
  if (event.live && url.protocol === "http:") {
    return flag("blocked_request", event, "This HTTP request may have been blocked as mixed content on an HTTPS page.");
  }
  return flag("blocked_request", event,
    `No response from ${url.host}. Check server availability and the browser console for CORS errors.`);
}

function emptyResult(event: DebugEvent): Flag | undefined {
  const http = event.http;
  if (!http || event.status === "error" || !event.place?.id.startsWith("data:supabase:")) return;
  if (http.status === undefined || http.status < 200 || http.status >= 300) return;
  const encoded = /\/rest\/v1\/([^/?#]+)/.exec(http.url)?.[1];
  if (!encoded) return;
  let table: string;
  try {
    table = decodeURIComponent(encoded);
  } catch {
    return; // An invalid path segment cannot identify the affected table.
  }
  const policy = "Row level security can do this when no policy matches the signed-in user.";
  if (http.method === "GET" || http.method === "HEAD") {
    const empty = http.method === "GET" ? http.resBody?.trim() === "[]" : http.resHeaders?.["content-range"]?.endsWith("/0");
    if (empty) return flag("empty_result", event, `Supabase answered with 0 rows from ${table}. ${policy}`);
    return;
  }
  const change = event.change;
  if (!change || change.op === "insert") return;
  if (change.count === undefined) {
    return flag("empty_result", event,
      `Supabase didn't say how many rows changed in ${table}. If Save did nothing, row level security may have matched 0 rows.`);
  }
  if (change.count === 0) {
    const action = change.op === "delete" ? "deleted 0 rows from" : "updated 0 rows in";
    return flag("empty_result", event, `Supabase ${action} ${table}. ${policy}`);
  }
}

function requestWarnings(spans: Span[]) {
  const duplicates = new Map<string, { count: number; second?: DebugEvent }>();
  const hidden: Flag[] = [];
  let blocked: Flag | undefined;
  for (const { event, request, cause } of spans) {
    if (event.kind !== "http_request" || !event.http) continue;
    const { status, method, url, reqBody } = event.http;
    blocked ??= networkWarning(event);
    if (!request) {
      const key = JSON.stringify([method, url, reqBody ?? ""]);
      const seen = duplicates.get(key);
      if (seen) {
        seen.count++;
        seen.second ??= event;
      } else duplicates.set(key, { count: 1 });
    }
    if (event.origin === "server" && status !== undefined && status < 400 && cause) {
      const detail = trunc(errMsg(cause.event), 100);
      hidden.push(flag("swallowed_error", cause.event,
        `${label(cause)} failed${detail ? " (" + detail + ")" : ""} but the server still replied ${withWord(status)}${location(cause.event)}.`));
    }
  }
  const warnings: Flag[] = [];
  for (const { count, second } of duplicates.values()) {
    if (second) warnings.push(flag("duplicate_request", second,
      `${reqName(second)} was sent ${count} times with the same body in this action${location(second)}.`));
  }
  if (blocked) warnings.push(blocked);
  return { warnings, hidden };
}

export function findFlags(view: View, spans = indexTimeline(view.tree)): Flag[] {
  const warnings = slowSteps(spans, view.durationMs).concat(repeatedQueries(spans));
  sequentialCalls(view.tree, warnings);
  const requests = requestWarnings(spans);
  const outside: Flag[] = [];
  const empty: Flag[] = [];
  let firstMiss: DebugEvent | undefined;
  let hits = 0;
  let misses = 0;
  let queries = 0;
  for (const { event, node } of spans) {
    if (node.children.length > 1) sequentialCalls(node.children, warnings);
    switch (event.kind) {
      case "cache_op":
        if (event.cache?.hit === true) hits++;
        if (event.cache?.hit === false) {
          firstMiss ??= event;
          misses++;
        }
        break;
      case "db_query": {
        queries++;
        const warning = emptyResult(event);
        if (warning) empty.push(warning);
        break;
      }
      case "external_call": {
        const elapsed = event.durationMs ?? 0;
        if (elapsed > Math.max(100, view.durationMs / 2)) {
          outside.push(flag("slow_outside", event,
            `${targetName(node)} took ${fmtMs(elapsed)} of the ${fmtMs(view.durationMs)}${location(event)}.`));
        }
        break;
      }
    }
  }
  const cache: Flag[] = [];
  if (firstMiss && hits === 0 && misses >= 3) {
    const detail = queries === misses ? ", so every request went to the database" : "";
    cache.push(flag("cache_never_hit", firstMiss,
      `The cache never hit: all ${misses} lookups missed${detail}${location(firstMiss)}.`));
  }
  return warnings.concat(requests.warnings, cache, outside, empty, requests.hidden);
}
