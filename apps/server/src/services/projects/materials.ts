import crypto from "node:crypto";
import { SourceMaterialTypeSchema } from "@cangting/shared";
import { z } from "zod";
import {
  countProjectMaterials,
  deleteProjectMaterial,
  findProjectMaterial,
  insertMaterial,
  updateProjectMaterial,
} from "../../db/material-repository.js";
import { syncMaterialSegmentsForProject } from "../../vault/derived-index.js";
import { getProjectCurrentRevisionId, isMaterialReadonly } from "../../vault/publish-service.js";

export const createMaterialBodySchema = z.object({
  type: SourceMaterialTypeSchema,
  title: z.string().min(1, "标题不能为空").max(120),
  sourceAuthor: z.string().min(1, "来源不能为空").max(80),
  recordedAt: z.string().min(1).max(60).optional(),
  content: z.string().min(1, "内容不能为空").max(30000),
});

export const updateMaterialBodySchema = z.object({
  title: z.string().min(1).max(120).optional(),
  sourceAuthor: z.string().min(1).max(80).optional(),
  recordedAt: z.string().min(1).max(60).optional(),
  content: z.string().min(1).max(30000),
});

export function createMaterial(projectId: string, body: z.infer<typeof createMaterialBodySchema>) {
  const existingCount = countProjectMaterials(projectId);

  const now = Date.now();
  const materialId = `mat-user-${crypto.randomUUID().slice(0, 8)}`;
  const recordedAt =
    body.recordedAt ??
    new Date(now).toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });

  const created = {
    id: materialId,
    projectId,
    type: body.type,
    title: body.title,
    sourceAuthor: body.sourceAuthor,
    recordedAt,
    content: body.content,
    isUserAdded: true,
    sortOrder: existingCount + 1,
    updatedAt: now,
  };

  insertMaterial(created);
  try {
    syncMaterialSegmentsForProject(projectId, getProjectCurrentRevisionId(projectId));
  } catch {}

  return created;
}

export function updateMaterial(
  projectId: string,
  materialId: string,
  body: z.infer<typeof updateMaterialBodySchema>,
) {
  const existing = findProjectMaterial(projectId, materialId);
  if (!existing) {
    return { error: "材料不存在", status: 404 as const };
  }
  if (isMaterialReadonly(materialId)) {
    return { error: "原始材料为只读凭证，禁止修改，请通过新增材料纠正", status: 403 as const };
  }

  const now = Date.now();
  const updated = updateProjectMaterial(projectId, materialId, {
    title: body.title ?? existing.title,
    sourceAuthor: body.sourceAuthor ?? existing.sourceAuthor,
    recordedAt: body.recordedAt ?? existing.recordedAt,
    content: body.content,
    updatedAt: now,
  });

  return { material: updated };
}

export function deleteMaterial(projectId: string, materialId: string) {
  const existing = findProjectMaterial(projectId, materialId);
  if (!existing) {
    return { error: "材料不存在", status: 404 as const };
  }
  if (isMaterialReadonly(materialId)) {
    return { error: "原始材料为只读凭证，禁止删除", status: 403 as const };
  }
  deleteProjectMaterial(projectId, materialId);

  return { ok: true as const, deletedId: materialId };
}
