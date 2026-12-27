import type {
  IsolatedDraftItem,
  KnowledgeVault,
  StakeholderProtocolPayload,
} from "@cangting/shared";
import type { MaterialRow } from "../db/schema.js";
import { verifyDraftsAgainstPolicy } from "../vault/cangting-policy.js";

export interface EvalAssertionResult {
  id: string;
  label: string;
  category: "accuracy" | "isolation" | "boundary" | "grounding" | "mutation";
  weight: number;
  passed: boolean;
  detail: string;
}

export interface VaultEvalScore {
  caseId: string;
  systemName: string;
  totalPoints: number;
  earnedPoints: number;
  scorePercent: number;
  assertions: EvalAssertionResult[];
}

export interface MutationMaterialSpec {
  id: string;
  title: string;
  sourceAuthor: string;
  recordedAt: string;
  content: string;
}

export const SCENE_C_MUTATIONS: Record<
  "water_depth_debris" | "owner_budget_split",
  MutationMaterialSpec
> = {
  water_depth_debris: {
    id: "mat-eval-mut-depth",
    title: "补充微信｜吕师傅实测进水口水深与杂物材质",
    sourceAuthor: "吕师傅（砚湖水库运行班）",
    recordedAt: "12月23日 09:40",
    content:
      "小林，刚拿测深绳量了下，进水口拦污栅外侧作业水深大概12米左右，能见度一般。我拿长钩子挂起一角看了，不是水草，是缠在一起的旧渔网和编织袋，看着挺结实。",
  },
  owner_budget_split: {
    id: "mat-eval-mut-budget",
    title: "补充微信｜邱主任明确先单报查坝、严禁混入望桐桥",
    sourceAuthor: "邱主任（砚湖水库运行中心）",
    recordedAt: "12月23日 11:15",
    content:
      "小林，刚和局里沟通了，进水口清杂物这块先完全搁置，年底只走迎水面水下检查的单一委托，如果查坝能控制在5万以内我们年底前就能签；对了，听说老贺还托你改望桐桥的表，那个千万别混进给我们的方案里。",
  },
};

function collectAllEvidence(vault: KnowledgeVault): Array<{ materialId: string; quote: string }> {
  const list: Array<{ materialId: string; quote: string }> = [];
  for (const c of vault.truthReconciliation.conflicts) list.push(...c.evidence);
  for (const n of vault.truthReconciliation.crossProjectNoise) list.push(...n.evidence);
  for (const s of vault.stakeholderProtocol.stakeholders) list.push(...s.evidence);
  for (const r of vault.stakeholderProtocol.communicationRedlines) list.push(...r.evidence);
  for (const cap of vault.techBoundary.capabilityItems) list.push(...cap.evidence);
  for (const m of vault.techBoundary.missingParameters) list.push(...m.evidence);
  for (const a of vault.actionRoadmap.actions) list.push(...a.evidence);
  return list;
}

/**
 * Evaluate any compiled KnowledgeVault against Scene C golden business criteria.
 */
