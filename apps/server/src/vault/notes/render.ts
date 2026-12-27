import type {
  DeterministicFactItem,
  IsolatedDraftItem,
  KnowledgeVault,
  PersonProfile,
} from "@cangting/shared";
import type { AgentRunRow, MaterialRow, ProjectRow } from "../../db/schema.js";
import { CANGTING_HANDBOOK } from "../cangting-policy.js";
import { resolveCanonicalPersonIdentity } from "../people/identity.js";

function toYamlStringArray(values: string[]): string {
  if (values.length === 0) return "[]";
  return `[${values.map((v) => JSON.stringify(v)).join(", ")}]`;
}

export function renderHandbookMarkdown(): string {
  const { product, internalWorkflowRules, glossary } = CANGTING_HANDBOOK;
  return `---
title: 沧汀水下科技「汐眼 S2」产品与内部规则
category: rules
tags: ["规则手册", "汐眼S2", "红线边界"]
---

# 沧汀水下科技「汐眼 S2」产品与内部规则

**产品与标准配置**
- **型号**：${product.name}（${product.category}）
- **标准包**：${product.standardPackage.join("、")}
- **标准能力**：${product.standardCapabilities.join("、")}
- **选配项**：${product.optionalAddons.join("；")}

**内部规则与红线**
${internalWorkflowRules.map((r, i) => `${i + 1}. **${r.title}**（\`${r.ruleId}\`）：${r.rule}`).join("\n")}

**常见错词对照**
| 标准说法 | 常见误听/别名 | 意思 |
| --- | --- | --- |
${glossary.map((g) => `| ${g.term} | ${g.asrVariants.join("、") || "—"} | ${g.meaning} |`).join("\n")}
`;
}

export function renderProjectBackgroundNote(project: ProjectRow, vault: KnowledgeVault): string {
  const boundaryLabel = {
    standard_s2: "S2 标准包可做",
    engineering_schedule: "需工程排期",
    rd_evaluation: "超标配 · 需研发评估",
    out_of_scope: "超出范围",
  } as const;

  const peopleLinks = vault.stakeholderProtocol.stakeholders
    .map((s) => `[[${resolveCanonicalPersonIdentity(s.name).name}]]`)
    .join("、");

  return `---
title: ${project.code} 项目背景与边界
project_id: ${project.id}
project_code: ${project.code}
stage: ${JSON.stringify(vault.truthReconciliation.projectStage)}
tags: ["项目背景", "能力边界", "${project.code}"]
---

# ${project.name}（${project.code}）— 项目背景与边界

> 业主：${project.ownerOrg} · 代理：${project.channelOrg ?? "直签"} · 销售：[[${project.salesRep}]] · 相关人员：${peopleLinks}

**现状摘要**
${vault.truthReconciliation.summary}

- **当前阶段**：${vault.truthReconciliation.projectStage}
- **预算情况**：${vault.truthReconciliation.budgetStatus}
- **时间安排**：${vault.truthReconciliation.timelineOverview}

**能力边界**
| 客户说法 | 大白话意思 | 能不能做 | 找谁处理 | 说明 |
| --- | --- | --- | --- | --- |
${vault.techBoundary.capabilityItems
  .map(
    (c) =>
      `| ${c.customerPhrase.replace(/\|/g, "\\|")} | ${c.plainTranslation.replace(/\|/g, "\\|")} | ${boundaryLabel[c.boundaryStatus]} | ${c.ownerDept} | ${c.explanation.replace(/\|/g, "\\|")} |`,
  )
  .join("\n")}

**错词纠正**
| 原误词 | 正确说法 | 说明 |
| --- | --- | --- |
${vault.techBoundary.asrCorrections
  .map((a) => `| ${a.wrongTerm} | ${a.correctTerm} | ${a.context.replace(/\|/g, "\\|")} |`)
  .join("\n")}

