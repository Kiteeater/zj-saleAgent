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
  startOffset: z.number().int().min(0).optional(),
  endOffset: z.number().int().min(0).optional(),
  paragraphIndex: z.number().int().min(1).optional(),
  sheetName: z.string().optional(),
  cellRef: z.string().optional(),
  occurrenceIndex: z.number().int().min(0).optional(),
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
      site: z.string().optional(),
      precision: z.enum(["range", "exact"]).optional(),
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
export const ActionSideSchema = z.enum(["我方", "客户", "内部", "待确认"]);

export const FollowCommandSchema = z
  .object({
    key: z.string().min(1).max(128),
    kind: z.enum([
      "已联系",
      "确认已交付",
      "解除关联",
      "等待中",
      "部分回复",
      "完整回复",
      "复核",
      "继续",
      "终止",
      "解决",
      "撤销",
      "关联草稿",
    ]),
    person: z.string().trim().max(100).optional(),
    channel: z.string().trim().max(40).optional(),
    note: z.string().trim().min(1).max(1000),
    at: z.number().int().positive().max(8640000000000000).optional(),
    materialId: z.string().optional(),
    quote: z.string().trim().min(1).max(2000).optional(),
    draftId: z.string().optional(),
  })
  .strict();
export type FollowCommand = z.infer<typeof FollowCommandSchema>;
const FollowStateSchema = z.object({
  phase: z.enum(["已联系", "等待中", "部分回复", "完整回复", "终止"]),
  person: z.string(),
  channel: z.string(),
  note: z.string(),
  at: z.number().optional(),
  contactedAt: z.number(),
  deliveredAt: z.number().optional(),
});
const FollowSnapshotSchema = z.object({
  follow: FollowStateSchema.optional(),
  completed: z.boolean(),
  reviewReason: z.string().optional(),
  binding: z.object({ draftId: z.string(), memberId: z.string() }).optional(),
});
export const ActionRoadmapPayloadSchema = z.object({
  actions: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      side: ActionSideSchema.optional(),
      confirmed: z.boolean().optional(),
      ...FollowSnapshotSchema.omit({ completed: true }).shape,
      history: z
        .array(
          z.object({
            command: FollowCommandSchema,
            actor: z.string(),
            recordedAt: z.number(),
            version: z.number(),
            previous: FollowSnapshotSchema,
            evidence: EvidenceQuoteSchema.optional(),
          }),
        )
        .optional(),
      actionVersion: z.number().int().nonnegative().optional(),
      manual: z.boolean().optional(),
      sourceKey: z.string().optional(),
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

export const DraftReviewInputSchema = z.object({
  projectId: z.string().min(1),
  draftId: z.string().min(1),
  audienceType: z.enum(["owner", "channel_partner", "internal_rd", "internal_eng", "internal_biz"]),
  recipient: z.string().min(1),
  title: z.string(),
  content: z.string().refine((s) => s.trim().length > 0),
  recheck: z.boolean().optional(),
});
export type DraftReviewInput = z.infer<typeof DraftReviewInputSchema>;
export const DraftReviewSchema = z.object({
  passed: z.boolean(),
  checkedRules: z.array(z.string()),
  violations: z.array(z.string()),
  credential: z.string().optional(),
  expiresAt: z.number().optional(),
});
export type DraftReview = z.infer<typeof DraftReviewSchema>;
export const IsolatedDraftItemSchema = z.object({
  memberId: z.string().optional(),
  dependencies: z.array(z.string()).optional(),
  invalidReason: z.string().optional(),
  editVersion: z.string().optional(),
  dependencyVersion: z.string().optional(),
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
  revisionId: z.string().nullable().optional(),
  notePath: z.string(),
  projectId: z.string().nullable(),
  source: VaultRevisionSourceSchema,
  summary: z.string(),
  contentHash: z.string().nullable().optional(),
  beforeExcerpt: z.string(),
  afterExcerpt: z.string(),
  excerptOnly: z.boolean().optional(),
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

export const PeopleGraphEdgeKindSchema = z.enum([
  "project",
  "hierarchy",
  "conflict",
  "cross_project",
  "channel",
]);
export type PeopleGraphEdgeKind = z.infer<typeof PeopleGraphEdgeKindSchema>;

export const PeopleGraphEdgeSchema = z.object({
  id: z.string(),
  source: z.string(),
  target: z.string(),
  relation: z.string(),
  isAlert: z.boolean(),
  kind: PeopleGraphEdgeKindSchema.optional(),
});
export type PeopleGraphEdge = z.infer<typeof PeopleGraphEdgeSchema>;

export const AnchoredEvidenceLocationSchema = EvidenceQuoteSchema.extend({
  matched: z.boolean(),
  startOffset: z.number().nullable(),
  endOffset: z.number().nullable(),
  lineStart: z.number().nullable(),
  parseVersion: z.number().optional(),
  rawStartOffset: z.number().nullable().optional(),
  rawEndOffset: z.number().nullable().optional(),
  paragraphIndex: z.number().nullable().optional(),
  sheetName: z.string().nullable().optional(),
  cellRef: z.string().nullable().optional(),
  occurrenceIndex: z.number().nullable().optional(),
});
export type AnchoredEvidenceLocation = z.infer<typeof AnchoredEvidenceLocationSchema>;

export const NormToRawSegmentSchema = z.object({
  normStart: z.number().int().min(0),
  rawStart: z.number().int().min(0),
  length: z.number().int().min(1),
});
export type NormToRawSegment = z.infer<typeof NormToRawSegmentSchema>;

export const ParagraphCoordinateEntrySchema = z.object({
  index: z.number().int().min(1),
  startOffset: z.number().int().min(0),
  endOffset: z.number().int().min(0),
  lineStart: z.number().int().min(1),
  rawStartOffset: z.number().int().min(0),
  rawEndOffset: z.number().int().min(0),
});
export type ParagraphCoordinateEntry = z.infer<typeof ParagraphCoordinateEntrySchema>;

export const TableCellCoordinateEntrySchema = z.object({
  sheetName: z.string(),
  cellRef: z.string(),
  row: z.number().int().min(0),
  col: z.number().int().min(0),
  startOffset: z.number().int().min(0),
  endOffset: z.number().int().min(0),
  lineStart: z.number().int().min(1),
  value: z.string(),
});
export type TableCellCoordinateEntry = z.infer<typeof TableCellCoordinateEntrySchema>;

export const MaterialCoordinateMapSchema = z.object({
  format: z.enum(["text", "docx", "table", "historical_extract"]),
  parseVersion: z.number().int().min(1),
  lineCount: z.number().int().min(1),
  charLength: z.number().int().min(0),
  lineOffsets: z.array(z.number().int().min(0)),
  normToRawSegments: z.array(NormToRawSegmentSchema).optional(),
  paragraphs: z.array(ParagraphCoordinateEntrySchema).optional(),
  cells: z.array(TableCellCoordinateEntrySchema).optional(),
});
export type MaterialCoordinateMap = z.infer<typeof MaterialCoordinateMapSchema>;

export const FactSourceRecordSchema = z.object({
  kind: z.enum(["material", "user_confirmation", "historical_card"]),
  sourceId: z.string(),
  label: z.string(),
  recordedAt: z.number(),
  operator: z.string().optional(),
});
export type FactSourceRecord = z.infer<typeof FactSourceRecordSchema>;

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
  sources: z.array(FactSourceRecordSchema).optional(),
  validFrom: z.string().nullable().optional(),
  validUntil: z.string().nullable().optional(),
  supersedesFactId: z.string().nullable().optional(),
  supersededByFactId: z.string().nullable().optional(),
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
  coordinateMap: MaterialCoordinateMapSchema.optional(),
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

export const ChatCitationItemSchema = z.object({
  evidenceId: z.string().optional(),
  segmentId: z.string().nullable().optional(),
  factId: z.string().optional(),
  projectId: z.string().optional(),
  materialId: z.string(),
  materialTitle: z.string(),
  quote: z.string(),
  speaker: z.string().nullable().optional(),
  timestamp: z.string().nullable().optional(),
  startOffset: z.number().nullable().optional(),
  endOffset: z.number().nullable().optional(),
  lineStart: z.number().nullable().optional(),
  lineEnd: z.number().nullable().optional(),
  parseVersion: z.number().int().min(1).optional(),
  contentHash: z.string().nullable().optional(),
  paragraphIndex: z.number().nullable().optional(),
  sheetName: z.string().nullable().optional(),
  cellRef: z.string().nullable().optional(),
});
export type ChatCitationItem = z.infer<typeof ChatCitationItemSchema>;

export const HarnessFeatureFlagKeySchema = z.enum([
  "ah01_conversations",
  "ah02_segments_index",
  "ah03_rich_answer",
  "ah04_grouped_publish",
]);
export type HarnessFeatureFlagKey = z.infer<typeof HarnessFeatureFlagKeySchema>;

export const ConversationAudienceSchema = z.enum(["internal", "owner", "channel_partner"]);
export type ConversationAudience = z.infer<typeof ConversationAudienceSchema>;

export const ConversationTurnModeSchema = z.enum(["ask", "ingest"]);
export type ConversationTurnMode = z.infer<typeof ConversationTurnModeSchema>;

export const ConversationPageContextSchema = z.object({
  nav: z.enum(["people", "chat", "projects"]).optional(),
  projectId: z.string().nullable().optional(),
  materialId: z.string().nullable().optional(),
  personId: z.string().nullable().optional(),
});
export type ConversationPageContext = z.infer<typeof ConversationPageContextSchema>;

export const ConversationScopeSchema = z.object({
  kind: z.enum(["project", "material", "person", "workspace"]),
  ids: z.array(z.string()),
  projectId: z.string().nullable().optional(),
  label: z.string().optional(),
  revisionId: z.string().nullable().optional(),
  frozenAt: z.number().optional(),
});
export type ConversationScope = z.infer<typeof ConversationScopeSchema>;

export const ConversationItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  defaultProjectId: z.string().nullable(),
  lastScope: ConversationScopeSchema.nullable(),
  audience: ConversationAudienceSchema,
  messageCount: z.number().int().min(0),
  isLegacyReadonly: z.boolean().default(false),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type ConversationItem = z.infer<typeof ConversationItemSchema>;

export const CreateConversationInputSchema = z.object({
  title: z.string().trim().max(120).optional(),
  projectId: z.string().trim().min(1).nullable().optional(),
  audience: ConversationAudienceSchema.optional().default("internal"),
  page: ConversationPageContextSchema.optional(),
});
export type CreateConversationInput = z.infer<typeof CreateConversationInputSchema>;

export const MaterialSegmentSpeakerStatusSchema = z.enum([
  "explicit",
  "anonymous_code",
  "unresolved",
  "narration",
]);
export type MaterialSegmentSpeakerStatus = z.infer<typeof MaterialSegmentSpeakerStatusSchema>;

export const MaterialSegmentItemSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  materialId: z.string(),
  materialTitle: z.string(),
  contentHash: z.string(),
  parseVersion: z.number().int().min(1),
  ordinal: z.number().int().min(1),
  rawSpeakerLabel: z.string().nullable(),
  speakerStatus: MaterialSegmentSpeakerStatusSchema,
  resolvedPersonId: z.string().nullable(),
  occurredAt: z.string().nullable(),
  lineStart: z.number().int().min(1),
  lineEnd: z.number().int().min(1),
  startOffset: z.number().int().min(0),
  endOffset: z.number().int().min(0),
  rawStartOffset: z.number().int().min(0).nullable().optional(),
  rawEndOffset: z.number().int().min(0).nullable().optional(),
  paragraphIndex: z.number().int().min(1).nullable().optional(),
  sheetName: z.string().nullable().optional(),
  cellRef: z.string().nullable().optional(),
  text: z.string(),
});
export type MaterialSegmentItem = z.infer<typeof MaterialSegmentItemSchema>;

export const HarnessEvidenceItemSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  materialId: z.string(),
  materialTitle: z.string(),
  segmentId: z.string().nullable().optional(),
  contentHash: z.string().nullable().optional(),
  parseVersion: z.number().int().min(1).default(1),
  lineStart: z.number().int().min(1).nullable(),
  lineEnd: z.number().int().min(1).nullable(),
  startOffset: z.number().int().min(0).nullable(),
  endOffset: z.number().int().min(0).nullable(),
  rawStartOffset: z.number().int().min(0).nullable().optional(),
  rawEndOffset: z.number().int().min(0).nullable().optional(),
  paragraphIndex: z.number().int().min(1).nullable().optional(),
  sheetName: z.string().nullable().optional(),
  cellRef: z.string().nullable().optional(),
  speaker: z.string().nullable(),
  resolvedPersonId: z.string().nullable().optional(),
  occurredAt: z.string().nullable(),
  quote: z.string(),
});
export type HarnessEvidenceItem = z.infer<typeof HarnessEvidenceItemSchema>;

