import type { ActionView, DebugEvent, SourceLocation } from "../../schema/src/index.ts";

export function traceEvents(action: ActionView): DebugEvent[] {
  const events = [action.root];
  const pending = [...action.tree].reverse();
  while (pending.length) {
    const node = pending.pop()!;
    events.push(node.event);
    pending.push(...[...node.children].reverse());
  }
  return events;
}

export function diagnoseTrace(action: ActionView) {
  const events = traceEvents(action);
  const failures = events.filter(e => e.error || e.kind === "error" || e.status === "error" || (e.http?.status ?? 0) >= 400);
  const byId = new Map(events.map(e => [e.id, e]));
  function depth(event: DebugEvent) {
    const seen = new Set<string>();
    while (event.parentId && !seen.has(event.id)) {
      seen.add(event.id);
      const parent = byId.get(event.parentId);
      if (!parent) break;
      event = parent;
    }
    return seen.size;
  }
  const score = (e: DebugEvent) => (e.error ? 1000 : 0) + (e.kind === "function" || e.kind === "db_query" ? 200 : 0) + (e.origin !== "browser" ? 100 : 0) + depth(e);
  const failure = failures.sort((a, b) => score(b) - score(a))[0];
  if (!failure) return undefined;
  let location: SourceLocation | undefined = failure.source ?? failure.callSite;
  // Python and Node exception frames often identify the throwing line more precisely than a function definition.
  const stack = failure.error?.stack ?? "";
  const frames = [...stack.matchAll(/File "([^"\n]+)", line (\d+)|(?:at\s+.*?\()?([^\s()]+\.[cm]?[jt]sx?):(\d+):\d+/g)];
  const frame = frames.at(-1);
  if (frame) location = { file: frame[1] ?? frame[3]!, line: Number(frame[2] ?? frame[4]), precision: "exact" };
  const message = failure.error?.message ?? failure.log?.message ?? (failure.http?.status ? `HTTP ${failure.http.status} at ${failure.name}` : failure.name);
  let possibleCause = "Inspect this failing operation and its inputs. The trace identifies the failure, while its underlying cause needs verification.";
  if (/unique|duplicate/i.test(message)) possibleCause = "A write may violate a uniqueness constraint. Check duplicate values and conflict handling.";
  else if (/not null|null constraint|undefined|NoneType|TypeError/i.test(message)) possibleCause = "A required value may be missing or have an unexpected type. Check the inputs at this line.";
  else if (/no such (table|column)|does not exist|unknown column/i.test(message)) possibleCause = "The running database schema may differ from the code. Check migrations and the selected database.";
  else if (/refused|ENOTFOUND|timeout|timed out/i.test(message)) possibleCause = "A dependency may be unavailable or misconfigured. Check its address, startup state, and timeout.";
  else if (failure.http?.status === 401 || failure.http?.status === 403) possibleCause = "Authentication or permissions may have rejected this request. Check the session and access rules.";
  return { eventId: failure.id, file: location?.file, line: location?.line, message, possibleCause, confidence: "observed" as const };
}