**混进来的其他项目**
${
  vault.truthReconciliation.crossProjectNoise.length === 0
    ? "- 暂无"
    : vault.truthReconciliation.crossProjectNoise
        .map((n) => `- **${n.title}**（属于 ${n.relatedProject}）— ${n.actionNote}`)
        .join("\n")
}
`;
}

export function renderProjectProgressNote(
  project: ProjectRow,
  vault: KnowledgeVault,
  runs: AgentRunRow[],
): string {
  const snapshotLines =
    runs.length === 0
      ? ["- 暂无历史记录"]
      : runs.slice(0, 12).map((r) => {
          const dt = new Date(r.createdAt).toLocaleString("zh-CN", {
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            hour12: false,
          });
          const diffBrief =
            r.diffSummary.filter((d) => d.changeType !== "unchanged").length > 0
              ? r.diffSummary
                  .filter((d) => d.changeType !== "unchanged")
                  .map((d) => `${d.cardTitle}：${d.summary}`)
                  .join("；")
              : "初始版本/无变化";
          return `- \`${dt}\` [${r.modelName}] ${r.triggerReason} — ${diffBrief}`;
        });

  return `---
title: ${project.code} 项目进展与快照
project_id: ${project.id}
project_code: ${project.code}
stage: ${JSON.stringify(vault.truthReconciliation.projectStage)}
tags: ["项目进展", "快照", "草稿", "${project.code}"]
---

# ${project.name}（${project.code}）— 项目进展与快照

**当前状态**
- **阶段**：${vault.truthReconciliation.projectStage}
- **预算情况**：${vault.truthReconciliation.budgetStatus}
- **时间安排**：${vault.truthReconciliation.timelineOverview}

**下一步待办**
${vault.actionRoadmap.actions
  .map(
    (a) =>
      `- [${a.completed ? "x" : " "}] **[${a.deadline}]** ${a.title}（负责人：[[${resolveCanonicalPersonIdentity(a.owner).name}]] · 对接：${a.targetParty}）\n  - ${a.details}`,
  )
  .join("\n")}

**沟通草稿（按对象分开）**
${vault.isolatedDrafts.drafts
  .map(
    (d) =>
      `**${d.title}**（发给：${d.recipient}｜${d.policyCheck.passed ? "✅ 红线检查通过" : `⚠️ 违规：${d.policyCheck.violationsFound.join("；")}`}）
目的：${d.purpose}

\`\`\`text
${d.content}
\`\`\`
`,
  )
  .join("\n")}

**历史记录**
${snapshotLines.join("\n")}
`;
}

export function renderProjectPeopleNote(project: ProjectRow, vault: KnowledgeVault): string {
  return `---
title: ${project.code} 涉及人员与沟通红线
project_id: ${project.id}
project_code: ${project.code}
tags: ["人物关系", "口径红线", "${project.code}"]
---

# ${project.name}（${project.code}）— 涉及人员与沟通红线

**相关人员**
- [[林可]]（沧汀水下科技 · 经办销售）：负责现场对接、拉通内部研发和分开沟通
${vault.stakeholderProtocol.stakeholders
  .map((s) => {
    const id = resolveCanonicalPersonIdentity(s.name);
    return `- [[${id.name}]]（${s.org} · ${s.roleType}${s.speakerAlias ? ` · 录音代号：${s.speakerAlias}` : ""}）\n  - 态度：${s.stance}\n  - 最在意：${s.coreConcerns.join("；")}`;
  })
  .join("\n")}

**不能说的话（沟通红线）**
| 对象 | 级别 | 规则 | 禁用词 | 正确做法 |
| --- | --- | --- | --- | --- |
${vault.stakeholderProtocol.communicationRedlines
  .map(
    (r) =>
      `| ${r.targetAudience} | ${r.severity} | ${r.rule.replace(/\|/g, "\\|")} | ${r.mustNotMention.join("、")} | ${r.mustDo.join("；")} |`,
  )
  .join("\n")}