export const HarnessClaimKindSchema = z.enum([
  "fact",
  "estimate",
  "limit",
  "request",
  "status",
  "conflict",
  "risk",
  "audit",
  "suggestion",
]);
export type HarnessClaimKind = z.infer<typeof HarnessClaimKindSchema>;

export const HarnessClaimItemSchema = z.object({
  id: z.string(),
  kind: HarnessClaimKindSchema,
  projectId: z.string(),
  evidenceIds: z.array(z.string()),
  factId: z.string().nullable().optional(),
  auditId: z.string().nullable().optional(),
  text: z.string(),
  amountValue: z.number().nullable().optional(),
  amountUnit: z.string().nullable().optional(),
  amountCurrency: z.string().nullable().optional(),
  amountBasis: z.string().nullable().optional(),
});
export type HarnessClaimItem = z.infer<typeof HarnessClaimItemSchema>;

export const KnownHarnessAnswerPartSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("markdown"),
    text: z.string(),
    claimIds: z.array(z.string()).default([]),
    isSuggestion: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("change"),
    label: z.string(),
    field: z.string(),
    beforeText: z.string(),
    afterText: z.string(),
    deltaText: z.string().nullable().optional(),
    unit: z.string().nullable().optional(),
    basisNote: z.string().nullable().optional(),
    status: z.enum(["confirmed", "pending_confirmation", "disputed"]),
    claimIds: z.array(z.string()).default([]),
  }),
  z.object({
    type: z.literal("task"),
    title: z.string().optional(),
    claimIds: z.array(z.string()).default([]),
    status: z.enum(["requested", "confirmed", "in_progress", "done", "blocked"]),
    dueText: z.string().nullable(),
    dueAt: z.string().nullable(),
    ownerId: z.string().nullable(),
    ownerLabel: z.string().nullable().optional(),
  }),
  z.object({
    type: z.literal("risk"),
    summary: z.string(),
    gapKind: z
      .enum([
        "unverified",
        "missing_param",
        "capability_risk",
        "not_found",
        "budget_truncated",
        "source_unavailable",
      ])
      .optional(),
    detail: z.string().nullable().optional(),
    claimIds: z.array(z.string()).default([]),
  }),
  z.object({
    type: z.literal("timeline"),
    items: z.array(
      z.object({
        label: z.string(),
        timeText: z.string().nullable(),
        isInternalStatus: z.boolean().optional(),
        text: z.string(),
        claimIds: z.array(z.string()).default([]),
      }),
    ),
  }),
  z.object({
    type: z.literal("evidence"),
    evidenceIds: z.array(z.string()),
    totalCount: z.number().int().min(0).optional(),
  }),
  z.object({
    type: z.literal("confirmation"),
    taskId: z.string().nullable().optional(),
    itemId: z.string(),
    baseRevision: z.string().nullable(),
    summary: z.string(),
    diffText: z.string(),
    allowedActions: z.array(z.enum(["confirm", "revise", "reject"])),
    actionsDisabled: z.boolean().default(true),
    disabledReason: z.string().nullable().optional(),
    claimIds: z.array(z.string()).optional(),
  }),
]);
export type KnownHarnessAnswerPart = z.infer<typeof KnownHarnessAnswerPartSchema>;

