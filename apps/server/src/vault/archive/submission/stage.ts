import crypto from "node:crypto";
import { parseRawTextImport } from "../../file-parser.js";
import { sha256Hex, writeFileDurableSync } from "../../storage/files.js";
import { persistRawTextToDisk, removeRawFileBestEffort } from "../../storage/materials.js";
import { knownPersonAliases } from "../queries.js";
import { cleanupJobStagingUploads, computeStagingUploadPath } from "../staging.js";
import type { PreparedSubmission } from "./input.js";

export function stageSubmission(input: PreparedSubmission) {
  const taskId = `task-${crypto.randomUUID().slice(0, 10)}`;
  const writtenFiles: string[] = [];
  try {
    return writeSubmission(input, taskId, writtenFiles);
  } catch (err) {
    discardSubmission({ taskId, writtenFiles });
    throw err;
  }
}

function writeSubmission(input: PreparedSubmission, taskId: string, writtenFiles: string[]) {
  const { project, normalizedInput, uploads, fileName } = input;
  const userMessageId = `msg-u-${crypto.randomUUID().slice(0, 8)}`;
  const textFileName = fileName?.trim() || "聊天原话粘贴.txt";
  const isTextOnlySingle = uploads.length === 0 && Boolean(normalizedInput);
  const textMaterialId = `mat-raw-${crypto.randomUUID().slice(0, 8)}`;
  const initialMaterialId = normalizedInput ? textMaterialId : `mat-pending-${taskId}`;

  let persistedTextRaw: ReturnType<typeof persistRawTextToDisk> | null = null;
  let parsedTextMeta: ReturnType<typeof parseRawTextImport> | null = null;

  if (normalizedInput) {
    parsedTextMeta = parseRawTextImport({
      rawText: normalizedInput,
      fileName: textFileName,
      knownAliases: knownPersonAliases(project.id),
    });
    persistedTextRaw = persistRawTextToDisk({
      project,
      materialId: textMaterialId,
      rawText: normalizedInput,
      fileName: textFileName,
    });
    writtenFiles.push(persistedTextRaw.fullPath);
  }

  const stagedUploads: Array<{
    attId: string;
    ordinal: number;
    fileName: string;
    mimeType: string;
    byteSize: number;
    stagingRelPath: string;
    contentHash: string;
  }> = [];

  for (let i = 0; i < uploads.length; i++) {
    const up = uploads[i];
    if (!up) continue;
    const attId = `att-${crypto.randomUUID().slice(0, 10)}`;
    const target = computeStagingUploadPath(taskId, attId, up.fileName);
    writeFileDurableSync(target.fullPath, up.buffer, 0o644);
    writtenFiles.push(target.fullPath);
    stagedUploads.push({
      attId,
      ordinal: (normalizedInput ? 1 : 0) + i,
      fileName: up.fileName,
      mimeType: up.mimeType?.trim() || "application/octet-stream",
      byteSize: up.buffer.byteLength,
      stagingRelPath: target.relPath,
      contentHash: sha256Hex(up.buffer),
    });
  }

  const now = Date.now();

  return {
    ...input,
    taskId,
    userMessageId,
    textFileName,
    isTextOnlySingle,
    textMaterialId,
    initialMaterialId,
    writtenFiles,
    persistedTextRaw,
    parsedTextMeta,
    stagedUploads,
    now,
  };
}
export type StagedSubmission = ReturnType<typeof stageSubmission>;

export function discardSubmission({
  writtenFiles,
  taskId,
}: Pick<StagedSubmission, "writtenFiles" | "taskId">) {
  for (const f of writtenFiles) {
    removeRawFileBestEffort(f);
  }
  cleanupJobStagingUploads(taskId);
}
