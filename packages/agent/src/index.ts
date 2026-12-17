import type { AgentOptions, AgentRunInfo, AgentStep, AgentUsage, BrainId, BrainInfo, TraceonHost } from "@traceon/schema";
import type { Effort } from "./claude-code.ts";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import type { BrainMessage } from "./branches.ts";
import type { Server } from "./my-mcp.ts";

export { createStreamParser, claudeArgs, loginPath, type UsageInput } from "./claude-code.ts";

/** Think harder dial: Quick and Deep move the brain's effort; Normal leaves its default. */
export const effortFor = (t: AgentOptions["thinking"]): Effort | undefined => (t === "quick" ? "low" : t === "deep" ? "xhigh" : undefined);

export const PLAN_FIRST =
  "Plan first: before you change any file, call plan with the checks you'll make and the files you expect to touch, and say in one sentence what you'll change. Then go ahead.";

/** The goal the brain receives with the Ask pill's options: skill, plan first, extra context lines. */
export function goalWithOptions(goal: string, o: Pick<AgentOptions, "planFirst" | "skillId" | "context"> = {}): string {
  const lines = [goal.trim()];
  if (o.skillId) lines.push(`Load the ${o.skillId} playbook with load_skill first and follow it.`);
  if (o.planFirst) lines.push(PLAN_FIRST);
  for (const c of o.context ?? []) if (c.trim()) lines.push(c.replace(/\s+/g, " ").trim().slice(0, 400));
  return lines.join("\n");
}
export { fillTemplate, buildSystemPrompt } from "./prompt.ts";
export { checkMcpServer, mcpPromptLine, readClaudeMcp, readMyMcpServers, servers as mcpServersOf, withMyMcp, type McpCheck, type Server as McpServerConfig } from "./my-mcp.ts"; // B4, MCP
export * from "./branches.ts"; // C1–C7

/** A run's tools stay on the folder it started in: after a workspace switch they refuse, rather than read or patch the other folder. */
export function bindHost(host: TraceonHost, root: string, current: () => string | undefined): TraceonHost {
  return new Proxy(host, {
    get(t, k, r) {
      const v = Reflect.get(t, k, r);
      if (typeof v !== "function") return v;
      return (...a: unknown[]) => {
        if (current() !== root) throw new Error(`This run started in ${basename(root)}, which isn't the open workspace now. Switch back to it in TRACEON, then ask again.`);
        return v.apply(t, a);
      };
    },
  });
}

export async function detectBrains(): Promise<BrainInfo[]> {
  return [];
}

export function startAgentRun(opts: {
  goal: string;
  brain: BrainId;
  cwd: string;
  mcp: { url: string; token: string };
  context: { frontend?: string; backend?: string; appUrl?: string; routeCount: number; recentActions: string; memory?: string; skills?: string };
  onStep(step: AgentStep): void;
  onStatus(info: AgentRunInfo): void;
  onUsage?(usage: AgentUsage): void; // A7
  onSession?(sessionId: string): void; // A13: Claude Code session, for resume
  resume?: string; // Claude Code session id to continue (goal is then the follow-up prompt)
  promptsDir: string;
  effort?: Effort; // Think harder dial
  useMyMcp?: boolean; // B4: also give Claude Code the user's own MCP servers; never by default
  myMcp?(): Promise<Record<string, Server>>; // MCP6: the servers to pass (Claude Code's and TRACEON's own, this project's on/off); defaults to Claude Code's
  fork?: boolean; // C1: with resume, Claude Code copies the session (--fork-session) and leaves the parent untouched
  history?: BrainMessage[]; // C1: built-in brain starts from these messages (sliceHistory)
  onHistory?(messages: BrainMessage[], cuts: ReadonlyMap<string, number>): void; // C1: built-in turns, step id -> messages to keep
  branch?: Pick<AgentRunInfo, "parentRunId" | "branchFromStepId" | "name" | "color" | "aside" | "worktree" | "continues">; // C: carried on info
  readOnly?: boolean; // C3/C6: the brain can't call WRITE_TOOLS
  prompt?: { file: string; vars: Record<string, string> }; // R: another system prompt in promptsDir (start.md) with its own variables
}): { info: AgentRunInfo; stop(): void } {
  const info: AgentRunInfo = { id: randomUUID(), goal: opts.goal, brain: opts.brain, status: "running", ...opts.branch };
  queueMicrotask(() => {
    if (info.status !== "running") return;
    opts.onStatus({ ...info });
    if (info.status !== "running") return;
    opts.onStep({
      id: randomUUID(), runId: info.id, createdAt: Date.now(), kind: "error",
      text: "Open Trace analysis and choose Analyze with Gemini.",
    });
    info.status = "failed";
    opts.onStatus({ ...info });
  });
  return {
    info,
    stop() {
      if (info.status !== "running") return;
      info.status = "stopped";
      opts.onStatus({ ...info });
    },
  };
}
