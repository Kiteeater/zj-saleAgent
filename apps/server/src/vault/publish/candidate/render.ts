import type { PersonProjectLink } from "@cangting/shared";
import type { MaterialRow, ProjectRow } from "../../../db/schema.js";
import {
  type RenderedBlockOutcome,
  renderMarkdownFromControlledBlocks,
} from "../../note-blocks.js";
import type { ValidatedFactChange, ValidatedPersonChange } from "./types.js";

export function renderBlockedBackgroundMarkdown(params: {
  project: ProjectRow;
  notePath: string;
  summary: string;
  stage: string;
  facts: ValidatedFactChange[];
  people: ValidatedPersonChange[];
  allowOverwriteLockedBlockIds?: Set<string>;
}): { markdown: string; blocks: RenderedBlockOutcome[] } {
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
  const capabilityFacts = params.facts.filter(
    (f) =>
      f.category === "capability_boundary" ||
      f.category === "missing_param" ||
      /能力|边界|风险|阻塞|参数|研发|浑水|能见度|清理|声呐/.test(
        `${f.subject} ${f.predicate} ${f.title} ${f.statement}`,
      ),
  );
  const capLines = capabilityFacts.map((f) => `- **${f.title}**：${f.statement}`).join("\n");

  const frontmatter = `---
title: ${params.project.code ? `${params.project.code} ` : ""}项目背景与能力边界
project_id: ${params.project.id}
project_code: ${params.project.code}
stage: ${JSON.stringify(params.stage)}
tags: ${JSON.stringify(["项目背景", "能力边界", ...(params.project.code ? [params.project.code] : [])])}
---`;

  const headerBlock = `# ${params.project.name}${codeLabel}— 项目背景与能力边界

> 业主单位：${params.project.ownerOrg || "待补充"} · 渠道代理：${params.project.channelOrg ?? "待补充"} · 涉及人员：${peopleLinks}`;

  return renderMarkdownFromControlledBlocks({
    projectId: params.project.id,
    notePath: params.notePath,
    frontmatter,
    headerBlock,
    allowOverwriteLockedBlockIds: params.allowOverwriteLockedBlockIds,
    generatedBlocks: [
      {
        blockId: "01:overview",
        heading: "最新真相摘要",
        content: `${params.summary}\n\n- **当前阶段**：${params.stage || "待确认"}`,
      },
      {
        blockId: "01:facts",
        heading: "已核实事实要点",
        content: factLines || "- 暂无已核实事实",
      },
      {
        blockId: "01:capabilities",
        heading: "能力边界与风险提示",
        content: capLines || "- 暂无新增能力边界或缺失参数记录",
      },
    ],
  });
}

export function renderBlockedProgressMarkdown(params: {
  project: ProjectRow;
  notePath: string;
  stage: string;
  facts: ValidatedFactChange[];
  allowOverwriteLockedBlockIds?: Set<string>;
}): { markdown: string; blocks: RenderedBlockOutcome[] } {
  const codeLabel = params.project.code ? `（${params.project.code}）` : "";
  const budgetFacts = params.facts.filter((f) =>
    /预算|报价|上限|总价|金额|底价/.test(`${f.subject} ${f.predicate} ${f.title}`),
  );
  const requestFacts = params.facts.filter(
    (f) =>
      f.category === "confirmed_action" ||
      /回复|请求|推进|阶段|节点|截止|下周|周[一二三四五六日天]/.test(
        `${f.subject} ${f.predicate} ${f.title} ${f.statement}`,
      ),
  );

  const budgetContent =
    budgetFacts.length > 0
      ? budgetFacts.map((f) => `- **${f.title}**：${f.statement}`).join("\n")
      : `- **当前参考预算**：${params.project.estimatedAmount || "待补充"}`;

  const requestContent =
    requestFacts.length > 0
      ? requestFacts.map((f) => `- **${f.title}**：${f.statement}`).join("\n")
      : "- 暂无已核实请求或推进节点";

  const frontmatter = `---
title: ${params.project.code ? `${params.project.code} ` : ""}项目进展与快照
project_id: ${params.project.id}
project_code: ${params.project.code}
stage: ${JSON.stringify(params.stage)}
tags: ${JSON.stringify(["项目进展", "快照", ...(params.project.code ? [params.project.code] : [])])}
---`;

  const headerBlock = `# ${params.project.name}${codeLabel}— 项目进展与快照`;

  return renderMarkdownFromControlledBlocks({
    projectId: params.project.id,
    notePath: params.notePath,
    frontmatter,
    headerBlock,
    allowOverwriteLockedBlockIds: params.allowOverwriteLockedBlockIds,
    generatedBlocks: [
      {
        blockId: "02:stage",
        heading: "当前状态",
        content: `- **阶段**：${params.stage || "现场信息核实中"}`,
      },
      {
        blockId: "02:budget",
        heading: "预算口径",
        content: budgetContent,
      },
      {
        blockId: "02:requests",
        heading: "客户请求与推进事项",
        content: requestContent,
      },
    ],
  });
}

