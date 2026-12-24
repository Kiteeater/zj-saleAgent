import { z } from "zod";

export const SourceMaterialTypeSchema = z.enum([
  "project_card",
  "transcript",
  "field_note",
  "wechat_chat",
  "table_data",
  "other",
]);
export type SourceMaterialType = z.infer<typeof SourceMaterialTypeSchema>;

export const EvidenceQuoteSchema = z.object({
  materialId: z.string(),
  materialTitle: z.string(),
  quote: z.string(),
  speaker: z.string().optional(),
  timestamp: z.string().optional(),
});
export type EvidenceQuote = z.infer<typeof EvidenceQuoteSchema>;

// Card 1: 项目真相与对账卡
export const TruthReconciliationPayloadSchema = z.object({
  summary: z.string(),
  projectStage: z.string(),
  budgetStatus: z.string(),
  timelineOverview: z.string(),
  conflicts: z.array(
    z.object({
      id: z.string(),
      field: z.string(),
      oldValue: z.string(),
      newValue: z.string(),
      severity: z.enum(["high", "medium", "low"]),
      explanation: z.string(),
      evidence: z.array(EvidenceQuoteSchema),
    }),
  ),
  crossProjectNoise: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      relatedProject: z.string(),
      actionNote: z.string(),
      evidence: z.array(EvidenceQuoteSchema),
    }),
  ),
});
export type TruthReconciliationPayload = z.infer<typeof TruthReconciliationPayloadSchema>;

// Card 2: 人物与口径红线卡
export const StakeholderProtocolPayloadSchema = z.object({
  stakeholders: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      speakerAlias: z.string().optional(),
      org: z.string(),
      roleType: z.enum(["owner_decision", "owner_ops", "channel_partner", "internal", "sales"]),
      stance: z.string(),
      coreConcerns: z.array(z.string()),
      evidence: z.array(EvidenceQuoteSchema),
    }),
  ),
  communicationRedlines: z.array(
    z.object({
      id: z.string(),
      targetAudience: z.enum(["owner", "channel_partner", "internal", "all"]),
      rule: z.string(),
      mustNotMention: z.array(z.string()),
      mustDo: z.array(z.string()),
      reason: z.string(),
      severity: z.enum(["critical", "high"]),
      evidence: z.array(EvidenceQuoteSchema),
    }),
  ),
});
export type StakeholderProtocolPayload = z.infer<typeof StakeholderProtocolPayloadSchema>;

// Card 3: 技术转译与能力边界卡
export const TechBoundaryPayloadSchema = z.object({
  asrCorrections: z.array(
    z.object({
      wrongTerm: z.string(),
      correctTerm: z.string(),
      context: z.string(),
      evidence: z.array(EvidenceQuoteSchema),
    }),
  ),
  capabilityItems: z.array(
    z.object({
      id: z.string(),
      customerPhrase: z.string(),
      plainTranslation: z.string(),
      boundaryStatus: z.enum([
        "standard_s2",
        "engineering_schedule",
        "rd_evaluation",
        "out_of_scope",
      ]),
      ownerDept: z.string(),
      explanation: z.string(),
      evidence: z.array(EvidenceQuoteSchema),
    }),
  ),
  missingParameters: z.array(
    z.object({
      id: z.string(),
      paramName: z.string(),
      whyCritical: z.string(),
      askWhom: z.string(),
      blockingStep: z.string(),
      evidence: z.array(EvidenceQuoteSchema),
    }),
  ),
});
export type TechBoundaryPayload = z.infer<typeof TechBoundaryPayloadSchema>;

// Card 4: 推进路线卡
export const ActionRoadmapPayloadSchema = z.object({
  actions: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      owner: z.string(),
      targetParty: z.string(),
      deadline: z.string(),
      urgency: z.enum(["urgent", "high", "normal"]),
      dependsOn: z.string().optional(),
      category: z.enum(["internal_align", "owner_delivery", "channel_sync", "cross_project"]),
      details: z.string(),
      completed: z.boolean().default(false),
      evidence: z.array(EvidenceQuoteSchema),
    }),
  ),
});
export type ActionRoadmapPayload = z.infer<typeof ActionRoadmapPayloadSchema>;

// Card 5: 分口径沟通与交付草稿卡
export const PolicyCheckResultSchema = z.object({
  passed: z.boolean(),
  checkedRules: z.array(z.string()),
  violationsFound: z.array(z.string()),
  autoRevised: z.boolean(),
  revisionNote: z.string().optional(),
});
export type PolicyCheckResult = z.infer<typeof PolicyCheckResultSchema>;

export const IsolatedDraftItemSchema = z.object({
  id: z.string(),
  audienceType: z.enum(["owner", "channel_partner", "internal_rd", "internal_eng", "internal_biz"]),
  recipient: z.string(),
  channel: z.enum(["wechat", "email", "document"]),
  title: z.string(),
  purpose: z.string(),
  content: z.string(),
  policyCheck: PolicyCheckResultSchema,
});
export type IsolatedDraftItem = z.infer<typeof IsolatedDraftItemSchema>;

export const IsolatedDraftsPayloadSchema = z.object({
  drafts: z.array(IsolatedDraftItemSchema),
});
export type IsolatedDraftsPayload = z.infer<typeof IsolatedDraftsPayloadSchema>;

export const KnowledgeCardTypeSchema = z.enum([
  "truth_reconciliation",
  "stakeholder_protocol",
  "tech_boundary",
  "action_roadmap",
  "isolated_drafts",
]);
export type KnowledgeCardType = z.infer<typeof KnowledgeCardTypeSchema>;

export const KnowledgeVaultSchema = z.object({
  truthReconciliation: TruthReconciliationPayloadSchema,
  stakeholderProtocol: StakeholderProtocolPayloadSchema,
  techBoundary: TechBoundaryPayloadSchema,
  actionRoadmap: ActionRoadmapPayloadSchema,
  isolatedDrafts: IsolatedDraftsPayloadSchema,
});
export type KnowledgeVault = z.infer<typeof KnowledgeVaultSchema>;

export const CardDiffItemSchema = z.object({
  cardType: KnowledgeCardTypeSchema,
  cardTitle: z.string(),
  changeType: z.enum(["added", "updated", "resolved", "unchanged"]),
  summary: z.string(),
  details: z.array(z.string()),
});
export type CardDiffItem = z.infer<typeof CardDiffItemSchema>;

export const AgentTraceEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("stage"),
    stage: z.string(),
    title: z.string(),
    status: z.enum(["running", "done", "error"]),
    detail: z.string().optional(),
    timestamp: z.number(),
  }),
  z.object({
    type: z.literal("tool_call"),
    toolName: z.string(),
    summary: z.string(),
    timestamp: z.number(),
  }),
  z.object({
    type: z.literal("tool_result"),
    toolName: z.string(),
    summary: z.string(),
    timestamp: z.number(),
  }),
  z.object({
    type: z.literal("policy_check"),
    draftId: z.string(),
    recipient: z.string(),
    passed: z.boolean(),
    violations: z.array(z.string()),
    autoRevised: z.boolean(),
    timestamp: z.number(),
  }),
  z.object({
    type: z.literal("complete"),
    runId: z.string(),
    durationMs: z.number(),
    diffSummary: z.array(CardDiffItemSchema),
    timestamp: z.number(),
  }),
  z.object({
    type: z.literal("error"),
    message: z.string(),
    timestamp: z.number(),
  }),
]);
export type AgentTraceEvent = z.infer<typeof AgentTraceEventSchema>;
