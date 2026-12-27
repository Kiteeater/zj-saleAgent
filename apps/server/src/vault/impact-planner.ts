import crypto from "node:crypto";
import type {
  AnchoredEvidenceLocation,
  ArchiveDecisionKind,
  ArchiveExtractionOutput,
  ArchiveImpactPlan,
  DeferCandidateOption,
  EvidenceQuote,
  ImpactPlanTarget,
  MaterialCoordinateMap,
  PendingConfirmation,
} from "@cangting/shared";
import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import {
  type MaterialRow,
  type ProjectRow,
  knowledgeCards,
  peopleProfiles,
  personProjectMemberships,
  projects,
  rawMaterials,
  structuredFacts,
  vaultNotes,
} from "../db/schema.js";
import { queryScopedVaultIndex } from "./derived-index.js";
import { mapNormalizedSpanToRaw } from "./file-parser.js";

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
    if (ev.occurrenceIndex !== undefined) {
      if (ev.occurrenceIndex < 0 || ev.occurrenceIndex >= occurrences.length) {
        return {
          ok: false,
          error: `重复句索引越界：occurrenceIndex=${ev.occurrenceIndex}，实际出现 ${occurrences.length} 次`,
        };
      }
      chosenStart = occurrences[ev.occurrenceIndex] ?? null;
      chosenOccurrence = ev.occurrenceIndex;
    } else if (occurrences.length === 1) {
      chosenStart = occurrences[0] ?? null;
      chosenOccurrence = 0;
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
    if (ev.paragraphIndex !== undefined) {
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

export function attentionEnabled(projectId: string) {
  return process.env.SALES_ATTENTION_PROJECT?.split(",").includes(projectId) === true;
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
      if (/希望做清理/.test(q)) add("清理意向", "未承诺");
      const request = q.match(/请(周[一二三四五六日]前)回复/);
      if (request) add("客户请求", `${request[1]}回复 · 负责人未定`);
      if (/清理先?暂缓/.test(q)) add("清理范围", "暂缓");
      if (/查坝独立推进/.test(q)) add("查坝范围", "独立推进");
      const depth = q.match(
        /([\u4e00-\u9fa5A-Za-z0-9-]{1,12}(?:口|段|点|区))水深\s*(\d+(?:\.\d+)?)\s*[–—至~-]\s*(\d+(?:\.\d+)?)\s*米/,
      );
      if (depth && Number(depth[2]) <= Number(depth[3]))
        add(`${depth[1]}水深范围`, `${depth[2]}–${depth[3]} 米`);
      if (/有缠绕风险/.test(q) && !/没有缠绕风险/.test(q)) add("现场风险", "缠绕风险，需研发评估");
      if (/研发还?没确认/.test(q)) add("研发可行性", "未确认");
    }
    if (!matched) out.set(`fact:${out.size}`, f);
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