export const UnknownHarnessAnswerPartSchema = z
  .object({
    type: z.string(),
  })
  .passthrough();

export const HarnessAnswerPartSchema = z.union([
  KnownHarnessAnswerPartSchema,
  UnknownHarnessAnswerPartSchema,
]);
export type HarnessAnswerPart = z.infer<typeof HarnessAnswerPartSchema>;

export const HarnessAnswerV1Schema = z.object({
  schemaVersion: z.literal(1),
  conversationId: z.string(),
  turnId: z.string(),
  scope: ConversationScopeSchema,
  audience: ConversationAudienceSchema,
  searchStatus: z
    .enum(["complete", "not_found", "budget_truncated", "source_unavailable", "offline"])
    .default("complete"),
  nextCursor: z.string().nullable().optional(),
  evidences: z.array(HarnessEvidenceItemSchema),
  claims: z.array(HarnessClaimItemSchema),
  parts: z.array(HarnessAnswerPartSchema),
  fallbackText: z.string(),
  richRenderEnabled: z.boolean().default(true),
});
export type HarnessAnswerV1 = z.infer<typeof HarnessAnswerV1Schema>;

export const ChatMessageSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  conversationId: z.string().nullable().optional(),
  turnId: z.string().nullable().optional(),
  scope: ConversationScopeSchema.nullable().optional(),
  answer: HarnessAnswerV1Schema.nullable().optional(),
  role: z.enum(["user", "assistant"]),
  mode: z.enum(["chat", "ingest"]),
  content: z.string(),
  attachments: z.array(ChatAttachmentItemSchema),
  traceEvents: z.array(AgentTraceEventSchema),
  updatedNotes: z.array(ChatNoteChangeSchema),
  affectedPeople: z.array(ChatPersonAlertChangeSchema),
  citations: z.array(ChatCitationItemSchema).optional(),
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
    answer: HarnessAnswerV1Schema.nullable().optional(),
    timestamp: z.number(),
  }),
  z.object({
    type: z.literal("progress"),
    conversationId: z.string(),
    turnId: z.string(),
    seq: z.number().int().min(1),
    stage: z.string(),
    message: z.string(),
    counts: z.record(z.number()).optional(),
    timestamp: z.number(),
  }),
  z.object({
    type: z.literal("answer"),
    conversationId: z.string(),
    turnId: z.string(),
    seq: z.number().int().min(1),
    answer: HarnessAnswerV1Schema,
    userMessage: ChatMessageSchema,
    assistantMessage: ChatMessageSchema,
    timestamp: z.number(),
  }),
  z.object({
    type: z.literal("error"),
    conversationId: z.string().optional(),
    turnId: z.string().optional(),
    seq: z.number().int().min(1).optional(),
    code: z.string().optional(),
    message: z.string(),
    timestamp: z.number(),
  }),
]);
export type ChatStreamEvent = z.infer<typeof ChatStreamEventSchema>;

