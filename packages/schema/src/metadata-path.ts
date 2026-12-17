import { lstatSync } from "node:fs";
import { join } from "node:path";

export const metadataFolders = [".traceon", ".shrike"] as const;

/** Keep existing state in place, including Git worktrees whose paths are registered with Git. */
export function metadataPath(root: string, ...segments: string[]): string {
  const folder = metadataFolders.find(name => lstatSync(join(root, name), { throwIfNoEntry: false }));
  return join(root, folder ?? metadataFolders[0], ...segments);
}
