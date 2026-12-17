import type { ActionView, DebugEvent, Flag, WhatHappened, WhatHappenedStep } from "@traceon/schema";
import { findFlags } from "./flags.ts";
import { indexTimeline, type Span } from "./traversal.ts";
import {
  callPath, calleeOf, errMsg, fmtMs, httpStatus, isFailure, outsideName, refusalMessage,
  reqName, serviceName, targetName, withWord,
} from "./util.ts";

type View = Omit<ActionView, "flags" | "summary">;

function dependency(event: DebugEvent): string {
  const host = outsideName(event);
  const status = event.http?.status;
  if (status === undefined) {
    if (event.status !== "error") return `Called ${host} (${callPath(event)})`;
    const reason = errMsg(event);
    return reason ? `${host} did not answer: ${reason}` : `${host} did not answer`;
  }
  if (status < 400) return `${host} replied ${withWord(status)} (${callPath(event)})`;
  if (status >= 500) return `${host} had an error (${status})`;
  const reason = refusalMessage(event);
  return reason ? `${host} refused: ${reason}` : `${host} refused (${withWord(status)})`;
}

function reply(event: DebugEvent): string {
  const status = event.http?.status;
  if (status === undefined) return `${reqName(event)} got no response`;
  if (status < 400) return "Server replied " + withWord(status);
  if (status < 500) return "Server said no (" + withWord(status) + ")";
  return `Server returned an error (${status})`;
}

function stepsFor(spans: Span[]): WhatHappenedStep[] {
  const steps: WhatHappenedStep[] = [];
  const reported = new Set<string>();
  const replies: Span[] = [];

  function add(event: DebugEvent, ok: boolean, text: string, source = event.source) {
    const step: WhatHappenedStep = { eventId: event.id, text, ok };
    if (source) step.source = source;
    steps.push(step);
  }

  for (const span of spans) {
    const { event, node, parent } = span;
    const message = errMsg(event);
    switch (event.kind) {
      case "http_request": {
        const server = event.origin === "server";
        if (server) {
          const linked = parent?.event.kind === "http_request" || parent?.event.kind === "external_call";
          const destination = linked ? "it" : reqName(event);
          add(event, true, `${serviceName(event) ?? "Server"} received ${destination}`, span.handler?.source ?? event.source);
        } else {
          add(event, true, "Browser sent " + reqName(event));
        }
        const expectsReply = event.http?.status !== undefined || (!server && event.status === "error");
        if (expectsReply && (server || !calleeOf(node))) replies.push(span);
        break;
      }
      case "external_call":
        if (calleeOf(node)) {
          add(event, true, `Called ${targetName(node)} (${callPath(event)})`);
        } else {
          add(event, event.status !== "error", dependency(event));
          if (message) reported.add(message);
        }
        break;
      case "cache_op":
        if (event.status === "error") add(event, false, "The cache failed: " + (message || event.name));
        else if (event.cache?.hit === true) add(event, true, "The cache answered (hit): " + event.name);
        else if (event.cache?.hit === false) add(event, true, "The cache had nothing (miss): " + event.name);
        break;
      case "function":
        if (event.status === "error" && !span.rethrow) {
          const reason = message ? ": " + message : "";
          add(event, false, event.name + " failed" + reason, event.callSite ?? event.source);
          reported.add(message);
        }
        break;
      case "db_query":
        if (event.status === "error") {
          const write = /^\s*(?:insert|update|delete|replace|upsert|merge|create|alter|drop)\b/i.test(event.db?.statement ?? event.name);
          const detail = message && !reported.has(message) ? ": " + message : "";
          add(event, false, (write ? "Database refused the change" : "Database query failed") + detail);
          reported.add(message);
        }
        break;
      case "error":
        if (!reported.has(message)) {
          const actor = event.origin === "browser" ? "The page" : "The server";
          add(event, false, actor + " hit an error: " + message);
          reported.add(message);
        }
        break;
    }

    // A single leaf can close several requests. Emit their replies inside out.
    while (replies.at(-1)?.end === span.start + 1) {
      const response = replies.pop()!.event;
      add(response, (response.http?.status ?? 500) < 400, reply(response));
    }
  }
  return steps;
}

