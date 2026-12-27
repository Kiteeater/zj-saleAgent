import { ArchiveExtractionOutputSchema } from "@cangting/shared";
import { defineTool } from "@deepseek-ai/dsh-tools";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";
import { attentionEnabled } from "../../../vault/impact-planner.js";
import { toLosslessJson } from "../json.js";
import type { ArchiveToolContext } from "./context.js";

export function createCommitExtractionTool({
  project,
  materials,
  onTrace,
  onCommitted,
}: ArchiveToolContext) {
  const allowedMaterials = new Map(materials.map((m) => [m.id, m]));
  return defineTool({
    name: "commit_archive_extraction",
    description:
      "提交结构化归档提取结果（confidence、projectSummary、projectStage、people、facts）。每条 evidence.quote 必须逐字出现在本次原件中。",
    parameters: {
      extraction: {
        type: "json",
        required: true,
        description: `{ confidence: 'high'|'medium'|'low', reason: string, projectSummary?: string, projectStage?: string, people: [{ name, aliases?, org?, roleType('owner_decision'|'owner_ops'|'channel_partner'|'internal'|'sales'), relationLabel?, stance?, coreConcerns?, redlines?, mustNotMention?, evidence: [{ materialId, materialTitle, quote, speaker?, timestamp?, paragraphIndex?, sheetName?, cellRef?, occurrenceIndex? }] }], facts: [{ subject, predicate, value, commitment?: {owner, targetParty, side(我方|客户|内部|待确认), deadline}, category('confirmed_fact'|'conflict_ruling'|'redline_rule'|'capability_boundary'|${attentionEnabled(project.id) ? "'missing_param'|" : ""}'confirmed_action'|'asr_correction'), status('verified'|'inferred'|'pending'|'disputed'), title, statement, severity('critical'|'high'|'medium'|'normal'), relatedPeople: string[], evidence: [{ materialId, materialTitle, quote, speaker?, timestamp?, paragraphIndex?, sheetName?, cellRef?, occurrenceIndex? }] }] }`,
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
        toolName: "commit_archive_extraction",
        summary: "校验并提交提取的人物与事实",
        timestamp: Date.now(),
      });

      const parsed = ArchiveExtractionOutputSchema.safeParse(args.extraction);
      if (!parsed.success) {
        const errors = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
        onTrace({
          type: "tool_result",
          toolName: "commit_archive_extraction",
          summary: `Schema 校验未通过（${errors.length} 处）`,
          timestamp: Date.now(),
        });
        return toLosslessJson({
          ok: false,
          errors,
          instruction: "请修复字段格式后重新调用 commit_archive_extraction。",
        });
      }

      const verbatimErrors: string[] = [];
      if (parsed.data.confidence !== "low") {
        const allowedList = [...allowedMaterials.keys()].join(", ");
        for (const f of parsed.data.facts) {
          for (const ev of f.evidence) {
            const mat = allowedMaterials.get(ev.materialId);
            if (!mat) {
              verbatimErrors.push(`事实「${f.title}」的 materialId 必须属于 [${allowedList}]`);
            } else if (!mat.content.includes(ev.quote.trim())) {
              verbatimErrors.push(
                `事实「${f.title}」的引文「${ev.quote}」未逐字出现在原件 ${mat.id} 中`,
              );
            }
          }
        }
        for (const p of parsed.data.people) {
          for (const ev of p.evidence) {
            const mat = allowedMaterials.get(ev.materialId);
            if (!mat) {
              verbatimErrors.push(`人物「${p.name}」的 materialId 必须属于 [${allowedList}]`);
            } else if (!mat.content.includes(ev.quote.trim())) {
              verbatimErrors.push(
                `人物「${p.name}」的引文「${ev.quote}」未逐字出现在原件 ${mat.id} 中`,
              );
            }
          }
        }
      }

      if (verbatimErrors.length > 0) {
        onTrace({
          type: "tool_result",
          toolName: "commit_archive_extraction",
          summary: `逐字匹配未通过（${verbatimErrors.length} 处），要求模型修正`,
          timestamp: Date.now(),
        });
        return toLosslessJson({
          ok: false,
          errors: verbatimErrors,
          instruction:
            "请严格复制原件中的连续原句作为 quote 后重新调用 commit_archive_extraction。",
        });
      }

      onCommitted(parsed.data);
      onTrace({
        type: "tool_result",
        toolName: "commit_archive_extraction",
        summary: `已接收 ${parsed.data.facts.length} 条事实与 ${parsed.data.people.length} 位人物`,
        timestamp: Date.now(),
      });
      return toLosslessJson({
        ok: true,
        facts: parsed.data.facts.length,
        people: parsed.data.people.length,
      });
    },
  });
}
