import type { ArchiveJobItem, ChatMessage } from "@cangting/shared";
import { eq } from "drizzle-orm";
import type { RuntimeLlmSettings } from "../../../agent/runtime/settings.js";
import { db } from "../../../db/index.js";
import { projects } from "../../../db/schema.js";
import { sha256Hex } from "../../storage/files.js";
import { normalizeRawText } from "../../storage/raw-text.js";
import { computeInputFingerprint } from "../fingerprint.js";

export interface UploadAttachmentInput {
  fileName: string;
  mimeType?: string;
  buffer: Buffer;
}

export interface SubmitArchiveJobResult {
  taskId: string;
  materialId: string;
  deduplicated: boolean;
  job: ArchiveJobItem;
  userMessage: ChatMessage | null;
}

export interface SubmissionInput {
  projectId: string;
  message?: string;
  supplementNote?: string;
  conversationId?: string;
  uploads?: UploadAttachmentInput[];
  idempotencyKey?: string;
  fileName?: string;
  sourceType?: "paste" | "upload";
  maxAttempts?: number;
  llmOverride?: Partial<RuntimeLlmSettings>;
  autoSchedule?: boolean;
}

export function prepareSubmission(params: SubmissionInput) {
  const project = db.select().from(projects).where(eq(projects.id, params.projectId)).get();
  if (!project) {
    throw new Error("项目不存在");
  }

  const normalizedInput = normalizeRawText(params.message ?? "").trim();
  const supplementNote = normalizeRawText(params.supplementNote ?? "").trim() || null;
  const uploads = params.uploads ?? [];
  if (!normalizedInput && uploads.length === 0) {
    throw new Error("提交的原话内容或附件不能为空");
  }

  const conversationId = params.conversationId ?? "default";
  const idempotencyKey = params.idempotencyKey?.trim() || null;
  const textHash = normalizedInput ? sha256Hex(normalizedInput) : null;
  const uploadHashes = uploads.map((u) => ({
    fileName: u.fileName,
    hash: sha256Hex(u.buffer),
  }));
  const inputFingerprint = computeInputFingerprint({ textHash, uploadHashes, supplementNote });
  const contentHash =
    uploads.length === 0 && !supplementNote && textHash ? textHash : inputFingerprint;

  return {
    project,
    normalizedInput,
    supplementNote,
    uploads,
    conversationId,
    idempotencyKey,
    contentHash,
    inputFingerprint,
    sourceType: params.sourceType,
    maxAttempts: params.maxAttempts,
    fileName: params.fileName,
  };
}
export type PreparedSubmission = ReturnType<typeof prepareSubmission>;
