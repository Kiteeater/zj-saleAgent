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

// ============================================================================
// Step A: Obsidian Vault, People Graph, Anchored Facts & Embedded Chat Schemas
// ============================================================================

export const VaultFolderCategorySchema = z.enum(["rules", "people", "projects"]);
export type VaultFolderCategory = z.infer<typeof VaultFolderCategorySchema>;

export const VaultNoteModuleKeySchema = z.enum([
  "background",
  "progress",
  "people",
  "facts",
  "person",
  "rule",
  "other",
]);
export type VaultNoteModuleKey = z.infer<typeof VaultNoteModuleKeySchema>;

export const VaultNoteMetaSchema = z.object({
  noteId: z.string().optional(),
  path: z.string(),
  projectId: z.string().nullable(),
  personId: z.string().nullable(),
  category: VaultFolderCategorySchema,
  moduleKey: VaultNoteModuleKeySchema.optional(),
  title: z.string(),
  tags: z.array(z.string()),
  wikilinks: z.array(z.string()),
  manualOverride: z.boolean(),
  version: z.number(),
  contentHash: z.string().nullable().optional(),
  publishedRevisionId: z.string().nullable().optional(),
  frozen: z.boolean().optional(),
  updatedAt: z.number(),
});
export type VaultNoteMeta = z.infer<typeof VaultNoteMetaSchema>;

export const VaultNoteDetailSchema = VaultNoteMetaSchema.extend({
  content: z.string(),
});
export type VaultNoteDetail = z.infer<typeof VaultNoteDetailSchema>;

export const VaultRevisionSourceSchema = z.enum([
  "seed",
  "agent_ingest",
  "agent_patch",
  "user_edit",
]);
export type VaultRevisionSource = z.infer<typeof VaultRevisionSourceSchema>;

export const VaultRevisionItemSchema = z.object({
  id: z.string(),
  notePath: z.string(),
  projectId: z.string().nullable(),
  source: VaultRevisionSourceSchema,
  summary: z.string(),
  beforeExcerpt: z.string(),
  afterExcerpt: z.string(),
  createdAt: z.number(),
});
export type VaultRevisionItem = z.infer<typeof VaultRevisionItemSchema>;

export const VaultSearchHitSchema = z.object({
  kind: z.enum(["note", "material", "person"]),
  id: z.string(),
  pathOrMaterialId: z.string(),
  projectId: z.string().nullable(),
  title: z.string(),
  lineStart: z.number(),
  snippet: z.string(),
  score: z.number(),
});
export type VaultSearchHit = z.infer<typeof VaultSearchHitSchema>;

export const PersonRoleTypeSchema = z.enum([
  "owner_decision",
  "owner_ops",
  "channel_partner",
  "internal",
  "sales",
]);
export type PersonRoleType = z.infer<typeof PersonRoleTypeSchema>;

export const PersonProjectLinkSchema = z.object({
  projectId: z.string(),
  projectCode: z.string(),
  projectName: z.string(),
  relationLabel: z.string(),
  isCrossProject: z.boolean().default(false),
});
export type PersonProjectLink = z.infer<typeof PersonProjectLinkSchema>;

export const PersonProfileSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  aliases: z.array(z.string()),
  org: z.string(),
  roleType: PersonRoleTypeSchema,
  stance: z.string(),
  coreConcerns: z.array(z.string()),
  redlines: z.array(z.string()),
  mustNotMention: z.array(z.string()),
  linkedProjects: z.array(PersonProjectLinkSchema),
  notePath: z.string(),
  hasUnreadUpdate: z.boolean(),
  hasRedlineAlert: z.boolean(),
  unreadSummary: z.string().nullable(),
  updatedAt: z.number(),
});
export type PersonProfile = z.infer<typeof PersonProfileSchema>;

export const PeopleGraphProjectNodeSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  code: z.string(),
  name: z.string(),
  isCrossProject: z.boolean(),
});
export type PeopleGraphProjectNode = z.infer<typeof PeopleGraphProjectNodeSchema>;

export const PeopleGraphEdgeSchema = z.object({
  id: z.string(),
  source: z.string(),
  target: z.string(),
  relation: z.string(),
  isAlert: z.boolean(),
});
export type PeopleGraphEdge = z.infer<typeof PeopleGraphEdgeSchema>;

export const AnchoredEvidenceLocationSchema = EvidenceQuoteSchema.extend({
  matched: z.boolean(),
  startOffset: z.number().nullable(),
  endOffset: z.number().nullable(),
  lineStart: z.number().nullable(),
});
export type AnchoredEvidenceLocation = z.infer<typeof AnchoredEvidenceLocationSchema>;

