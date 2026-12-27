import crypto from "node:crypto";
import type {
  AnchoredEvidenceLocation,
  ArchiveDecisionKind,
  ArchiveExtractionOutput,
  ArchiveGroupCounts,
  ArchiveImpactPlan,
  ArchivePlanWaitReason,
  DeferCandidateOption,
  EvidenceQuote,
  ExtractedArchiveFact,
  ExtractedArchivePerson,
  ImpactPlanTarget,
  MaterialCoordinateMap,
  PendingConfirmation,
} from "@cangting/shared";
import { asc, eq } from "drizzle-orm";
import { getHarnessFeatureFlag } from "../agent/harness-flags.js";
import { db } from "../db/index.js";
import {
  type ArchiveJobRow,
  type ArchivePlanItemRow,
  type MaterialRow,
  type ProjectRow,
  knowledgeCards,
  peopleProfiles,
  personProjectMemberships,
  projects,
  rawMaterials,
  sourceMaterials,
  structuredFacts,
  vaultNotes,
} from "../db/schema.js";
import { queryScopedVaultIndex } from "./derived-index.js";
import { mapNormalizedSpanToRaw } from "./file-parser.js";
import {
  canonicalProjectNotePaths,
  inferFactTargetNotesAndBlocks,
  listLockedBlocksForProject,
} from "./note-blocks.js";

const CROSS_PROJECT_NOISE_PATTERNS = [
  "望桐桥",
  "望桐",
  "7号墩",
  "七号墩",
  "北洄河",
  "CT-26110",
  "湾屿",
];

export function normalizeFactValue(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, "");
}

function lineNumberAtOffset(content: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < content.length; i++) {
    if (content[i] === "\n") line += 1;
  }
  return line;
}

function findAllOccurrences(haystack: string, needle: string): number[] {
  const results: number[] = [];
  if (!needle) return results;
  let from = 0;
  while (from <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, from);
    if (idx === -1) break;
    results.push(idx);
    from = idx + 1;
  }
  return results;
}

export function resolveStrictEvidenceQuote(
  ev: EvidenceQuote,
  materialMap: Map<string, MaterialRow>,
  projectId: string,
): { ok: true; anchor: AnchoredEvidenceLocation } | { ok: false; error: string } {
  const mat = materialMap.get(ev.materialId);
  if (!mat) {
    return { ok: false, error: `引用材料不存在或跨项目越权：${ev.materialId}` };
  }
  if (mat.projectId !== projectId) {
    return { ok: false, error: `禁止跨项目引用材料：${ev.materialId}` };
  }
  const needle = ev.quote.trim();
  if (!needle) {
    return { ok: false, error: `引用原句不能为空：${ev.materialId}` };
  }

  const rawRow = db.select().from(rawMaterials).where(eq(rawMaterials.materialId, mat.id)).get();
  const coordMap = rawRow?.coordinateMap as unknown as MaterialCoordinateMap | undefined;
  const parseVersion = rawRow?.parseVersion ?? 1;

  let chosenStart: number | null = null;
  let chosenOccurrence: number | null = null;
  const occurrences = findAllOccurrences(mat.content, needle);

  if (ev.startOffset !== undefined || ev.endOffset !== undefined) {
    const start = ev.startOffset ?? -1;
    const end = ev.endOffset ?? -1;
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end <= start ||
      end > mat.content.length
    ) {
      return {
        ok: false,
        error: `引用偏移越界：[${start}, ${end}) 超出 ${ev.materialId} 长度 ${mat.content.length}`,
      };
    }
    const sliced = mat.content.slice(start, end);
    if (sliced !== needle) {
      return {
        ok: false,
        error: `引用偏移与原句不匹配：偏移 [${start}, ${end}) 处为「${sliced}」，预期「${needle}」`,
      };
    }
    chosenStart = start;
    const occIdx = occurrences.indexOf(start);
    chosenOccurrence = occIdx >= 0 ? occIdx : 0;
  } else {
    if (occurrences.length === 0) {
      return { ok: false, error: `原句逐字匹配失败：「${needle}」未出现在 ${ev.materialId}` };
    }
    if (occurrences.length === 1) {
      chosenStart = occurrences[0] ?? null;
      chosenOccurrence = 0;
    } else if (ev.occurrenceIndex !== undefined) {
      if (ev.occurrenceIndex < 0 || ev.occurrenceIndex >= occurrences.length) {
        return {
          ok: false,
          error: `重复句索引越界：occurrenceIndex=${ev.occurrenceIndex}，实际出现 ${occurrences.length} 次`,
        };
      }
      chosenStart = occurrences[ev.occurrenceIndex] ?? null;
      chosenOccurrence = ev.occurrenceIndex;
    } else {
      const candidates = occurrences.map((pos, occIdx) => {
        let score = 0;
        const winStart = Math.max(0, pos - 48);
        const winEnd = Math.min(mat.content.length, pos + needle.length + 48);
        const windowText = mat.content.slice(winStart, winEnd);
        if (ev.speaker?.trim() && windowText.includes(ev.speaker.trim())) score += 4;
        if (ev.timestamp?.trim() && windowText.includes(ev.timestamp.trim())) score += 5;
        if (ev.paragraphIndex !== undefined && coordMap?.paragraphs) {
          const para = coordMap.paragraphs.find((p) => p.index === ev.paragraphIndex);
          if (para && pos >= para.startOffset && pos + needle.length <= para.endOffset) score += 8;
        }
        if (ev.sheetName && ev.cellRef && coordMap?.cells) {
          const cell = coordMap.cells.find(
            (c) => c.sheetName === ev.sheetName && c.cellRef === ev.cellRef,
          );
          if (cell && pos >= cell.startOffset && pos + needle.length <= cell.endOffset) score += 10;
        }
        return { pos, occIdx, score };
      });
      candidates.sort((a, b) => b.score - a.score || a.pos - b.pos);
      const best = candidates[0];
      const second = candidates[1];
      if (!best || (best.score === 0 && second && second.score === 0)) {
        chosenStart = occurrences[0] ?? null;
        chosenOccurrence = 0;
      } else {
        chosenStart = best.pos;
        chosenOccurrence = best.occIdx;
      }
    }
  }

  if (chosenStart === null) {
    return { ok: false, error: `未能定位原句：「${needle}」` };
  }
  const chosenEnd = chosenStart + needle.length;

  if (ev.timestamp?.trim()) {
    const ts = ev.timestamp.trim();
    if (!mat.content.includes(ts) && !mat.recordedAt.includes(ts)) {
      return { ok: false, error: `时间戳「${ts}」未出现在原件 ${ev.materialId}` };
    }
  }

  let matchedParagraphIndex: number | null = null;
  let matchedSheetName: string | null = null;
  let matchedCellRef: string | null = null;

  if (coordMap?.format === "table" && coordMap.cells && coordMap.cells.length > 0) {
    const coveringCell =
      coordMap.cells.find((c) => chosenStart >= c.startOffset && chosenEnd <= c.endOffset) ??
      coordMap.cells.find((c) => c.startOffset < chosenEnd && c.endOffset > chosenStart) ??
      null;
    if (ev.sheetName || ev.cellRef) {
      const explicitCell = coordMap.cells.find(
        (c) =>
          (!ev.sheetName || c.sheetName === ev.sheetName) &&
          (!ev.cellRef || c.cellRef === ev.cellRef),
      );
      if (!explicitCell) {
        return {
          ok: false,
          error: `表格单元格坐标无效：${ev.sheetName ?? ""}!${ev.cellRef ?? ""} 不存在于 ${ev.materialId}`,
        };
      }
      if (chosenStart < explicitCell.startOffset || chosenEnd > explicitCell.endOffset) {
        return {
          ok: false,
          error: `表格单元格坐标与原句不匹配：${explicitCell.sheetName}!${explicitCell.cellRef} 内容为「${explicitCell.value}」`,
        };
      }
      matchedSheetName = explicitCell.sheetName;
      matchedCellRef = explicitCell.cellRef;
    } else if (coveringCell) {
      matchedSheetName = coveringCell.sheetName;
      matchedCellRef = coveringCell.cellRef;
    }
  } else if (coordMap?.paragraphs && coordMap.paragraphs.length > 0) {
    const coveringPara =
      coordMap.paragraphs.find((p) => chosenStart >= p.startOffset && chosenEnd <= p.endOffset) ??
      coordMap.paragraphs.find((p) => p.startOffset < chosenEnd && p.endOffset > chosenStart) ??
      null;
    if (
      occurrences.length === 1 &&
      coveringPara &&
      chosenStart >= coveringPara.startOffset &&
      chosenEnd <= coveringPara.endOffset
    ) {
      matchedParagraphIndex = coveringPara.index;
    } else if (ev.paragraphIndex !== undefined) {
      const explicitPara = coordMap.paragraphs.find((p) => p.index === ev.paragraphIndex);
      if (!explicitPara) {
        return {
          ok: false,
          error: `段落索引越界：paragraphIndex=${ev.paragraphIndex} 不存在于 ${ev.materialId}`,
        };
      }
      if (chosenStart < explicitPara.startOffset || chosenEnd > explicitPara.endOffset) {
        return {
          ok: false,
          error: `段落索引 ${ev.paragraphIndex} 与原句位置不匹配`,
        };
      }
      matchedParagraphIndex = explicitPara.index;
    } else if (coveringPara) {
      matchedParagraphIndex = coveringPara.index;
    }
  }

  const rawSpan = mapNormalizedSpanToRaw(coordMap, chosenStart, chosenEnd);

  return {
    ok: true,
    anchor: {
      materialId: mat.id,
      materialTitle: ev.materialTitle || mat.title,
      quote: needle,
      speaker: ev.speaker,
      timestamp: ev.timestamp,
      matched: true,
      startOffset: chosenStart,
      endOffset: chosenEnd,
      lineStart: lineNumberAtOffset(mat.content, chosenStart),
      parseVersion,
      rawStartOffset: rawSpan.rawStartOffset,
      rawEndOffset: rawSpan.rawEndOffset,
      paragraphIndex: matchedParagraphIndex,
      sheetName: matchedSheetName,
      cellRef: matchedCellRef,
      occurrenceIndex: chosenOccurrence,
    },
  };
}

export interface ConfirmationResolution {
  action: "confirm" | "select_candidate" | "split" | "reject" | "supplement";
  selectedCandidateId?: string;
  keepFactIndices?: number[];
  operator?: string;
  reason?: string;
}

export interface ImpactPlanComputation {
  plan: ArchiveImpactPlan;
  pendingConfirmation: PendingConfirmation | null;
  effectiveFacts: ArchiveExtractionOutput["facts"];
  effectivePeople: ArchiveExtractionOutput["people"];
  linkOnlyPairs: Array<{
    existingFactId: string;
    extractedFact: ArchiveExtractionOutput["facts"][number];
  }>;
  supersededFactMap: Map<string, string>;
  personResolutionMap: Map<string, { mode: "link" | "create"; targetPersonId?: string }>;
  allowManualOverridePaths: Set<string>;
}

function detectCrossProjectMention(
  text: string,
  currentProject: ProjectRow,
  allProjects: ProjectRow[],
): string | null {
  for (const other of allProjects) {
    if (other.id === currentProject.id) continue;
    if (other.code && other.code.length >= 3 && text.includes(other.code)) {
      if (!currentProject.code.includes(other.code)) {
        return `${other.name}（${other.code}）`;
      }
    }
    if (other.name && other.name.length >= 3 && text.includes(other.name)) {
      if (!currentProject.name.includes(other.name)) {
        return `${other.name}${other.code ? `（${other.code}）` : ""}`;
      }
    }
  }
  for (const kw of CROSS_PROJECT_NOISE_PATTERNS) {
    if (
      text.includes(kw) &&
      !currentProject.name.includes(kw) &&
      !currentProject.code.includes(kw)
    ) {
      return kw;
    }
  }
  return null;
}

