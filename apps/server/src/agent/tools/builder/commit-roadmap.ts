import { ActionRoadmapPayloadSchema, TechBoundaryPayloadSchema } from "@cangting/shared";
import { defineTool } from "@deepseek-ai/dsh-tools";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";
import type { BuilderToolContext } from "./context.js";

export function createCommitTechAndRoadmapTool({ state, onTrace }: BuilderToolContext) {
  return defineTool({
    name: "commit_tech_and_roadmap",
    description: "提交【卡片3：技术转译与能力边界卡】和【卡片4：分阶段推进路线卡】到知识卡片仓库。",
    parameters: {
      techBoundary: {
        type: "json",
        required: true,
        description:
          "对象：{ asrCorrections: [{ wrongTerm, correctTerm, context, evidence }], capabilityItems: [{ id, customerPhrase, plainTranslation, boundaryStatus('standard_s2'|'engineering_schedule'|'rd_evaluation'|'out_of_scope'), ownerDept, explanation, evidence }], missingParameters: [{ id, paramName, whyCritical, askWhom, blockingStep, evidence }] }",
      },
      actionRoadmap: {
        type: "json",
        required: true,
        description:
          "对象：{ actions: [{ id, title, owner, targetParty, side(我方|客户|内部|待确认), deadline(保留原话，人名或时间不明确填待确认), urgency('urgent'|'high'|'normal'), dependsOn?, category('internal_align'|'owner_delivery'|'channel_sync'|'cross_project'), details, completed: false, evidence }] }",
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
        toolName: "commit_tech_and_roadmap",
        summary: "整理技术边界、缺项和下一步待办",
        timestamp: Date.now(),
      });

      const techParsed = TechBoundaryPayloadSchema.safeParse(args.techBoundary);
      const roadParsed = ActionRoadmapPayloadSchema.safeParse(args.actionRoadmap);

      if (!techParsed.success || !roadParsed.success) {
        const errors = [
          ...(techParsed.success
            ? []
            : techParsed.error.issues.map((i) => `techBoundary.${i.path.join(".")}: ${i.message}`)),
          ...(roadParsed.success
            ? []
            : roadParsed.error.issues.map(
                (i) => `actionRoadmap.${i.path.join(".")}: ${i.message}`,
              )),
        ];
        onTrace({
          type: "tool_result",
          toolName: "commit_tech_and_roadmap",
          summary: `Schema 校验未通过（${errors.length}处），打回模型自修正`,
          timestamp: Date.now(),
        });
        return { ok: false, errors, instruction: "请修复以上字段格式错误并重新调用。" };
      }

      state.techBoundary = techParsed.data;
      state.actionRoadmap = roadParsed.data;

      onTrace({
        type: "stage",
        stage: "tech_and_roadmap",
        title: "整理技术边界与待办",
        status: "done",
        detail: `纠正 ${techParsed.data.asrCorrections.length} 处错词，列出 ${techParsed.data.capabilityItems.length} 项边界判断、${techParsed.data.missingParameters.length} 项待补参数、${roadParsed.data.actions.length} 项待办`,
        timestamp: Date.now(),
      });

      return {
        ok: true,
        committed: {
          asrCorrections: techParsed.data.asrCorrections.length,
          capabilityItems: techParsed.data.capabilityItems.length,
          missingParameters: techParsed.data.missingParameters.length,
          actions: roadParsed.data.actions.length,
        },
      };
    },
  });
}