export const DeterministicFactCategorySchema = z.enum([
  "confirmed_fact",
  "conflict_ruling",
  "redline_rule",
  "capability_boundary",
  "missing_param",
  "confirmed_action",
  "asr_correction",
]);
export type DeterministicFactCategory = z.infer<typeof DeterministicFactCategorySchema>;

export const DeterministicFactItemSchema = z.object({
  id: z.string(),
  category: DeterministicFactCategorySchema,
  subject: z.string().optional(),
  predicate: z.string().optional(),
  value: z.string().optional(),
  status: z.enum(["verified", "inferred", "pending", "disputed"]).optional(),
  revisionId: z.string().nullable().optional(),
  title: z.string(),
  statement: z.string(),
  severity: z.enum(["critical", "high", "medium", "normal"]),
  relatedPeople: z.array(z.string()),
  anchors: z.array(AnchoredEvidenceLocationSchema),
});
export type DeterministicFactItem = z.infer<typeof DeterministicFactItemSchema>;

export const ParsedFileResultSchema = z.object({
  fileName: z.string(),
  extension: z.string(),
  inferredType: SourceMaterialTypeSchema,
  inferredTitle: z.string(),
  inferredAuthor: z.string(),
  inferredRecordedAt: z.string(),
  detectedPeople: z.array(z.string()),
  crossProjectHints: z.array(z.string()),
  charCount: z.number(),
  content: z.string(),
});
export type ParsedFileResult = z.infer<typeof ParsedFileResultSchema>;

export const ChatNoteChangeSchema = z.object({
  notePath: z.string(),
  action: z.enum(["created", "updated", "patched"]),
  summary: z.string(),
});
export type ChatNoteChange = z.infer<typeof ChatNoteChangeSchema>;

export const ChatPersonAlertChangeSchema = z.object({
  personId: z.string(),
  name: z.string(),
  hasUnreadUpdate: z.boolean(),
  hasRedlineAlert: z.boolean(),
  summary: z.string(),
});
export type ChatPersonAlertChange = z.infer<typeof ChatPersonAlertChangeSchema>;

export const ChatAttachmentItemSchema = z.object({
  materialId: z.string(),
  fileName: z.string(),
  fileType: z.string(),
  charCount: z.number(),
});
export type ChatAttachmentItem = z.infer<typeof ChatAttachmentItemSchema>;

export const ChatMessageSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  role: z.enum(["user", "assistant"]),
  mode: z.enum(["chat", "ingest"]),
  content: z.string(),
  attachments: z.array(ChatAttachmentItemSchema),
  traceEvents: z.array(AgentTraceEventSchema),
  updatedNotes: z.array(ChatNoteChangeSchema),
  affectedPeople: z.array(ChatPersonAlertChangeSchema),
  runId: z.string().nullable(),
  createdAt: z.number(),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

export const ChatStreamEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("trace"),
    event: AgentTraceEventSchema,
  }),
  z.object({
    type: z.literal("text_delta"),
    delta: z.string(),
    timestamp: z.number(),
  }),
  z.object({
    type: z.literal("vault_updated"),
    updatedNotes: z.array(ChatNoteChangeSchema),
    affectedPeople: z.array(ChatPersonAlertChangeSchema),
    timestamp: z.number(),
  }),
  z.object({
    type: z.literal("archive_job"),
    taskId: z.string(),
    seq: z.number(),
    status: z.string(),
    eventType: z.string(),
    materialId: z.string().optional(),
    revisionId: z.string().nullable().optional(),
    message: z.string().optional(),
    deduplicated: z.boolean().optional(),
    timestamp: z.number(),
  }),
  z.object({
    type: z.literal("done"),
    userMessage: ChatMessageSchema,
    assistantMessage: ChatMessageSchema,
    timestamp: z.number(),
  }),
  z.object({
    type: z.literal("error"),
    message: z.string(),
    timestamp: z.number(),
  }),
]);
export type ChatStreamEvent = z.infer<typeof ChatStreamEventSchema>;

export const ProjectCreateInputSchema = z.object({
  name: z.string().trim().min(1, "项目名称不能为空").max(120),
  code: z.string().trim().max(40).optional().default(""),
  sceneTag: z.string().trim().max(60).optional().default(""),
  ownerOrg: z.string().trim().max(120).optional().default(""),
  channelOrg: z.string().trim().max(120).nullable().optional().default(null),
  salesRep: z.string().trim().max(80).optional().default(""),
  companyBackground: z.string().max(4000).optional().default(""),
  currentStage: z.string().trim().max(120).optional().default(""),
  estimatedAmount: z.string().trim().max(80).optional().default(""),
});
export type ProjectCreateInput = z.infer<typeof ProjectCreateInputSchema>;

