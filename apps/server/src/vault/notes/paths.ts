import path from "node:path";
import { getVaultDir } from "../../db/index.js";
import { assertNoSymlinkEscape, assertSafeVaultRelativePath } from "../storage/files.js";

export function normalizeVaultPath(relPath: string): string {
  const normalized = assertSafeVaultRelativePath(relPath);
  return normalized.endsWith(".md") ? normalized : `${normalized}.md`;
}

export function resolveDiskVaultPath(relPath: string): string {
  const normalized = normalizeVaultPath(relPath);
  const vaultRoot = path.resolve(getVaultDir());
  const fullPath = path.resolve(vaultRoot, normalized);
  assertNoSymlinkEscape(vaultRoot, fullPath);
  return fullPath;
}

export function getProjectVaultFolder(project: { id: string; code: string }): string {
  if (project.id === "scene-c-yanhu") {
    return `projects/${project.code}-yanhu`;
  }
  const safeId = project.id.replace(/[^a-zA-Z0-9_-]/g, "");
  return `projects/${project.code}-${safeId}`;
}
