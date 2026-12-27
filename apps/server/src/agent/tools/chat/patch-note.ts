import { defineTool } from "@deepseek-ai/dsh-tools";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";
import { type StructuredVaultPatch, applyVaultPatch } from "../../../vault/vault-manager.js";
import { toLosslessJson } from "../json.js";
import type { ChatToolContext } from "./context.js";

export function createVaultPatchNoteTool({
  project,
  onTrace,
  onNoteChange,
  onPeopleChange,
}: ChatToolContext) {
  return defineTool({
    name: "vault_patch_note",
    description:
      "精准修订 Vault Markdown 笔记或结构化知识库（自动运行红线 Verifier 门禁并写入修订历史）。",
    parameters: {
      notePath: {
        type: "string",
        required: true,
        description: "目标 Vault 笔记路径，如 projects/CT-26114-yanhu/02-项目进展与快照.md",
      },
      operation: {
        type: "string",
        enum: ["replace_text", "append_section"],
        description: "纯文本修改方式，默认为 replace_text",
      },
      oldText: { type: "string", description: "replace_text 时要替换的原文片段（必须精确匹配）" },
      newText: { type: "string", description: "新文本内容" },
      structuredPatch: {
        type: "json",
        description:
          "可选的结构化纠错对象：{ updateDraft?: { draftIdOrRecipient, newContent, newTitle? }, resolveMissingParam?: string, upsertMissingParam?: { paramName, whyCritical, askWhom, blockingStep }, updateProjectStage?: string, updateBudgetStatus?: string, updatePerson?: { nameOrSlug, stance?, addConcern?, addRedline? } }",
      },
      reason: { type: "string", required: true, description: "简明说明本次修订原因" },
    },
    output: {
      schema: { type: "json" },
      render: (_args, val) => [{ type: "text", text: JSON.stringify(val, null, 2) }],
    },
    async execute(args, exec): Promise<JsonValue> {
      exec.signal.throwIfAborted();
      onTrace({
        type: "tool_call",
        toolName: "vault_patch_note",
        summary: `更新档案：${args.notePath}（${args.reason}）`,
        timestamp: Date.now(),
      });

      const structured =
        args.structuredPatch &&
        typeof args.structuredPatch === "object" &&
        !Array.isArray(args.structuredPatch)
          ? (args.structuredPatch as unknown as StructuredVaultPatch)
          : undefined;

      const res = applyVaultPatch({
        projectId: project.id,
        notePath: args.notePath,
        operation: args.operation,
        oldText: args.oldText,
        newText: args.newText,
        structuredPatch: structured,
        source: "agent_patch",
        reason: args.reason,
      });

      if (res.policyBlocked) {
        onTrace({
          type: "policy_check",
          draftId: args.notePath,
          recipient: "口径红线拦截",
          passed: false,
          violations: res.violations,
          autoRevised: false,
          timestamp: Date.now(),
        });
        onTrace({
          type: "tool_result",
          toolName: "vault_patch_note",
          summary: `红线检查拦下 ${res.violations.length} 处问题，未写入`,
          timestamp: Date.now(),
        });
        return toLosslessJson({
          ok: false,
          policyBlocked: true,
          violations: res.violations,
          instruction: "请消除违规内容后重试，或向用户说明触碰了哪条红线。",
        });
      }

      if (!res.ok) {
        onTrace({
          type: "tool_result",
          toolName: "vault_patch_note",
          summary: `修订失败：${res.error ?? "未知错误"}`,
          timestamp: Date.now(),
        });
        return toLosslessJson({ ok: false, error: res.error ?? "修订失败" });
      }

      onNoteChange({
        notePath: res.note?.path ?? args.notePath,
        action: "patched",
        summary: args.reason,
      });
      if (res.affectedPeople.length > 0) {
        onPeopleChange(res.affectedPeople);
      }

      onTrace({
        type: "tool_result",
        toolName: "vault_patch_note",
        summary: `已更新「${res.note?.path ?? args.notePath}」（v${res.note?.version ?? 1}）`,
        timestamp: Date.now(),
      });

      return toLosslessJson({
        ok: true,
        notePath: res.note?.path ?? args.notePath,
        version: res.note?.version ?? null,
        revisionId: res.revision?.id ?? null,
        affectedPeople: res.affectedPeople,
      });
    },
  });
}