export const CreateConversationTurnInputSchema = z.object({
  message: z.string().max(30000).default(""),
  mode: ConversationTurnModeSchema.optional().default("ask"),
  audience: ConversationAudienceSchema.optional().default("internal"),
  page: ConversationPageContextSchema.optional(),
  scope: ConversationScopeSchema.optional(),
  supplementNote: z.string().max(4000).optional(),
  idempotencyKey: z.string().trim().min(1).max(120).optional(),
  cursor: z.string().trim().max(240).optional(),
  llmOverride: z
    .object({
      apiKey: z.string().optional(),
      baseURL: z.string().optional(),
      model: z.string().optional(),
    })
    .optional(),
});
export type CreateConversationTurnInput = z.infer<typeof CreateConversationTurnInputSchema>;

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
  "cancelled",
  "confirmed",
  "retrying",
]);
export type ArchiveJobEventType = z.infer<typeof ArchiveJobEventTypeSchema>;

export const ArchiveJobAttachmentStatusSchema = z.enum([
  "queued",
  "parsing",
  "parsed",
  "reused",
  "failed",
  "skipped",
]);
export type ArchiveJobAttachmentStatus = z.infer<typeof ArchiveJobAttachmentStatusSchema>;

export const ArchiveJobAttachmentItemSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  projectId: z.string(),
  ordinal: z.number().int().min(0),
  sourceKind: z.enum(["evidence", "supplement"]),
  sourceType: z.enum(["paste", "upload"]),
  fileName: z.string(),
  mimeType: z.string(),
  byteSize: z.number().int().min(0),
  contentHash: z.string().nullable(),
  materialId: z.string().nullable(),
  status: ArchiveJobAttachmentStatusSchema,
  charCount: z.number().int().min(0),
  parseVersion: z.number().int().min(1),
  errorMessage: z.string().nullable(),
  retryCount: z.number().int().min(0),
  updatedAt: z.number(),
});
export type ArchiveJobAttachmentItem = z.infer<typeof ArchiveJobAttachmentItemSchema>;

