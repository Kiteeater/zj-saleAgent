import { IsolatedDraftsPayloadSchema } from "@cangting/shared";
import { defineTool } from "@deepseek-ai/dsh-tools";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";
import { verifyDraftsAgainstPolicy } from "../../../vault/cangting-policy.js";
import type { BuilderToolContext } from "./context.js";

export function createCommitAndVerifyDraftsTool({ state, onTrace }: BuilderToolContext) {
  return defineTool({
    name: "commit_and_verify_drafts",
    description:
      "提交【卡片5：分口径沟通与交付草稿卡】并自动运行【口径红线自检 Verifier】。如果任何草稿触发红线违规，本工具将拒绝提交并返回违规清单，你必须修改草稿后重新调用直至全部通过！",
    parameters: {
      drafts: {
        type: "json",
        required: true,
        description:
          "数组：[{ id, audienceType('owner'|'channel_partner'|'internal_rd'|'internal_eng'|'internal_biz'), recipient, channel('wechat'|'email'|'document'), title, purpose, content }]",
      },
    },
    output: {
      schema: { type: "json" },
      render: (_args, val) => [{ type: "text", text: JSON.stringify(val, null, 2) }],
    },
    async execute(args, exec): Promise<JsonValue> {
      exec.signal.throwIfAborted();
      state.draftRevisionAttempts += 1;

      onTrace({
        type: "tool_call",
        toolName: "commit_and_verify_drafts",
        summary: `第 ${state.draftRevisionAttempts} 次检查草稿是否触碰红线`,
        timestamp: Date.now(),
      });

      const rawDrafts = Array.isArray(args.drafts) ? args.drafts : [];
      const normalized = rawDrafts.map((rawItem, idx) => {
        const item =
          rawItem && typeof rawItem === "object" && !Array.isArray(rawItem)
            ? (rawItem as Record<string, unknown>)
            : {};
        return {
          id: String(item.id ?? `draft-${idx + 1}`),
          audienceType: item.audienceType ?? "owner",
          recipient: String(item.recipient ?? "未命名对象"),
          channel: item.channel ?? "wechat",
          title: String(item.title ?? "沟通草稿"),
          purpose: String(item.purpose ?? ""),
          content: String(item.content ?? ""),
          policyCheck: {
            passed: true,
            checkedRules: [],
            violationsFound: [],
            autoRevised: state.draftRevisionAttempts > 1,
          },
        };
      });

      const parsed = IsolatedDraftsPayloadSchema.safeParse({ drafts: normalized });
      if (!parsed.success) {
        return {
          ok: false,
          errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
          instruction: "请检查 drafts 数组结构并重新调用。",
        };
      }

      const audit = verifyDraftsAgainstPolicy({
        drafts: parsed.data.drafts,
        stakeholderProtocol: state.stakeholderProtocol,
        truthReconciliation: state.truthReconciliation,
      });

      const enrichedDrafts = parsed.data.drafts.map((d) => {
        const res = audit.draftResults.find((r) => r.draftId === d.id);
        const wasRevised = state.draftRevisionAttempts > 1 && state.lastViolations.length > 0;
        return {
          ...d,
          policyCheck: {
            passed: res?.passed ?? true,
            checkedRules: res?.checkedRules ?? [],
            violationsFound: res?.violations ?? [],
            autoRevised: wasRevised && (res?.passed ?? true),
            ...(wasRevised && (res?.passed ?? true)
              ? {
                  revisionNote: `已自动拦截并修正此前检出的 ${state.lastViolations.length} 项口径违规`,
                }
              : {}),
          },
        };
      });

      for (const r of audit.draftResults) {
        onTrace({
          type: "policy_check",
          draftId: r.draftId,
          recipient: r.recipient,
          passed: r.passed,
          violations: r.violations,
          autoRevised:
            state.draftRevisionAttempts > 1 && r.passed && state.lastViolations.length > 0,
          timestamp: Date.now(),
        });
      }

      // If violations exist and we haven't exceeded 2 self-revision loops, block commit and force rewrite!
      if (!audit.passed && state.draftRevisionAttempts <= 2) {
        state.policyViolationsIntercepted += audit.allViolations.length;
        state.lastViolations = audit.allViolations;
        onTrace({
          type: "tool_result",
          toolName: "commit_and_verify_drafts",
          summary: `红线自检拦截 ${audit.allViolations.length} 项违规，已打回 Agent 自动改写`,
          timestamp: Date.now(),
        });
        return {
          ok: false,
          passed: false,
          violations: audit.allViolations,
          instruction:
            "红线自检未通过！请严格消除上述每一条违规表述，保持口径隔离，然后立即重新调用 commit_and_verify_drafts 提交修正版。",
        };
      }

      state.isolatedDrafts = { drafts: enrichedDrafts };
      onTrace({
        type: "stage",
        stage: "verify",
        title: "草稿红线检查",
        status: "done",
        detail: audit.passed
          ? `${enrichedDrafts.length} 份草稿全部通过红线检查${state.policyViolationsIntercepted > 0 ? `（共拦下并改好 ${state.policyViolationsIntercepted} 处违规）` : ""}`
          : `检查完成，还有 ${audit.allViolations.length} 条提醒标在草稿里`,
        timestamp: Date.now(),
      });

      return {
        ok: true,
        passed: audit.passed,
        draftsCommitted: enrichedDrafts.length,
        violationsIntercepted: state.policyViolationsIntercepted,
      };
    },
  });
}