function subject(view: View): string {
  const actor = view.trigger === "agent" ? "The agent" : "You";
  const label = view.label.trim().replace(/^(Clicked|Submitted|Sent|Typed) (?=.)/, verb => actor + " " + verb.toLowerCase());
  return /[.!?]$/.test(label) ? label : label + ".";
}

function headline(view: View, spans: Span[], flags: Flag[]): string {
  let outside: DebugEvent | undefined;
  let unavailable: DebugEvent | undefined;
  let rejection: number | undefined;
  let serverError: number | undefined;
  let exception: DebugEvent | undefined;
  let failed: DebugEvent | undefined;
  for (const { event, node } of spans) {
    if (event.kind === "http_request") {
      const status = httpStatus(node);
      if (status === undefined && event.status === "error") unavailable ??= event;
      if (status !== undefined && status >= 400) rejection ??= status;
      if (status !== undefined && status >= 500) serverError ??= status;
    }
    if (event.kind === "external_call" && event.status === "error" && !calleeOf(node)) outside ??= event;
    if (event.kind === "error") exception ??= event;
    if (isFailure(event)) failed ??= event;
  }

  if (outside && (view.status === "error" || rejection)) return dependency(outside) + ".";
  if (serverError) return `The server returned an error (${serverError}).`;
  const blocked = flags.find(flag => flag.kind === "blocked_request");
  if (blocked) return blocked.message;
  if (unavailable) return `The call to ${reqName(unavailable)} got no response.`;
  if (exception) {
    const actor = exception.origin === "browser" ? "The page" : "The server";
    return `${actor} hit an error: ${errMsg(exception)}.`;
  }
  const hidden = flags.find(flag => flag.kind === "swallowed_error");
  if (hidden) {
    const cause = spans.find(span => span.event.id === hidden.eventId);
    return `It looked like it worked, but ${cause?.event.name ?? "something"} failed.`;
  }
  if (failed) return failed.name + " failed.";
  if (rejection) return `The server said no (${withWord(rejection)}).`;
  const elapsed = fmtMs(view.durationMs);
  if (!view.complete) return `Still running (${elapsed} so far).`;
  const empty = flags.find(flag => flag.kind === "empty_result" && flag.message.includes(" 0 rows"));
  if (empty) return `It looked like it worked, but ${empty.message.split(". ")[0]}.`;
  if (view.status === "slow" || flags.some(flag => flag.kind === "slow")) return `It worked, but it was slow (${elapsed}).`;
  return `Everything worked (${elapsed}).`;
}

function statistics(root: DebugEvent, spans: Span[], duration: number): WhatHappened["stats"] {
  const files = new Set<string>();
  const counts = { files: 0, functions: 0, requests: 0, queries: 0, logs: 0, errors: 0, totalMs: Math.round(duration) };
  function recordFiles(event: DebugEvent) {
    if (event.framework) return;
    if (event.source?.file) files.add(event.source.file);
    const caller = event.callSite?.file;
    if (caller && !caller.includes("node_modules")) files.add(caller);
  }
  recordFiles(root);
  for (const { event, request } of spans) {
    recordFiles(event);
    if (event.kind === "function" && !event.framework) counts.functions++;
    if (event.kind === "http_request" && !request) counts.requests++;
    if (event.kind === "db_query") counts.queries++;
    if (event.kind === "log") counts.logs++;
    if (event.kind === "error" || event.status === "error") counts.errors++;
  }
  counts.files = files.size;
  return counts;
}

export function summarize(view: View, flags?: Flag[], spans = indexTimeline(view.tree)): WhatHappened {
  const outcome = headline(view, spans, flags ?? findFlags(view, spans));
  return {
    headline: subject(view) + " " + outcome,
    stats: statistics(view.root, spans, view.durationMs),
    steps: stepsFor(spans),
  };
}
