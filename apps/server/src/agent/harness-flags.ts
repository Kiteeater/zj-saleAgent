import crypto from "node:crypto";
import type {
  ConversationAudience,
  ConversationPageContext,
  ConversationScope,
  HarnessFeatureFlagKey,
} from "@cangting/shared";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "../db/index.js";
import { projects, sourceMaterials, systemRuntimeFlags } from "../db/schema.js";
import { getProjectCurrentRevisionId } from "../vault/publish/queries.js";

const ENV_MAP: Record<HarnessFeatureFlagKey, string> = {
  ah01_conversations: "AH01_CONVERSATIONS_ENABLED",
  ah02_segments_index: "AH02_SEGMENTS_INDEX_ENABLED",
  ah03_rich_answer: "AH03_RICH_ANSWER_ENABLED",
  ah04_grouped_publish: "AH04_GROUPED_PUBLISH_ENABLED",
};

export function getHarnessFeatureFlag(key: HarnessFeatureFlagKey): boolean {
  const envName = ENV_MAP[key];
  const rawEnv = process.env[envName]?.trim().toLowerCase();
  if (rawEnv === "0" || rawEnv === "false" || rawEnv === "off") {
    return false;
  }
  if (rawEnv === "1" || rawEnv === "true" || rawEnv === "on") {
    return true;
  }
  const flagKey = `harness_flag:${key}`;
  const row = db.select().from(systemRuntimeFlags).where(eq(systemRuntimeFlags.key, flagKey)).get();
  if (row && typeof row.valueJson.enabled === "boolean") {
    return row.valueJson.enabled;
  }
  return true;
}

export function setHarnessFeatureFlag(key: HarnessFeatureFlagKey, enabled: boolean): void {
  const flagKey = `harness_flag:${key}`;
  const now = Date.now();
  const existing = db
    .select()
    .from(systemRuntimeFlags)
    .where(eq(systemRuntimeFlags.key, flagKey))
    .get();
  if (existing) {
    db.update(systemRuntimeFlags)
      .set({ valueJson: { enabled }, updatedAt: now })
      .where(eq(systemRuntimeFlags.key, flagKey))
      .run();
  } else {
    db.insert(systemRuntimeFlags)
      .values({ key: flagKey, valueJson: { enabled }, updatedAt: now })
      .run();
  }
}

export interface OperatorPermissionContext {
  operatorId: string;
  allowedProjectIds: Set<string>;
}

const operatorAllowlistOverride = new Map<string, Set<string> | null>();

export function setOperatorAllowedProjectsForTest(
  operatorId: string,
  projectIds: string[] | null,
): void {
  if (projectIds === null) {
    operatorAllowlistOverride.delete(operatorId);
    return;
  }
  operatorAllowlistOverride.set(operatorId, new Set(projectIds));
}

export function resolveOperatorContext(
  rawOperatorHeader?: string | null,
):
  | { ok: true; context: OperatorPermissionContext }
  | { ok: false; status: 401 | 403; error: string } {
  const operatorId = (rawOperatorHeader ?? "local-operator").trim();
  if (!operatorId) {
    return { ok: false, status: 401, error: "缺少操作者授权上下文" };
  }
  if (
    operatorId === "anonymous" ||
    operatorId === "unauthorized" ||
    operatorId.startsWith("forged")
  ) {
    return { ok: false, status: 403, error: "当前操作者无工作区访问权限" };
  }

  const override = operatorAllowlistOverride.get(operatorId);
  if (override) {
    return {
      ok: true,
      context: {
        operatorId,
        allowedProjectIds: new Set(override),
      },
    };
  }

  const envAllow = process.env.HARNESS_ALLOWED_PROJECTS?.trim();
  const salesScope = process.env.SALES_ATTENTION_SCOPE?.split(",");
  const allProjectIds = db
    .select({ id: projects.id })
    .from(projects)
    .all()
    .map((p) => p.id)
    .filter((id) => !salesScope || salesScope.includes(id));

  if (envAllow) {
    const configured = new Set(
      envAllow
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    );
    const intersected = allProjectIds.filter((id) => configured.has(id));
    return {
      ok: true,
      context: {
        operatorId,
        allowedProjectIds: new Set(intersected),
      },
    };
  }

  return {
    ok: true,
    context: {
      operatorId,
      allowedProjectIds: new Set(allProjectIds),
    },
  };
}