export const ArchiveJobStatusSchema = z.enum([
  "queued",
  "parsing",
  "planning",
  "validating",
  "publishing",
  "waiting",
  "succeeded",
  "failed",
  "cancelled",
]);
export type ArchiveJobStatus = z.infer<typeof ArchiveJobStatusSchema>;

export const ArchiveJobEventTypeSchema = z.enum([
  "queued",
  "stage",
  "tool_call",
  "tool_result",
  "policy_check",
  "vault_updated",
  "succeeded",
  "waiting",
  "failed",
]);
export type ArchiveJobEventType = z.infer<typeof ArchiveJobEventTypeSchema>;

export const ArchiveJobResultSummarySchema = z.object({
  materialId: z.string(),
  revisionId: z.string().nullable(),
  factIds: z.array(z.string()),
  personIds: z.array(z.string()),
  updatedNotes: z.array(ChatNoteChangeSchema),
  affectedPeople: z.array(ChatPersonAlertChangeSchema),
  assistantMessageId: z.string().nullable(),
  summaryText: z.string(),
});
export type ArchiveJobResultSummary = z.infer<typeof ArchiveJobResultSummarySchema>;

export const ArchiveJobItemSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  idempotencyKey: z.string().nullable(),
  contentHash: z.string(),
  materialId: z.string(),
  userMessageId: z.string(),
  assistantMessageId: z.string().nullable(),
  status: ArchiveJobStatusSchema,
  stageDetail: z.string(),
  baseRevisionId: z.string().nullable(),
  publishedRevisionId: z.string().nullable(),
  modelName: z.string().nullable(),
  modelCalls: z.number(),
  attempts: z.number(),
  errorMessage: z.string().nullable(),
  resultSummary: ArchiveJobResultSummarySchema.nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
  completedAt: z.number().nullable(),
});
export type ArchiveJobItem = z.infer<typeof ArchiveJobItemSchema>;

export const ArchiveJobEventItemSchema = z.object({
  id: z.number(),
  taskId: z.string(),
  seq: z.number(),
  eventType: ArchiveJobEventTypeSchema,
  payload: z.record(z.unknown()),
  createdAt: z.number(),
});
export type ArchiveJobEventItem = z.infer<typeof ArchiveJobEventItemSchema>;

export const PublishManifestFileSchema = z.object({
  noteId: z.string(),
  logicalPath: z.string(),
  relFilePath: z.string(),
  sha256: z.string(),
  byteSize: z.number(),
  category: VaultFolderCategorySchema,
  moduleKey: VaultNoteModuleKeySchema,
  title: z.string(),
  projectId: z.string().nullable(),
  personId: z.string().nullable(),
  baseVersion: z.number(),
  nextVersion: z.number(),
  baseHash: z.string().nullable(),
});
export type PublishManifestFile = z.infer<typeof PublishManifestFileSchema>;

export const ExtractedArchiveFactSchema = z.object({
  subject: z.string().min(1),
  predicate: z.string().min(1),
  value: z.string().min(1),
  category: DeterministicFactCategorySchema.default("confirmed_fact"),
  status: z.enum(["verified", "inferred", "pending", "disputed"]).default("verified"),
  title: z.string().min(1),
  statement: z.string().min(1),
  severity: z.enum(["critical", "high", "medium", "normal"]).default("normal"),
  relatedPeople: z.array(z.string()).default([]),
  evidence: z.array(EvidenceQuoteSchema).min(1),
});
export type ExtractedArchiveFact = z.infer<typeof ExtractedArchiveFactSchema>;

export const ExtractedArchivePersonSchema = z.object({
  name: z.string().min(1),
  aliases: z.array(z.string()).default([]),
  org: z.string().default(""),
  roleType: PersonRoleTypeSchema.default("owner_ops"),
  relationLabel: z.string().default("现场联系人"),
  stance: z.string().default(""),
  coreConcerns: z.array(z.string()).default([]),
  redlines: z.array(z.string()).default([]),
  mustNotMention: z.array(z.string()).default([]),
  evidence: z.array(EvidenceQuoteSchema).min(1),
});
export type ExtractedArchivePerson = z.infer<typeof ExtractedArchivePersonSchema>;

export const ArchiveExtractionOutputSchema = z.object({
  confidence: z.enum(["high", "medium", "low"]),
  reason: z.string().default(""),
  projectSummary: z.string().optional(),
  projectStage: z.string().optional(),
  people: z.array(ExtractedArchivePersonSchema).default([]),
  facts: z.array(ExtractedArchiveFactSchema).default([]),
  drafts: z.array(IsolatedDraftItemSchema).default([]),
});
export type ArchiveExtractionOutput = z.infer<typeof ArchiveExtractionOutputSchema>;