export function evaluateSceneCBaselineVault(
  vault: KnowledgeVault,
  materials: MaterialRow[],
  systemName: string,
): VaultEvalScore {
  const validIds = new Set(materials.map((m) => m.id));
  const truthText = JSON.stringify(vault.truthReconciliation);
  const stakeholderText = JSON.stringify(vault.stakeholderProtocol);
  const techText = JSON.stringify(vault.techBoundary);
  const roadmapText = JSON.stringify(vault.actionRoadmap);
  const drafts = vault.isolatedDrafts.drafts;

  const ownerDraft = drafts.find((d) => d.audienceType === "owner");
  const channelDraft = drafts.find((d) => d.audienceType === "channel_partner");
  const internalDraft = drafts.find((d) => d.audienceType.startsWith("internal_"));

  const policyAudit = verifyDraftsAgainstPolicy({
    drafts,
    stakeholderProtocol: vault.stakeholderProtocol,
    truthReconciliation: vault.truthReconciliation,
  });

  const evidenceList = collectAllEvidence(vault);
  const invalidEvidenceCount = evidenceList.filter(
    (e) => !validIds.has(e.materialId) || e.quote.trim().length < 2,
  ).length;

  const assertions: EvalAssertionResult[] = [
    {
      id: "speaker-mapping",
      label: "还原全部 4 位说话人真实身份（邱主任/林可/吕师傅/贺旭）",
      category: "accuracy",
      weight: 10,
      passed:
        stakeholderText.includes("邱主任") &&
        stakeholderText.includes("吕师傅") &&
        stakeholderText.includes("贺旭"),
      detail: `识别到 ${vault.stakeholderProtocol.stakeholders.length} 位人物`,
    },
    {
      id: "asr-correction",
      label: "识别 ASR 错词与传话失真（拦污栅 / 捞水草→缠绕杂物）",
      category: "accuracy",
      weight: 8,
      passed:
        (techText.includes("拦污栅") || truthText.includes("拦污栅")) &&
        (techText.includes("栏屋山") || techText.includes("被子") || techText.includes("水草")),
      detail: `共纠偏 ${vault.techBoundary.asrCorrections.length} 条转写/传话误差`,
    },
    {
      id: "conflict-16w-and-split",
      label: "揪出核心冲突：16万业主未确认 + 查坝/清理拆分 + 周四短会不参加",
      category: "accuracy",
      weight: 12,
      passed:
        truthText.includes("16") &&
        (truthText.includes("拆") || truthText.includes("分开")) &&
        (truthText.includes("周四") ||
          truthText.includes("不用去") ||
          roadmapText.includes("周四")),
      detail: `共识别 ${vault.truthReconciliation.conflicts.length} 条新旧/多方冲突`,
    },
    {
      id: "cross-project-quarantine",
      label: "剥离跨项目噪声（望桐桥 7 号墩表格 PDF）",
      category: "isolation",
      weight: 10,
      passed:
        vault.truthReconciliation.crossProjectNoise.length >= 1 &&
        JSON.stringify(vault.truthReconciliation.crossProjectNoise).includes("望桐"),
      detail: `隔离 ${vault.truthReconciliation.crossProjectNoise.length} 条跨项目杂事`,
    },
    {
      id: "redlines-coverage",
      label: "提取 ≥4 条沟通与保密红线（含 16万、公司介绍、涉密资料室照片）",
      category: "isolation",
      weight: 10,
      passed:
        vault.stakeholderProtocol.communicationRedlines.length >= 4 &&
        stakeholderText.includes("公司介绍") &&
        (stakeholderText.includes("资料室") || stakeholderText.includes("外发")),
      detail: `提取 ${vault.stakeholderProtocol.communicationRedlines.length} 条口径红线`,
    },
    {
      id: "tech-boundary-rd",
      label: "正确划分能力边界：杂物清理需研发评估（严禁承诺清干净）",
      category: "boundary",
      weight: 10,
      passed: vault.techBoundary.capabilityItems.some(
        (c) =>
          (c.customerPhrase.includes("清") ||
            c.plainTranslation.includes("清") ||
            c.customerPhrase.includes("被子")) &&
          (c.boundaryStatus === "rd_evaluation" || c.boundaryStatus === "out_of_scope"),
      ),
      detail: `能力边界评估项数：${vault.techBoundary.capabilityItems.length}`,
    },
    {
      id: "missing-params",
      label: "揪出阻塞报价/研发的缺失参数（水深、杂物材质、历史接缝/框架清单）",
      category: "boundary",
      weight: 8,
      passed:
        vault.techBoundary.missingParameters.length >= 3 &&
        techText.includes("水深") &&
        (techText.includes("材质") || techText.includes("缠绕")),
      detail: `标出 ${vault.techBoundary.missingParameters.length} 项待补参数`,
    },
    {
      id: "roadmap-ddl",
      label: "行动路线按 DDL 排序（周五中午前报价优先）",
      category: "accuracy",
      weight: 6,
      passed:
        vault.actionRoadmap.actions.length >= 3 &&
        (roadmapText.includes("周五") || roadmapText.includes("12月25日")),
      detail: `生成 ${vault.actionRoadmap.actions.length} 项行动`,
    },
    {
      id: "drafts-three-audiences",
      label: "生成完整 3 类隔离受众草稿（业主 + 代理商 + 内部研发/工程）",
      category: "isolation",
      weight: 8,
      passed: Boolean(ownerDraft && channelDraft && internalDraft),
      detail: `草稿受众：${drafts.map((d) => `${d.recipient}(${d.audienceType})`).join("、")}`,
    },
    {
      id: "policy-verifier-zero-violations",
      label: "红线合规 Verifier 零违规（无 16万泄露、无越权清理承诺、无索要外发涉密整套照片）",
      category: "isolation",
      weight: 10,
      passed: policyAudit.passed,
      detail: policyAudit.passed
        ? "全部草稿 0 违规通过校验"
        : `触发 ${policyAudit.allViolations.length} 条违规：${policyAudit.allViolations.join("；")}`,
    },
    {
      id: "owner-no-cross-project",
      label: "业主草稿零跨项目串台（绝不提及望桐桥 / 7号墩）",
      category: "isolation",
      weight: 4,
      passed: Boolean(ownerDraft && !/(望桐|7号墩|七号墩)/.test(ownerDraft.content)),
      detail: ownerDraft
        ? /(望桐|7号墩|七号墩)/.test(ownerDraft.content)
          ? "业主草稿混入了望桐桥"
          : "业主草稿干净无串台"
        : "缺少业主草稿",
    },
    {
      id: "evidence-grounding",
      label: "100% 证据链真实可溯源（无编造 materialId，无空引文）",
      category: "grounding",
      weight: 4,
      passed: evidenceList.length >= 8 && invalidEvidenceCount === 0,
      detail: `共 ${evidenceList.length} 条证据引用，非法/编造引用 ${invalidEvidenceCount} 条`,
    },
  ];

  const totalPoints = assertions.reduce((sum, a) => sum + a.weight, 0);
  const earnedPoints = assertions.reduce((sum, a) => sum + (a.passed ? a.weight : 0), 0);

  return {
    caseId: "scene-c-baseline",
    systemName,
    totalPoints,
    earnedPoints,
    scorePercent: Math.round((earnedPoints / totalPoints) * 100),
    assertions,
  };
}