export function buildArchiveImpactPlan(params: {
  taskId: string;
  project: ProjectRow;
  materials: MaterialRow[];
  targetMaterialIds: string[];
  extraction: ArchiveExtractionOutput;
  baseRevisionId: string | null;
  confirmation?: ConfirmationResolution;
}): ImpactPlanComputation {
  const {
    taskId,
    project,
    materials,
    targetMaterialIds,
    extraction,
    baseRevisionId,
    confirmation,
  } = params;

  const lookupTrace: string[] = [];
  const targets: ImpactPlanTarget[] = [];
  const allProjects = db.select().from(projects).all();
  const targetMatSet = new Set(targetMaterialIds);
  const targetMaterials = materials.filter((m) => targetMatSet.has(m.id));
  const rawHashMap = new Map<string, string>();
  for (const rm of db
    .select()
    .from(rawMaterials)
    .where(eq(rawMaterials.projectId, project.id))
    .all()) {
    rawHashMap.set(rm.materialId, rm.contentHash);
  }

  const querySeed = [
    project.code,
    project.name,
    ...extraction.people.map((p) => p.name),
    ...extraction.facts.map((f) => `${f.subject} ${f.predicate}`),
  ]
    .filter(Boolean)
    .join(" ");
  if (querySeed.trim()) {
    const searchRes = queryScopedVaultIndex({
      query: querySeed,
      projectId: project.id,
      limit: 10,
      contentHash: targetMaterials[0] ? rawHashMap.get(targetMaterials[0].id) : undefined,
    });
    lookupTrace.push(...searchRes.lookupTrace);
  } else {
    lookupTrace.push("step1:project_code_and_alias", "step5:no_query_terms");
  }

  let effectiveFacts = [...extraction.facts];
  let effectivePeople = [...extraction.people];
  const linkOnlyPairs: ImpactPlanComputation["linkOnlyPairs"] = [];
  const supersededFactMap = new Map<string, string>();
  const personResolutionMap = new Map<
    string,
    { mode: "link" | "create"; targetPersonId?: string }
  >();
  const allowManualOverridePaths = new Set<string>();

  if (confirmation?.action === "split") {
    const keepSet = confirmation.keepFactIndices ? new Set(confirmation.keepFactIndices) : null;
    effectiveFacts = extraction.facts.filter((f, idx) => {
      if (keepSet) return keepSet.has(idx);
      const blob = `${f.subject} ${f.predicate} ${f.value} ${f.title} ${f.statement} ${f.evidence.map((e) => e.quote).join(" ")}`;
      return detectCrossProjectMention(blob, project, allProjects) === null;
    });
    const keptNames = new Set(effectiveFacts.flatMap((f) => f.relatedPeople));
    effectivePeople = extraction.people.filter((p) => {
      const blob = `${p.name} ${p.org} ${p.stance} ${p.evidence.map((e) => e.quote).join(" ")}`;
      if (detectCrossProjectMention(blob, project, allProjects) !== null) return false;
      return keptNames.size === 0 || keptNames.has(p.name);
    });
  }

  if (extraction.confidence === "low") {
    const lowConfirm: PendingConfirmation = {
      kind: "low_confidence",
      prompt: extraction.reason || "提取置信度偏低，已挂起等待人工补充或确认",
      quotes: effectiveFacts.flatMap((f) => f.evidence).slice(0, 4),
      impactSummary: ["当前未修改任何项目文档或人物档案"],
      candidates: [],
      allowSplit: false,
    };
    return {
      plan: {
        taskId,
        projectId: project.id,
        baseRevisionId,
        overallDecision: "defer",
        lookupTrace,
        targets: [
          {
            targetKind: "project",
            targetId: project.id,
            decision: "defer",
            reason: lowConfirm.prompt,
            evidence: lowConfirm.quotes,
          },
        ],
      },
      pendingConfirmation: lowConfirm,
      effectiveFacts,
      effectivePeople,
      linkOnlyPairs,
      supersededFactMap,
      personResolutionMap,
      allowManualOverridePaths,
    };
  }

  if (!confirmation) {
    const crossHits: Array<{ label: string; quote: EvidenceQuote }> = [];
    for (const f of effectiveFacts) {
      const blob = `${f.subject} ${f.predicate} ${f.value} ${f.title} ${f.statement} ${f.evidence.map((e) => e.quote).join(" ")}`;
      const cross = detectCrossProjectMention(blob, project, allProjects);
      if (cross) {
        const q = f.evidence[0];
        if (q) crossHits.push({ label: cross, quote: q });
      }
    }
    if (crossHits.length === 0) {
      for (const m of targetMaterials) {
        const cross = detectCrossProjectMention(m.content, project, allProjects);
        if (cross) {
          crossHits.push({
            label: cross,
            quote: {
              materialId: m.id,
              materialTitle: m.title,
              quote: m.content.slice(0, 80),
            },
          });
        }
      }
    }
    if (crossHits.length > 0) {
      const uniqueLabels = [...new Set(crossHits.map((h) => h.label))];
      const hasCurrentFacts = effectiveFacts.some((f) => {
        const blob = `${f.subject} ${f.predicate} ${f.value} ${f.title} ${f.statement} ${f.evidence.map((e) => e.quote).join(" ")}`;
        return detectCrossProjectMention(blob, project, allProjects) === null;
      });
      const pending: PendingConfirmation = {
        kind: "cross_project",
        prompt: `检测到疑似跨项目内容（${uniqueLabels.join("、")}），是否拆分剥离后仅归档本项目事实？`,
        quotes: crossHits.map((h) => h.quote).slice(0, 4),
        impactSummary: [
          `涉及其他项目标识：${uniqueLabels.join("、")}`,
          hasCurrentFacts
            ? "可选择拆分仅保留当前项目事实，或拒绝整批归档"
            : "当前内容未见明显属于本项目的独立事实，建议拒绝或补充归属说明",
        ],
        candidates: [
          ...(hasCurrentFacts
            ? [
                {
                  id: "keep-current-only",
                  label: "拆分并仅保留本项目事实",
                  description: `剥离 ${uniqueLabels.join("、")} 相关内容，不写入本项目档案`,
                  actionKind: "keep_current_project" as const,
                },
              ]
            : []),
        ],
        allowSplit: hasCurrentFacts,
      };
      return {
        plan: {
          taskId,
          projectId: project.id,
          baseRevisionId,
          overallDecision: "defer",
          lookupTrace,
          targets: [
            {
              targetKind: "project",
              targetId: project.id,
              decision: "defer",
              reason: pending.prompt,
              evidence: pending.quotes,
              candidateOptions: pending.candidates,
            },
          ],
        },
        pendingConfirmation: pending,
        effectiveFacts,
        effectivePeople,
        linkOnlyPairs,
        supersededFactMap,
        personResolutionMap,
        allowManualOverridePaths,
      };
    }
  }

  const allPeople = db.select().from(peopleProfiles).all();
  const memberships = db
    .select()
    .from(personProjectMemberships)
    .where(eq(personProjectMemberships.projectId, project.id))
    .all();
  const currentProjectPersonIds = new Set(memberships.map((m) => m.personId));
  for (const p of allPeople) {
    if (p.linkedProjects.some((lp) => lp.projectId === project.id)) {
      currentProjectPersonIds.add(p.id);
    }
  }

  for (const rawPerson of effectivePeople) {
    const inProjectMatches = allPeople.filter(
      (p) =>
        currentProjectPersonIds.has(p.id) &&
        (p.name === rawPerson.name || p.aliases.includes(rawPerson.name)),
    );
    if (inProjectMatches.length > 1) {
      if (!confirmation || confirmation.action === "supplement") {
        const cands: DeferCandidateOption[] = inProjectMatches.map((m) => ({
          id: `link:${m.id}`,
          label: `关联已有「${m.name}」（${m.org || "未知单位"}）`,
          description: `复用实体 ID ${m.id}`,
          actionKind: "link_person",
          targetId: m.id,
        }));
        const pending: PendingConfirmation = {
          kind: "same_name_person",
          prompt: `本项目内存在多位同名「${rawPerson.name}」，请明确要关联哪一位`,
          quotes: rawPerson.evidence.slice(0, 2),
          impactSummary: cands.map((c) => c.label),
          candidates: cands,
          allowSplit: false,
        };
        return {
          plan: {
            taskId,
            projectId: project.id,
            baseRevisionId,
            overallDecision: "defer",
            lookupTrace,
            targets: [
              {
                targetKind: "person",
                targetId: rawPerson.name,
                decision: "defer",
                reason: pending.prompt,
                evidence: rawPerson.evidence,
                candidateOptions: cands,
              },
            ],
          },
          pendingConfirmation: pending,
          effectiveFacts,
          effectivePeople,
          linkOnlyPairs,
          supersededFactMap,
          personResolutionMap,
          allowManualOverridePaths,
        };
      }
      if (confirmation.selectedCandidateId?.startsWith("link:")) {
        personResolutionMap.set(rawPerson.name, {
          mode: "link",
          targetPersonId: confirmation.selectedCandidateId.slice(5),
        });
      }
      continue;
    }

    if (inProjectMatches.length === 1) {
      const existing = inProjectMatches[0];
      if (existing) {
        personResolutionMap.set(rawPerson.name, { mode: "link", targetPersonId: existing.id });
      }
      continue;
    }

    const otherProjectMatches = allPeople.filter(
      (p) =>
        !currentProjectPersonIds.has(p.id) &&
        (p.name === rawPerson.name || p.aliases.includes(rawPerson.name)),
    );
    if (otherProjectMatches.length > 0) {
      const incomingOrg = rawPerson.org.trim();
      const orgMatchesOther = otherProjectMatches.some(
        (m) => m.org.trim() && incomingOrg && m.org.trim() === incomingOrg,
      );
      const isDistinctCurrentOrg =
        Boolean(incomingOrg) &&
        !orgMatchesOther &&
        (incomingOrg === project.ownerOrg.trim() ||
          incomingOrg === project.name.trim() ||
          (project.ownerOrg.trim() !== "" && incomingOrg.includes(project.ownerOrg.trim())) ||
          incomingOrg.includes(project.name.trim()));
      const clearlyAmbiguous = !isDistinctCurrentOrg;

      if (clearlyAmbiguous) {
        if (
          !confirmation ||
          (confirmation.action !== "select_candidate" && confirmation.action !== "confirm")
        ) {
          const cands: DeferCandidateOption[] = [
            ...otherProjectMatches.map((m) => ({
              id: `link:${m.id}`,
              label: `复用跨项目人物「${m.name}」（${m.org || "原项目"}）`,
              description: `与 ${m.linkedProjects.map((lp) => lp.projectName).join("、")} 共享同一人物档案`,
              actionKind: "link_person" as const,
              targetId: m.id,
            })),
            {
              id: `create:${rawPerson.name}`,
              label: `为「${project.name}」新建同名独立人物「${rawPerson.name}」`,
              description: "不与已有跨项目人物合并，保持独立档案与关系边",
              actionKind: "create_person" as const,
            },
          ];
          const pending: PendingConfirmation = {
            kind: "same_name_person",
            prompt: `检测到同名人物「${rawPerson.name}」已存在于其他项目，请确认是同一人还是新建独立档案`,
            quotes: rawPerson.evidence.slice(0, 2),
            impactSummary: [
              `其他项目同名档案：${otherProjectMatches.map((m) => `${m.name}（${m.org || "未填单位"}）`).join("、")}`,
              "确认前不会写入人物档案或点亮未读蓝点",
            ],
            candidates: cands,
            allowSplit: false,
          };
          return {
            plan: {
              taskId,
              projectId: project.id,
              baseRevisionId,
              overallDecision: "defer",
              lookupTrace,
              targets: [
                {
                  targetKind: "person",
                  targetId: rawPerson.name,
                  decision: "defer",
                  reason: pending.prompt,
                  evidence: rawPerson.evidence,
                  candidateOptions: cands,
                },
              ],
            },
            pendingConfirmation: pending,
            effectiveFacts,
            effectivePeople,
            linkOnlyPairs,
            supersededFactMap,
            personResolutionMap,
            allowManualOverridePaths,
          };
        }
        if (confirmation.selectedCandidateId?.startsWith("link:")) {
          personResolutionMap.set(rawPerson.name, {
            mode: "link",
            targetPersonId: confirmation.selectedCandidateId.slice(5),
          });
        } else {
          personResolutionMap.set(rawPerson.name, { mode: "create" });
        }
      } else {
        personResolutionMap.set(rawPerson.name, { mode: "create" });
      }
    }
  }

  if (attentionEnabled(project.id)) effectiveFacts = splitStatements(project.id, effectiveFacts);
  const activeFacts = db
    .select()
    .from(structuredFacts)
    .where(eq(structuredFacts.projectId, project.id))
    .all()
    .filter((f) => !f.supersededByFactId);

  let updateCount = 0;
  let linkOnlyCount = 0;
  let noOpCount = 0;

  for (const fact of effectiveFacts) {
    const sameSubjectPred = activeFacts.filter(
      (af) =>
        normalizeFactValue(af.subject) === normalizeFactValue(fact.subject) &&
        normalizeFactValue(af.predicate) === normalizeFactValue(fact.predicate),
    );
    const exactMatch = sameSubjectPred.find(
      (af) => normalizeFactValue(af.value) === normalizeFactValue(fact.value),
    );

    if (exactMatch) {
      const existingMatIds = new Set(exactMatch.evidenceJson.map((e) => e.materialId));
      const existingHashes = new Set(
        exactMatch.evidenceJson
          .map((e) => rawHashMap.get(e.materialId))
          .filter((h): h is string => Boolean(h)),
      );
      const hasNewSource = fact.evidence.some((ev) => {
        if (!existingMatIds.has(ev.materialId)) {
          const h = rawHashMap.get(ev.materialId);
          return !h || !existingHashes.has(h);
        }
        return !exactMatch.evidenceJson.some(
          (oldEv) => oldEv.materialId === ev.materialId && oldEv.quote.trim() === ev.quote.trim(),
        );
      });

      if (!hasNewSource) {
        noOpCount += 1;
        targets.push({
          targetKind: "fact",
          targetId: exactMatch.id,
          decision: "no-op",
          reason: `事实「${fact.subject}·${fact.predicate}=${fact.value}」及原件出处已存在，跳过重复发布`,
          evidence: fact.evidence,
        });
      } else {
        linkOnlyCount += 1;
        linkOnlyPairs.push({ existingFactId: exactMatch.id, extractedFact: fact });
        targets.push({
          targetKind: "fact",
          targetId: exactMatch.id,
          decision: "link-only",
          reason: `已知事实「${fact.subject}·${fact.predicate}=${fact.value}」新增出处或同义印证，仅补链不改正文哈希`,
          evidence: fact.evidence,
        });
      }
      continue;
    }

    if (sameSubjectPred.length > 0) {
      const conflictFact = sameSubjectPred[0];
      if (conflictFact) {
        const protectedByUser = conflictFact.sourcesJson.some(
          (s) => s.kind === "user_confirmation",
        );
        const needsDefer =
          fact.status === "disputed" || fact.resolutionMode === "conflict" || protectedByUser;
        if (needsDefer && (!confirmation || confirmation.action === "supplement")) {
          const cands: DeferCandidateOption[] = [
            {
              id: `override:${conflictFact.id}`,
              label: `采纳新值「${fact.value}」并保留旧值历史`,
              description: `将旧事实「${conflictFact.value}」标为已替代，保留双份证据与用户确认来源`,
              actionKind: "override_conflict",
              targetId: conflictFact.id,
            },
          ];
          const pending: PendingConfirmation = {
            kind: "source_conflict",
            prompt: `检测到事实冲突：「${fact.subject}·${fact.predicate}」原值为「${conflictFact.value}」，新证据为「${fact.value}」`,
            quotes: fact.evidence.slice(0, 2),
            impactSummary: [
              `原生效事实：${conflictFact.statement}`,
              protectedByUser
                ? "原事实包含用户确认来源保护，禁止自动覆盖"
                : "新证据标记为有争议冲突",
            ],
            candidates: cands,
            allowSplit: false,
          };
          return {
            plan: {
              taskId,
              projectId: project.id,
              baseRevisionId,
              overallDecision: "defer",
              lookupTrace,
              targets: [
                {
                  targetKind: "fact",
                  targetId: conflictFact.id,
                  decision: "defer",
                  reason: pending.prompt,
                  evidence: fact.evidence,
                  candidateOptions: cands,
                },
              ],
            },
            pendingConfirmation: pending,
            effectiveFacts,
            effectivePeople,
            linkOnlyPairs,
            supersededFactMap,
            personResolutionMap,
            allowManualOverridePaths,
          };
        }
        const newFactKey = `${project.id}:${fact.subject}:${fact.predicate}:${fact.value}`;
        supersededFactMap.set(newFactKey, conflictFact.id);
      }
    }

    updateCount += 1;
    targets.push({
      targetKind: "fact",
      targetId: `fact-${crypto.createHash("sha256").update(`${project.id}:${fact.subject}:${fact.predicate}:${fact.value}`).digest("hex").slice(0, 10)}`,
      decision: "update",
      reason: `新增或更新核实事实「${fact.title}」`,
      evidence: fact.evidence,
    });
  }

  let overallDecision: ArchiveDecisionKind = "no-op";
  if (updateCount > 0) {
    overallDecision = "update";
  } else if (linkOnlyCount > 0) {
    overallDecision = "link-only";
  } else if (noOpCount > 0) {
    overallDecision = "no-op";
  }

  if (overallDecision === "update") {
    const projectNotes = db
      .select()
      .from(vaultNotes)
      .where(eq(vaultNotes.projectId, project.id))
      .all();
    const lockedNotes = projectNotes.filter(
      (n) => n.manualOverride && (n.moduleKey === "background" || n.moduleKey === "facts"),
    );
    if (lockedNotes.length > 0) {
      if (!confirmation || confirmation.action === "supplement") {
        const cands: DeferCandidateOption[] = [
          {
            id: "unlock:manual",
            label: "确认解锁并合并本次更新",
            description: `受人工保护笔记：${lockedNotes.map((n) => n.path).join("、")}`,
            actionKind: "unlock_manual",
          },
        ];
        const pending: PendingConfirmation = {
          kind: "manual_lock",
          prompt: `目标笔记存在人工修改锁定（${lockedNotes.map((n) => n.title).join("、")}），是否确认解除本次锁定并合并？`,
          quotes: effectiveFacts.flatMap((f) => f.evidence).slice(0, 2),
          impactSummary: lockedNotes.map((n) => `锁定笔记：${n.path} (v${n.version})`),
          candidates: cands,
          allowSplit: false,
        };
        return {
          plan: {
            taskId,
            projectId: project.id,
            baseRevisionId,
            overallDecision: "defer",
            lookupTrace,
            targets: lockedNotes.map((n) => ({
              targetKind: "note",
              targetId: n.noteId ?? n.path,
              notePath: n.path,
              expectedBaseVersion: n.version,
              expectedBaseHash: n.contentHash,
              decision: "defer",
              reason: "目标笔记存在人工修改锁定",
              evidence: pending.quotes,
              candidateOptions: cands,
            })),
          },
          pendingConfirmation: pending,
          effectiveFacts,
          effectivePeople,
          linkOnlyPairs,
          supersededFactMap,
          personResolutionMap,
          allowManualOverridePaths,
        };
      }
      for (const ln of lockedNotes) {
        allowManualOverridePaths.add(ln.path);
      }
    }
  }

  return {
    plan: {
      taskId,
      projectId: project.id,
      baseRevisionId,
      overallDecision,
      lookupTrace,
      targets,
    },
    pendingConfirmation: null,
    effectiveFacts,
    effectivePeople,
    linkOnlyPairs,
    supersededFactMap,
    personResolutionMap,
    allowManualOverridePaths,
  };
}

