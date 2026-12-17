import { BrowserWindow, dialog } from "electron";
import { isAbsolute, relative } from "node:path";
import type { ActionView, ProjectInfo, TraceonHost } from "@traceon/schema";
import {
  ANALYSIS_INSTRUCTIONS, analysisPayload, approvedGeminiRequest, DEFAULT_GEMINI_MODEL,
  diagnoseTrace, extractTrace, maskForAI,
} from "../../../../packages/trace-analysis/src/index.ts";
import { traceEvents } from "../../../../packages/trace-analysis/src/diagnosis.ts";
import { geminiKey } from "./traceon-key.ts";
import { readFile, resolveInside } from "./files.ts";
import { readEnv } from "../../../../packages/scanner/src/index.ts";
import {
  checkSourcePath, createFixWorkspace, parseFix, runIsolatedTests, stageFix,
  validateTestedFix, verificationCommand, type SourceExcerpt,
  type FixFile,
} from "./isolated-fix.ts";

const activeFixes = new Set<string>();
const model = () => process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;

async function secretsOf(project: ProjectInfo) {
  const directories = new Set([project.root]);
  for (const process of project.processes) {
    if (!process.cwd) continue;
    try { directories.add(resolveInside(project.root, process.cwd)); } catch { /* Outside-project settings are excluded. */ }
  }
  const values = await Promise.all([...directories].map(root => readEnv(root, [".env", ".env.local", ".env.development", ".env.development.local", ".env.production", ".env.production.local"])));
  return [geminiKey, ...[process.env, ...values].flatMap(value => Object.entries(value).filter(([key]) => /pass|secret|token|api[_-]?key|auth|credential/i.test(key)).map(([, secret]) => secret ?? ""))];
}

export async function approveAI(payload: string, modelId: string): Promise<boolean> {
  const window = BrowserWindow.getFocusedWindow();
  const options = {
    type: "question" as const,
    title: "Approve private AI analysis",
    message: "Send this masked evidence to Google Gemini?",
    detail: "Model " + modelId + "\nThe exact data below will be sent to Google. Recordings and source files remain on this computer. Any listed source excerpts are optional, masked copies.\n\n" + payload,
    buttons: ["Keep local", "Send masked evidence"], defaultId: 0, cancelId: 0, noLink: true,
  };
  const result = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options);
  return result.response === 1;
}

export async function analyzePrivateTrace(project: ProjectInfo, action: ActionView, question = "", signal?: AbortSignal, currentRoot?: () => string | undefined, progress?: (text: string) => void) {
  const secrets = await secretsOf(project);
  const payload = analysisPayload(extractTrace(action), question, project.redact, secrets);
  const answer = await approvedGeminiRequest({
    payload, instructions: ANALYSIS_INSTRUCTIONS, key: geminiKey, model: model(), signal,
    onRetry: attempt => progress?.("Google Gemini is temporarily busy. Retrying approved analysis (attempt " + attempt + " of 3)…"),
    approve: async (text, modelId) => {
      const approved = await approveAI(text, modelId);
      if (currentRoot && currentRoot() !== project.root) throw new Error("The project changed. Start a fresh analysis.");
      return approved;
    },
  });
  return maskForAI(answer, project.redact, secrets);
}

function projectPath(root: string, path: string) {
  const rel = isAbsolute(path) ? relative(root, path) : path;
  const normalized = rel.replaceAll("\\", "/");
  checkSourcePath(normalized);
  return normalized;
}

async function sourceEvidence(project: ProjectInfo, action: ActionView, question: string, secrets: string[]) {
  const diagnosis = diagnoseTrace(action);
  const candidates: { file?: string; line?: number }[] = [];
  for (const match of question.matchAll(/([\w./\\-]+\.(?:[cm]?[jt]sx?|py|css|html|vue|svelte))(?::(\d+))?/g)) candidates.push({ file: match[1], line: Number(match[2]) || undefined });
  if (diagnosis) candidates.push(diagnosis);
  const events = traceEvents(action).filter(e => e.error || e.status === "error");
  for (const event of events) if (event.source) candidates.push(event.source);
  const excerpts: SourceExcerpt[] = [];
  const originals = new Map<string, string>();
  for (const candidate of candidates) {
    if (!candidate.file || excerpts.length >= 4) continue;
    let path: string;
    try { path = projectPath(project.root, candidate.file); } catch { continue; }
    if (originals.has(path)) continue;
    let before: string;
    try { before = await readFile(project.root, path); } catch { continue; }
    if (before.length > 500000) continue;
    const lines = before.split("\n");
    const start = Math.max(0, (candidate.line ?? 1) - 41);
    const text = lines.slice(start, start + 100).join("\n");
    if (text.length > 10000) continue;
    excerpts.push({ path, startLine: start + 1, text: maskForAI(text, project.redact, secrets) });
    originals.set(path, before);
  }
  if (!excerpts.length) throw new Error("No local source location is available for this failure. Record the local project or include a project file path in your question.");
  return { excerpts, originals };
}

