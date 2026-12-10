import type { ProjectInfo } from "./index.ts";

const METADATA = new Set([".shrike", ".traceon", ".git", ".claude", ".claude-plugin", ".codex", ".agents"]);

export function isInternalSourcePath(path: string): boolean {
  return path.replaceAll("\\", "/").split("/").some(part => METADATA.has(part.toLowerCase()));
}

export function hasLocalSource(project: Pick<ProjectInfo, "liveUrl" | "devCommand" | "processes">): boolean {
  return !(project.liveUrl && !project.devCommand.trim() && !project.processes.some(process => process.command.trim()));
}

export const EXTERNAL_SOURCE_MESSAGE = "Source code is unavailable for this external website. Open its local project folder to explore source files. Recorded requests and errors are available in Thread.";