`;
}

export function renderProjectFactsNote(
  project: ProjectRow,
  materials: MaterialRow[],
  facts: DeterministicFactItem[],
): string {
  const categoryName = {
    confirmed_fact: "核实事实",
    conflict_ruling: "新旧冲突",
    redline_rule: "沟通红线",
    capability_boundary: "能力边界",
    missing_param: "待补信息",
    confirmed_action: "确认待办",
    asr_correction: "错字纠正",
  } as const;

  return `---
title: ${project.code} 对话历史与事实索引
project_id: ${project.id}
project_code: ${project.code}
tags: ["对话历史", "事实索引", "溯源", "${project.code}"]
---

# ${project.name}（${project.code}）— 对话历史与事实索引

**核实记录（对应原话）**
${facts
  .map((f) => {
    const anchorLines = f.anchors
      .map((a) => {
        const ref =
          a.matched && a.lineStart
            ? `[锚点: ${a.materialId}#L${a.lineStart}]`
            : `[锚点: ${a.materialId}#未匹配]`;
        return `  - ${ref} ${a.speaker ? `${a.speaker}` : ""}${a.timestamp ? ` (${a.timestamp})` : ""}：「${a.quote}」`;
      })
      .join("\n");
    const people = f.relatedPeople.map((p) => `[[${p}]]`).join(" ");
    return `- **${f.title}**（${categoryName[f.category]}）：${f.statement}${people ? `（涉及：${people}）` : ""}\n${anchorLines}`;
  })
  .join("\n")}

**原始材料**
${materials
  .map(
    (m) =>
      `- \`${m.id}\` **${m.title}**（${m.type}｜${m.sourceAuthor}｜${m.recordedAt}｜${m.content.length}字${m.isUserAdded ? "｜新增" : ""}）`,
  )
  .join("\n")}
`;
}

export function renderPersonNote(params: {
  person: PersonProfile;
  relatedDrafts: IsolatedDraftItem[];
}): string {
  const { person, relatedDrafts } = params;
  return `---
name: ${JSON.stringify(person.name)}
slug: ${person.slug}
org: ${JSON.stringify(person.org)}
role: ${person.roleType}
unread: ${person.hasUnreadUpdate}
redline_alert: ${person.hasRedlineAlert}
projects: ${toYamlStringArray(person.linkedProjects.map((p) => p.projectCode))}
tags: ${toYamlStringArray(["人物档案", person.roleType, ...person.linkedProjects.map((p) => p.projectCode)])}
---

# ${person.name}

- **单位**：${person.org}
- **角色**：\`${person.roleType}\`
- **常用称呼**：${person.aliases.join("、")}
- **状态**：${person.hasUnreadUpdate ? "🔵 有新消息" : "⚪ 已看"}${person.hasRedlineAlert ? " · 🔴 有红线提醒" : ""}
${person.unreadSummary ? `- **最新动态**：${person.unreadSummary}` : ""}

**态度与立场**
${person.stance}

**最在意的事**
${person.coreConcerns.map((c) => `- ${c}`).join("\n") || "- 暂无"}

**关联项目**
${person.linkedProjects
  .map(
    (p) =>
      `- [[${p.projectCode}]] ${p.projectName} — ${p.relationLabel}${p.isCrossProject ? "（其他项目）" : ""}`,
  )
  .join("\n")}

**不能说的话**
${person.redlines.length > 0 ? person.redlines.map((r) => `- 🔴 ${r}`).join("\n") : "- 暂无"}
${person.mustNotMention.length > 0 ? `\n禁用词：${person.mustNotMention.join("、")}` : ""}

${
  relatedDrafts.length > 0
    ? `**发给他的草稿**\n${relatedDrafts
        .map(
          (d) =>
            `**${d.title}**（${d.policyCheck.passed ? "✅ 合规通过" : `⚠️ ${d.policyCheck.violationsFound.join("；")}`}）\n\n\`\`\`text\n${d.content}\n\`\`\``,
        )
        .join("\n\n")}`
    : ""
}
`;
}
