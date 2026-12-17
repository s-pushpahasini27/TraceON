import { mkdir, mkdtemp, readdir, readFile, writeFile, lstat, realpath, symlink, stat } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, isAbsolute } from "node:path";
import { applyEdits, checkPatchPath, type Edit } from "./patches.ts";
import { readFile as projectRead, resolveInside } from "./files.ts";
import { spawnShell, killTree } from "./platform.ts";
import { testCommand } from "./tests.ts";

export interface FixFile { path: string; edits: Edit[] }
export interface SourceExcerpt { path: string; startLine: number; text: string }
const SOURCE = /\.(?:[cm]?[jt]sx?|py|css|html|vue|svelte)$/i;

export function checkSourcePath(path: string) {
  checkPatchPath(path);
  if (!SOURCE.test(path) || path.split(/[\\/]/).some(p => p.startsWith("."))) throw new Error("Only ordinary project source files can be changed.");
  if (/(^|\/)(?:tests?|__tests__)(\/|$)|(?:\.test|\.spec)\.[^/]+$|(^|\/)(?:test|spec)[._-][^/]+$/i.test(path.replaceAll("\\", "/"))) throw new Error("Verification tests cannot be changed by the repair proposal.");
}

export function parseFix(answer: string, excerpts: readonly SourceExcerpt[]): { explanation: string; files: FixFile[] } {
  const data: unknown = JSON.parse(answer.replace(/^\s*```(?:json)?\s*/i, "").replace(/\s*```\s*$/, ""));
  if (!data || typeof data !== "object") throw new Error("Gemini returned an invalid fix.");
  const proposal = data as { explanation?: unknown; files?: unknown };
  if (typeof proposal.explanation !== "string" || !Array.isArray(proposal.files) || !proposal.files.length || proposal.files.length > 4) throw new Error("Gemini must return an explanation and one to four source edits.");
  const seen = new Set<string>();
  const files: FixFile[] = [];
  for (const value of proposal.files) {
    const file = value as FixFile;
    if (!file || typeof file.path !== "string") throw new Error("The fix contains an invalid path.");
    checkSourcePath(file.path);
    const excerpt = excerpts.find(e => e.path === file.path);
    if (!excerpt || seen.has(file.path)) throw new Error("The fix must touch each approved source file at most once.");
    seen.add(file.path);
    if (!Array.isArray(file.edits) || !file.edits.length || file.edits.length > 12) throw new Error("The source edit limit was exceeded.");
    for (const edit of file.edits) {
      if (typeof edit.oldText !== "string" || typeof edit.newText !== "string" || !edit.oldText || edit.oldText === edit.newText ||
        edit.newText.length > 24000 || /\[(?:redacted|email#|phone#|iban#)/i.test(edit.oldText + edit.newText)) throw new Error("The fix contains an empty edit or tries to change a private value.");
    }
    applyEdits(file.path, excerpt.text, file.edits);
    files.push(file);
  }
  return { explanation: proposal.explanation.slice(0, 8000), files };
}

export async function createFixWorkspace(root: string) {
  root = await realpath(root);
  const path = await mkdtemp(join(tmpdir(), "traceon-fix-"));
  let count = 0;
  let bytes = 0;
  const excluded = new Set([".git", ".traceon", ".shrike", ".venv", "venv", "dist", "out", "build", "coverage", "__pycache__", ".next", ".tmp"]);
  async function copy(src: string, dest: string, ancestors: Set<string>, dependencies = false): Promise<void> {
    const info = await lstat(src);
    const actual = await realpath(src);
    if (info.isSymbolicLink()) {
      if (!dependencies) return;
      const rel = relative(root, actual);
      if (isAbsolute(rel) || rel.startsWith("..") || /^data(?:[\\/]|$)/i.test(rel) || rel.split(/[\\/]/).some(p => excluded.has(p) || p.toLowerCase().startsWith(".env"))) return;
      // Rewrite every dependency link to the sandbox. Absolute links to the user's checkout are never retained.
      if ((await stat(actual)).isDirectory()) await symlink(resolve(path, rel), dest, "junction");
      else await writeFile(dest, await readFile(actual));
      return;
    }
    if (ancestors.has(actual)) return;
    const entry = info;
    if (entry.isDirectory()) {
      await mkdir(dest, { recursive: true });
      const next = new Set(ancestors).add(actual);
      for (const child of await readdir(actual)) {
        if (excluded.has(child) || (actual === root && child === "data") || child.toLowerCase().startsWith(".env") || /\.(?:db|sqlite3?|pem|key|p12|pfx)$/i.test(child)) continue;
        if (child.startsWith(".") && child !== ".pnpm" && !(dependencies && child === ".bin")) continue;
        // Dependencies are copied into the workspace, so test writes cannot follow links back to the main project.
        await copy(join(actual, child), join(dest, child), next, dependencies || child === "node_modules");
      }
    } else if (entry.isFile()) {
      bytes += entry.size;
      if (++count > 100000 || bytes > 512 * 1024 * 1024) throw new Error("The isolated workspace exceeded its local copy limit.");
      await writeFile(dest, await readFile(actual));
    }
  }
  await copy(root, path, new Set());
  return path;
}

export async function stageFix(root: string, workspace: string, files: FixFile[], originals: ReadonlyMap<string, string>) {
  const changes = [];
  for (const file of files) {
    const before = originals.get(file.path);
    if (before === undefined || await projectRead(root, file.path) !== before) throw new Error(file.path + " changed since evidence was captured. Generate a fresh fix.");
    if (await projectRead(workspace, file.path) !== before) throw new Error(file.path + " differs in the isolated workspace.");
    const after = applyEdits(file.path, before, file.edits);
    changes.push({ path: file.path, before, after });
  }
  for (const change of changes) await writeFile(resolveInside(workspace, change.path), change.after);
  return changes;
}

export function verificationCommand(root: string): string | null {
  const node = testCommand(root);
  if (node) return node;
  if (!existsSync(join(root, "tests"))) return null;
  const pytest = ["requirements.txt", "requirements-dev.txt", "pyproject.toml", "pytest.ini"].some(file => {
    try { return /\bpytest\b/.test(readFileSync(join(root, file), "utf8")); } catch { return false; }
  });
  const args = pytest ? " -m pytest -q tests" : " -m unittest discover -s tests";
  for (const relativePath of process.platform === "win32" ? [".venv/Scripts/python.exe", "venv/Scripts/python.exe"] : [".venv/bin/python", "venv/bin/python"]) {
    const executable = join(root, relativePath);
    if (existsSync(executable)) {
      if (process.platform === "win32" && /["%!\r\n]/.test(executable)) throw new Error("The interpreter path contains characters that cannot be safely passed to the Windows shell.");
      const quoted = process.platform === "win32" ? '"' + executable + '"' : "'" + executable.replaceAll("'", "'\\''") + "'";
      return quoted + args;
    }
  }
  if (existsSync(join(root, "pyproject.toml")) || existsSync(join(root, "requirements.txt"))) return "python" + args;
  return null;
}

export function runIsolatedTests(workspace: string, command: string, signal?: AbortSignal): Promise<{ ok: boolean; output: string }> {
  signal?.throwIfAborted();
  // Project credentials and the AI key never enter the test environment.
  const env: NodeJS.ProcessEnv = { CI: "1", FORCE_COLOR: "0", PYTHONDONTWRITEBYTECODE: "1", PYTHONNOUSERSITE: "1" };
  for (const name of ["PATH", "Path", "PATHEXT", "SystemRoot", "SYSTEMROOT", "WINDIR", "ComSpec", "TEMP", "TMP", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA"]) if (process.env[name]) env[name] = process.env[name];
  return new Promise((done) => {
    const child = spawnShell(command, { cwd: workspace, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    let output = "";
    let finished = false;
    let timedOut = false;
    const collect = (data: Buffer) => { output = (output + data.toString("utf8")).slice(-30000); };
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);
    const kill = () => killTree(child.pid, "SIGKILL");
    const timer = setTimeout(() => { timedOut = true; output += "\nTest run timed out."; kill(); }, 180000);
    signal?.addEventListener("abort", kill, { once: true });
    const finish = (ok: boolean) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", kill);
      kill();
      done({ ok: ok && !signal?.aborted && !timedOut, output });
    };
    child.once("error", error => { output += error.message; finish(false); });
    child.once("close", code => finish(code === 0 && !/\b(?:tests?\s+0|no tests? (?:found|ran)|ran 0 tests?)\b/i.test(output)));
  });
}

/** Validate the tested files again before presenting the final main-project diff. */
export async function validateTestedFix(workspace: string, changes: { path: string; after: string }[]) {
  for (const file of changes) if (await projectRead(workspace, file.path) !== file.after) throw new Error(file.path + " was changed by the test run. Generate and test a fresh proposal.");
}
