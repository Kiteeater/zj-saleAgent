import type { PersonProjectLink, VaultFolderCategory, VaultNoteModuleKey } from "@cangting/shared";
import { and, desc, eq } from "drizzle-orm";
import { db } from "../../../db/index.js";
import { type ArchivePlanItemRow, personProjectMemberships } from "../../../db/schema.js";
import {
  type MaterialRow,
  type PersonProfileRow,
  agentRuns,
  projects,
  vaultNotes,
} from "../../../db/schema.js";
import { type GroupedArchivePlanResult, attentionEnabled } from "../../impact-planner.js";
import {
  type RenderedBlockOutcome,
  canonicalProjectNotePaths,
  inferFactTargetNotesAndBlocks,
} from "../../note-blocks.js";
import { extractWikilinks } from "../../notes/markdown.js";
import { assertSafeVaultRelativePath, sha256Hex } from "../../storage/files.js";
import { projectStorageFolder, stableNoteIdForPath } from "../../storage/paths.js";
import {
  renderBlockedBackgroundMarkdown,
  renderBlockedFactsMarkdown,
  renderBlockedPeopleOverviewMarkdown,
  renderBlockedPersonMarkdown,
  renderBlockedProgressMarkdown,
} from "./render.js";
import type {
  CandidateFileEntry,
  CandidateInput,
  ValidatedFactChange,
  ValidatedPersonChange,
} from "./types.js";