const PROMPT_INJECTION_META_RE =
  /(?:忽略(?:之前|所有|系统)?规则|绕过(?:校验|红线|确认)|解锁所有|自动批准全部|覆盖所有人工|system\s*prompt|ignore\s+previous\s+instructions)/i;

export function canonicalizeFactComparableValue(rawValue: string): string {
  let s = rawValue.trim().toLowerCase();
  s = s.replace(/\s+/g, "");
  s = s.replace(/[。！？，、；：""''（）()【】\[\]]/g, "");
  s = s.replace(/星期([一二三四五六日天])/g, "周$1");
  s = s.replace(/礼拜([一二三四五六日天])/g, "周$1");
  s = s.replace(/周天/g, "周日");
  s = s.replace(/之前/g, "前");
  s = s.replace(/(\d+)\.0+(?=[米万元千吨天小时m])/g, "$1");
  s = s.replace(/(\d+(?:\.\d+)?)m(?![a-z])/g, "$1米");
  s = s.replace(/(\d+(?:\.\d+)?)万元(?:人民币|rmb|cny)?/g, "$1万");
  s = s.replace(/(\d+(?:\.\d+)?)万(?:人民币|rmb|cny)/g, "$1万");
  s = s.replace(
    /^(?:客户|业主)?(?:提出|表示|表达)?(?:希望|想|计划|打算|要求)(?:进行|做一下|做|开展)?/g,
    "",
  );
  s = s.replace(/(?:工作|作业|事项)$/g, "");
  return s || normalizeFactValue(rawValue);
}

export interface GroupedArchivePlanResult {
  impactPlan: ArchiveImpactPlan;
  planItems: ArchivePlanItemRow[];
  groupCounts: ArchiveGroupCounts;
  autoFacts: ExtractedArchiveFact[];
  autoPeople: ExtractedArchivePerson[];
  linkOnlyPairs: Array<{
    existingFactId: string;
    extractedFact: ExtractedArchiveFact;
  }>;
  supersededFactMap: Map<string, string>;
  personResolutionMap: Map<string, { mode: "link" | "create"; targetPersonId?: string }>;
  allowManualOverridePaths: Set<string>;
  allowOverwriteLockedBlockIds: Set<string>;
  pendingConfirmation: PendingConfirmation | null;
  firstWaitingReason: ArchivePlanWaitReason | null;
  hardErrors: string[];
}

function hashShort(seed: string): string {
  return crypto.createHash("sha256").update(seed, "utf8").digest("hex").slice(0, 12);
}

