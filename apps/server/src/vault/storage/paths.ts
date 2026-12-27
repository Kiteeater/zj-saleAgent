import path from "node:path";
import type { VaultFolderCategory, VaultNoteModuleKey } from "@cangting/shared";
import type { ProjectRow } from "../../db/schema.js";
import { sha256Hex } from "./files.js";

export function projectStorageFolder(project: Pick<ProjectRow, "id" | "code">): string {
  if (project.id === "scene-c-yanhu") {
    return `projects/${project.code}-yanhu`;
  }
  const safeId = project.id.replace(/[^a-zA-Z0-9_-]/g, "");
  const safeCode = project.code.replace(/[^a-zA-Z0-9_-]/g, "");
  return safeCode ? `projects/${safeCode}-${safeId}` : `projects/${safeId}`;
}

export function inferModuleKeyFromPath(
  relPath: string,
  category: VaultFolderCategory,
): VaultNoteModuleKey {
  if (category === "rules") return "rule";
  if (category === "people") return "person";
  const base = path.posix.basename(relPath);
  if (base.startsWith("01-")) return "background";
  if (base.startsWith("02-")) return "progress";
  if (base.startsWith("03-")) return "people";
  if (base.startsWith("04-")) return "facts";
  return "other";
}

export function stableNoteIdForPath(
  relPath: string,
  category: VaultFolderCategory,
  projectId: string | null,
  personId: string | null,
): string {
  if (category === "people" && personId) {
    return `note-person-${personId}`;
  }
  if (category === "projects" && projectId) {
    const mod = inferModuleKeyFromPath(relPath, category);
    if (mod !== "other") {
      return `note-${projectId}-${mod}`;
    }
  }
  return `note-${sha256Hex(relPath).slice(0, 12)}`;
}
