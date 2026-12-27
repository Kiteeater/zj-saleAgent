import fs from "node:fs";
import path from "node:path";
import type { ChatNoteChange, ChatPersonAlertChange, KnowledgeVault } from "@cangting/shared";
import { desc, eq } from "drizzle-orm";
import { db, getVaultDir } from "../db/index.js";
import {
  type MaterialRow,
  type ProjectRow,
  agentRuns,
  peopleProfiles,
  vaultNotes,
  vaultRevisions,
} from "../db/schema.js";
import { indexProjectDerivedData } from "./derived-index.js";
import { buildDeterministicFactsWithAnchors } from "./evidence/facts.js";
import { getProjectVaultFolder } from "./notes/paths.js";
import {
  renderHandbookMarkdown,
  renderPersonNote,
  renderProjectBackgroundNote,
  renderProjectFactsNote,
  renderProjectPeopleNote,
  renderProjectProgressNote,
} from "./notes/render.js";
import { upsertVaultNote } from "./notes/write.js";
import { buildPersonProfilesForProject, getDraftsForPerson } from "./people/profiles.js";

export function syncObsidianVaultFromRun(params: {
  project: ProjectRow;
  materials: MaterialRow[];
  vault: KnowledgeVault;
  previousVault?: KnowledgeVault | null;
  newlyIngestedMaterials?: MaterialRow[];
  source: "seed" | "agent_ingest";
  resetVault?: boolean;
  skipGlobalPeopleUpsert?: boolean;
}): {
  updatedNotes: ChatNoteChange[];
  affectedPeople: ChatPersonAlertChange[];
} {
  const { project, materials, vault, source, resetVault, skipGlobalPeopleUpsert = false } = params;
  const vaultRoot = getVaultDir();

  if (resetVault) {
    const projectNotes = db
      .select()
      .from(vaultNotes)
      .where(eq(vaultNotes.projectId, project.id))
      .all();
    for (const n of projectNotes) {
      db.delete(vaultNotes).where(eq(vaultNotes.path, n.path)).run();
    }
    db.delete(vaultRevisions).where(eq(vaultRevisions.projectId, project.id)).run();
    const allPeople = db.select().from(peopleProfiles).all();
    for (const p of allPeople) {
      const onlyThisProject = p.linkedProjects.every(
        (lp) => lp.projectId === project.id || lp.isCrossProject,
      );
      if (onlyThisProject) {
        db.delete(peopleProfiles).where(eq(peopleProfiles.id, p.id)).run();
        db.delete(vaultNotes).where(eq(vaultNotes.path, p.notePath)).run();
        const diskFile = path.resolve(vaultRoot, p.notePath);
        if (fs.existsSync(diskFile)) {
          fs.rmSync(diskFile, { force: true });
        }
      }
    }
    const projDiskDir = path.resolve(vaultRoot, getProjectVaultFolder(project));
    if (fs.existsSync(projDiskDir)) {
      fs.rmSync(projDiskDir, { recursive: true, force: true });
    }
    fs.mkdirSync(vaultRoot, { recursive: true });
  }

  const existingPeopleMap = new Map(
    db
      .select()
      .from(peopleProfiles)
      .all()
      .map((p) => [p.id, p]),
  );

  const runs = db
    .select()
    .from(agentRuns)
    .where(eq(agentRuns.projectId, project.id))
    .orderBy(desc(agentRuns.createdAt))
    .limit(15)
    .all();

  const facts = buildDeterministicFactsWithAnchors(vault, materials);
  const folder = getProjectVaultFolder(project);
  const updatedNotes: ChatNoteChange[] = [];
  const summaryPrefix = source === "seed" ? "初始化生成" : "随材料整理刷新";

  const pushChange = (ch: ChatNoteChange | null) => {
    if (ch) updatedNotes.push(ch);
  };

  // 1. Rules Handbook
  pushChange(
    upsertVaultNote({
      relPath: "_rules/cangting-s2-handbook.md",
      projectId: null,
      personId: null,
      category: "rules",
      title: "沧汀「汐眼 S2」产品与协同规范",
      content: renderHandbookMarkdown(),
      tags: ["规则手册", "汐眼S2", "红线边界"],
      source,
      summary: `${summaryPrefix}产品边界与内部协同规范`,
    }),
  );

  // 2. Project 4-file vault
  pushChange(
    upsertVaultNote({
      relPath: `${folder}/01-项目背景与边界.md`,
      projectId: project.id,
      personId: null,
      category: "projects",
      title: "01-项目背景与边界",
      content: renderProjectBackgroundNote(project, vault),
      tags: ["项目背景", "能力边界", project.code],
      source,
      summary: `${summaryPrefix}项目背景、能力边界与缺失参数`,
      preserveManual: source === "agent_ingest",
    }),
  );

  pushChange(
    upsertVaultNote({
      relPath: `${folder}/02-项目进展与快照.md`,
      projectId: project.id,
      personId: null,
      category: "projects",
      title: "02-项目进展与快照",
      content: renderProjectProgressNote(project, vault, runs),
      tags: ["项目进展", "快照", "草稿", project.code],
      source,
      summary: `${summaryPrefix}项目进展、行动项、隔离草稿与历史快照`,
      preserveManual: source === "agent_ingest",
    }),
  );

  pushChange(
    upsertVaultNote({
      relPath: `${folder}/03-涉及人员.md`,
      projectId: project.id,
      personId: null,
      category: "projects",
      title: "03-涉及人员",
      content: renderProjectPeopleNote(project, vault),
      tags: ["人物关系", "口径红线", project.code],
      source,
      summary: `${summaryPrefix}涉及人员双向链接与口径红线矩阵`,
      preserveManual: source === "agent_ingest",
    }),
  );

  pushChange(
    upsertVaultNote({
      relPath: `${folder}/04-对话历史与事实索引.md`,
      projectId: project.id,
      personId: null,
      category: "projects",
      title: "04-对话历史与事实索引",
      content: renderProjectFactsNote(project, materials, facts),
      tags: ["对话历史", "事实索引", "溯源", project.code],
      source,
      summary: `${summaryPrefix} ${facts.length} 条确定性事实与原对话锚点`,
      preserveManual: source === "agent_ingest",
    }),
  );

  // 3. People Profiles + people/<slug>.md
  const affectedPeople: ChatPersonAlertChange[] = [];
  if (!skipGlobalPeopleUpsert) {
    const computedPeople = buildPersonProfilesForProject({
      project,
      vault,
      previousVault: params.previousVault,
      newlyIngestedMaterials: params.newlyIngestedMaterials,
      existingPeopleMap,
      source,
    });

    for (const person of computedPeople) {
      const existing = existingPeopleMap.get(person.id);
      if (!existing) {
        db.insert(peopleProfiles).values(person).run();
      } else {
        db.update(peopleProfiles)
          .set({
            slug: person.slug,
            name: person.name,
            aliases: person.aliases,
            org: person.org,
            roleType: person.roleType,
            stance: person.stance,
            coreConcerns: person.coreConcerns,
            redlines: person.redlines,
            mustNotMention: person.mustNotMention,
            linkedProjects: person.linkedProjects,
            notePath: person.notePath,
            hasUnreadUpdate: person.hasUnreadUpdate,
            hasRedlineAlert: person.hasRedlineAlert,
            unreadSummary: person.unreadSummary,
            updatedAt: person.updatedAt,
          })
          .where(eq(peopleProfiles.id, person.id))
          .run();
      }

      const relatedDrafts = getDraftsForPerson(vault, person);
      pushChange(
        upsertVaultNote({
          relPath: person.notePath,
          projectId: project.id,
          personId: person.id,
          category: "people",
          title: person.name,
          content: renderPersonNote({ person, relatedDrafts }),
          tags: ["人物档案", person.roleType, ...person.linkedProjects.map((p) => p.projectCode)],
          source,
          summary: `${summaryPrefix}人物档案「${person.name}」`,
          preserveManual: source === "agent_ingest",
        }),
      );

      if (
        person.hasUnreadUpdate &&
        (!existing || !existing.hasUnreadUpdate || existing.unreadSummary !== person.unreadSummary)
      ) {
        affectedPeople.push({
          personId: person.id,
          name: person.name,
          hasUnreadUpdate: person.hasUnreadUpdate,
          hasRedlineAlert: person.hasRedlineAlert,
          summary: person.unreadSummary ?? "有新动态待阅",
        });
      }
    }
  }

  try {
    indexProjectDerivedData(project.id);
  } catch {}
  return { updatedNotes, affectedPeople };
}