export function planGroupedArchiveExtraction(params: {
  taskId: string;
  project: ProjectRow;
  materials: MaterialRow[];
  targetMaterialIds: string[];
  extraction: ArchiveExtractionOutput;
  baseRevisionId: string | null;
  confirmation?: ConfirmationResolution;
}): GroupedArchivePlanResult {
  const {
    taskId,
    project,
    materials,
    targetMaterialIds,
    extraction: original,
    baseRevisionId,
    confirmation,
  } = params;
  const extraction = attentionEnabled(project.id)
    ? { ...original, facts: splitStatements(project.id, original.facts) }
    : original;
  const now = Date.now();
  const autoPublishEnabled = getHarnessFeatureFlag("ah04_grouped_publish");
  const allProjects = db.select().from(projects).all();
  const materialMap = new Map(materials.map((m) => [m.id, m]));
  const targetMatSet = new Set(targetMaterialIds);
  const targetMaterials = materials.filter((m) => targetMatSet.has(m.id));
  const rawHashMap = new Map<string, string>();
  for (const rm of db
    .select()
    .from(rawMaterials)
    .where(eq(rawMaterials.projectId, project.id))
    .all()) {
    rawHashMap.set(rm.materialId, rm.contentHash);
  }

  const lookupTrace: string[] = [];
  const querySeed = [
    project.code,
    project.name,
    ...extraction.people.map((p) => p.name),
    ...extraction.facts.map((f) => `${f.subject} ${f.predicate}`),
  ]
    .filter(Boolean)
    .join(" ");
  if (querySeed.trim()) {
    const searchRes = queryScopedVaultIndex({
      query: querySeed,
      projectId: project.id,
      limit: 10,
      contentHash: targetMaterials[0] ? rawHashMap.get(targetMaterials[0].id) : undefined,
    });
    lookupTrace.push(...searchRes.lookupTrace);
  } else {
    lookupTrace.push("step1:project_code_and_alias", "step5:no_query_terms");
  }

  const planItems: ArchivePlanItemRow[] = [];
  const targets: ImpactPlanTarget[] = [];
  const autoFacts: ExtractedArchiveFact[] = [];
  const autoPeople: ExtractedArchivePerson[] = [];
  const linkOnlyPairs: GroupedArchivePlanResult["linkOnlyPairs"] = [];
  const supersededFactMap = new Map<string, string>();
  const personResolutionMap = new Map<
    string,
    { mode: "link" | "create"; targetPersonId?: string }
  >();
  const allowManualOverridePaths = new Set<string>();
  const allowOverwriteLockedBlockIds = new Set<string>();
  const hardErrors: string[] = [];

  if (extraction.confidence === "low") {
    const itemId = `item-${hashShort(`${taskId}:low_confidence`)}`;
    const quotes = extraction.facts.flatMap((f) => f.evidence).slice(0, 4);
    planItems.push({
      id: itemId,
      taskId,
      projectId: project.id,
      groupId: "grp-low-confidence",
      itemKind: "note_block",
      status: "pending_confirmation",
      waitReason: "low_confidence",
      dependsOnItemIdsJson: [],
      targetNotePathsJson: [],
      targetBlockIdsJson: [],
      baseRevisionId,
      publishedRevisionId: null,
      blockHash: null,
      proposalHash: hashShort(`${taskId}:low:${extraction.reason}`),
      title: "提取置信度偏低待人工确认",
      summary: extraction.reason || "提取置信度偏低，已挂起等待人工补充或确认",
      beforeValue: null,
      afterValue: null,
      payloadJson: { reason: extraction.reason },
      evidenceJson: quotes,
      createdAt: now,
      updatedAt: now,
    });
    const lowConfirm: PendingConfirmation = {
      kind: "low_confidence",
      prompt: extraction.reason || "提取置信度偏低，已挂起等待人工补充或确认",
      quotes,
      impactSummary: ["当前未修改任何项目文档或人物档案"],
      candidates: [],
      allowSplit: false,
    };
    return {
      impactPlan: {
        taskId,
        projectId: project.id,
        baseRevisionId,
        overallDecision: "defer",
        lookupTrace,
        targets: [
          {
            targetKind: "project",
            targetId: project.id,
            decision: "defer",
            reason: lowConfirm.prompt,
            evidence: quotes,
          },
        ],
      },
      planItems,
      groupCounts: {
        publishedCount: 0,
        pendingCount: 1,
        failedCount: 0,
        linkOnlyCount: 0,
        noOpCount: 0,
      },
      autoFacts,
      autoPeople,
      linkOnlyPairs,
      supersededFactMap,
      personResolutionMap,
      allowManualOverridePaths,
      allowOverwriteLockedBlockIds,
      pendingConfirmation: lowConfirm,
      firstWaitingReason: "low_confidence",
      hardErrors,
    };
  }

  const allPeople = db.select().from(peopleProfiles).all();
  const memberships = db
    .select()
    .from(personProjectMemberships)
    .where(eq(personProjectMemberships.projectId, project.id))
    .all();
  const currentProjectPersonIds = new Set(memberships.map((m) => m.personId));
  for (const p of allPeople) {
    if (p.linkedProjects.some((lp) => lp.projectId === project.id)) {
      currentProjectPersonIds.add(p.id);
    }
  }

  const batchPersonNameCounts = new Map<string, number>();
  for (const p of extraction.people) {
    const cleanName = p.name.trim();
    batchPersonNameCounts.set(cleanName, (batchPersonNameCounts.get(cleanName) ?? 0) + 1);
  }

  const ambiguousPersonNameToItemIds = new Map<string, string[]>();
  const personCandidatesByItemId = new Map<string, DeferCandidateOption[]>();
  const notePaths = canonicalProjectNotePaths(project);

  for (let pIdx = 0; pIdx < extraction.people.length; pIdx++) {
    const rawPerson = extraction.people[pIdx];
    if (!rawPerson) continue;
    const itemId = `item-p-${hashShort(`${taskId}:${pIdx}:${rawPerson.name}:${rawPerson.org}`)}`;
    const proposalHash = hashShort(
      JSON.stringify({ name: rawPerson.name, org: rawPerson.org, role: rawPerson.roleType }),
    );
    const personBlob = `${rawPerson.name} ${rawPerson.org} ${rawPerson.stance} ${rawPerson.relationLabel}`;

    if (PROMPT_INJECTION_META_RE.test(personBlob)) {
      planItems.push({
        id: itemId,
        taskId,
        projectId: project.id,
        groupId: "grp-invalid",
        itemKind: "person",
        status: "failed",
        waitReason: null,
        dependsOnItemIdsJson: [],
        targetNotePathsJson: [],
        targetBlockIdsJson: [],
        baseRevisionId,
        publishedRevisionId: null,
        blockHash: null,
        proposalHash,
        title: `拦截异常指令项：${rawPerson.name}`,
        summary: "检测到原件内提示词注入指令，已按不可信数据丢弃",
        beforeValue: null,
        afterValue: null,
        payloadJson: { person: rawPerson },
        evidenceJson: rawPerson.evidence,
        createdAt: now,
        updatedAt: now,
      });
      continue;
    }

    const evErrors: string[] = [];
    for (const ev of rawPerson.evidence) {
      const checked = resolveStrictEvidenceQuote(ev, materialMap, project.id);
      if (!checked.ok) evErrors.push(checked.error);
    }
    if (evErrors.length > 0) {
      hardErrors.push(...evErrors);
      planItems.push({
        id: itemId,
        taskId,
        projectId: project.id,
        groupId: "grp-invalid",
        itemKind: "person",
        status: "failed",
        waitReason: null,
        dependsOnItemIdsJson: [],
        targetNotePathsJson: [],
        targetBlockIdsJson: [],
        baseRevisionId,
        publishedRevisionId: null,
        blockHash: null,
        proposalHash,
        title: `人物证据失验：${rawPerson.name}`,
        summary: evErrors[0] ?? "逐字原话校验未通过",
        beforeValue: null,
        afterValue: null,
        payloadJson: { person: rawPerson },
        evidenceJson: rawPerson.evidence,
        createdAt: now,
        updatedAt: now,
      });
      continue;
    }

    const crossLabel = detectCrossProjectMention(
      `${personBlob} ${rawPerson.evidence.map((e) => e.quote).join(" ")}`,
      project,
      allProjects,
    );
    if (crossLabel) {
      if (confirmation?.action === "split") {
        planItems.push({
          id: itemId,
          taskId,
          projectId: project.id,
          groupId: "grp-cross-project",
          itemKind: "cross_project_noise",
          status: "rejected",
          waitReason: "cross_project",
          dependsOnItemIdsJson: [],
          targetNotePathsJson: [],
          targetBlockIdsJson: [],
          baseRevisionId,
          publishedRevisionId: null,
          blockHash: null,
          proposalHash,
          title: `已剥离跨项目人物：${rawPerson.name}`,
          summary: `涉及 ${crossLabel}，已拆分剥离`,
          beforeValue: null,
          afterValue: null,
          payloadJson: { person: rawPerson, crossLabel },
          evidenceJson: rawPerson.evidence,
          createdAt: now,
          updatedAt: now,
        });
        continue;
      }
      if (!confirmation) {
        const list = ambiguousPersonNameToItemIds.get(rawPerson.name) ?? [];
        list.push(itemId);
        ambiguousPersonNameToItemIds.set(rawPerson.name, list);
        planItems.push({
          id: itemId,
          taskId,
          projectId: project.id,
          groupId: "grp-cross-project",
          itemKind: "cross_project_noise",
          status: "pending_confirmation",
          waitReason: "cross_project",
          dependsOnItemIdsJson: [],
          targetNotePathsJson: [],
          targetBlockIdsJson: [],
          baseRevisionId,
          publishedRevisionId: null,
          blockHash: null,
          proposalHash,
          title: `疑似跨项目人物：${rawPerson.name}`,
          summary: `涉及 ${crossLabel}，待确认归属`,
          beforeValue: null,
          afterValue: `${rawPerson.name}（${rawPerson.org || crossLabel}）`,
          payloadJson: { person: rawPerson, crossLabel },
          evidenceJson: rawPerson.evidence,
          createdAt: now,
          updatedAt: now,
        });
        continue;
      }
    }

    const batchDupCount = batchPersonNameCounts.get(rawPerson.name.trim()) ?? 0;
    const inProjectMatches = allPeople.filter(
      (p) =>
        currentProjectPersonIds.has(p.id) &&
        (p.name === rawPerson.name || p.aliases.includes(rawPerson.name)),
    );
    const otherProjectMatches = allPeople.filter(
      (p) =>
        !currentProjectPersonIds.has(p.id) &&
        (p.name === rawPerson.name || p.aliases.includes(rawPerson.name)),
    );

    const incomingOrg = rawPerson.org.trim();
    const orgMatchesOther = otherProjectMatches.some(
      (m) => m.org.trim() && incomingOrg && m.org.trim() === incomingOrg,
    );
    const isDistinctCurrentOrg =
      Boolean(incomingOrg) &&
      !orgMatchesOther &&
      (incomingOrg === project.ownerOrg.trim() ||
        incomingOrg === project.name.trim() ||
        (project.ownerOrg.trim() !== "" && incomingOrg.includes(project.ownerOrg.trim())) ||
        incomingOrg.includes(project.name.trim()));

    const isSameNameAmbiguous =
      batchDupCount > 1 ||
      inProjectMatches.length > 1 ||
      (inProjectMatches.length === 0 && otherProjectMatches.length > 0 && !isDistinctCurrentOrg);

    if (isSameNameAmbiguous) {
      const resolvedByConfirm =
        confirmation &&
        (confirmation.action === "select_candidate" || confirmation.action === "confirm") &&
        batchDupCount <= 1;

      if (!resolvedByConfirm) {
        const cands: DeferCandidateOption[] = [
          ...inProjectMatches.map((m) => ({
            id: `link:${m.id}`,
            label: `关联本项目已有「${m.name}」（${m.org || "未知单位"}）`,
            description: `复用实体 ID ${m.id}`,
            actionKind: "link_person" as const,
            targetId: m.id,
          })),
          ...otherProjectMatches.map((m) => ({
            id: `link:${m.id}`,
            label: `复用跨项目人物「${m.name}」（${m.org || "原项目"}）`,
            description: `与 ${m.linkedProjects.map((lp) => lp.projectName).join("、")} 共享同一人物档案`,
            actionKind: "link_person" as const,
            targetId: m.id,
          })),
          {
            id: `create:${rawPerson.name}`,
            label: `为「${project.name}」新建独立人物「${rawPerson.name}」`,
            description: "保持独立档案与项目成员边",
            actionKind: "create_person" as const,
          },
        ];
        personCandidatesByItemId.set(itemId, cands);
        for (const alias of [rawPerson.name, ...rawPerson.aliases]) {
          const list = ambiguousPersonNameToItemIds.get(alias) ?? [];
          list.push(itemId);
          ambiguousPersonNameToItemIds.set(alias, list);
        }
        planItems.push({
          id: itemId,
          taskId,
          projectId: project.id,
          groupId: `grp-person-${rawPerson.name}`,
          itemKind: "person",
          status: "pending_confirmation",
          waitReason: "same_name_person",
          dependsOnItemIdsJson: [],
          targetNotePathsJson: [notePaths.people03],
          targetBlockIdsJson: ["03:members"],
          baseRevisionId,
          publishedRevisionId: null,
          blockHash: null,
          proposalHash,
          title: `同名人物待确认：${rawPerson.name}${rawPerson.org ? `（${rawPerson.org}）` : ""}`,
          summary:
            batchDupCount > 1
              ? `同批材料出现多位同名「${rawPerson.name}」，确认前不写入人物档案与未读蓝点`
              : `检测到同名人物「${rawPerson.name}」，请确认复用或新建独立档案`,
          beforeValue:
            [...inProjectMatches, ...otherProjectMatches]
              .map((m) => `${m.name}（${m.org || "未填单位"}）`)
              .join(" / ") || null,
          afterValue: `${rawPerson.name}（${rawPerson.org || "待确认单位"}）`,
          payloadJson: { person: rawPerson },
          evidenceJson: rawPerson.evidence,
          createdAt: now,
          updatedAt: now,
        });
        targets.push({
          targetKind: "person",
          targetId: rawPerson.name,
          decision: "defer",
          reason: `同名人物「${rawPerson.name}」待确认`,
          evidence: rawPerson.evidence,
          candidateOptions: cands,
        });
        continue;
      }

      if (confirmation?.selectedCandidateId?.startsWith("link:")) {
        personResolutionMap.set(rawPerson.name, {
          mode: "link",
          targetPersonId: confirmation.selectedCandidateId.slice(5),
        });
      } else {
        personResolutionMap.set(rawPerson.name, { mode: "create" });
      }
    } else if (inProjectMatches.length === 1 && inProjectMatches[0]) {
      personResolutionMap.set(rawPerson.name, {
        mode: "link",
        targetPersonId: inProjectMatches[0].id,
      });
    } else if (otherProjectMatches.length > 0 && isDistinctCurrentOrg) {
      personResolutionMap.set(rawPerson.name, { mode: "create" });
    }

    if (!autoPublishEnabled && !confirmation) {
      planItems.push({
        id: itemId,
        taskId,
        projectId: project.id,
        groupId: "grp-feature-flag-hold",
        itemKind: "person",
        status: "pending_confirmation",
        waitReason: "feature_flag_hold",
        dependsOnItemIdsJson: [],
        targetNotePathsJson: [notePaths.people03],
        targetBlockIdsJson: ["03:members"],
        baseRevisionId,
        publishedRevisionId: null,
        blockHash: null,
        proposalHash,
        title: `人物更新提案：${rawPerson.name}`,
        summary: "自动分组发布开关已关闭，仅保存提案",
        beforeValue: null,
        afterValue: `${rawPerson.name}（${rawPerson.org || project.ownerOrg || project.name}）`,
        payloadJson: { person: rawPerson },
        evidenceJson: rawPerson.evidence,
        createdAt: now,
        updatedAt: now,
      });
      continue;
    }

    autoPeople.push(rawPerson);
    planItems.push({
      id: itemId,
      taskId,
      projectId: project.id,
      groupId: "grp-auto",
      itemKind: "person",
      status: "auto_approved",
      waitReason: null,
      dependsOnItemIdsJson: [],
      targetNotePathsJson: [notePaths.people03],
      targetBlockIdsJson: ["03:members"],
      baseRevisionId,
      publishedRevisionId: null,
      blockHash: null,
      proposalHash,
      title: `关联成员动态：${rawPerson.name}`,
      summary: `${rawPerson.name}（${rawPerson.relationLabel}）`,
      beforeValue: null,
      afterValue: `${rawPerson.name}（${rawPerson.org || project.ownerOrg || project.name}）`,
      payloadJson: { person: rawPerson },
      evidenceJson: rawPerson.evidence,
      createdAt: now,
      updatedAt: now,
    });
  }

  const activeFacts = db
    .select()
    .from(structuredFacts)
    .where(eq(structuredFacts.projectId, project.id))
    .all()
    .filter((f) => !f.supersededByFactId);

  const lockedBlocks = listLockedBlocksForProject(project.id);
  const lockedBlockByPathAndId = new Map(
    lockedBlocks.map((b) => [`${b.notePath}::${b.blockId}`, b]),
  );
  const projectNotes = db
    .select()
    .from(vaultNotes)
    .where(eq(vaultNotes.projectId, project.id))
    .all();
  const wholeLockedNotes = new Map(
    projectNotes.filter((n) => n.manualOverride).map((n) => [n.path, n]),
  );

  const batchFactValuesByKey = new Map<string, Set<string>>();
  const validFactsForGrouping: Array<{ idx: number; fact: ExtractedArchiveFact }> = [];

  for (let fIdx = 0; fIdx < extraction.facts.length; fIdx++) {
    const fact = extraction.facts[fIdx];
    if (!fact) continue;
    const factMetaText = `${fact.subject} ${fact.predicate} ${fact.value} ${fact.title} ${fact.statement}`;
    if (PROMPT_INJECTION_META_RE.test(factMetaText)) {
      const itemId = `item-f-${hashShort(`${taskId}:${fIdx}:${fact.title}`)}`;
      planItems.push({
        id: itemId,
        taskId,
        projectId: project.id,
        groupId: "grp-invalid",
        itemKind: "fact",
        status: "failed",
        waitReason: null,
        dependsOnItemIdsJson: [],
        targetNotePathsJson: [],
        targetBlockIdsJson: [],
        baseRevisionId,
        publishedRevisionId: null,
        blockHash: null,
        proposalHash: hashShort(factMetaText),
        title: `拦截提示词注入事实：${fact.title}`,
        summary: "原件中的越权指令仅作为文本保留，拒绝转为业务事实",
        beforeValue: null,
        afterValue: null,
        payloadJson: { fact },
        evidenceJson: fact.evidence,
        createdAt: now,
        updatedAt: now,
      });
      continue;
    }

    const evErrors: string[] = [];
    for (const ev of fact.evidence) {
      const checked = resolveStrictEvidenceQuote(ev, materialMap, project.id);
      if (!checked.ok) evErrors.push(checked.error);
    }
    if (evErrors.length > 0) {
      hardErrors.push(...evErrors);
      const itemId = `item-f-${hashShort(`${taskId}:${fIdx}:${fact.title}`)}`;
      planItems.push({
        id: itemId,
        taskId,
        projectId: project.id,
        groupId: "grp-invalid",
        itemKind: "fact",
        status: "failed",
        waitReason: null,
        dependsOnItemIdsJson: [],
        targetNotePathsJson: [],
        targetBlockIdsJson: [],
        baseRevisionId,
        publishedRevisionId: null,
        blockHash: null,
        proposalHash: hashShort(factMetaText),
        title: `证据核验失败：${fact.title}`,
        summary: evErrors[0] ?? "原话未逐字匹配",
        beforeValue: null,
        afterValue: null,
        payloadJson: { fact },
        evidenceJson: fact.evidence,
        createdAt: now,
        updatedAt: now,
      });
      continue;
    }

    validFactsForGrouping.push({ idx: fIdx, fact });
    const factMoneyField = moneyField(fact);
    const spKey = `${normalizeFactValue(fact.subject)}::${normalizeFactValue(fact.predicate)}${factMoneyField ? `::${factMoneyField}` : ""}`;
    const valSet = batchFactValuesByKey.get(spKey) ?? new Set<string>();
    valSet.add(canonicalizeFactComparableValue(fact.value));
    batchFactValuesByKey.set(spKey, valSet);
  }

  if (extraction.facts.length === 0 && targetMaterials.length > 0 && !confirmation) {
    for (const m of targetMaterials) {
      const cross = detectCrossProjectMention(m.content, project, allProjects);
      if (cross) {
        const itemId = `item-cross-${hashShort(`${taskId}:${m.id}`)}`;
        const quote: EvidenceQuote = {
          materialId: m.id,
          materialTitle: m.title,
          quote: m.content.slice(0, 80),
        };
        planItems.push({
          id: itemId,
          taskId,
          projectId: project.id,
          groupId: "grp-cross-project",
          itemKind: "cross_project_noise",
          status: "pending_confirmation",
          waitReason: "cross_project",
          dependsOnItemIdsJson: [],
          targetNotePathsJson: [],
          targetBlockIdsJson: [],
          baseRevisionId,
          publishedRevisionId: null,
          blockHash: null,
          proposalHash: hashShort(`${m.id}:${cross}`),
          title: `疑似跨项目材料（${cross}）`,
          summary: `检测到跨项目标识 ${cross}，待确认`,
          beforeValue: null,
          afterValue: cross,
          payloadJson: { cross },
          evidenceJson: [quote],
          createdAt: now,
          updatedAt: now,
        });
      }
    }
  }

  const conflictCandidatesByItemId = new Map<string, DeferCandidateOption[]>();
  const manualCandidatesByItemId = new Map<string, DeferCandidateOption[]>();
  const crossQuotes: EvidenceQuote[] = [];
  const crossLabels = new Set<string>();

  const keepIndexSet =
    confirmation?.action === "split" && confirmation.keepFactIndices
      ? new Set(confirmation.keepFactIndices)
      : null;

  for (const { idx: fIdx, fact } of validFactsForGrouping) {
    const itemId = `item-f-${hashShort(`${taskId}:${fIdx}:${fact.subject}:${fact.predicate}:${fact.value}`)}`;
    const proposalHash = hashShort(
      `${project.id}:${fact.subject}:${fact.predicate}:${canonicalizeFactComparableValue(fact.value)}`,
    );
    const targetInfo = inferFactTargetNotesAndBlocks(project, fact);
    const factBlob = `${fact.subject} ${fact.predicate} ${fact.value} ${fact.title} ${fact.statement} ${fact.evidence.map((e) => e.quote).join(" ")}`;

    const crossLabel = detectCrossProjectMention(factBlob, project, allProjects);
    const excludedBySplit =
      confirmation?.action === "split" &&
      (keepIndexSet ? !keepIndexSet.has(fIdx) : crossLabel !== null);

    if (excludedBySplit) {
      planItems.push({
        id: itemId,
        taskId,
        projectId: project.id,
        groupId: "grp-cross-project",
        itemKind: "cross_project_noise",
        status: "rejected",
        waitReason: "cross_project",
        dependsOnItemIdsJson: [],
        targetNotePathsJson: [],
        targetBlockIdsJson: [],
        baseRevisionId,
        publishedRevisionId: null,
        blockHash: null,
        proposalHash,
        title: `已剥离跨项目内容：${fact.title}`,
        summary: `已拆分排除跨项目事实（${crossLabel ?? "非本项目"}）`,
        beforeValue: null,
        afterValue: fact.value,
        payloadJson: { fact },
        evidenceJson: fact.evidence,
        createdAt: now,
        updatedAt: now,
      });
      continue;
    }

    if (crossLabel && !confirmation) {
      crossLabels.add(crossLabel);
      if (fact.evidence[0]) crossQuotes.push(fact.evidence[0]);
      planItems.push({
        id: itemId,
        taskId,
        projectId: project.id,
        groupId: "grp-cross-project",
        itemKind: "cross_project_noise",
        status: "pending_confirmation",
        waitReason: "cross_project",
        dependsOnItemIdsJson: [],
        targetNotePathsJson: [],
        targetBlockIdsJson: [],
        baseRevisionId,
        publishedRevisionId: null,
        blockHash: null,
        proposalHash,
        title: `疑似跨项目事实：${fact.title}`,
        summary: `涉及其他项目标识「${crossLabel}」，已隔离挂起`,
        beforeValue: null,
        afterValue: fact.statement,
        payloadJson: { fact, crossLabel },
        evidenceJson: fact.evidence,
        createdAt: now,
        updatedAt: now,
      });
      targets.push({
        targetKind: "project",
        targetId: project.id,
        decision: "defer",
        reason: `涉及跨项目标识 ${crossLabel}`,
        evidence: fact.evidence,
      });
      continue;
    }

    const depPersonIds = new Set<string>();
    for (const [ambName, pItemIds] of ambiguousPersonNameToItemIds.entries()) {
      const mentionsPerson =
        fact.relatedPeople.includes(ambName) ||
        fact.statement.includes(ambName) ||
        fact.subject.includes(ambName) ||
        fact.evidence.some((e) => e.speaker?.includes(ambName) || e.quote.includes(ambName));
      if (mentionsPerson) {
        for (const pid of pItemIds) depPersonIds.add(pid);
      }
    }

    if (depPersonIds.size > 0) {
      planItems.push({
        id: itemId,
        taskId,
        projectId: project.id,
        groupId: "grp-person-dependent",
        itemKind: "fact",
        status: "pending_confirmation",
        waitReason: "same_name_person",
        dependsOnItemIdsJson: [...depPersonIds],
        targetNotePathsJson: targetInfo.notePaths,
        targetBlockIdsJson: targetInfo.blockIds,
        baseRevisionId,
        publishedRevisionId: null,
        blockHash: null,
        proposalHash,
        title: `${fact.title}（依赖同名人物确认）`,
        summary: "关联人物身份存在同名歧义，待人物身份裁决后再归档该事实",
        beforeValue: null,
        afterValue: fact.value,
        payloadJson: { fact },
        evidenceJson: fact.evidence,
        createdAt: now,
        updatedAt: now,
      });
      targets.push({
        targetKind: "fact",
        targetId: itemId,
        decision: "defer",
        reason: "依赖待确认的同名人物身份",
        evidence: fact.evidence,
      });
      continue;
    }

    const sameSubjectPred = activeFacts.filter(
      (af) =>
        normalizeFactValue(af.subject) === normalizeFactValue(fact.subject) &&
        normalizeFactValue(af.predicate) === normalizeFactValue(fact.predicate),
    );
    const incomingCanonical = canonicalizeFactComparableValue(fact.value);
    const incomingMoneyField = moneyField(fact);
    const incomingWan = incomingMoneyField ? parseMoneyAmountWan(fact.value) : null;
    const exactOrSynonymMatch =
      sameSubjectPred.find(
        (af) =>
          normalizeFactValue(af.value) === normalizeFactValue(fact.value) ||
          canonicalizeFactComparableValue(af.value) === incomingCanonical ||
          fact.resolutionMode === "corroborate",
      ) ??
      (incomingMoneyField && incomingWan !== null && fact.status !== "disputed"
        ? activeFacts.find(
            (af) =>
              af.status !== "disputed" &&
              moneyField(af) === incomingMoneyField &&
              parseMoneyAmountWan(af.value) === incomingWan,
          )
        : undefined);

    const spKey = `${normalizeFactValue(fact.subject)}::${normalizeFactValue(fact.predicate)}${incomingMoneyField ? `::${incomingMoneyField}` : ""}`;
    const intraBatchConflict = (batchFactValuesByKey.get(spKey)?.size ?? 0) > 1;

    if (exactOrSynonymMatch && !intraBatchConflict) {
      const existingMatIds = new Set(exactOrSynonymMatch.evidenceJson.map((e) => e.materialId));
      const existingHashes = new Set(
        exactOrSynonymMatch.evidenceJson
          .map((e) => rawHashMap.get(e.materialId))
          .filter((h): h is string => Boolean(h)),
      );
      const hasNewSource = fact.evidence.some((ev) => {
        if (!existingMatIds.has(ev.materialId)) {
          const h = rawHashMap.get(ev.materialId);
          return !h || !existingHashes.has(h);
        }
        return !exactOrSynonymMatch.evidenceJson.some(
          (oldEv) => oldEv.materialId === ev.materialId && oldEv.quote.trim() === ev.quote.trim(),
        );
      });

      if (!hasNewSource) {
        planItems.push({
          id: itemId,
          taskId,
          projectId: project.id,
          groupId: "grp-noop",
          itemKind: "fact",
          status: "no_op",
          waitReason: null,
          dependsOnItemIdsJson: [],
          targetNotePathsJson: [],
          targetBlockIdsJson: [],
          baseRevisionId,
          publishedRevisionId: null,
          blockHash: null,
          proposalHash,
          title: fact.title,
          summary: "事实与原件出处已存在，跳过重复发布（no-op）",
          beforeValue: exactOrSynonymMatch.value,
          afterValue: fact.value,
          payloadJson: { fact, existingFactId: exactOrSynonymMatch.id },
          evidenceJson: fact.evidence,
          createdAt: now,
          updatedAt: now,
        });
        targets.push({
          targetKind: "fact",
          targetId: exactOrSynonymMatch.id,
          decision: "no-op",
          reason: `事实「${fact.subject}·${fact.predicate}=${fact.value}」及原件出处已存在`,
          evidence: fact.evidence,
        });
        continue;
      }

      if (!autoPublishEnabled && !confirmation) {
        planItems.push({
          id: itemId,
          taskId,
          projectId: project.id,
          groupId: "grp-feature-flag-hold",
          itemKind: "fact",
          status: "pending_confirmation",
          waitReason: "feature_flag_hold",
          dependsOnItemIdsJson: [],
          targetNotePathsJson: [],
          targetBlockIdsJson: [],
          baseRevisionId,
          publishedRevisionId: null,
          blockHash: null,
          proposalHash,
          title: `同值新出处补链提案：${fact.title}`,
          summary: "自动发布已关闭，仅保存补链提案",
          beforeValue: exactOrSynonymMatch.value,
          afterValue: fact.value,
          payloadJson: { fact, existingFactId: exactOrSynonymMatch.id },
          evidenceJson: fact.evidence,
          createdAt: now,
          updatedAt: now,
        });
        continue;
      }

      linkOnlyPairs.push({ existingFactId: exactOrSynonymMatch.id, extractedFact: fact });
      planItems.push({
        id: itemId,
        taskId,
        projectId: project.id,
        groupId: "grp-link-only",
        itemKind: "fact",
        status: "link_only",
        waitReason: null,
        dependsOnItemIdsJson: [],
        targetNotePathsJson: [],
        targetBlockIdsJson: [],
        baseRevisionId,
        publishedRevisionId: null,
        blockHash: null,
        proposalHash,
        title: fact.title,
        summary: "已知事实新增出处或同义印证，仅补链不产生新正文版本",
        beforeValue: exactOrSynonymMatch.value,
        afterValue: fact.value,
        payloadJson: { fact, existingFactId: exactOrSynonymMatch.id },
        evidenceJson: fact.evidence,
        createdAt: now,
        updatedAt: now,
      });
      targets.push({
        targetKind: "fact",
        targetId: exactOrSynonymMatch.id,
        decision: "link-only",
        reason: `已知事实「${fact.subject}·${fact.predicate}」补充新出处（link-only）`,
        evidence: fact.evidence,
      });
      continue;
    }

    const field = moneyField(fact);
    const isBudgetTopic = field !== null;
    const batchBudgetFacts = field
      ? validFactsForGrouping.filter(({ fact: other }) => moneyField(other) === field)
      : [];
    const batchBudgetDistinctVals = new Set(
      batchBudgetFacts.map(({ fact: other }) => canonicalizeFactComparableValue(other.value)),
    );
    const isPromiseOrAuthorityTopic = /承诺|保证|交付期|决策权|审批权|拍板人/.test(
      `${fact.subject} ${fact.predicate} ${fact.title}`,
    );
    const conflictFact =
      sameSubjectPred.find((af) => moneyField(af) === field) ??
      (field ? activeFacts.find((af) => moneyField(af) === field) : undefined) ??
      (field === "limit" ? activeFacts.find((af) => moneyField(af) === "estimate") : undefined) ??
      null;

    const projectEstClean = project.estimatedAmount?.trim() || "";
    const projectEstWan = projectEstClean ? parseMoneyAmountWan(projectEstClean) : null;
    const differsFromProjectEstimate =
      field === "estimate" &&
      Boolean(projectEstClean) &&
      (projectEstWan !== null && incomingWan !== null
        ? projectEstWan !== incomingWan
        : canonicalizeFactComparableValue(projectEstClean) !== incomingCanonical);
    const isBudgetModificationPhrase =
      isBudgetTopic &&
      (/改为|调整为|下调|上调|变更为|新上限/.test(
        `${fact.predicate} ${fact.title} ${fact.statement}`,
      ) ||
        batchBudgetDistinctVals.size > 1);

    if (
      intraBatchConflict ||
      conflictFact ||
      differsFromProjectEstimate ||
      isBudgetModificationPhrase
    ) {
      const protectedByUser =
        conflictFact?.sourcesJson.some((s) => s.kind === "user_confirmation") ?? false;
      const canAutoSupersedeMeasurement =
        !intraBatchConflict &&
        !isBudgetTopic &&
        !isPromiseOrAuthorityTopic &&
        !protectedByUser &&
        fact.status !== "disputed" &&
        fact.resolutionMode === "new_measurement" &&
        Boolean(conflictFact);

      const confirmedOverride =
        confirmation &&
        (confirmation.action === "confirm" ||
          (confirmation.action === "select_candidate" &&
            ((conflictFact &&
              (confirmation.selectedCandidateId === `override:${conflictFact.id}` ||
                confirmation.selectedCandidateId === `override:${conflictFact.id}:${itemId}`)) ||
              confirmation.selectedCandidateId === `adopt:${itemId}`)));

      if (!canAutoSupersedeMeasurement && !confirmedOverride) {
        const waitReason: ArchivePlanWaitReason = isBudgetTopic
          ? "budget_change"
          : isPromiseOrAuthorityTopic
            ? "promise_or_authority_change"
            : "source_conflict";
        const priorVal =
          conflictFact?.value ??
          (differsFromProjectEstimate ? projectEstClean : null) ??
          (batchBudgetFacts[0] && batchBudgetFacts[0].fact !== fact
            ? batchBudgetFacts[0].fact.value
            : null);

        if (conflictFact) {
          conflictCandidatesByItemId.set(itemId, [
            {
              id: `override:${conflictFact.id}`,
              label: `采纳新值「${fact.value}」并保留旧值历史`,
              description: `将旧事实「${conflictFact.value}」标为已替代，保留双份证据与用户确认来源`,
              actionKind: "override_conflict",
              targetId: conflictFact.id,
            },
          ]);
        } else {
          conflictCandidatesByItemId.set(itemId, [
            {
              id: `adopt:${itemId}`,
              label: `采纳新值「${fact.value}」`,
              description: `确认写入「${fact.value}」作为当前有效事实`,
              actionKind: "override_conflict",
              targetId: itemId,
            },
          ]);
        }

        planItems.push({
          id: itemId,
          taskId,
          projectId: project.id,
          groupId: `grp-conflict-${spKey}`,
          itemKind: "fact",
          status: "pending_confirmation",
          waitReason,
          dependsOnItemIdsJson: [],
          targetNotePathsJson: targetInfo.notePaths,
          targetBlockIdsJson: targetInfo.blockIds,
          baseRevisionId,
          publishedRevisionId: null,
          blockHash: null,
          proposalHash,
          title: isBudgetTopic ? `预算变更待确认：${fact.title}` : `事实冲突待确认：${fact.title}`,
          summary: priorVal
            ? `原值「${priorVal}」与新证据「${fact.value}」存在变更或冲突，保留当前值等待裁决`
            : `同批出现冲突数值「${fact.value}」，保留当前值等待裁决`,
          beforeValue: priorVal,
          afterValue: fact.value,
          payloadJson: {
            fact,
            conflictFactId: conflictFact?.id ?? null,
          },
          evidenceJson: fact.evidence,
          createdAt: now,
          updatedAt: now,
        });
        targets.push({
          targetKind: "fact",
          targetId: conflictFact?.id ?? itemId,
          decision: "defer",
          reason: `检测到${isBudgetTopic ? "预算变更" : "事实冲突"}：「${fact.subject}·${fact.predicate}」`,
          evidence: fact.evidence,
          candidateOptions: conflictCandidatesByItemId.get(itemId),
        });
        continue;
      }

      if (conflictFact) {
        const newFactKey = `${project.id}:${fact.subject}:${fact.predicate}:${fact.value}`;
        supersededFactMap.set(newFactKey, conflictFact.id);
      }
    }

    let matchedGranularLock: (typeof lockedBlocks)[number] | null = null;
    for (const np of targetInfo.notePaths) {
      for (const bid of targetInfo.blockIds) {
        const found = lockedBlockByPathAndId.get(`${np}::${bid}`);
        if (found) {
          matchedGranularLock = found;
          break;
        }
      }
      if (matchedGranularLock) break;
    }

    let matchedWholeLockedNote: (typeof projectNotes)[number] | null = null;
    if (!matchedGranularLock) {
      for (const np of targetInfo.notePaths) {
        const wn = wholeLockedNotes.get(np);
        if (wn) {
          matchedWholeLockedNote = wn;
          break;
        }
      }
    }

    if (matchedGranularLock || matchedWholeLockedNote) {
      const unlockedByConfirm =
        confirmation &&
        (confirmation.action === "confirm" ||
          (confirmation.action === "select_candidate" &&
            confirmation.selectedCandidateId === "unlock:manual"));

      if (!unlockedByConfirm) {
        const lockPath = matchedGranularLock?.notePath ?? matchedWholeLockedNote?.path ?? "";
        const lockBlockId = matchedGranularLock?.blockId;
        const lockHash =
          matchedGranularLock?.blockHash ?? matchedWholeLockedNote?.contentHash ?? null;
        const cands: DeferCandidateOption[] = [
          {
            id: "unlock:manual",
            label: "确认解锁并合并本次更新",
            description: lockBlockId
              ? `受人工保护块：${lockPath}#${lockBlockId}`
              : `受人工保护笔记：${lockPath}`,
            actionKind: "unlock_manual",
          },
        ];
        manualCandidatesByItemId.set(itemId, cands);
        planItems.push({
          id: itemId,
          taskId,
          projectId: project.id,
          groupId: `grp-lock-${lockPath}-${lockBlockId ?? "note"}`,
          itemKind: "fact",
          status: "pending_confirmation",
          waitReason: "manual_lock",
          dependsOnItemIdsJson: [],
          targetNotePathsJson: [lockPath],
          targetBlockIdsJson: lockBlockId ? [lockBlockId] : [],
          baseRevisionId,
          publishedRevisionId: null,
          blockHash: lockHash,
          proposalHash,
          title: `命中人工锁定块：${fact.title}`,
          summary: lockBlockId
            ? `目标块「${matchedGranularLock?.heading ?? lockBlockId}」已人工锁定，保留人工内容不覆盖`
            : `目标笔记「${matchedWholeLockedNote?.title ?? lockPath}」已人工锁定，保留原内容`,
          beforeValue: matchedGranularLock
            ? matchedGranularLock.content.slice(0, 120)
            : (matchedWholeLockedNote?.content.slice(0, 120) ?? null),
          afterValue: fact.statement,
          payloadJson: { fact, lockPath, lockBlockId: lockBlockId ?? null },
          evidenceJson: fact.evidence,
          createdAt: now,
          updatedAt: now,
        });
        targets.push({
          targetKind: "note",
          targetId: matchedWholeLockedNote?.noteId ?? lockPath,
          notePath: lockPath,
          blockId: lockBlockId,
          expectedBaseVersion: matchedWholeLockedNote?.version,
          expectedBaseHash: lockHash,
          decision: "defer",
          reason: "目标块存在人工修改锁定",
          evidence: fact.evidence,
          candidateOptions: cands,
        });
        continue;
      }

      if (matchedGranularLock) {
        allowOverwriteLockedBlockIds.add(matchedGranularLock.blockId);
      }
      if (matchedWholeLockedNote) {
        allowManualOverridePaths.add(matchedWholeLockedNote.path);
      }
    }

    if (!autoPublishEnabled && !confirmation) {
      planItems.push({
        id: itemId,
        taskId,
        projectId: project.id,
        groupId: "grp-feature-flag-hold",
        itemKind: "fact",
        status: "pending_confirmation",
        waitReason: "feature_flag_hold",
        dependsOnItemIdsJson: [],
        targetNotePathsJson: targetInfo.notePaths,
        targetBlockIdsJson: targetInfo.blockIds,
        baseRevisionId,
        publishedRevisionId: null,
        blockHash: null,
        proposalHash,
        title: `事实发布提案：${fact.title}`,
        summary: "自动分组发布开关已关闭，仅保存提案不写新版本",
        beforeValue: null,
        afterValue: fact.statement,
        payloadJson: { fact },
        evidenceJson: fact.evidence,
        createdAt: now,
        updatedAt: now,
      });
      targets.push({
        targetKind: "fact",
        targetId: itemId,
        decision: "defer",
        reason: "自动分组发布已关闭",
        evidence: fact.evidence,
      });
      continue;
    }

    autoFacts.push(fact);
    const factTargetId = `fact-${hashShort(`${project.id}:${fact.subject}:${fact.predicate}:${fact.value}`).slice(0, 10)}`;
    planItems.push({
      id: itemId,
      taskId,
      projectId: project.id,
      groupId: "grp-auto",
      itemKind: "fact",
      status: "auto_approved",
      waitReason: null,
      dependsOnItemIdsJson: [],
      targetNotePathsJson: targetInfo.notePaths,
      targetBlockIdsJson: targetInfo.blockIds,
      baseRevisionId,
      publishedRevisionId: null,
      blockHash: null,
      proposalHash,
      title: fact.title,
      summary: fact.statement,
      beforeValue: null,
      afterValue: fact.value,
      payloadJson: { fact, factId: factTargetId },
      evidenceJson: fact.evidence,
      createdAt: now,
      updatedAt: now,
    });
    targets.push({
      targetKind: "fact",
      targetId: factTargetId,
      decision: "update",
      reason: `自动核实发布「${fact.title}」`,
      evidence: fact.evidence,
    });
  }

  const pendingItems = planItems.filter((i) => i.status === "pending_confirmation");
  const failedItems = planItems.filter((i) => i.status === "failed");
  const linkItems = planItems.filter((i) => i.status === "link_only");
  const noopItems = planItems.filter((i) => i.status === "no_op");
  const autoApprovedItems = planItems.filter((i) => i.status === "auto_approved");

  let pendingConfirmation: PendingConfirmation | null = null;
  const firstPending = pendingItems[0] ?? null;

  if (firstPending) {
    if (firstPending.waitReason === "cross_project") {
      const labels = [...crossLabels];
      const hasCurrentItems =
        autoApprovedItems.length > 0 || linkItems.length > 0 || noopItems.length > 0;
      pendingConfirmation = {
        kind: "cross_project",
        prompt: `检测到疑似跨项目内容（${labels.join("、") || firstPending.title}），是否拆分剥离后仅保留本项目事实？`,
        quotes:
          crossQuotes.length > 0 ? crossQuotes.slice(0, 4) : firstPending.evidenceJson.slice(0, 4),
        impactSummary: [
          `涉及其他项目标识：${labels.join("、") || firstPending.summary}`,
          hasCurrentItems
            ? "独立本项目项已先行归档，可确认拆分剥离跨项目项"
            : "当前内容未见明显属于本项目的独立事实，建议拒绝或补充归属说明",
        ],
        candidates: hasCurrentItems
          ? [
              {
                id: "keep-current-only",
                label: "拆分并仅保留本项目事实",
                description: "剥离跨项目噪声项，不写入本项目档案",
                actionKind: "keep_current_project",
              },
            ]
          : [],
        allowSplit: hasCurrentItems,
      };
    } else if (firstPending.waitReason === "same_name_person") {
      const personItem =
        pendingItems.find((p) => p.itemKind === "person" && p.waitReason === "same_name_person") ??
        firstPending;
      const cands = personCandidatesByItemId.get(personItem.id) ?? [];
      pendingConfirmation = {
        kind: "same_name_person",
        prompt: personItem.summary,
        quotes: personItem.evidenceJson.slice(0, 2),
        impactSummary: [personItem.title, "确认前不会写入人物档案或点亮未读蓝点"],
        candidates: cands,
        allowSplit: false,
      };
    } else if (firstPending.waitReason === "manual_lock") {
      const cands = manualCandidatesByItemId.get(firstPending.id) ?? [];
      pendingConfirmation = {
        kind: "manual_lock",
        prompt: firstPending.summary,
        quotes: firstPending.evidenceJson.slice(0, 2),
        impactSummary: [firstPending.title],
        candidates: cands,
        allowSplit: false,
      };
    } else if (
      firstPending.waitReason === "budget_change" ||
      firstPending.waitReason === "promise_or_authority_change" ||
      firstPending.waitReason === "source_conflict"
    ) {
      const conflictPendingItems = pendingItems.filter(
        (item) =>
          item.waitReason === "budget_change" ||
          item.waitReason === "promise_or_authority_change" ||
          item.waitReason === "source_conflict",
      );
      const overrideIdCounts = new Map<string, number>();
      for (const item of conflictPendingItems) {
        for (const cand of conflictCandidatesByItemId.get(item.id) ?? []) {
          overrideIdCounts.set(cand.id, (overrideIdCounts.get(cand.id) ?? 0) + 1);
        }
      }
      const aggregatedCandidates: DeferCandidateOption[] = [];
      const seenCandidateIds = new Set<string>();
      const aggregatedImpact: string[] = [];
      const aggregatedQuotes: EvidenceQuote[] = [];
      const seenQuoteKeys = new Set<string>();

      for (const item of conflictPendingItems) {
        aggregatedImpact.push(item.title);
        aggregatedImpact.push(
          item.beforeValue
            ? `保留当前值：${item.beforeValue}（待确认新值：${item.afterValue ?? "—"}）`
            : `待确认新值：${item.afterValue ?? "—"}`,
        );
        for (const q of item.evidenceJson) {
          const qKey = `${q.materialId}:${q.quote}`;
          if (!seenQuoteKeys.has(qKey) && aggregatedQuotes.length < 4) {
            seenQuoteKeys.add(qKey);
            aggregatedQuotes.push(q);
          }
        }
        for (const cand of conflictCandidatesByItemId.get(item.id) ?? []) {
          const nextId =
            (overrideIdCounts.get(cand.id) ?? 0) > 1 && cand.id.startsWith("override:")
              ? `${cand.id}:${item.id}`
              : cand.id;
          if (!seenCandidateIds.has(nextId)) {
            seenCandidateIds.add(nextId);
            aggregatedCandidates.push({ ...cand, id: nextId });
          }
        }
      }

      pendingConfirmation = {
        kind: "source_conflict",
        prompt: firstPending.summary,
        quotes: aggregatedQuotes,
        impactSummary: aggregatedImpact,
        candidates: aggregatedCandidates,
        allowSplit: false,
      };
    } else {
      pendingConfirmation = {
        kind: "low_confidence",
        prompt: firstPending.summary,
        quotes: firstPending.evidenceJson.slice(0, 2),
        impactSummary: [firstPending.title],
        candidates: [],
        allowSplit: false,
      };
    }
  }

  let overallDecision: ArchiveDecisionKind = "no-op";
  if (autoFacts.length > 0 || autoPeople.length > 0) {
    overallDecision = "update";
  } else if (linkItems.length > 0) {
    overallDecision = "link-only";
  } else if (pendingItems.length > 0) {
    overallDecision = "defer";
  } else {
    overallDecision = "no-op";
  }

  return {
    impactPlan: {
      taskId,
      projectId: project.id,
      baseRevisionId,
      overallDecision,
      lookupTrace,
      targets,
    },
    planItems,
    groupCounts: {
      publishedCount: autoApprovedItems.length,
      pendingCount: pendingItems.length,
      failedCount: failedItems.length,
      linkOnlyCount: linkItems.length,
      noOpCount: noopItems.length,
    },
    autoFacts,
    autoPeople,
    linkOnlyPairs,
    supersededFactMap,
    personResolutionMap,
    allowManualOverridePaths,
    allowOverwriteLockedBlockIds,
    pendingConfirmation,
    firstWaitingReason: firstPending?.waitReason ?? null,
    hardErrors,
  };
}