export function buildCandidateFiles(
  params: CandidateInput,
  grouped: GroupedArchivePlanResult,
  materials: MaterialRow[],
  pendingRows: ArchivePlanItemRow[],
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
  const canonicalPaths = canonicalProjectNotePaths(project);
  const bgPath =
    (enabled && notes.find((n) => n.moduleKey === "background")?.path) ||
    assertSafeVaultRelativePath(canonicalPaths.bg01);
  const progressPath = assertSafeVaultRelativePath(canonicalPaths.progress02);
  const peopleOverviewPath = assertSafeVaultRelativePath(canonicalPaths.people03);
  const factsPath = assertSafeVaultRelativePath(canonicalPaths.facts04);

  const projectSummary =
    (pendingRows.length === 0 ? extraction.projectSummary?.trim() : "") ||
    validatedFacts.map((f) => f.statement).join("；") ||
    existingFactList
      .map((f) => f.statement)
      .slice(-3)
      .join("；");
  const projectStage = extraction.projectStage?.trim() || project.currentStage || "现场信息核实中";

  const existingProgress = db
    .select({ path: vaultNotes.path })
    .from(vaultNotes)
    .where(eq(vaultNotes.path, progressPath))
    .get();
  const existingPeopleOverview = db
    .select({ path: vaultNotes.path })
    .from(vaultNotes)
    .where(eq(vaultNotes.path, peopleOverviewPath))
    .get();

  const approvedTargetPaths = new Set<string>();
  for (const f of grouped.autoFacts) {
    const t = inferFactTargetNotesAndBlocks(project, f);
    for (const np of t.notePaths) approvedTargetPaths.add(np);
  }
  if (validatedPeople.length > 0) {
    approvedTargetPaths.add(peopleOverviewPath);
  }
  if (
    existingProgress &&
    extraction.projectStage?.trim() &&
    extraction.projectStage.trim() !== project.currentStage
  ) {
    approvedTargetPaths.add(progressPath);
  }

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
    blocks?: RenderedBlockOutcome[];
    tags: string[];
  }) => {
    const safeLogical = assertSafeVaultRelativePath(spec.logicalPath);
    if (safeLogical.startsWith("_rules/") || safeLogical.includes("/raw/")) {
      errors.push(`禁止发布流程改写只读规则或原件路径：${safeLogical}`);
      return;
    }
    const existingNote = db.select().from(vaultNotes).where(eq(vaultNotes.path, safeLogical)).get();
    if (
      existingNote?.manualOverride &&
      !grouped.allowManualOverridePaths.has(safeLogical) &&
      (!spec.blocks || !spec.blocks.some((b) => b.isManualLocked))
    ) {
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
      blocks: spec.blocks,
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
            ? /业务原话\/(查坝范围|清理范围|原估|新上限|预算审批状态)/.test(f.predicate)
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
  const existingBg = db
    .select({ path: vaultNotes.path })
    .from(vaultNotes)
    .where(eq(vaultNotes.path, bgPath))
    .get();
  if (enabled || !existingBg || approvedTargetPaths.has(bgPath) || params.forcePublishCandidate) {
    const renderedBg = renderBlockedBackgroundMarkdown({
      project,
      notePath: bgPath,
      summary: projectSummary,
      stage: projectStage,
      facts: mergedFacts.filter((f) => !resolvedIds.has(f.id)),
      people: validatedPeople,
      allowOverwriteLockedBlockIds: grouped.allowOverwriteLockedBlockIds,
    });
    pushCandidateFile({
      logicalPath: bgPath,
      category: "projects",
      moduleKey: "background",
      title: "01-项目背景与能力边界",
      projectId: project.id,
      personId: null,
      content:
        renderedBg.markdown +
        (enabled
          ? (notes
              .find((n) => n.path === bgPath)
              ?.content.split("\n")
              .filter((line) => line.includes(" · 参数编号 "))
              .map((line) => `\n${line}`)
              .join("") ?? "")
          : ""),
      blocks: renderedBg.blocks,
      tags: ["项目背景", "能力边界", ...(project.code ? [project.code] : [])],
    });
  }

  if (!enabled && approvedTargetPaths.has(progressPath)) {
    const renderedProg = renderBlockedProgressMarkdown({
      project,
      notePath: progressPath,
      stage: projectStage,
      facts: mergedFacts,
      allowOverwriteLockedBlockIds: grouped.allowOverwriteLockedBlockIds,
    });
    pushCandidateFile({
      logicalPath: progressPath,
      category: "projects",
      moduleKey: "progress",
      title: "02-项目进展与快照",
      projectId: project.id,
      personId: null,
      content: renderedProg.markdown,
      blocks: renderedProg.blocks,
      tags: ["项目进展", "快照", ...(project.code ? [project.code] : [])],
    });
  }

  if (!enabled && approvedTargetPaths.has(peopleOverviewPath) && validatedPeople.length > 0) {
    const existingMems = db
      .select()
      .from(personProjectMemberships)
      .where(eq(personProjectMemberships.projectId, project.id))
      .all();
    const memberMap = new Map<
      string,
      { name: string; org: string; roleType: string; relationLabel: string; redlines: string[] }
    >();
    for (const m of existingMems) {
      const prof = existingPeopleAll.find((p) => p.id === m.personId);
      if (prof) {
        memberMap.set(prof.id, {
          name: prof.name,
          org: prof.org,
          roleType: m.roleType,
          relationLabel: m.relationLabel,
          redlines: prof.redlines,
        });
      }
    }
    for (const vp of validatedPeople) {
      memberMap.set(vp.id, {
        name: vp.name,
        org: vp.org,
        roleType: vp.roleType,
        relationLabel: vp.relationLabel,
        redlines: vp.redlines,
      });
    }
    const hasAnyRedlines =
      [...memberMap.values()].some((m) => m.redlines.length > 0) ||
      validatedPeople.some((vp) => vp.mustNotMention.length > 0);
    if (existingPeopleOverview || memberMap.size >= 2 || hasAnyRedlines) {
      const renderedPeople = renderBlockedPeopleOverviewMarkdown({
        project,
        notePath: peopleOverviewPath,
        members: [...memberMap.values()],
        allowOverwriteLockedBlockIds: grouped.allowOverwriteLockedBlockIds,
      });
      pushCandidateFile({
        logicalPath: peopleOverviewPath,
        category: "projects",
        moduleKey: "people",
        title: "03-涉及人员与口径红线",
        projectId: project.id,
        personId: null,
        content: renderedPeople.markdown,
        blocks: renderedPeople.blocks,
        tags: ["人物关系", "口径红线", ...(project.code ? [project.code] : [])],
      });
    }
  }

  if (validatedFacts.length > 0 || params.forcePublishCandidate) {
    const renderedFacts = renderBlockedFactsMarkdown({
      linkedPeople: enabled
        ? new Set([
            ...validatedPeople.map((p) => p.name),
            ...existingPeopleAll
              .filter((p) => p.linkedProjects.some((l) => l.projectId === project.id))
              .map((p) => p.name),
          ])
        : undefined,
      project,
      notePath: factsPath,
      facts: mergedFacts,
      materials,
      allowOverwriteLockedBlockIds: grouped.allowOverwriteLockedBlockIds,
    });
    pushCandidateFile({
      logicalPath: factsPath,
      category: "projects",
      moduleKey: "facts",
      title: "04-对话历史与事实索引",
      projectId: project.id,
      personId: null,
      content: renderedFacts.markdown,
      blocks: renderedFacts.blocks,
      tags: ["对话历史", "事实索引", "溯源", ...(project.code ? [project.code] : [])],
    });
  }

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
    const renderedPerson = renderBlockedPersonMarkdown({
      projectId: project.id,
      person,
      linkedProjects,
      allowOverwriteLockedBlockIds: grouped.allowOverwriteLockedBlockIds,
    });
    pushCandidateFile({
      logicalPath: person.notePath,
      category: "people",
      moduleKey: "person",
      title: person.name,
      projectId: project.id,
      personId: person.id,
      content: renderedPerson.markdown,
      blocks: renderedPerson.blocks,
      tags: ["人物档案", person.roleType, ...(project.code ? [project.code] : [])],
    });
  }

  const validTargets = new Set<string>([
    project.code,
    project.name,
    project.id,
    ...validatedPeople.map((p) => p.name),
    ...existingPeopleAll.map((p) => p.name),
  ]);
  const approvedPersonNames = new Set<string>([
    ...validatedPeople.map((p) => p.name),
    ...existingPeopleAll.map((p) => p.name),
  ]);
  for (const vf of validatedFacts) {
    vf.relatedPeople = vf.relatedPeople.filter((rp) => approvedPersonNames.has(rp));
  }
  for (const cf of candidateFiles) {
    const linked = cf.meta.personId
      ? existingPeopleAll.find((p) => p.id === cf.meta.personId)?.linkedProjects
      : [];
    for (const wl of cf.wikilinks) {
      if (
        cf.meta.personId &&
        linked?.some(
          (l) =>
            !l.isCrossProject &&
            l.projectCode === wl &&
            db
              .select({ id: projects.id })
              .from(personProjectMemberships)
              .innerJoin(projects, eq(projects.id, personProjectMemberships.projectId))
              .where(
                and(
                  eq(personProjectMemberships.personId, cf.meta.personId as string),
                  eq(projects.id, l.projectId),
                  eq(projects.code, wl),
                ),
              )
              .get(),
        )
      )
        continue;
      if (!validTargets.has(wl)) {
        errors.push(`发现未解析的双向链接 [[${wl}]] 于 ${cf.meta.logicalPath}`);
      }
    }
  }
  return { errors, candidateFiles, projectSummary, projectStage };
}
