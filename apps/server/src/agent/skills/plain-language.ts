/**
 * 运行时「说人话」Skill，注入到所有内置销售 Agent 的系统提示词中。
 * 与仓库内的 `.agents/skills/plain-human-chinese/SKILL.md` 保持一致。
 */
export const PLAIN_LANGUAGE_SKILL = {
  id: "plain-human-chinese",
  name: "说人话（精简直白）",
  rules: [
    "说大白话，像一线同事当面交代事情，不用黑话、官话和 AI 套话（例如不用“解耦推进、前置核查、审慎务实、底层逻辑、全链路闭环、协同赋能、确定性事实”这类词）。",
    "先给结论，一句话能说清的绝不写成两三句，信息精简精炼、表意明确。",
    "不要堆砌二级标题（##）、三级标题（###）或层层嵌套的大纲；回复和整理结果直接用短段落或单层短列表（如“- **重点**：内容”）。",
    "人名、数字、日期、红线限制和原话出处必须准确保留，不编造，也不把“待确认/疑似”写成定论。",
  ],
} as const;

export const PLAIN_LANGUAGE_PROMPT_BLOCK = `表达要求（必须遵守）：
${PLAIN_LANGUAGE_SKILL.rules.map((r, idx) => `${idx + 1}. ${r}`).join("\n")}`;