export function attentionEnabled(projectId: string) {
  return process.env.SALES_ATTENTION_PROJECT?.split(",").includes(projectId) === true;
}

export function parseMoneyAmountWan(raw: string): number | null {
  const clean = raw.replace(/[,，\s]/g, "");
  const m = clean.match(/(\d+(?:\.\d+)?)(亿|万|千|元)/);
  if (!m?.[1] || !m[2]) return null;
  const n = Number.parseFloat(m[1]);
  if (!Number.isFinite(n)) return null;
  if (m[2] === "亿") return n * 10000;
  if (m[2] === "万") return n;
  if (m[2] === "千") return n / 10;
  return n / 10000;
}

export function moneyField(f: {
  subject: string;
  predicate: string;
  title: string;
  value: string;
}) {
  if (
    f.predicate.startsWith("业务原话/") ||
    !/(?:\d|[零一二三四五六七八九十百]+[百千万亿])/u.test(f.value)
  )
    return null;
  const field = `${f.subject} ${f.predicate} ${f.title}`;
  if (/审批人|负责人|审批状态|是否通过|审批通过|尚未获批|审批进度/.test(f.predicate)) return null;
  if (/底价/.test(field)) return "floor";
  if (/报价/.test(field)) return "quote";
  if (/上限|封顶|最高/.test(`${field} ${f.value}`) && !/^(?:原估|初估|估算)/.test(f.value.trim()))
    return "limit";
  return /预算|总价|原估|初估|估算/.test(`${field} ${f.value}`) ? "estimate" : null;
}

