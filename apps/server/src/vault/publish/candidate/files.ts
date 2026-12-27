import type { PersonProjectLink, VaultFolderCategory, VaultNoteModuleKey } from "@cangting/shared";
import { and, desc, eq } from "drizzle-orm";
import { db } from "../../../db/index.js";
import {
  type MaterialRow,
  type PersonProfileRow,
  agentRuns,
  vaultNotes,
} from "../../../db/schema.js";
import { type ImpactPlanComputation, attentionEnabled } from "../../impact-planner.js";
import { extractWikilinks } from "../../notes/markdown.js";
import { assertSafeVaultRelativePath, sha256Hex } from "../../storage/files.js";
import { projectStorageFolder, stableNoteIdForPath } from "../../storage/paths.js";
import {
  renderMinimalBackgroundMarkdown,
  renderMinimalFactsMarkdown,
  renderMinimalPersonMarkdown,
} from "./render.js";
import type {
  CandidateFileEntry,
  CandidateInput,
  ValidatedFactChange,
  ValidatedPersonChange,
} from "./types.js";

export function buildCandidateFiles(
  params: CandidateInput,
  impact: ImpactPlanComputation,
  materials: MaterialRow[],
  changes: {
    validatedFacts: ValidatedFactChange[];
    validatedPeople: ValidatedPersonChange[];
    existingFactList: ValidatedFactChange[];
    existingPeopleAll: PersonProfileRow[];
  },
) {
  const { project, extraction } = params;
  const { validatedFacts, validatedPeople, existingFactList, existingPeopleAll } = changes;
  const errors: string[] = [];
  const supersededIds = new Set(
    validatedFacts.map((f) => f.supersedesFactId).filter((id): id is string => Boolean(id)),
  );
  const mergedFactsMap = new Map<string, ValidatedFactChange>();
  for (const f of existingFactList) {
    if (supersededIds.has(f.id)) continue;
    if (f.supersededByFactId) continue;
    mergedFactsMap.set(f.id, f);
  }
  for (const f of validatedFacts) {
    mergedFactsMap.set(f.id, f);
  }
  const mergedFacts = [...mergedFactsMap.values()];

  const folder = projectStorageFolder(project);
  const enabled = attentionEnabled(project.id);
  const notes = db.select().from(vaultNotes).where(eq(vaultNotes.projectId, project.id)).all();
  const bgPath =
    (enabled && notes.find((n) => n.moduleKey === "background")?.path) ||
    assertSafeVaultRelativePath(`${folder}/01-项目背景与能力边界.md`);
  const factsPath = assertSafeVaultRelativePath(`${folder}/04-对话历史与事实索引.md`);

  const projectSummary =
    extraction.projectSummary?.trim() || validatedFacts.map((f) => f.statement).join("；");
  const projectStage = extraction.projectStage?.trim() || project.currentStage || "现场信息核实中";

  const resolvedIds = new Set<string>();
  if (enabled) {
    const missing =
      db
        .select()
        .from(agentRuns)
        .where(and(eq(agentRuns.projectId, project.id), eq(agentRuns.status, "completed")))
        .orderBy(desc(agentRuns.createdAt))
        .get()?.vaultSnapshot?.techBoundary.missingParameters ?? [];
    for (const f of validatedFacts) {
      if (!f.predicate.startsWith("业务原话/") || !f.predicate.endsWith("水深范围")) continue;
      const label = f.predicate.slice(5);
      const matches = missing.filter(
        (m) =>
          m.precision !== "exact" &&
          !/精确|工况/.test(m.whyCritical) &&
          (m.site
            ? `${m.site}水深范围` === label &&
              ["水深范围", "水深"].includes(m.paramName) &&
              (m.precision === "range" || m.paramName === "水深范围")
            : m.paramName === label),
      );
      if (matches.length === 1) {
        resolvedIds.add(matches[0].id);
        f.supersedesFactId = matches[0].id;
      }
    }
  }
  const candidateFiles: CandidateFileEntry[] = [];

  const pushCandidateFile = (spec: {
    logicalPath: string;
    category: VaultFolderCategory;
    moduleKey: VaultNoteModuleKey;
    title: string;
    projectId: string | null;
    personId: string | null;
    content: string;
    tags: string[];
  }) => {
    const safeLogical = assertSafeVaultRelativePath(spec.logicalPath);
    if (safeLogical.startsWith("_rules/") || safeLogical.includes("/raw/")) {
      errors.push(`禁止发布流程改写只读规则或原件路径：${safeLogical}`);
      return;
    }
    const existingNote = db.select().from(vaultNotes).where(eq(vaultNotes.path, safeLogical)).get();
    if (existingNote?.manualOverride && !impact.allowManualOverridePaths.has(safeLogical)) {
      errors.push(`目标笔记存在人工保护，禁止静默覆盖：${safeLogical}`);
      return;
    }
    const contentBuf = Buffer.from(spec.content, "utf8");
    const contentHash = sha256Hex(contentBuf);
    if (!params.forcePublishCandidate && existingNote && existingNote.contentHash === contentHash) {
      return;
    }
    const noteId =
      existingNote?.noteId ??
      stableNoteIdForPath(safeLogical, spec.category, spec.projectId, spec.personId);
    const baseVersion = existingNote?.version ?? 0;
    const baseHash = existingNote?.contentHash ?? null;

    candidateFiles.push({
      meta: {
        noteId,
        logicalPath: safeLogical,
        relFilePath: safeLogical,
        sha256: contentHash,
        byteSize: contentBuf.byteLength,
        category: spec.category,
        moduleKey: spec.moduleKey,
        title: spec.title,
        projectId: spec.projectId,
        personId: spec.personId,
        baseVersion,
        nextVersion: baseVersion + 1,
        baseHash,
      },
      content: spec.content,
      tags: spec.tags,
      wikilinks: extractWikilinks(spec.content),
    });
  };

  if (enabled) {
    for (const [moduleKey, title] of [
      ["progress", "02-项目进展与快照"],
      ["people", "03-涉及人员"],
    ] as const) {
      const old = notes.find((n) => n.moduleKey === moduleKey);
      const lines = validatedFacts
        .filter((f) =>
          moduleKey === "progress"
            ? /业务原话\/(查坝范围|清理范围|原估)/.test(f.predicate)
            : f.relatedPeople.length && f.predicate.startsWith("业务原话/"),
        )
        .map(
          (f) => (moduleKey === "people" ? `${f.relatedPeople.join("、")} · ` : "") + f.statement,
        );
      const original = old?.content ?? `# ${title}\n`;
      const additions = lines.filter((line) => !original.includes(line));
      if (old && (!additions.length || old.manualOverride)) continue;
      pushCandidateFile({
        logicalPath: old?.path ?? `${folder}/${title}.md`,
        category: "projects",
        moduleKey,
        title,
        projectId: project.id,
        personId: null,
        content: original + additions.map((l) => `\n- ${l}`).join(""),
        tags: [title],
      });
    }
  }
  pushCandidateFile({
    logicalPath: bgPath,
    category: "projects",
    moduleKey: "background",
    title: "01-项目背景与能力边界",
    projectId: project.id,
    personId: null,
    content:
      renderMinimalBackgroundMarkdown({
        project,
        summary: projectSummary,
        stage: projectStage,
        facts: mergedFacts.filter((f) => !resolvedIds.has(f.id)),
        people: validatedPeople,
      }) +
      (enabled
        ? (notes
            .find((n) => n.path === bgPath)
            ?.content.split("\n")
            .filter((line) => line.includes(" · 参数编号 "))
            .map((line) => `\n${line}`)
            .join("") ?? "")
        : ""),
    tags: ["项目背景", "能力边界", ...(project.code ? [project.code] : [])],
  });

  pushCandidateFile({
    logicalPath: factsPath,
    category: "projects",
    moduleKey: "facts",
    title: "04-对话历史与事实索引",
    projectId: project.id,
    personId: null,
    content: renderMinimalFactsMarkdown({
      linkedPeople: enabled
        ? new Set([
            ...validatedPeople.map((p) => p.name),
            ...existingPeopleAll
              .filter((p) => p.linkedProjects.some((link) => link.projectId === project.id))
              .map((p) => p.name),
          ])
        : undefined,
      project,
      facts: mergedFacts,
      materials,
    }),
    tags: ["对话历史", "事实索引", "溯源", ...(project.code ? [project.code] : [])],
  });

  for (const person of validatedPeople) {
    const existingPerson = existingPeopleAll.find((p) => p.id === person.id);
    const linkedProjects: PersonProjectLink[] = [
      ...(existingPerson?.linkedProjects.filter((lp) => lp.projectId !== project.id) ?? []),
      {
        projectId: project.id,
        projectCode: project.code || project.id,
        projectName: project.name,
        relationLabel: person.relationLabel,
        isCrossProject: false,
      },
    ];
    pushCandidateFile({
      logicalPath: person.notePath,
      category: "people",
      moduleKey: "person",
      title: person.name,
      projectId: project.id,
      personId: person.id,
      content: renderMinimalPersonMarkdown({ person, linkedProjects }),
      tags: ["人物档案", person.roleType, ...(project.code ? [project.code] : [])],
    });
  }

  if (!errors.length) {
    const validTargets = new Set<string>([
      project.code,
      project.name,
      project.id,
      ...validatedPeople.map((p) => p.name),
      ...existingPeopleAll.map((p) => p.name),
    ]);
    for (const cf of candidateFiles) {
      for (const wl of cf.wikilinks) {
        if (!validTargets.has(wl)) {
          errors.push(`发现未解析的双向链接 [[${wl}]] 于 ${cf.meta.logicalPath}`);
        }
      }
    }
  }
  return { errors, candidateFiles, projectSummary, projectStage };
}
