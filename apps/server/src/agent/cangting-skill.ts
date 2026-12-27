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
      title: "借测与现场演示排期边界",
      rule: "销售仅可登记借测或现场演示/作业需求；样机与人员必须由【工程团队】统一排期，销售不得私自承诺具体进场日期。",
    },
    {
      ruleId: "rule-rd-eval",
      title: "定制接口与定制工具边界",
      rule: "凡涉及非标接口（如逐帧采集时间戳导出）或定制工具（如水下清理缠绕杂物的机械爪），必须由【研发团队】评估可行性与风险，严禁销售口头或书面承诺“一定能做/保证清干净”。",
    },
    {
      ruleId: "rule-channel-isolation",
      title: "代理商与业主口径隔离",
      rule: "存在渠道代理单位时，必须严格区分【对业主口径】与【对代理口径】：未经业主确认的代理口头估价、设备采购底价、代理要求隐藏的公司标识等严禁混发给业主。",
    },
    {
      ruleId: "rule-confidentiality",
      title: "涉密资料与跨项目信息隔离",
      rule: "客户明确标明涉密/不可外发的档案图纸，不得要求对方外发；不同项目的杂事（跨项目串台信息）必须剥离到独立提醒中，严禁混入当前项目对外草稿。",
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
