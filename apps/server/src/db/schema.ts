import type {
  AgentTraceEvent,
  AnchoredEvidenceLocation,
  ArchiveDecisionKind,
  ArchiveImpactPlan,
  ArchiveJobAttachmentStatus,
  ArchiveJobEventType,
  ArchiveJobResultSummary,
  ArchiveJobStatus,
  ArchivePlanItemStatus,
  ArchivePlanWaitReason,
  ArchiveToolSummaryItem,
  CardDiffItem,
  ChatAttachmentItem,
  ChatCitationItem,
  ChatNoteChange,
  ChatPersonAlertChange,
  ConversationAudience,
  ConversationPageContext,
  ConversationScope,
  ConversationTurnMode,
  DeterministicFactCategory,
  EvidenceQuote,
  FactSourceRecord,
  HarnessAnswerV1,
  KnowledgeCardType,
  KnowledgeVault,
  MaterialSegmentSpeakerStatus,
  PendingConfirmation,
  PersonProjectLink,
  PersonRoleType,
  PublishManifestFile,
  SourceMaterialType,
  VaultFolderCategory,
  VaultNoteModuleKey,
  VaultRevisionSource,
} from "@cangting/shared";
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { createInsertSchema, createSelectSchema } from "drizzle-zod";

export const projects = sqliteTable("projects", {
  id: text("id").primaryKey(),
  code: text("code").notNull(),
  name: text("name").notNull(),
  sceneTag: text("scene_tag").notNull(),
  ownerOrg: text("owner_org").notNull(),
  channelOrg: text("channel_org"),
  salesRep: text("sales_rep").notNull(),
  companyBackground: text("company_background").notNull(),
  currentStage: text("current_stage").notNull(),
  estimatedAmount: text("estimated_amount").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const sourceMaterials = sqliteTable("source_materials", {
  id: text("id").primaryKey(),
  projectId: text("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  type: text("type").$type<SourceMaterialType>().notNull(),
  title: text("title").notNull(),
  sourceAuthor: text("source_author").notNull(),
  recordedAt: text("recorded_at").notNull(),
  content: text("content").notNull(),
  isUserAdded: integer("is_user_added", { mode: "boolean" }).notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(0),
  updatedAt: integer("updated_at").notNull(),
});

export const knowledgeCards = sqliteTable("knowledge_cards", {
  id: text("id").primaryKey(),
  projectId: text("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  runId: text("run_id").notNull(),
  cardType: text("card_type").$type<KnowledgeCardType>().notNull(),
  title: text("title").notNull(),
  payload: text("payload", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
  changeStatus: text("change_status")
    .$type<"added" | "updated" | "resolved" | "unchanged">()
    .notNull()
    .default("unchanged"),
  changeSummary: text("change_summary"),
  updatedAt: integer("updated_at").notNull(),
});

export const agentRuns = sqliteTable("agent_runs", {
  id: text("id").primaryKey(),
  projectId: text("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  status: text("status").$type<"running" | "completed" | "failed">().notNull(),
  triggerReason: text("trigger_reason").notNull(),
  modelName: text("model_name").notNull(),
  traceEvents: text("trace_events", { mode: "json" }).$type<AgentTraceEvent[]>().notNull(),
  diffSummary: text("diff_summary", { mode: "json" }).$type<CardDiffItem[]>().notNull(),
  vaultSnapshot: text("vault_snapshot", { mode: "json" }).$type<KnowledgeVault | null>(),
  policyViolationsIntercepted: integer("policy_violations_intercepted").notNull().default(0),
  durationMs: integer("duration_ms"),
  createdAt: integer("created_at").notNull(),
});

export const vaultNotes = sqliteTable("vault_notes", {
  path: text("path").primaryKey(),
  noteId: text("note_id"),
  projectId: text("project_id"),
  personId: text("person_id"),
  category: text("category").$type<VaultFolderCategory>().notNull(),
  moduleKey: text("module_key").$type<VaultNoteModuleKey>(),
  title: text("title").notNull(),
  content: text("content").notNull(),
  contentHash: text("content_hash"),
  publishedRevisionId: text("published_revision_id"),
  releaseFilePath: text("release_file_path"),
  frozen: integer("frozen", { mode: "boolean" }).notNull().default(false),
  tags: text("tags", { mode: "json" }).$type<string[]>().notNull(),
  wikilinks: text("wikilinks", { mode: "json" }).$type<string[]>().notNull(),
  manualOverride: integer("manual_override", { mode: "boolean" }).notNull().default(false),
  version: integer("version").notNull().default(1),
  updatedAt: integer("updated_at").notNull(),
});

export const vaultRevisions = sqliteTable("vault_revisions", {
  id: text("id").primaryKey(),
  revisionId: text("revision_id"),
  notePath: text("note_path").notNull(),
  projectId: text("project_id"),
  source: text("source").$type<VaultRevisionSource>().notNull(),
  summary: text("summary").notNull(),
  contentHash: text("content_hash"),
  beforeExcerpt: text("before_excerpt").notNull(),
  afterExcerpt: text("after_excerpt").notNull(),
  excerptOnly: integer("excerpt_only", { mode: "boolean" }).notNull().default(false),
  createdAt: integer("created_at").notNull(),
});

export const peopleProfiles = sqliteTable("people_profiles", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull(),
  name: text("name").notNull(),
  aliases: text("aliases", { mode: "json" }).$type<string[]>().notNull(),
  org: text("org").notNull(),
  roleType: text("role_type").$type<PersonRoleType>().notNull(),
  stance: text("stance").notNull(),
  coreConcerns: text("core_concerns", { mode: "json" }).$type<string[]>().notNull(),
  redlines: text("redlines", { mode: "json" }).$type<string[]>().notNull(),
  mustNotMention: text("must_not_mention", { mode: "json" }).$type<string[]>().notNull(),
  linkedProjects: text("linked_projects", { mode: "json" }).$type<PersonProjectLink[]>().notNull(),
  notePath: text("note_path").notNull(),
  hasUnreadUpdate: integer("has_unread_update", { mode: "boolean" }).notNull().default(false),
  hasRedlineAlert: integer("has_redline_alert", { mode: "boolean" }).notNull().default(false),
  unreadSummary: text("unread_summary"),
  updatedAt: integer("updated_at").notNull(),
});

export const chatMessages = sqliteTable("chat_messages", {
  conversationId: text("conversation_id").notNull().default("default"),
  id: text("id").primaryKey(),
  projectId: text("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  turnId: text("turn_id"),
  scopeJson: text("scope_json", { mode: "json" }).$type<ConversationScope | null>(),
  answerJson: text("answer_json", { mode: "json" }).$type<HarnessAnswerV1 | null>(),
  role: text("role").$type<"user" | "assistant">().notNull(),
  mode: text("mode").$type<"chat" | "ingest">().notNull(),
  content: text("content").notNull(),
  attachments: text("attachments", { mode: "json" }).$type<ChatAttachmentItem[]>().notNull(),
  traceEvents: text("trace_events", { mode: "json" }).$type<AgentTraceEvent[]>().notNull(),
  updatedNotes: text("updated_notes", { mode: "json" }).$type<ChatNoteChange[]>().notNull(),
  affectedPeople: text("affected_people", { mode: "json" })
    .$type<ChatPersonAlertChange[]>()
    .notNull(),
  citationsJson: text("citations_json", { mode: "json" })
    .$type<ChatCitationItem[]>()
    .notNull()
    .default([]),
  runId: text("run_id"),
  createdAt: integer("created_at").notNull(),
});

export const rawMaterials = sqliteTable(
  "raw_materials",
  {
    materialId: text("material_id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    contentHash: text("content_hash").notNull(),
    rawPath: text("raw_path").notNull(),
    sourceType: text("source_type")
      .$type<"paste" | "upload" | "supplement" | "historical_extract">()
      .notNull(),
    fileName: text("file_name").notNull(),
    mimeType: text("mime_type").notNull(),
    byteSize: integer("byte_size").notNull(),
    parseVersion: integer("parse_version").notNull().default(1),
    coordinateMap: text("coordinate_map", { mode: "json" })
      .$type<Record<string, unknown>>()
      .notNull(),
    linkedTaskId: text("linked_task_id"),
    readonly: integer("readonly", { mode: "boolean" }).notNull().default(true),
    isHistoricalExtract: integer("is_historical_extract", { mode: "boolean" })
      .notNull()
      .default(false),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [uniqueIndex("raw_materials_project_hash_idx").on(table.projectId, table.contentHash)],
);

export const archiveJobs = sqliteTable(
  "archive_jobs",
  {
    conversationId: text("conversation_id").notNull().default("default"),
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    idempotencyKey: text("idempotency_key"),
    contentHash: text("content_hash").notNull(),
    materialId: text("material_id").notNull(),
    materialIdsJson: text("material_ids_json", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default([]),
    supplementNote: text("supplement_note"),
    userMessageId: text("user_message_id").notNull(),
    assistantMessageId: text("assistant_message_id"),
    status: text("status").$type<ArchiveJobStatus>().notNull(),
    stageDetail: text("stage_detail").notNull().default(""),
    inputText: text("input_text").notNull(),
    inputFingerprint: text("input_fingerprint"),
    checkpointStage: text("checkpoint_stage"),
    checkpointDataJson: text("checkpoint_data_json", { mode: "json" }).$type<Record<
      string,
      unknown
    > | null>(),
    toolSummaryJson: text("tool_summary_json", { mode: "json" })
      .$type<ArchiveToolSummaryItem[]>()
      .notNull()
      .default([]),
    waitingReason: text("waiting_reason"),
    nextRunAt: integer("next_run_at"),
    maxAttempts: integer("max_attempts").notNull().default(3),
    impactPlanJson: text("impact_plan_json", { mode: "json" }).$type<ArchiveImpactPlan | null>(),
    pendingConfirmationJson: text("pending_confirmation_json", {
      mode: "json",
    }).$type<PendingConfirmation | null>(),
    baseRevisionId: text("base_revision_id"),
    publishedRevisionId: text("published_revision_id"),
    modelName: text("model_name"),
    modelCalls: integer("model_calls").notNull().default(0),
    attempts: integer("attempts").notNull().default(0),
    errorMessage: text("error_message"),
    resultSummary: text("result_summary", { mode: "json" }).$type<ArchiveJobResultSummary | null>(),
    leaseOwner: text("lease_owner"),
    leaseExpiresAt: integer("lease_expires_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    completedAt: integer("completed_at"),
  },
  (table) => [
    uniqueIndex("archive_jobs_project_idem_idx").on(table.projectId, table.idempotencyKey),
  ],
);

export const archiveJobEvents = sqliteTable(
  "archive_job_events",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    taskId: text("task_id")
      .notNull()
      .references(() => archiveJobs.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    eventType: text("event_type").$type<ArchiveJobEventType>().notNull(),
    payload: text("payload", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [uniqueIndex("archive_job_events_task_seq_idx").on(table.taskId, table.seq)],
);

export const vaultPublishRevisions = sqliteTable("vault_publish_revisions", {
  id: text("id").primaryKey(),
  projectId: text("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  taskId: text("task_id"),
  parentRevisionId: text("parent_revision_id"),
  status: text("status")
    .$type<"preparing" | "staged" | "committed" | "notified" | "aborted" | "frozen" | "conflict">()
    .notNull(),
  stageDir: text("stage_dir").notNull(),
  releaseDir: text("release_dir").notNull(),
  manifestJson: text("manifest_json", { mode: "json" }).$type<PublishManifestFile[]>().notNull(),
  candidatePayloadJson: text("candidate_payload_json", { mode: "json" })
    .$type<Record<string, unknown>>()
    .notNull(),
  createdAt: integer("created_at").notNull(),
  committedAt: integer("committed_at"),
  notifiedAt: integer("notified_at"),
});

export const projectPublishPointers = sqliteTable("project_publish_pointers", {
  projectId: text("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "cascade" }),
  currentRevisionId: text("current_revision_id")
    .notNull()
    .references(() => vaultPublishRevisions.id),
  updatedAt: integer("updated_at").notNull(),
});

export const structuredFacts = sqliteTable("structured_facts", {
  id: text("id").primaryKey(),
  projectId: text("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  revisionId: text("revision_id").notNull(),
  category: text("category").$type<DeterministicFactCategory>().notNull(),
  subject: text("subject").notNull(),
  predicate: text("predicate").notNull(),
  value: text("value").notNull(),
  status: text("status").$type<"verified" | "inferred" | "pending" | "disputed">().notNull(),
  title: text("title").notNull(),
  statement: text("statement").notNull(),
  severity: text("severity").$type<"critical" | "high" | "medium" | "normal">().notNull(),
  relatedPeople: text("related_people", { mode: "json" }).$type<string[]>().notNull(),
  evidenceJson: text("evidence_json", { mode: "json" })
    .$type<AnchoredEvidenceLocation[]>()
    .notNull(),
  sourcesJson: text("sources_json", { mode: "json" })
    .$type<FactSourceRecord[]>()
    .notNull()
    .default([]),
  validFrom: text("valid_from"),
  validUntil: text("valid_until"),
  supersedesFactId: text("supersedes_fact_id"),
  supersededByFactId: text("superseded_by_fact_id"),
  createdAt: integer("created_at").notNull(),
});

export const rawMaterialSources = sqliteTable(
  "raw_material_sources",
  {
    id: text("id").primaryKey(),
    materialId: text("material_id").notNull(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    taskId: text("task_id"),
    sourceType: text("source_type").notNull(),
    sourceKind: text("source_kind").notNull(),
    fileName: text("file_name").notNull(),
    sourceAuthor: text("source_author").notNull(),
    mimeType: text("mime_type").notNull(),
    byteSize: integer("byte_size").notNull(),
    contentHash: text("content_hash").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [index("raw_material_sources_proj_mat_idx").on(table.projectId, table.materialId)],
);

export const archiveJobAttachments = sqliteTable(
  "archive_job_attachments",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => archiveJobs.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    ordinal: integer("ordinal").notNull(),
    sourceKind: text("source_kind").$type<"evidence" | "supplement">().notNull(),
    sourceType: text("source_type").$type<"paste" | "upload">().notNull(),
    fileName: text("file_name").notNull(),
    mimeType: text("mime_type").notNull(),
    byteSize: integer("byte_size").notNull(),
    stagingPath: text("staging_path"),
    contentHash: text("content_hash"),
    materialId: text("material_id"),
    parsedMetaJson: text("parsed_meta_json", { mode: "json" }).$type<Record<
      string,
      unknown
    > | null>(),
    status: text("status").$type<ArchiveJobAttachmentStatus>().notNull(),
    charCount: integer("char_count").notNull().default(0),
    parseVersion: integer("parse_version").notNull().default(1),
    errorMessage: text("error_message"),
    retryCount: integer("retry_count").notNull().default(0),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [index("archive_job_attachments_task_idx").on(table.taskId, table.ordinal)],
);

export const archiveJobDecisions = sqliteTable(
  "archive_job_decisions",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id").notNull(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    baseRevisionId: text("base_revision_id"),
    decision: text("decision").$type<ArchiveDecisionKind>().notNull(),
    reason: text("reason").notNull(),
    targetsJson: text("targets_json", { mode: "json" })
      .$type<Array<Record<string, unknown>>>()
      .notNull(),
    operator: text("operator"),
    userAction: text("user_action"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [index("archive_job_decisions_task_idx").on(table.projectId, table.taskId)],
);

export const vaultEntityAliases = sqliteTable(
  "vault_entity_aliases",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id").notNull(),
    entityKind: text("entity_kind").$type<"project" | "person" | "term">().notNull(),
    entityId: text("entity_id").notNull(),
    alias: text("alias").notNull(),
    normalizedAlias: text("normalized_alias").notNull(),
    sourceRevisionId: text("source_revision_id"),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    index("vault_entity_aliases_proj_norm_idx").on(table.projectId, table.normalizedAlias),
  ],
);

export const vaultShortTerms = sqliteTable(
  "vault_short_terms",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: text("project_id").notNull(),
    term: text("term").notNull(),
    targetKind: text("target_kind").$type<"note" | "material" | "person" | "fact">().notNull(),
    targetId: text("target_id").notNull(),
    title: text("title").notNull(),
    lineStart: integer("line_start").notNull().default(1),
    snippet: text("snippet").notNull(),
    weight: integer("weight").notNull().default(1),
    sourceRevisionId: text("source_revision_id"),
  },
  (table) => [
    index("vault_short_terms_proj_term_idx").on(table.projectId, table.term),
    index("vault_short_terms_term_kind_idx").on(table.term, table.targetKind),
  ],
);

export const vaultBacklinks = sqliteTable("vault_backlinks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  projectId: text("project_id"),
  sourcePath: text("source_path").notNull(),
  targetKey: text("target_key").notNull(),
  resolvedTargetId: text("resolved_target_id"),
  isOrphan: integer("is_orphan", { mode: "boolean" }).notNull().default(false),
  sourceRevisionId: text("source_revision_id"),
});

export const vaultIndexMeta = sqliteTable("vault_index_meta", {
  key: text("key").primaryKey(),
  valueJson: text("value_json", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const schemaMigrations = sqliteTable("schema_migrations", {
  version: text("version").primaryKey(),
  name: text("name").notNull(),
  checkpointStage: text("checkpoint_stage").notNull(),
  checkpointJson: text("checkpoint_json", { mode: "json" })
    .$type<Record<string, unknown>>()
    .notNull(),
  status: text("status").$type<"running" | "completed" | "failed">().notNull(),
  summaryJson: text("summary_json", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
  appliedAt: integer("applied_at").notNull(),
});

export const vaultPathAliases = sqliteTable("vault_path_aliases", {
  aliasPath: text("alias_path").primaryKey(),
  canonicalPath: text("canonical_path").notNull(),
  projectId: text("project_id"),
  createdAt: integer("created_at").notNull(),
});

export const vaultMigrationConflicts = sqliteTable("vault_migration_conflicts", {
  id: text("id").primaryKey(),
  projectId: text("project_id"),
  notePath: text("note_path").notNull(),
  legacyPath: text("legacy_path").notNull(),
  dbContent: text("db_content").notNull(),
  dbHash: text("db_hash").notNull(),
  diskContent: text("disk_content").notNull(),
  diskHash: text("disk_hash").notNull(),
  dbBackupPath: text("db_backup_path").notNull(),
  diskBackupPath: text("disk_backup_path").notNull(),
  status: text("status").$type<"pending" | "resolved_db" | "resolved_disk">().notNull(),
  createdAt: integer("created_at").notNull(),
  resolvedAt: integer("resolved_at"),
});

export const personReadCursors = sqliteTable(
  "person_read_cursors",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    projectId: text("project_id").notNull(),
    personId: text("person_id").notNull(),
    lastReadRevisionId: text("last_read_revision_id"),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("person_read_cursors_triple_idx").on(table.userId, table.projectId, table.personId),
  ],
);

export const systemRuntimeFlags = sqliteTable("system_runtime_flags", {
  key: text("key").primaryKey(),
  valueJson: text("value_json", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const migrationReplayLogs = sqliteTable("migration_replay_logs", {
  id: text("id").primaryKey(),
  method: text("method").notNull(),
  path: text("path").notNull(),
  projectId: text("project_id"),
  payloadDigest: text("payload_digest").notNull(),
  reason: text("reason").notNull(),
  createdAt: integer("created_at").notNull(),
});

export const personProjectMemberships = sqliteTable(
  "person_project_memberships",
  {
    id: text("id").primaryKey(),
    personId: text("person_id")
      .notNull()
      .references(() => peopleProfiles.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    roleType: text("role_type").$type<PersonRoleType>().notNull(),
    relationLabel: text("relation_label").notNull(),
    revisionId: text("revision_id").notNull(),
    hasUnreadUpdate: integer("has_unread_update", { mode: "boolean" }).notNull().default(false),
    unreadSummary: text("unread_summary"),
    hasRedlineAlert: integer("has_redline_alert", { mode: "boolean" }).notNull().default(false),
    evidenceJson: text("evidence_json", { mode: "json" })
      .$type<AnchoredEvidenceLocation[]>()
      .notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("person_project_memberships_pair_idx").on(table.personId, table.projectId),
  ],
);

export const conversations = sqliteTable(
  "conversations",
  {
    id: text("id").primaryKey(),
    operatorId: text("operator_id").notNull().default("local-operator"),
    title: text("title").notNull(),
    defaultProjectId: text("default_project_id").references(() => projects.id, {
      onDelete: "set null",
    }),
    lastScopeJson: text("last_scope_json", { mode: "json" }).$type<ConversationScope | null>(),
    audience: text("audience").$type<ConversationAudience>().notNull().default("internal"),
    summaryText: text("summary_text"),
    summaryScopeKey: text("summary_scope_key"),
    isLegacyReadonly: integer("is_legacy_readonly", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [index("conversations_operator_updated_idx").on(table.operatorId, table.updatedAt)],
);

export const conversationTurns = sqliteTable(
  "conversation_turns",
  {
    id: text("id").primaryKey(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    runId: text("run_id").notNull(),
    operatorId: text("operator_id").notNull().default("local-operator"),
    idempotencyKey: text("idempotency_key"),
    mode: text("mode").$type<ConversationTurnMode>().notNull(),
    audience: text("audience").$type<ConversationAudience>().notNull().default("internal"),
    pageJson: text("page_json", { mode: "json" }).$type<ConversationPageContext>().notNull(),
    scopeJson: text("scope_json", { mode: "json" }).$type<ConversationScope>().notNull(),
    scopeRef: text("scope_ref").notNull(),
    revisionVectorJson: text("revision_vector_json", { mode: "json" })
      .$type<Record<string, string | null>>()
      .notNull(),
    userMessageId: text("user_message_id").notNull(),
    assistantMessageId: text("assistant_message_id"),
    status: text("status").$type<"running" | "completed" | "cancelled" | "failed">().notNull(),
    answerJson: text("answer_json", { mode: "json" }).$type<HarnessAnswerV1 | null>(),
    errorMessage: text("error_message"),
    createdAt: integer("created_at").notNull(),
    completedAt: integer("completed_at"),
  },
  (table) => [
    index("conversation_turns_conv_created_idx").on(table.conversationId, table.createdAt),
    uniqueIndex("conversation_turns_conv_idem_idx").on(table.conversationId, table.idempotencyKey),
  ],
);

export const materialSegments = sqliteTable(
  "material_segments",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    materialId: text("material_id")
      .notNull()
      .references(() => sourceMaterials.id, { onDelete: "cascade" }),
    contentHash: text("content_hash").notNull(),
    parseVersion: integer("parse_version").notNull().default(1),
    ordinal: integer("ordinal").notNull(),
    rawSpeakerLabel: text("raw_speaker_label"),
    speakerStatus: text("speaker_status")
      .$type<MaterialSegmentSpeakerStatus>()
      .notNull()
      .default("narration"),
    resolvedPersonId: text("resolved_person_id"),
    occurredAtText: text("occurred_at_text"),
    occurredAtMs: integer("occurred_at_ms"),
    timezoneText: text("timezone_text"),
    lineStart: integer("line_start").notNull(),
    lineEnd: integer("line_end").notNull(),
    startOffset: integer("start_offset").notNull(),
    endOffset: integer("end_offset").notNull(),
    rawStartOffset: integer("raw_start_offset"),
    rawEndOffset: integer("raw_end_offset"),
    paragraphIndex: integer("paragraph_index"),
    sheetName: text("sheet_name"),
    cellRef: text("cell_ref"),
    text: text("text").notNull(),
    normalizedTerms: text("normalized_terms").notNull().default(""),
    sourceRevisionId: text("source_revision_id"),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("material_segments_mat_ver_ord_idx").on(
      table.materialId,
      table.parseVersion,
      table.ordinal,
    ),
    index("material_segments_proj_mat_idx").on(table.projectId, table.materialId, table.ordinal),
  ],
);

export const vaultNoteBlocks = sqliteTable(
  "vault_note_blocks",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    notePath: text("note_path").notNull(),
    blockId: text("block_id").notNull(),
    heading: text("heading").notNull(),
    content: text("content").notNull(),
    blockHash: text("block_hash").notNull(),
    isManualLocked: integer("is_manual_locked", { mode: "boolean" }).notNull().default(false),
    lockedBy: text("locked_by"),
    lockedReason: text("locked_reason"),
    revisionId: text("revision_id"),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("vault_note_blocks_path_block_idx").on(table.notePath, table.blockId),
    index("vault_note_blocks_proj_idx").on(table.projectId, table.notePath),
  ],
);

export const archivePlanItems = sqliteTable(
  "archive_plan_items",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => archiveJobs.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    groupId: text("group_id").notNull(),
    itemKind: text("item_kind")
      .$type<"fact" | "person" | "note_block" | "cross_project_noise">()
      .notNull(),
    status: text("status").$type<ArchivePlanItemStatus>().notNull(),
    waitReason: text("wait_reason").$type<ArchivePlanWaitReason | null>(),
    dependsOnItemIdsJson: text("depends_on_item_ids_json", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default([]),
    targetNotePathsJson: text("target_note_paths_json", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default([]),
    targetBlockIdsJson: text("target_block_ids_json", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default([]),
    baseRevisionId: text("base_revision_id"),
    publishedRevisionId: text("published_revision_id"),
    blockHash: text("block_hash"),
    proposalHash: text("proposal_hash").notNull(),
    title: text("title").notNull(),
    summary: text("summary").notNull(),
    beforeValue: text("before_value"),
    afterValue: text("after_value"),
    payloadJson: text("payload_json", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    evidenceJson: text("evidence_json", { mode: "json" }).$type<EvidenceQuote[]>().notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    index("archive_plan_items_task_idx").on(table.taskId, table.status),
    index("archive_plan_items_proj_status_idx").on(table.projectId, table.status),
  ],
);

export const selectProjectSchema = createSelectSchema(projects);
export const insertProjectSchema = createInsertSchema(projects);

export const selectMaterialSchema = createSelectSchema(sourceMaterials);
export const insertMaterialSchema = createInsertSchema(sourceMaterials);

export const selectKnowledgeCardSchema = createSelectSchema(knowledgeCards);
export const selectAgentRunSchema = createSelectSchema(agentRuns);

export type ProjectRow = typeof projects.$inferSelect;
export type MaterialRow = typeof sourceMaterials.$inferSelect;
export type KnowledgeCardRow = typeof knowledgeCards.$inferSelect;
export type AgentRunRow = typeof agentRuns.$inferSelect;
export type VaultNoteRow = typeof vaultNotes.$inferSelect;
export type VaultRevisionRow = typeof vaultRevisions.$inferSelect;
export type PersonProfileRow = typeof peopleProfiles.$inferSelect;
export type ChatMessageRow = typeof chatMessages.$inferSelect;
export type RawMaterialRow = typeof rawMaterials.$inferSelect;
export type ArchiveJobRow = typeof archiveJobs.$inferSelect;
export type ArchiveJobEventRow = typeof archiveJobEvents.$inferSelect;
export type VaultPublishRevisionRow = typeof vaultPublishRevisions.$inferSelect;
export type ProjectPublishPointerRow = typeof projectPublishPointers.$inferSelect;
export type StructuredFactRow = typeof structuredFacts.$inferSelect;
export type PersonProjectMembershipRow = typeof personProjectMemberships.$inferSelect;
export type RawMaterialSourceRow = typeof rawMaterialSources.$inferSelect;
export type ArchiveJobAttachmentRow = typeof archiveJobAttachments.$inferSelect;
export type ArchiveJobDecisionRow = typeof archiveJobDecisions.$inferSelect;
export type VaultEntityAliasRow = typeof vaultEntityAliases.$inferSelect;
export type VaultShortTermRow = typeof vaultShortTerms.$inferSelect;
export type VaultBacklinkRow = typeof vaultBacklinks.$inferSelect;
export type VaultIndexMetaRow = typeof vaultIndexMeta.$inferSelect;
export type SchemaMigrationRow = typeof schemaMigrations.$inferSelect;
export type VaultPathAliasRow = typeof vaultPathAliases.$inferSelect;
export type VaultMigrationConflictRow = typeof vaultMigrationConflicts.$inferSelect;
export type PersonReadCursorRow = typeof personReadCursors.$inferSelect;
export type SystemRuntimeFlagRow = typeof systemRuntimeFlags.$inferSelect;
export type MigrationReplayLogRow = typeof migrationReplayLogs.$inferSelect;
export type ConversationRow = typeof conversations.$inferSelect;
export type ConversationTurnRow = typeof conversationTurns.$inferSelect;
export type MaterialSegmentRow = typeof materialSegments.$inferSelect;
export type VaultNoteBlockRow = typeof vaultNoteBlocks.$inferSelect;
export type ArchivePlanItemRow = typeof archivePlanItems.$inferSelect;
