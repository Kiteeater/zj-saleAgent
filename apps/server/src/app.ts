import { Hono } from "hono";
import { ensureTables } from "./db/index.js";
import { agentRoutes } from "./routes/agent.js";
import { archiveEventRoutes } from "./routes/archive/events.js";
import { archiveJobRoutes } from "./routes/archive/jobs.js";
import { briefingRoutes } from "./routes/briefing.js";
import { conversationTurnRoutes } from "./routes/chat/conversation-turns.js";
import { conversationRoutes } from "./routes/chat/conversations.js";
import { chatRoutes } from "./routes/chat/project-chat.js";
import { healthRoutes } from "./routes/health.js";
import { createApiRouter } from "./routes/middleware.js";
import { peopleRoutes } from "./routes/people.js";
import { actionRoutes } from "./routes/projects/actions.js";
import { decisionRoutes } from "./routes/projects/decision-chain.js";
import { materialImportRoutes } from "./routes/projects/material-import.js";
import { materialRoutes } from "./routes/projects/materials.js";
import { projectResetRoutes, projectRoutes } from "./routes/projects/projects.js";
import { draftRoutes } from "./routes/vault/drafts.js";
import { vaultOverviewRoutes, vaultRoutes, vaultSearchRoutes } from "./routes/vault/notes.js";

ensureTables();

const apiRoutes = createApiRouter()
  .route("/", healthRoutes)
  .route("/", briefingRoutes)
  .route("/projects", projectRoutes)
  .route("/projects", materialRoutes)
  .route("/projects", projectResetRoutes)
  .route("/", actionRoutes)
  .route("/projects", agentRoutes)
  .route("/people", peopleRoutes)
  .route("/vault", vaultRoutes)
  .route("/", draftRoutes)
  .route("/vault", vaultSearchRoutes)
  .route("/projects", decisionRoutes)
  .route("/projects", vaultOverviewRoutes)
  .route("/projects", materialImportRoutes)
  .route("/projects", archiveJobRoutes)
  .route("/projects", archiveEventRoutes)
  .route("/conversations", conversationRoutes)
  .route("/conversations", conversationTurnRoutes)
  .route("/projects", chatRoutes);

export const app = new Hono().route("/api", apiRoutes);
export type AppType = typeof app;