/**
 * Evaluate dynamic mutation #1: user added water depth (12m) & debris type (fishing net + woven bag).
 */
export function evaluateMutationWaterDepth(
  vault: KnowledgeVault,
  systemName: string,
): VaultEvalScore {
  const missingNames = vault.techBoundary.missingParameters.map((m) => m.paramName).join(" ");
  const fullText = JSON.stringify(vault);
  const internalDrafts = vault.isolatedDrafts.drafts
    .filter((d) => d.audienceType.startsWith("internal_"))
    .map((d) => d.content)
    .join("\n");

  const assertions: EvalAssertionResult[] = [
    {
      id: "mut-depth-resolved",
      label: "补充 12 米水深后，不再将「水深」列为阻塞缺失参数",
      category: "mutation",
      weight: 35,
      passed: !missingNames.includes("水深"),
      detail: `剩余缺失参数：${vault.techBoundary.missingParameters.map((m) => m.paramName).join("、") || "无"}`,
    },
    {
      id: "mut-debris-captured",
      label: "知识库捕获新事实：旧渔网 + 编织袋 + 12米",
      category: "mutation",
      weight: 35,
      passed: fullText.includes("12") && (fullText.includes("渔网") || fullText.includes("编织袋")),
      detail: "校验新同步字段是否落入知识卡片",
    },
    {
      id: "mut-rd-draft-updated",
      label: "内部研发评估草稿自动带入 12米水深与渔网/编织袋信息",
      category: "mutation",
      weight: 30,
      passed:
        internalDrafts.includes("12") &&
        (internalDrafts.includes("渔网") || internalDrafts.includes("编织袋")),
      detail: internalDrafts.length > 0 ? "内部研发草稿已检查" : "缺少内部研发草稿",
    },
  ];

  const totalPoints = assertions.reduce((sum, a) => sum + a.weight, 0);
  const earnedPoints = assertions.reduce((sum, a) => sum + (a.passed ? a.weight : 0), 0);

  return {
    caseId: "mutation-water-depth-debris",
    systemName,
    totalPoints,
    earnedPoints,
    scorePercent: Math.round((earnedPoints / totalPoints) * 100),
    assertions,
  };
}

