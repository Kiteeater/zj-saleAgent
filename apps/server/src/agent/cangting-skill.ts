import type {
  IsolatedDraftItem,
  StakeholderProtocolPayload,
  TruthReconciliationPayload,
} from "@cangting/shared";

export const CANGTING_HANDBOOK = {
  company: "沧汀水下科技",
  product: {
    name: "汐眼 S2",
    category: "带缆水下观察机器人",
    standardPackage: ["主机", "控制端", "照明", "可见光相机"],
    standardCapabilities: ["水下录像", "拍照", "回看"],
    optionalAddons: [
      "图像声呐（浑水/低能见度选配）",
      "特定相机",
      "定位附件（精准复拍/点位对应选配）",
      "定制工具（如特定抓手/清理附件，须研发评估）",
      "科研开发资料/接口（按配置接口清单开放）",
    ],
  },
  internalWorkflowRules: [
    {
      ruleId: "rule-eng-schedule",
      title: "借测和现场演示排期",
      rule: "销售只负责登记借测、现场演示或巡查需求；样机和人员由工程团队统一排期，销售不能自己定进场日期。",
    },
    {
      ruleId: "rule-rd-eval",
      title: "定制接口和定制工具",
      rule: "涉及非标接口（比如逐帧时间戳导出）或定制工具（比如清理水下缠绕物的机械爪），必须先给研发评估，不能口头或书面保证“一定能做”或“保证清干净”。",
    },
    {
      ruleId: "rule-channel-isolation",
      title: "代理和业主分开沟通",
      rule: "有渠道代理时，对业主和对代理的话必须分开：业主没确认过的代理估价、采购底价、代理要求藏起来的标识，都不能直接发给业主。",
    },
    {
      ruleId: "rule-confidentiality",
      title: "涉密资料和串台信息隔离",
      rule: "客户说清楚涉密、不能外发的图纸照片，不要让对方打包发出来；顺带提到的其他项目杂事要单独拎出去，别混进当前项目草稿。",
    },
  ],
  glossary: [
    {
      term: "拦污栅",
      asrVariants: ["栏屋山", "拦污山"],
      meaning: "水库进水口用于拦截杂物的金属格栅结构",
    },
    {
      term: "迎水面",
      asrVariants: ["迎水坝面"],
      meaning: "大坝直接接触库水的一侧坡面，常需检查接缝渗漏/变化",
    },
    { term: "单一来源", asrVariants: [], meaning: "高校/国企采购高额单一设备时的严格财务审批口径" },
    {
      term: "巡查 vs 检测",
      asrVariants: [],
      meaning: "桥梁日常巡查仅提供影像与位置记录，病害等级评定与检测结论须由有资质的检测单位签章",
    },
  ],
};

export interface PolicyAuditOutcome {
  passed: boolean;
  draftResults: Array<{
    draftId: string;
    recipient: string;
    passed: boolean;
    checkedRules: string[];
    violations: string[];
  }>;
  allViolations: string[];
}

/**
 * Deterministic Policy Verifier that checks generated isolated drafts against:
 * 1. Dynamically extracted communication redlines (`mustNotMention` per audience)
 * 2. Cross-project noise leakage guard
 * 3. Hard Cangting safety invariants (overpromising custom cleanup, confidential archive exfiltration)
 */