const FIX_INSTRUCTIONS = ANALYSIS_INSTRUCTIONS + `
Return a JSON object with explanation (string) and files (array).
Each file has path and edits (array of {oldText,newText} exact string replacements).
Use only supplied source excerpts and preserve their paths. oldText must be unique inside its excerpt.
Correct the actual failing behavior. Keep tests, guards and security checks effective.
Never replace redacted placeholders or guess private values. Never request command execution or additional data.
Return the smallest source edits justified by the evidence. If evidence is insufficient, return an empty files array and explain why.`;

export async function correctPrivateTrace(options: {
  project: ProjectInfo; action: ActionView; question: string; signal: AbortSignal;
  currentRoot(): string | undefined;
  host: Pick<TraceonHost, "requestApproval">;
  applyTestedPatch(files: FixFile[], rationale: string, assertReady: () => void): Promise<{ patchId: string; status: "applied" | "rejected" }>;
  progress(text: string): void;
}) {
  const { project, action, signal, host, progress } = options;
  if (activeFixes.has(project.root)) throw new Error("A fix is already being prepared for this project.");
  activeFixes.add(project.root);
  const check = () => {
    signal.throwIfAborted();
    if (options.currentRoot() !== project.root) throw new Error("The open project changed. The main project was not modified.");
  };
  try {
    check();
    const secrets = await secretsOf(project);
    const { excerpts, originals } = await sourceEvidence(project, action, options.question, secrets);
    const payload = JSON.stringify({
      trace: JSON.parse(analysisPayload(extractTrace(action), options.question, project.redact, secrets)),
      sourceExcerpts: excerpts,
    }, null, 2);
    const response = await approvedGeminiRequest({
      payload, instructions: FIX_INSTRUCTIONS, key: geminiKey, model: model(), signal, json: true,
      onRetry: attempt => progress("Google Gemini is temporarily busy. Retrying approved correction (attempt " + attempt + " of 3)…"),
      approve: async (text, modelId) => { const answer = await approveAI(text, modelId); check(); return answer; },
    });
    check();
    const proposal = parseFix(response, excerpts);
    for (const file of proposal.files) for (const edit of file.edits) {
      if (maskForAI(edit.newText, project.redact, secrets) !== edit.newText) throw new Error("The proposed edit contains sensitive data and was refused.");
    }
    const command = verificationCommand(project.root);
    if (!command) throw new Error("This project needs a test script or Python tests before a fix can be verified and applied.");
    progress("Creating an isolated workspace. The main project is waiting for approval.");
    const workspace = await createFixWorkspace(project.root);
    check();
    progress("Workspace " + workspace);
    const approved = await host.requestApproval({
      kind: "request", title: "Run the project's tests in the isolated workspace?",
      reason: "Command " + command + "\nWorkspace " + workspace +
        "\nTRACEON will run the existing tests before and after applying the proposed code in this copy. Environment secrets and data files are excluded. These are local processes with your account's operating-system access.",
      from: "Gemini",
    });
    check();
    if (!approved) return { summary: "Test execution declined. The main project was not modified.", workspace };
    const baseline = await runIsolatedTests(workspace, command, signal);
    check();
    progress("Baseline tests " + (baseline.ok ? "passed." : "failed.") + "\n" + maskForAI(baseline.output.slice(-6000), project.redact, secrets));
    const changes = await stageFix(project.root, workspace, proposal.files, originals);
    check();
    progress("Proposed code written to the isolated workspace. Running verification.");
    const result = await runIsolatedTests(workspace, command, signal);
    check();
    progress(maskForAI(result.output.slice(-10000), project.redact, secrets));
    if (!result.ok) throw new Error("The isolated tests did not pass. The main project was not modified. Inspect the workspace at " + workspace);
    await validateTestedFix(workspace, changes);
    for (const file of changes) if (await readFile(project.root, file.path) !== file.before) throw new Error(file.path + " changed during testing. Generate a fresh fix.");
    check();
    progress("Isolated tests passed. Review the tested diff before applying it to the main project.");
    const applied = await options.applyTestedPatch(proposal.files, maskForAI(proposal.explanation, project.redact, secrets) +
      "\n\nTests passed in " + workspace + "\nCommand " + command +
      "\nBaseline " + (baseline.ok ? "passed" : "failed") + ". Confirm the diff to apply these tested source changes.", check);
    return { summary: applied.status === "applied" ? "The tested fix was approved and applied to the main project." : "The fix was declined. The main project was not modified.", workspace, patchId: applied.patchId };
  } finally {
    activeFixes.delete(project.root);
  }
}