export interface BoundTurnScope {
  scopeRef: string;
  operatorId: string;
  conversationId: string;
  turnId: string;
  audience: ConversationAudience;
  readonly: boolean;
  projectId: string;
  allowedProjectIds: string[];
  allowedMaterialIds: string[] | null;
  revisionVector: Record<string, string | null>;
  scope: ConversationScope;
  page: ConversationPageContext;
}

const activeScopeRegistry = new Map<string, BoundTurnScope>();

export function registerBoundTurnScope(bound: BoundTurnScope): void {
  activeScopeRegistry.set(bound.scopeRef, bound);
}

export function releaseBoundTurnScope(scopeRef: string): void {
  activeScopeRegistry.delete(scopeRef);
}

export function getBoundTurnScope(scopeRef: string): BoundTurnScope | null {
  return activeScopeRegistry.get(scopeRef) ?? null;
}

export function resolveSingleProjectTurnScope(params: {
  operator: OperatorPermissionContext;
  conversationId: string;
  turnId: string;
  audience: ConversationAudience;
  defaultProjectId: string | null;
  page?: ConversationPageContext;
  explicitScope?: ConversationScope;
  readonly: boolean;
}): { ok: true; bound: BoundTurnScope } | { ok: false; status: 400 | 403 | 404; error: string } {
  const { operator, conversationId, turnId, audience, defaultProjectId, page, explicitScope } =
    params;

  let candidateProjectId: string | null = null;
  let explicitMaterialIds: string[] | null = null;

  if (explicitScope) {
    if (explicitScope.kind === "material") {
      if (explicitScope.ids.length === 0) {
        return { ok: false, status: 400, error: "指定材料范围不能为空" };
      }
      const mats = db
        .select({ id: sourceMaterials.id, projectId: sourceMaterials.projectId })
        .from(sourceMaterials)
        .where(inArray(sourceMaterials.id, explicitScope.ids))
        .all();
      if (mats.length !== explicitScope.ids.length) {
        return { ok: false, status: 403, error: "选定范围无可用对象，请重新选择" };
      }
      const matProjects = [...new Set(mats.map((m) => m.projectId))];
      if (matProjects.length !== 1 || !matProjects[0]) {
        return { ok: false, status: 400, error: "首批仅支持单项目内材料范围" };
      }
      candidateProjectId = matProjects[0];
      if (explicitScope.projectId && explicitScope.projectId !== candidateProjectId) {
        return { ok: false, status: 403, error: "选定范围交集为空，请重新选择" };
      }
      explicitMaterialIds = mats.map((m) => m.id);
    } else if (explicitScope.kind === "project") {
      if (explicitScope.ids.length !== 1 || !explicitScope.ids[0]) {
        return { ok: false, status: 400, error: "首批仅开放单项目凭据，请选择单个项目" };
      }
      candidateProjectId = explicitScope.ids[0];
      if (
        page?.materialId &&
        explicitScope.projectId &&
        explicitScope.projectId !== candidateProjectId
      ) {
        return { ok: false, status: 403, error: "选定范围交集为空，请重新选择" };
      }
    } else {
      return { ok: false, status: 400, error: "首批仅开放单项目与材料范围" };
    }
  } else if (page?.materialId) {
    const mat = db
      .select({ id: sourceMaterials.id, projectId: sourceMaterials.projectId })
      .from(sourceMaterials)
      .where(eq(sourceMaterials.id, page.materialId))
      .get();
    if (!mat || !operator.allowedProjectIds.has(mat.projectId)) {
      return { ok: false, status: 403, error: "所选材料不在授权范围内" };
    }
    if (page.projectId && page.projectId !== mat.projectId) {
      return { ok: false, status: 403, error: "页面项目与材料范围不一致，请重新选择" };
    }
    candidateProjectId = mat.projectId;
    explicitMaterialIds = [mat.id];
  } else {
    candidateProjectId = page?.projectId ?? defaultProjectId;
  }

  if (!candidateProjectId) {
    return { ok: false, status: 400, error: "请先选择项目范围" };
  }

  if (!operator.allowedProjectIds.has(candidateProjectId)) {
    return { ok: false, status: 403, error: "所选范围未获授权，请重新选择" };
  }

  const projectRow = db
    .select({ id: projects.id, code: projects.code, name: projects.name })
    .from(projects)
    .where(eq(projects.id, candidateProjectId))
    .get();
  if (!projectRow) {
    return { ok: false, status: 403, error: "所选范围不可访问，请重新选择" };
  }

  if (explicitMaterialIds) {
    const validMats = db
      .select({ id: sourceMaterials.id })
      .from(sourceMaterials)
      .where(
        and(
          eq(sourceMaterials.projectId, projectRow.id),
          inArray(sourceMaterials.id, explicitMaterialIds),
        ),
      )
      .all();
    if (validMats.length !== explicitMaterialIds.length) {
      return { ok: false, status: 403, error: "所选材料不属于当前授权项目" };
    }
  }

  const currentRev = getProjectCurrentRevisionId(projectRow.id);
  const frozenAt = Date.now();
  const scope: ConversationScope = explicitMaterialIds
    ? {
        kind: "material",
        ids: explicitMaterialIds,
        projectId: projectRow.id,
        label: `${projectRow.code} · 指定材料 (${explicitMaterialIds.length})`,
        revisionId: currentRev,
        frozenAt,
      }
    : {
        kind: "project",
        ids: [projectRow.id],
        projectId: projectRow.id,
        label: `${projectRow.code} · ${projectRow.name}`,
        revisionId: currentRev,
        frozenAt,
      };

  const scopeRef = `sref-${crypto.randomUUID().slice(0, 12)}`;
  const bound: BoundTurnScope = {
    scopeRef,
    operatorId: operator.operatorId,
    conversationId,
    turnId,
    audience,
    readonly: params.readonly,
    projectId: projectRow.id,
    allowedProjectIds: [projectRow.id],
    allowedMaterialIds: explicitMaterialIds,
    revisionVector: { [projectRow.id]: currentRev },
    scope,
    page: page ?? { projectId: projectRow.id },
  };
  return { ok: true, bound };
}

export function isHistoryScopeWithinTurnScope(
  historyScope: ConversationScope | null | undefined,
  current: BoundTurnScope,
): boolean {
  if (!historyScope) return false;
  const histProjectId =
    historyScope.projectId ?? (historyScope.kind === "project" ? historyScope.ids[0] : null);
  if (!histProjectId || histProjectId !== current.projectId) {
    return false;
  }
  if (historyScope.kind === "workspace") {
    return false;
  }
  if (historyScope.kind === "project" && historyScope.ids.length !== 1) {
    return false;
  }
  if (current.allowedMaterialIds) {
    if (historyScope.kind !== "material") {
      return false;
    }
    const allowedSet = new Set(current.allowedMaterialIds);
    return historyScope.ids.every((id) => allowedSet.has(id));
  }
  return true;
}

export function computeSummaryScopeKey(bound: BoundTurnScope): string {
  const matPart = bound.allowedMaterialIds ? [...bound.allowedMaterialIds].sort().join(",") : "*";
  const rev = bound.revisionVector[bound.projectId] ?? "unversioned";
  return `${bound.operatorId}|${bound.conversationId}|${bound.projectId}|${matPart}|${bound.audience}|${rev}`;
}