export const ArchiveDecisionKindSchema = z.enum(["update", "link-only", "no-op", "defer"]);
export type ArchiveDecisionKind = z.infer<typeof ArchiveDecisionKindSchema>;

export const DeferCandidateOptionSchema = z.object({
  id: z.string(),
  label: z.string(),
  description: z.string(),
  actionKind: z.enum([
    "link_person",
    "create_person",
    "keep_current_project",
    "override_conflict",
    "unlock_manual",
  ]),
  targetId: z.string().optional(),
});
export type DeferCandidateOption = z.infer<typeof DeferCandidateOptionSchema>;

export const ImpactPlanTargetSchema = z.object({
  targetKind: z.enum(["note", "fact", "person", "project"]),
  targetId: z.string(),
  notePath: z.string().optional(),
  blockId: z.string().optional(),
  expectedBaseVersion: z.number().int().min(0).optional(),
  expectedBaseHash: z.string().nullable().optional(),
  decision: ArchiveDecisionKindSchema,
  reason: z.string(),
  evidence: z.array(EvidenceQuoteSchema),
  candidateOptions: z.array(DeferCandidateOptionSchema).optional(),
});
export type ImpactPlanTarget = z.infer<typeof ImpactPlanTargetSchema>;

const BusinessValueSchema = z.object({
  factId: z.string(),
  basis: z.string(),
  value: z.string(),
  cny: z.number().optional(),
  evidence: z.array(AnchoredEvidenceLocationSchema),
});
export const BusinessCommandSchema = z.object({
  eventId: z.string(),
  action: z.enum(["accept", "reject", "undo"]),
  base: z.string(),
  key: z.string().min(1),
  reason: z.string().trim().min(1),
});
export type BusinessCommand = z.infer<typeof BusinessCommandSchema>;
export const BusinessEventSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  revisionId: z.string(),
  kind: z.string(),
  reads: z.array(z.string()),
  writes: z.array(z.string()),
  base: z.string(),
  recordedAt: z.number(),
  occurredAt: z.string().nullable(),
  before: BusinessValueSchema.optional(),
  after: BusinessValueSchema,
  deltaCny: z.number().optional(),
  evidenceIds: z.array(z.string()),
  state: z.enum(["proposed", "published", "accepted", "rejected", "undone"]),
});
export type BusinessEvent = z.infer<typeof BusinessEventSchema>;
export const AttentionCommandSchema = z.object({
  key: z.string(),
  base: z.string(),
  wakeAt: z.number().int().positive().nullable(),
});
export type AttentionCommand = z.infer<typeof AttentionCommandSchema>;
export const AttentionSchema = AttentionCommandSchema.extend({
  projectId: z.string(),
  taskId: z.string(),
  level: z.enum(["silent", "background", "brief", "todo", "decision"]),
  reason: z.string(),
  deadline: z.number().nullable(),
  actionId: z.string().optional(),
  urgent: z.boolean(),
  unread: z.boolean(),
  deferred: z.boolean(),
  primary: z.boolean(),
});
export type Attention = z.infer<typeof AttentionSchema>;
export const ArchiveImpactPlanSchema = z.object({
  attentionState: z
    .object({
      base: z.string(),
      wakeAt: z.number().nullable(),
      urgent: z.boolean(),
      actor: z.string(),
      at: z.number(),
    })
    .optional(),
  decisions: z
    .array(
      BusinessCommandSchema.extend({
        actor: z.string(),
        at: z.number(),
        previous: z.string(),
        result: z.string(),
        revision: z.string(),
      }),
    )
    .optional(),
  businessFactIds: z.array(z.string()).optional(),
  taskId: z.string(),
  projectId: z.string(),
  baseRevisionId: z.string().nullable(),
  overallDecision: ArchiveDecisionKindSchema,
  lookupTrace: z.array(z.string()),
  targets: z.array(ImpactPlanTargetSchema),
});
export type ArchiveImpactPlan = z.infer<typeof ArchiveImpactPlanSchema>;