export function renderBlockedPeopleOverviewMarkdown(params: {
  project: ProjectRow;
  notePath: string;
  members: Array<{
    name: string;
    org: string;
    roleType: string;
    relationLabel: string;
    redlines: string[];
  }>;
  allowOverwriteLockedBlockIds?: Set<string>;
}): { markdown: string; blocks: RenderedBlockOutcome[] } {
  const codeLabel = params.project.code ? `（${params.project.code}）` : "";
  const memberLines =
    params.members.length > 0
      ? params.members
          .map(
            (m) =>
              `- [[${m.name}]]（${m.org || "待补充"} · \`${m.roleType}\`）— ${m.relationLabel}`,
          )
          .join("\n")
      : "- 暂无已确认项目关联成员";

  const redlineLines = params.members
    .flatMap((m) => m.redlines.map((r) => `- [[${m.name}]]：${r}`))
    .join("\n");

  const frontmatter = `---
title: ${params.project.code ? `${params.project.code} ` : ""}涉及人员与口径红线
project_id: ${params.project.id}
project_code: ${params.project.code}
tags: ${JSON.stringify(["人物关系", "口径红线", ...(params.project.code ? [params.project.code] : [])])}
---`;

  const headerBlock = `# ${params.project.name}${codeLabel}— 涉及人员与口径红线`;

  return renderMarkdownFromControlledBlocks({
    projectId: params.project.id,
    notePath: params.notePath,
    frontmatter,
    headerBlock,
    allowOverwriteLockedBlockIds: params.allowOverwriteLockedBlockIds,
    generatedBlocks: [
      {
        blockId: "03:members",
        heading: "项目关联成员",
        content: memberLines,
      },
      {
        blockId: "03:redlines",
        heading: "沟通红线摘要",
        content: redlineLines || "- 遵循默认分口径红线规范",
      },
    ],
  });
}

export function renderBlockedFactsMarkdown(params: {
  project: ProjectRow;
  notePath: string;
  facts: ValidatedFactChange[];
  materials: MaterialRow[];
  linkedPeople?: Set<string>;
  allowOverwriteLockedBlockIds?: Set<string>;
}): { markdown: string; blocks: RenderedBlockOutcome[] } {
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

  const frontmatter = `---
title: ${params.project.code ? `${params.project.code} ` : ""}对话历史与事实索引
project_id: ${params.project.id}
project_code: ${params.project.code}
tags: ${JSON.stringify(["对话历史", "事实索引", "溯源", ...(params.project.code ? [params.project.code] : [])])}
---`;

  const headerBlock = `# ${params.project.name}${codeLabel}— 对话历史与事实索引`;

  return renderMarkdownFromControlledBlocks({
    projectId: params.project.id,
    notePath: params.notePath,
    frontmatter,
    headerBlock,
    allowOverwriteLockedBlockIds: params.allowOverwriteLockedBlockIds,
    generatedBlocks: [
      {
        blockId: "04:facts",
        heading: "确定性关键事实（↔ 精确锚定原始对话）",
        content: factBlocks || "- 暂无事实记录",
      },
      {
        blockId: "04:materials",
        heading: "已同步原始材料目录",
        content: materialLines || "- 暂无原始材料",
      },
    ],
  });
}

export function renderBlockedPersonMarkdown(params: {
  projectId: string;
  person: ValidatedPersonChange;
  linkedProjects: PersonProjectLink[];
  allowOverwriteLockedBlockIds?: Set<string>;
}): { markdown: string; blocks: RenderedBlockOutcome[] } {
  const { person, linkedProjects } = params;
  const quoteLines = person.anchors
    .map(
      (a) =>
        `- [${a.materialId}#L${a.lineStart ?? 1}]${a.timestamp ? ` ${a.timestamp}` : ""}：「${a.quote}」`,
    )
    .join("\n");

  const frontmatter = `---
name: ${JSON.stringify(person.name)}
slug: ${person.slug}
org: ${JSON.stringify(person.org)}
role: ${person.roleType}
unread: true
redline_alert: ${person.redlines.length > 0}
projects: ${JSON.stringify(linkedProjects.map((p) => p.projectCode || p.projectId))}
tags: ${JSON.stringify(["人物档案", person.roleType, ...linkedProjects.map((p) => p.projectCode || p.projectId)])}
---`;

  const headerBlock = `# ${person.name}

- **单位**：${person.org || "待补充"}
- **角色**：\`${person.roleType}\`
- **常用称呼**：${person.aliases.join("、") || person.name}
- **状态标记**：🔵 有新信息待查阅${person.redlines.length > 0 ? " · 🔴 存在红线告警" : ""}
- **最新动态摘要**：${person.unreadSummary}`;

  return renderMarkdownFromControlledBlocks({
    projectId: params.projectId,
    notePath: person.notePath,
    frontmatter,
    headerBlock,
    allowOverwriteLockedBlockIds: params.allowOverwriteLockedBlockIds,
    generatedBlocks: [
      {
        blockId: "person:stance",
        heading: "立场判断",
        content: person.stance || "待补充",
      },
      {
        blockId: "person:concerns",
        heading: "核心关切",
        content:
          person.coreConcerns.length > 0
            ? person.coreConcerns.map((c) => `- ${c}`).join("\n")
            : "- 暂无",
      },
      {
        blockId: "person:projects",
        heading: "关联项目",
        content: linkedProjects
          .map(
            (lp) =>
              `- [[${lp.projectCode || lp.projectName}]] ${lp.projectName} — ${lp.relationLabel}`,
          )
          .join("\n"),
      },
      {
        blockId: "person:quotes",
        heading: "近期原话出处",
        content: quoteLines || "- 暂无原话引用",
      },
    ],
  });
}
