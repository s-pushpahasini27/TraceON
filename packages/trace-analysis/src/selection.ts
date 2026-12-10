import type { ActionView } from "../../schema/src/index.ts";
import { traceEvents } from "./diagnosis.ts";

/** A named function takes priority over an incidental background failure. */
export function selectAnalysisTrace(actions: ActionView[], question: string, focusedId?: string): ActionView | undefined {
  const newest = [...actions].sort((a, b) => b.startMs - a.startMs);
  const explicit = newest.find(a => question.includes(a.id));
  if (explicit) return explicit;
  const functions = [...question.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(\s*\)/g)].map(m => m[1]!);
  const named = question.match(/\b(?:error|problem|issue|wrong)\s+(?:is\s+)?(?:in|with|at)\s+(?:the\s+)?([A-Za-z_$][\w$]*)(?![\w$./\\])/i);
  if (named && !["backend", "frontend", "server", "website", "app", "trace", "code"].includes(named[1]!.toLowerCase())) functions.push(named[1]!);
  if (functions.length) {
    const matching = newest.filter(a => traceEvents(a).some(e => functions.some(name =>
      e.kind === "function" && e.name.split(/[^\w$]+/).some(part => part.toLowerCase() === name.toLowerCase())
    )));
    const selected = matching.find(a => a.id === focusedId) ?? matching.find(a => a.status === "error") ?? matching[0];
    if (!selected) throw new Error("No recorded trace contains " + functions.join(", ") + "(). Run that interaction in your app, select its trace, then ask again.");
    return selected;
  }
  return newest.find(a => a.id === focusedId) ?? newest.find(a => a.status === "error") ?? newest[0];
}