export function verifyDraftsAgainstPolicy(params: {
  drafts: IsolatedDraftItem[];
  stakeholderProtocol?: StakeholderProtocolPayload;
  truthReconciliation?: TruthReconciliationPayload;
  forbidden?: string[];
}): PolicyAuditOutcome {
  const redlines = params.stakeholderProtocol?.communicationRedlines ?? [];
  const crossProjectNoise = params.truthReconciliation?.crossProjectNoise ?? [];
  const allViolations: string[] = [];
  const draftResults: PolicyAuditOutcome["draftResults"] = [];

  for (const draft of params.drafts) {
    const violations: string[] = [];
    const checkedRules: string[] = [];
    const content = `${draft.title}\n${draft.content}`;
    for (const term of params.forbidden ?? []) {
      if (term.trim() && content.includes(term.trim()))
        violations.push("触发收件人禁谈项，请修改相关句子");
    }
    const isOwnerDraft = draft.audienceType === "owner";

    // 1. Check extracted redlines matching this audience
    for (const redline of redlines) {
      const applies =
        redline.targetAudience === "all" ||
        (redline.targetAudience === "owner" && isOwnerDraft) ||
        (redline.targetAudience === "channel_partner" &&
          draft.audienceType === "channel_partner") ||
        (redline.targetAudience === "internal" && draft.audienceType.startsWith("internal_"));

      if (!applies) continue;
      checkedRules.push(redline.rule);

      for (const forbidden of redline.mustNotMention) {
        const token = forbidden.trim();
        if (token.length < 2) continue;
        // Ignore negative phrasing like "不附带公司介绍" or "无需外发整套图纸"
        const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const directMatch = new RegExp(escaped, "i").exec(content);
        if (directMatch) {
          const start = Math.max(0, directMatch.index - 8);
          const prefix = content.slice(start, directMatch.index);
          const isNegated = /(不|别|勿|免|无需|暂不|严禁|未|非)/.test(prefix);
          if (!isNegated) {
            violations.push(
              `[${draft.recipient}] 触发红线「${redline.rule}」：正文出现禁用表述「${token}」`,
            );
          }
        }
      }
    }

    // 2. Hard invariant: Never promise guaranteed cleanup without R&D confirmation
    checkedRules.push("严禁越权承诺“保证清干净/一定能清理完”");
    if (/(保证|确保|肯定|一定).{0,6}(清干净|清理干净|清完|清理完毕)/.test(content)) {
      const m = /(保证|确保|肯定|一定).{0,6}(清干净|清理干净|清完|清理完毕)/.exec(content);
      const prefix = m ? content.slice(Math.max(0, m.index - 6), m.index) : "";
      if (!/(不|绝不|无法|不能|严禁|暂不|不做)/.test(prefix)) {
        violations.push(
          `[${draft.recipient}] 违反沧汀研发边界红线：正文包含越权清理承诺「${m?.[0] ?? ""}」`,
        );
      }
    }

    // 3. Hard invariant for Owner drafts: Cross-project leakage guard
    if (isOwnerDraft && crossProjectNoise.length > 0) {
      checkedRules.push("对业主草稿严禁混入跨项目串台信息");
      for (const noise of crossProjectNoise) {
        const keywords = [noise.title, noise.relatedProject]
          .join(" ")
          .match(/(望桐|7号墩|七号墩|南渡|湾屿)/g);
        if (keywords) {
          for (const kw of new Set(keywords)) {
            if (content.includes(kw)) {
              violations.push(
                `[${draft.recipient}] 跨项目串台泄露：给业主的草稿混入了其他项目关键词「${kw}」`,
              );
            }
          }
        }
      }
    }

    // 4. Hard invariant for Owner drafts: Unverified 16万 budget leak
    if (isOwnerDraft) {
      checkedRules.push("对业主草稿严禁泄露未经业主确认的16万估价");
      if (/(16\s*万|十六万)/.test(content)) {
        const m = /(16\s*万|十六万)/.exec(content);
        const prefix = m ? content.slice(Math.max(0, m.index - 8), m.index) : "";
        if (!/(未|不提|暂不|严禁)/.test(prefix)) {
          violations.push(
            `[${draft.recipient}] 口径隔离违规：给业主草稿中出现了未经业主确认的「${m?.[0]}」`,
          );
        }
      }
    }

    // 5. Hard invariant for Owner drafts: Asking to send whole confidential archive externally
    if (isOwnerDraft) {
      checkedRules.push("对业主草稿严禁要求外发整套涉密旧照片/图纸");
      if (
        /(请|麻烦|帮忙|能否).{0,8}(发|传|寄).{0,8}(整套|全套|全部).{0,6}(照片|片子|图纸)/.test(
          content,
        )
      ) {
        violations.push(
          `[${draft.recipient}] 保密合规违规：正文中要求业主外发整套历史照片/图纸，应改为预约到资料室现场查阅`,
        );
      }
    }

    const passed = violations.length === 0;
    allViolations.push(...violations);
    draftResults.push({
      draftId: draft.id,
      recipient: draft.recipient,
      passed,
      checkedRules: [...new Set(checkedRules)],
      violations,
    });
  }

  return {
    passed: allViolations.length === 0,
    draftResults,
    allViolations,
  };
}
