import type {
  AgentTraceEvent,
  CardDiffItem,
  ChatAttachmentItem,
  ChatNoteChange,
  ChatPersonAlertChange,
  KnowledgeCardType,
  KnowledgeVault,
  PersonProjectLink,
  PersonRoleType,
  SourceMaterialType,
  VaultFolderCategory,
  VaultRevisionSource,
} from "@cangting/shared";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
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
  projectId: text("project_id"),
  personId: text("person_id"),
  category: text("category").$type<VaultFolderCategory>().notNull(),
  title: text("title").notNull(),
  content: text("content").notNull(),
  tags: text("tags", { mode: "json" }).$type<string[]>().notNull(),
  wikilinks: text("wikilinks", { mode: "json" }).$type<string[]>().notNull(),
  manualOverride: integer("manual_override", { mode: "boolean" }).notNull().default(false),
  version: integer("version").notNull().default(1),
  updatedAt: integer("updated_at").notNull(),
});

export const vaultRevisions = sqliteTable("vault_revisions", {
  id: text("id").primaryKey(),
  notePath: text("note_path").notNull(),
  projectId: text("project_id"),
  source: text("source").$type<VaultRevisionSource>().notNull(),
  summary: text("summary").notNull(),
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

// Auto-derived Zod schemas from Drizzle schema (Single Source of Truth)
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