export const PendingConfirmationSchema = z.object({
  kind: z.enum([
    "same_name_person",
    "cross_project",
    "source_conflict",
    "manual_lock",
    "low_confidence",
  ]),
  prompt: z.string(),
  quotes: z.array(EvidenceQuoteSchema),
  impactSummary: z.array(z.string()),
  candidates: z.array(DeferCandidateOptionSchema),
  allowSplit: z.boolean(),
});
export type PendingConfirmation = z.infer<typeof PendingConfirmationSchema>;

export const ArchiveToolSummaryItemSchema = z.object({
  step: z.string(),
  toolName: z.string(),
  inputFingerprint: z.string(),
  resultSummary: z.string(),
  timestamp: z.number(),
});
export type ArchiveToolSummaryItem = z.infer<typeof ArchiveToolSummaryItemSchema>;

export const ArchivePlanItemStatusSchema = z.enum([
  "auto_approved",
  "published",
  "link_only",
  "no_op",
  "pending_confirmation",
  "rejected",
  "failed",
]);
export type ArchivePlanItemStatus = z.infer<typeof ArchivePlanItemStatusSchema>;

export const ArchivePlanWaitReasonSchema = z.enum([
  "budget_change",
  "promise_or_authority_change",
  "source_conflict",
  "same_name_person",
  "manual_lock",
  "cross_project",
  "low_confidence",
  "feature_flag_hold",
]);
export type ArchivePlanWaitReason = z.infer<typeof ArchivePlanWaitReasonSchema>;

