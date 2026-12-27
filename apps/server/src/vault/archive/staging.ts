import fs from "node:fs";
import path from "node:path";
import { getVaultDir } from "../../db/index.js";
import { assertNoSymlinkEscape } from "../storage/files.js";

export function computeStagingUploadPath(
  taskId: string,
  attId: string,
  fileName: string,
): {
  relPath: string;
  fullPath: string;
} {
  const safeTask = taskId.replace(/[^a-zA-Z0-9_-]/g, "");
  const safeAtt = attId.replace(/[^a-zA-Z0-9_-]/g, "");
  const ext =
    path
      .extname(fileName)
      .replace(/[^a-zA-Z0-9.]/g, "")
      .toLowerCase() || ".bin";
  const relPath = path.posix.join("_staging", "uploads", safeTask, `${safeAtt}${ext}`);
  const vaultRoot = path.resolve(getVaultDir());
  const fullPath = path.resolve(vaultRoot, relPath);
  assertNoSymlinkEscape(vaultRoot, fullPath);
  return { relPath, fullPath };
}

export function cleanupJobStagingUploads(taskId: string): void {
  const safeTask = taskId.replace(/[^a-zA-Z0-9_-]/g, "");
  const dir = path.resolve(getVaultDir(), "_staging", "uploads", safeTask);
  try {
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  } catch {}
}