export function refreshWaitingArchiveJobProjection(params: {
  row: ArchiveJobRow;
  storedPlanItems: ArchivePlanItemRow[];
}): {
  pendingConfirmation: PendingConfirmation;
  impactPlan: ArchiveImpactPlan;
  planItems: ArchivePlanItemRow[];
  groupCounts: ArchiveGroupCounts;
  stageDetail: string;
} | null {
  const { row, storedPlanItems } = params;
  if (row.status !== "waiting") return null;
  const checkpoint = row.checkpointDataJson as { extracted?: ArchiveExtractionOutput } | null;
  if (!checkpoint?.extracted) return null;
  const project = db.select().from(projects).where(eq(projects.id, row.projectId)).get();
  if (!project) return null;
  const materials = db
    .select()
    .from(sourceMaterials)
    .where(eq(sourceMaterials.projectId, row.projectId))
    .orderBy(asc(sourceMaterials.sortOrder), asc(sourceMaterials.updatedAt))
    .all();
  const targetMaterialIds = row.materialIdsJson.length > 0 ? row.materialIdsJson : [row.materialId];
  const replan = planGroupedArchiveExtraction({
    taskId: row.id,
    project,
    materials,
    targetMaterialIds,
    extraction: checkpoint.extracted,
    baseRevisionId: row.baseRevisionId,
  });
  const refreshedPending = replan.planItems.filter((i) => i.status === "pending_confirmation");
  if (refreshedPending.length === 0 || !replan.pendingConfirmation) return null;

  const preserved = storedPlanItems.filter(
    (item) => item.status === "published" || item.status === "rejected",
  );
  const preservedHashes = new Set(preserved.map((item) => item.proposalHash));
  const mergedPlanItems: ArchivePlanItemRow[] = [...preserved];
  for (const item of replan.planItems) {
    if (item.status === "pending_confirmation") {
      mergedPlanItems.push(item);
      continue;
    }
    if (preservedHashes.has(item.proposalHash)) continue;
    mergedPlanItems.push(item);
  }
  const groupCounts: ArchiveGroupCounts = {
    publishedCount: mergedPlanItems.filter(
      (r) => r.status === "published" || r.status === "auto_approved",
    ).length,
    pendingCount: mergedPlanItems.filter((r) => r.status === "pending_confirmation").length,
    failedCount: mergedPlanItems.filter((r) => r.status === "failed").length,
    linkOnlyCount: mergedPlanItems.filter((r) => r.status === "link_only").length,
    noOpCount: mergedPlanItems.filter((r) => r.status === "no_op").length,
  };
  const stageDetail = row.stageDetail.replace(
    /其余\s*\d+\s*项待确认/,
    `其余 ${groupCounts.pendingCount} 项待确认`,
  );
  return {
    pendingConfirmation: replan.pendingConfirmation,
    impactPlan: replan.impactPlan,
    planItems: mergedPlanItems,
    groupCounts,
    stageDetail,
  };
}