export const ArchivePlanItemSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  projectId: z.string(),
  groupId: z.string(),
  itemKind: z.enum(["fact", "person", "note_block", "cross_project_noise"]),
  status: ArchivePlanItemStatusSchema,
  waitReason: ArchivePlanWaitReasonSchema.nullable(),
  dependsOnItemIds: z.array(z.string()),
  targetNotePaths: z.array(z.string()),
  targetBlockIds: z.array(z.string()),
  baseRevisionId: z.string().nullable(),
  publishedRevisionId: z.string().nullable(),
  blockHash: z.string().nullable(),
  proposalHash: z.string(),
  title: z.string(),
  summary: z.string(),
  beforeValue: z.string().nullable(),
  afterValue: z.string().nullable(),
  evidence: z.array(EvidenceQuoteSchema),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type ArchivePlanItem = z.infer<typeof ArchivePlanItemSchema>;

export const ArchiveGroupCountsSchema = z.object({
  publishedCount: z.number().int().min(0),
  pendingCount: z.number().int().min(0),
  failedCount: z.number().int().min(0),
  linkOnlyCount: z.number().int().min(0),
  noOpCount: z.number().int().min(0),
});
export type ArchiveGroupCounts = z.infer<typeof ArchiveGroupCountsSchema>;

export const ArchiveJobResultSummarySchema = z.object({
  materialId: z.string(),
  revisionId: z.string().nullable(),
  factIds: z.array(z.string()),
  personIds: z.array(z.string()),
  updatedNotes: z.array(ChatNoteChangeSchema),
  affectedPeople: z.array(ChatPersonAlertChangeSchema),
  assistantMessageId: z.string().nullable(),
  summaryText: z.string(),
  decision: ArchiveDecisionKindSchema.optional(),
  groupCounts: ArchiveGroupCountsSchema.optional(),
});
export type ArchiveJobResultSummary = z.infer<typeof ArchiveJobResultSummarySchema>;

