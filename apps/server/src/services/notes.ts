import { z } from "zod";
import { lockVaultNoteBlock } from "../vault/note-blocks.js";
import {
  type StructuredVaultPatch,
  applyVaultPatch,
  getVaultNote,
  getVaultTree,
} from "../vault/vault-manager.js";

export const patchVaultNoteBodySchema = z.object({
  expectedVersion: z.number().int().positive().optional(),
  projectId: z.string().min(1),
  path: z.string().min(1),
  operation: z.enum(["replace_text", "append_section", "overwrite_full"]).optional(),
  oldText: z.string().optional(),
  newText: z.string().optional(),
  heading: z.string().optional(),
  blockId: z.string().min(1).max(120).optional(),
  lockBlock: z.boolean().optional(),
  operator: z.string().min(1).max(80).optional(),
  structuredPatch: z.record(z.unknown()).optional(),
  reason: z.string().min(1).max(300).default("用户手动编辑 Vault 笔记"),
});

export function editProjectNote(
  body: z.infer<typeof patchVaultNoteBodySchema>,
  operatorId: string,
) {
  const note = getVaultTree(body.projectId).find((n) => n.path === body.path);
  if (!note) return { error: "该项目中未找到笔记", status: 404 as const };
  if (note.frozen) return { error: "该版本已冻结", status: 503 as const };
  if (body.expectedVersion !== undefined && body.expectedVersion !== note.version)
    return { error: "笔记版本已更新，请重新载入后再保存", status: 409 as const };

  if (body.lockBlock && body.blockId) {
    const heading = body.heading?.trim() || body.blockId;
    const content = body.newText ?? "";
    const locked = lockVaultNoteBlock({
      projectId: body.projectId,
      notePath: body.path,
      blockId: body.blockId,
      heading,
      content,
      operator: body.operator ?? operatorId,
      reason: body.reason,
    });
    return {
      locked: {
        ok: true as const,
        note: getVaultNote(body.path),
        lockedBlock: locked.block,
        noteHash: locked.noteHash,
      },
    };
  }

  const result = applyVaultPatch({
    projectId: body.projectId,
    notePath: body.path,
    operation: body.operation,
    oldText: body.oldText,
    newText: body.newText,
    heading: body.heading,
    structuredPatch: body.structuredPatch as StructuredVaultPatch | undefined,
    source: "user_edit",
    reason: body.reason,
  });

  return { result };
}
