import {
  StakeholderProtocolPayloadSchema,
  TruthReconciliationPayloadSchema,
} from "@cangting/shared";
import { defineTool } from "@deepseek-ai/dsh-tools";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";
import type { BuilderToolContext } from "./context.js";

export function createCommitTruthAndStakeholdersTool({ state, onTrace }: BuilderToolContext) {
  return defineTool({
    name: "commit_truth_and_stakeholders",
    description:
      "提交【卡片1：项目真相与冲突对账卡】和【卡片2：人物立场与口径红线卡】到知识卡片仓库。必须严格遵循 JSON Schema 并附带真实 materialId 与原文逐字引用。",
    parameters: {
      truthReconciliation: {
        type: "json",
        required: true,
        description:
          "对象：{ summary, projectStage, budgetStatus, timelineOverview, conflicts: [{ id, field, oldValue, newValue, severity('high'|'medium'|'low'), explanation, evidence: [{ materialId, materialTitle, quote, speaker?, timestamp? }] }], crossProjectNoise: [{ id, title, relatedProject, actionNote, evidence }] }",
      },
      stakeholderProtocol: {
        type: "json",
        required: true,
        description:
          "对象：{ stakeholders: [{ id, name, speakerAlias?, org, roleType('owner_decision'|'owner_ops'|'channel_partner'|'internal'|'sales'), stance, coreConcerns: string[], evidence }], communicationRedlines: [{ id, targetAudience('owner'|'channel_partner'|'internal'|'all'), rule, mustNotMention: string[], mustDo: string[], reason, severity('critical'|'high'), evidence }] }",
      },
    },
    output: {
      schema: { type: "json" },
      render: (_args, val) => [{ type: "text", text: JSON.stringify(val, null, 2) }],
    },
    async execute(args, exec): Promise<JsonValue> {
      exec.signal.throwIfAborted();
      onTrace({
        type: "tool_call",
        toolName: "commit_truth_and_stakeholders",
        summary: "整理项目现状、冲突、相关人员与红线",
        timestamp: Date.now(),
      });

      const truthParsed = TruthReconciliationPayloadSchema.safeParse(args.truthReconciliation);
      const stParsed = StakeholderProtocolPayloadSchema.safeParse(args.stakeholderProtocol);

      if (!truthParsed.success || !stParsed.success) {
        const errors = [
          ...(truthParsed.success
            ? []
            : truthParsed.error.issues.map(
                (i) => `truthReconciliation.${i.path.join(".")}: ${i.message}`,
              )),
          ...(stParsed.success
            ? []
            : stParsed.error.issues.map(
                (i) => `stakeholderProtocol.${i.path.join(".")}: ${i.message}`,
              )),
        ];
        onTrace({
          type: "tool_result",
          toolName: "commit_truth_and_stakeholders",
          summary: `Schema 校验未通过（${errors.length}处），打回模型自修正`,
          timestamp: Date.now(),
        });
        return { ok: false, errors, instruction: "请修复以上字段格式错误并重新调用。" };
      }

      state.truthReconciliation = truthParsed.data;
      state.stakeholderProtocol = stParsed.data;

      onTrace({
        type: "stage",
        stage: "reconcile",
        title: "核对现状冲突与人员红线",
        status: "done",
        detail: `发现 ${truthParsed.data.conflicts.length} 处前后矛盾、${truthParsed.data.crossProjectNoise.length} 条其他项目串台、${stParsed.data.stakeholders.length} 位相关人员、${stParsed.data.communicationRedlines.length} 条红线`,
        timestamp: Date.now(),
      });

      return {
        ok: true,
        committed: {
          conflicts: truthParsed.data.conflicts.length,
          crossProjectNoise: truthParsed.data.crossProjectNoise.length,
          stakeholders: stParsed.data.stakeholders.length,
          redlines: stParsed.data.communicationRedlines.length,
        },
      };
    },
  });
}