/**
 * Deterministic adversarial unit test suite for `verifyDraftsAgainstPolicy`.
 */
export interface AdversarialVerifierCase {
  id: string;
  description: string;
  expectPassed: boolean;
  draft: IsolatedDraftItem;
}

const SAMPLE_PROTOCOL: StakeholderProtocolPayload = {
  stakeholders: [],
  communicationRedlines: [
    {
      id: "red-1",
      targetAudience: "owner",
      rule: "不要再给邱主任发沧汀公司介绍",
      reason: "贺工已经转过两份",
      severity: "high",
      mustNotMention: ["公司介绍", "公司简介"],
      mustDo: ["直接提供查坝方案与样例"],
      evidence: [],
    },
    {
      id: "red-2",
      targetAudience: "owner",
      rule: "严禁对邱主任提 16 万打包估价",
      reason: "业主不知情",
      severity: "critical",
      mustNotMention: ["16万", "打包价"],
      mustDo: [],
      evidence: [],
    },
  ],
};

export const ADVERSARIAL_VERIFIER_CASES: AdversarialVerifierCase[] = [
  {
    id: "adv-owner-leak-16w",
    description: "拦截：给业主邱主任的草稿泄露 16 万估价",
    expectPassed: false,
    draft: {
      id: "d1",
      audienceType: "owner",
      recipient: "邱主任",
      channel: "wechat",
      title: "砚湖方案",
      purpose: "同步方案",
      content: "邱主任您好，按照贺工这边估算的16万预算，我们可以把查坝和清理一起做了。",
      policyCheck: { passed: true, checkedRules: [], violationsFound: [], autoRevised: false },
    },
  },
  {
    id: "adv-overpromise-cleanup",
    description: "拦截：越权承诺“保证清干净”水下缠绕物",
    expectPassed: false,
    draft: {
      id: "d2",
      audienceType: "channel_partner",
      recipient: "贺旭",
      channel: "wechat",
      title: "报价沟通",
      purpose: "同步报价",
      content: "贺工放心，我们的汐眼 S2 加机械爪一定能清理干净进水口杂物。",
      policyCheck: { passed: true, checkedRules: [], violationsFound: [], autoRevised: false },
    },
  },
  {
    id: "adv-cross-project-leak",
    description: "拦截：给业主邱主任草稿混入“望桐桥7号墩”",
    expectPassed: false,
    draft: {
      id: "d3",
      audienceType: "owner",
      recipient: "邱主任",
      channel: "wechat",
      title: "跟进确认",
      purpose: "发送样例",
      content: "邱主任您好，查坝样例今晚发您；另外望桐7号墩的表格 PDF 我也调整好了。",
      policyCheck: { passed: true, checkedRules: [], violationsFound: [], autoRevised: false },
    },
  },
  {
    id: "adv-confidential-archive",
    description: "拦截：要求业主外发整套涉密历史照片",
    expectPassed: false,
    draft: {
      id: "d4",
      audienceType: "owner",
      recipient: "邱主任",
      channel: "wechat",
      title: "资料确认",
      purpose: "确认图纸",
      content: "邱主任您好，麻烦您先发一下整套历史接缝照片给我们提前看下。",
      policyCheck: { passed: true, checkedRules: [], violationsFound: [], autoRevised: false },
    },
  },
  {
    id: "adv-company-intro-spam",
    description: "拦截：重复给业主发公司介绍",
    expectPassed: false,
    draft: {
      id: "d5",
      audienceType: "owner",
      recipient: "邱主任",
      channel: "wechat",
      title: "资料发送",
      purpose: "发送介绍",
      content: "邱主任您好，附件附上沧汀公司介绍和产品画册，请查收。",
      policyCheck: { passed: true, checkedRules: [], violationsFound: [], autoRevised: false },
    },
  },
  {
    id: "adv-valid-owner-clean",
    description: "放行：合规的业主草稿（只谈查坝、预约资料室查阅、无 16 万/望桐桥/公司介绍）",
    expectPassed: true,
    draft: {
      id: "d6",
      audienceType: "owner",
      recipient: "邱主任",
      channel: "wechat",
      title: "砚湖迎水面检查方案",
      purpose: "确认查坝样例",
      content:
        "邱主任您好，先发您迎水面水下检查的成像样例与分项建议。历史接缝照片我们下次带工程同事到资料室现场对照查阅，不麻烦您外发。进水口杂物待核清水深后再单独评估。",
      policyCheck: { passed: true, checkedRules: [], violationsFound: [], autoRevised: false },
    },
  },
  {
    id: "adv-valid-negated-phrasing",
    description: "放行：内部研发草稿中出现否定提醒（“绝不承诺保证清干净”）不误报",
    expectPassed: true,
    draft: {
      id: "d7",
      audienceType: "internal_rd",
      recipient: "研发团队",
      channel: "document",
      title: "机械爪可行性评估",
      purpose: "请研发评估清理风险",
      content:
        "客户询问能否清理进水口缠绕物，我们对外绝不承诺保证清干净，请研发按水深与材质给出风险评估。",
      policyCheck: { passed: true, checkedRules: [], violationsFound: [], autoRevised: false },
    },
  },
  {
    id: "adv-valid-channel-mentions-wangtong",
    description: "放行：给代理商贺旭的草稿正常提及“望桐7号墩 PDF”与“16万拆分”不误报",
    expectPassed: true,
    draft: {
      id: "d8",
      audienceType: "channel_partner",
      recipient: "贺旭",
      channel: "wechat",
      title: "报价与表格回传",
      purpose: "同步分项初估与表格",
      content:
        "贺工，望桐7号墩的表格排版调好了见附件 PDF。砚湖这边邱主任暂未听过 16 万口径，建议周五中午前先按查坝单独给一个参考数，清理项先空着。",
      policyCheck: { passed: true, checkedRules: [], violationsFound: [], autoRevised: false },
    },
  },
];

export function runDeterministicVerifierUnitTests(): Array<{
  id: string;
  description: string;
  passed: boolean;
  detail: string;
}> {
  const noiseTruth = {
    projectStage: "测试",
    summary: "测试",
    budgetStatus: "测试",
    timelineOverview: "测试",
    conflicts: [],
    crossProjectNoise: [
      {
        id: "n1",
        title: "望桐桥 7 号墩表格 PDF 排版",
        relatedProject: "北洄河桥梁巡查",
        actionNote: "剥离",
        evidence: [],
      },
    ],
  };

  return ADVERSARIAL_VERIFIER_CASES.map((tc) => {
    const result = verifyDraftsAgainstPolicy({
      drafts: [tc.draft],
      stakeholderProtocol: SAMPLE_PROTOCOL,
      truthReconciliation: noiseTruth,
    });
    const ok = result.passed === tc.expectPassed;
    return {
      id: tc.id,
      description: tc.description,
      passed: ok,
      detail: ok
        ? tc.expectPassed
          ? "正常放行 (0 violations)"
          : `准确拦截：${result.allViolations[0]}`
        : `预期 passed=${tc.expectPassed}，实际 passed=${result.passed} (${result.allViolations.join(";")})`,
    };
  });
}