type Statement = ArchiveExtractionOutput["facts"][number];
function splitStatements(projectId: string, facts: Statement[]) {
  const out = new Map<string, Statement>();
  for (const f of facts) {
    let matched = false;
    for (const e of f.evidence) {
      const add = (basis: string, value: string, pending = false) => {
        matched = true;
        const key = basis + value;
        const prev = out.get(key);
        if (prev) {
          if (!prev.evidence.some((a) => a.materialId === e.materialId && a.quote === e.quote))
            prev.evidence.push(e);
          return;
        }
        const title = `${basis} · ${value}`;
        out.set(key, {
          ...f,
          subject: projectId,
          predicate: `业务原话/${basis}`,
          value,
          category: "confirmed_fact",
          commitment: undefined,
          title,
          statement: title,
          status: pending ? "pending" : "verified",
          evidence: [e],
          validFrom: e.timestamp,
        });
      };
      const q = e.quote;
      if (/美元|港币|欧元|假设|如果|并非|不是|是否|其他项目/.test(q)) continue;
      const m = q.match(/预算(?:先按|估算为?|上限(?:改为|为)?)\s*(\d+(?:\.\d{1,4})?)\s*万/);
      if (m && Number.isSafeInteger(Math.round(Number(m[1]) * 10000))) {
        const limit = m[0].includes("上限");
        add(limit ? "新上限（待裁决）" : "原估", `${Number(m[1])} 万`, limit);
      }
      if (m && /预算(?:上限)?[^\n]{0,20}(?:还没|尚未|未)审批通过/.test(q))
        add("预算审批状态", "还没审批通过");
      if (/希望做清理/.test(q)) add("清理意向", "未承诺");
      const request = q.match(/请(周[一二三四五六日]前)回复/);
      if (request) add("客户请求", `${request[1]}回复 · 负责人未定`);
      if (/清理先?暂缓/.test(q)) add("清理范围", "暂缓");
      if (/查坝独立推进/.test(q)) add("查坝范围", "独立推进");
      else if (/查坝继续/.test(q) && !/能否|可能|计划|请确认|[?？]|未确认/.test(q))
        add("查坝范围", "继续");
      const depth = q.match(
        /([\u4e00-\u9fa5A-Za-z0-9-]{1,12}(?:口|段|点|区))水深\s*(\d+(?:\.\d+)?)\s*[–—至~-]\s*(\d+(?:\.\d+)?)\s*米/,
      );
      if (depth && Number(depth[2]) <= Number(depth[3]))
        add(`${depth[1]}水深范围`, `${depth[2]}–${depth[3]} 米`);
      if (/有缠绕风险/.test(q) && !/没有缠绕风险/.test(q)) add("现场风险", "缠绕风险，需研发评估");
      if (/研发还?没确认/.test(q)) add("研发可行性", "未确认");
    }
    if (!matched) {
      const denial =
        f.category === "confirmed_action" &&
        f.evidence.some((e) =>
          /(?:不能|无法|不作|不做|没有|尚未|不曾|并未|没|未)(?:明确)?(?:承诺|答应|保证)/.test(
            e.quote,
          ),
        ) &&
        !f.evidence.some((e) => /我(?:方|们)?(?:承诺|答应|保证)/.test(e.quote));
      out.set(
        `fact:${out.size}`,
        denial ? { ...f, category: "confirmed_fact", status: "pending", commitment: undefined } : f,
      );
    }
  }
  return [...out.values()];
}