export const ImpactAnswerSchema = z.object({
  schemaVersion: z.literal(1),
  conversationId: z.string(),
  turnId: z.string(),
  fallbackText: z.string(),
  parts: z.array(
    z.discriminatedUnion("type", [
      z.object({ type: z.literal("change"), claimIds: z.array(z.string()), text: z.string() }),
      z.object({ type: z.literal("risk"), claimIds: z.array(z.string()), text: z.string() }),
      z.object({
        type: z.literal("confirmation"),
        itemId: z.string(),
        baseRevision: z.string(),
        actions: z.array(z.enum(["accept", "reject", "undo"])),
      }),
      z.object({
        type: z.literal("evidence"),
        claimIds: z.array(z.string()),
        evidenceIds: z.array(z.string()),
      }),
    ]),
  ),
});
export const ArchiveJobItemSchema = z.object({
  conversationId: z.string().optional(),
  answer: ImpactAnswerSchema.optional(),
  attention: AttentionSchema.optional(),
  businessEvents: z.array(BusinessEventSchema).optional(),
  id: z.string(),
  projectId: z.string(),
  idempotencyKey: z.string().nullable(),
  contentHash: z.string(),
  materialId: z.string(),
  materialIds: z.array(z.string()).optional(),
  supplementNote: z.string().nullable().optional(),
  attachments: z.array(ArchiveJobAttachmentItemSchema).optional(),
  userMessageId: z.string(),
  assistantMessageId: z.string().nullable(),
  status: ArchiveJobStatusSchema,
  stageDetail: z.string(),
  baseRevisionId: z.string().nullable(),
  publishedRevisionId: z.string().nullable(),
  modelName: z.string().nullable(),
  modelCalls: z.number(),
  attempts: z.number(),
  maxAttempts: z.number().optional(),
  inputFingerprint: z.string().nullable().optional(),
  checkpointStage: z.string().nullable().optional(),
  toolSummary: z.array(ArchiveToolSummaryItemSchema).optional(),
  waitingReason: z.string().nullable().optional(),
  nextRunAt: z.number().nullable().optional(),
  impactPlan: ArchiveImpactPlanSchema.nullable().optional(),
  pendingConfirmation: PendingConfirmationSchema.nullable().optional(),
  planItems: z.array(ArchivePlanItemSchema).optional(),
  groupCounts: ArchiveGroupCountsSchema.optional(),
  errorMessage: z.string().nullable(),
  resultSummary: ArchiveJobResultSummarySchema.nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
  completedAt: z.number().nullable(),
});
export type ArchiveJobItem = z.infer<typeof ArchiveJobItemSchema>;

export const ConfirmArchiveJobInputSchema = z.object({
  expectedBaseRevisionId: z.string().nullable(),
  action: z.enum(["confirm", "select_candidate", "split", "reject", "supplement"]),
  selectedCandidateId: z.string().optional(),
  keepFactIndices: z.array(z.number().int().min(0)).optional(),
  supplementText: z.string().max(4000).optional(),
  operator: z.string().max(80).optional(),
  reason: z.string().max(400).optional(),
});
export type ConfirmArchiveJobInput = z.infer<typeof ConfirmArchiveJobInputSchema>;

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
  commitment: z
    .object({
      owner: z.string(),
      targetParty: z.string(),
      side: ActionSideSchema,
      deadline: z.string(),
    })
    .optional(),
  category: DeterministicFactCategorySchema.default("confirmed_fact"),
  status: z.enum(["verified", "inferred", "pending", "disputed"]).default("verified"),
  validFrom: z.string().optional(),
  resolutionMode: z.enum(["auto", "new_measurement", "corroborate", "conflict"]).optional(),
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
