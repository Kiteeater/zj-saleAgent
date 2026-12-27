import type { PersonProjectLink } from "@cangting/shared";
import type { MaterialRow, ProjectRow } from "../../../db/schema.js";
import type { ValidatedFactChange, ValidatedPersonChange } from "./types.js";

export function renderMinimalBackgroundMarkdown(params: {
  project: ProjectRow;
  summary: string;
  stage: string;
  facts: ValidatedFactChange[];
  people: ValidatedPersonChange[];
}): string {
  const codeLabel = params.project.code ? `（${params.project.code}）` : "";
  const peopleLinks =
    params.people.length > 0 ? params.people.map((p) => `[[${p.name}]]`).join("、") : "暂无";
  const factLines = params.facts
    .map((f) => {
      const firstAnchor = f.anchors[0];
      const meta = [firstAnchor?.speaker, firstAnchor?.timestamp].filter(Boolean).join(" ");
      return `- **${f.title}**：${f.statement}${meta ? `（${meta}）` : ""}`;
    })
    .join("\n");

  return `---
title: ${params.project.code ? `${params.project.code} ` : ""}项目背景与边界
project_id: ${params.project.id}
project_code: ${params.project.code}
stage: ${JSON.stringify(params.stage)}
tags: ${JSON.stringify(["项目背景", "能力边界", ...(params.project.code ? [params.project.code] : [])])}
---

# ${params.project.name}${codeLabel}— 项目背景与边界

> 业主：${params.project.ownerOrg || "待补充"} · 代理：${params.project.channelOrg ?? "待补充"} · 相关人员：${peopleLinks}

**现状摘要**
${params.summary}

- **当前阶段**：${params.stage || "待确认"}

**已核实要点**
${factLines || "- 暂无"}
`;
}

export function renderMinimalFactsMarkdown(params: {
  project: ProjectRow;
  facts: ValidatedFactChange[];
  materials: MaterialRow[];
  linkedPeople?: Set<string>;
}): string {
  const codeLabel = params.project.code ? `（${params.project.code}）` : "";
  const factBlocks = params.facts
    .map((f) => {
      const anchorLines = f.anchors
        .map((a) => {
          const ref = `[锚点: ${a.materialId}#L${a.lineStart ?? 1}]`;
          return `  - ${ref} ${a.speaker ? a.speaker : ""}${a.timestamp ? ` (${a.timestamp})` : ""}：「${a.quote}」`;
        })
        .join("\n");
      const peopleText =
        f.relatedPeople.length > 0
          ? `（涉及：${f.relatedPeople.map((p) => (params.linkedPeople && !params.linkedPeople.has(p) ? p : `[[${p}]]`)).join(" ")}）`
          : "";
      return `- **${f.title}**：${f.statement}${peopleText}\n${anchorLines}`;
    })
    .join("\n");

  const materialLines = params.materials
    .map(
      (m) =>
        `- \`${m.id}\` **${m.title}**（${m.type}｜${m.sourceAuthor}｜${m.recordedAt}｜${m.content.length}字）`,
    )
    .join("\n");

  return `---
title: ${params.project.code ? `${params.project.code} ` : ""}对话历史与事实索引
project_id: ${params.project.id}
project_code: ${params.project.code}
tags: ${JSON.stringify(["对话历史", "事实索引", "溯源", ...(params.project.code ? [params.project.code] : [])])}
---

# ${params.project.name}${codeLabel}— 对话历史与事实索引

**核实记录（对应原话）**
${factBlocks || "- 暂无记录"}

**原始材料**
${materialLines || "- 暂无材料"}
`;
}

export function renderMinimalPersonMarkdown(params: {
  person: ValidatedPersonChange;
  linkedProjects: PersonProjectLink[];
}): string {
  const { person, linkedProjects } = params;
  const quoteLines = person.anchors
    .map(
      (a) =>
        `- [${a.materialId}#L${a.lineStart ?? 1}]${a.timestamp ? ` ${a.timestamp}` : ""}：「${a.quote}」`,
    )
    .join("\n");

  return `---
name: ${JSON.stringify(person.name)}
slug: ${person.slug}
org: ${JSON.stringify(person.org)}
role: ${person.roleType}
unread: true
redline_alert: ${person.redlines.length > 0}
projects: ${JSON.stringify(linkedProjects.map((p) => p.projectCode || p.projectId))}
tags: ${JSON.stringify(["人物档案", person.roleType, ...linkedProjects.map((p) => p.projectCode || p.projectId)])}
---

# ${person.name}

- **单位**：${person.org || "待补充"}
- **角色**：\`${person.roleType}\`
- **常用称呼**：${person.aliases.join("、") || person.name}
- **状态**：🔵 有新消息${person.redlines.length > 0 ? " · 🔴 有红线提醒" : ""}
- **最新动态**：${person.unreadSummary}

**态度与立场**
${person.stance || "待补充"}

**最在意的事**
${person.coreConcerns.length > 0 ? person.coreConcerns.map((c) => `- ${c}`).join("\n") : "- 暂无"}

**关联项目**
${linkedProjects
  .map((lp) => `- [[${lp.projectCode || lp.projectName}]] ${lp.projectName} — ${lp.relationLabel}`)
  .join("\n")}

**原话出处**
${quoteLines || "- 暂无"}
`;
}
