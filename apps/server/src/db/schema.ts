import type {
  AgentTraceEvent,
  AnchoredEvidenceLocation,
  ArchiveJobEventType,
  ArchiveJobResultSummary,
  ArchiveJobStatus,
  CardDiffItem,
  ChatAttachmentItem,
  ChatNoteChange,
  ChatPersonAlertChange,
  DeterministicFactCategory,
  KnowledgeCardType,
  KnowledgeVault,
  PersonProjectLink,
  PersonRoleType,
  PublishManifestFile,
  SourceMaterialType,
  VaultFolderCategory,
  VaultNoteModuleKey,
  VaultRevisionSource,
} from "@cangting/shared";
import { integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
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
  id: text("id").primaryKey(),
  projectId: text("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  role: text("role").$type<"user" | "assistant">().notNull(),
  mode: text("mode").$type<"chat" | "ingest">().notNull(),
  content: text("content").notNull(),
  attachments: text("attachments", { mode: "json" }).$type<ChatAttachmentItem[]>().notNull(),
  traceEvents: text("trace_events", { mode: "json" }).$type<AgentTraceEvent[]>().notNull(),
  updatedNotes: text("updated_notes", { mode: "json" }).$type<ChatNoteChange[]>().notNull(),
  affectedPeople: text("affected_people", { mode: "json" })
    .$type<ChatPersonAlertChange[]>()
    .notNull(),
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
    sourceType: text("source_type").$type<"paste" | "upload">().notNull(),
    fileName: text("file_name").notNull(),
    mimeType: text("mime_type").notNull(),
    byteSize: integer("byte_size").notNull(),
    parseVersion: integer("parse_version").notNull().default(1),
    coordinateMap: text("coordinate_map", { mode: "json" })
      .$type<Record<string, unknown>>()
      .notNull(),
    linkedTaskId: text("linked_task_id"),
    readonly: integer("readonly", { mode: "boolean" }).notNull().default(true),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [uniqueIndex("raw_materials_project_hash_idx").on(table.projectId, table.contentHash)],
);

export const archiveJobs = sqliteTable(
  "archive_jobs",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    idempotencyKey: text("idempotency_key"),
    contentHash: text("content_hash").notNull(),
    materialId: text("material_id").notNull(),
    userMessageId: text("user_message_id").notNull(),
    assistantMessageId: text("assistant_message_id"),
    status: text("status").$type<ArchiveJobStatus>().notNull(),
    stageDetail: text("stage_detail").notNull().default(""),
    inputText: text("input_text").notNull(),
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
