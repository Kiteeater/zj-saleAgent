import type {
  AgentTraceEvent,
  CardDiffItem,
  KnowledgeCardType,
  KnowledgeVault,
  SourceMaterialType,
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