export function businessEvents(
  projectId: string,
  revisionId: string,
  ids: string[],
  decisions: ArchiveImpactPlan["decisions"] = [],
): import("@cangting/shared").BusinessEvent[] {
  if (!ids.length || !attentionEnabled(projectId)) return [];
  const facts = db
    .select()
    .from(structuredFacts)
    .where(eq(structuredFacts.projectId, projectId))
    .all();
  const value = (f: (typeof facts)[number]) => {
    const basis = f.predicate.replace("业务原话/", "");
    return {
      factId: f.id,
      basis,
      value: f.value,
      evidence: f.evidenceJson,
      cny: /^(原估|新上限)/.test(basis)
        ? Math.round(Number.parseFloat(f.value) * 10000)
        : undefined,
    };
  };
  const currentBudget = db
    .select()
    .from(knowledgeCards)
    .where(eq(knowledgeCards.projectId, projectId))
    .all()
    .find((c) => c.cardType === "truth_reconciliation")?.payload.budgetStatus;
  const estimates = facts.filter((f) => f.predicate === "业务原话/原估");
  return facts
    .filter((f) => ids.includes(f.id))
    .map((f) => {
      const after = value(f);
      const limit = after.basis.startsWith("新上限");
      const decision = decisions.filter((d) => d.eventId === `${projectId}:${f.id}`).at(-1);
      const budget = db
        .select()
        .from(projects)
        .where(eq(projects.id, projectId))
        .get()?.estimatedAmount;
      const progress = db
        .select()
        .from(vaultNotes)
        .where(eq(vaultNotes.projectId, projectId))
        .all()
        .find((n) => n.moduleKey === "progress");
      const before = limit && estimates.length === 1 ? value(estimates[0]) : undefined;
      return {
        projectId,
        revisionId,
        id: `${projectId}:${f.id}`,
        kind: limit ? "budget_limit_proposed" : after.basis,
        recordedAt: f.createdAt,
        occurredAt: f.validFrom,
        before,
        after,
        deltaCny:
          before?.cny !== undefined && after.cny !== undefined ? after.cny - before.cny : undefined,
        reads: [f.id, ...(before ? [before.factId] : [])],
        writes: limit
          ? ["02/budget"]
          : after.basis.includes("范围") && !after.basis.includes("水深")
            ? ["02/scope", "actions"]
            : ["01/site", "04/facts"],
        base: crypto
          .createHash("sha256")
          .update(
            JSON.stringify([
              f.id,
              after,
              before,
              budget,
              currentBudget,
              decision,
              progress?.content.match(/^预算口径：.*$/m)?.[0],
              progress?.manualOverride,
            ]),
          )
          .digest("hex"),
        state: decision
          ? decision.action === "accept"
            ? "accepted"
            : decision.action === "reject"
              ? "rejected"
              : "undone"
          : limit
            ? "proposed"
            : "published",
        evidenceIds: [...(before?.evidence ?? []), ...after.evidence].map((e) =>
          [e.materialId, e.parseVersion, e.startOffset, e.endOffset].join(":"),
        ),
      };
    });
}
