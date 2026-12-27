import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import dotenv from "dotenv";
import { app } from "./app.js";
import { ensureTables } from "./db/index.js";
import { seedSceneC } from "./db/seed.js";
import { scheduleArchiveWorker } from "./vault/archive-jobs.js";
import { cleanupOrphanRawFiles, recoverPendingPublications } from "./vault/publish-service.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");
dotenv.config({ path: path.join(repoRoot, ".env") });
dotenv.config();

ensureTables();
recoverPendingPublications();
cleanupOrphanRawFiles();

if (process.env.ENABLE_DEMO_SEED === "1" || process.env.ENABLE_DEMO_SEED === "true") {
  seedSceneC(false);
}

if (process.env.ARCHIVE_WORKER_AUTOSTART !== "0") {
  scheduleArchiveWorker();
}

// Serve production Vite build when present (single-container deployment)
const webDistDir = path.resolve(repoRoot, "apps/web/dist");
if (fs.existsSync(webDistDir)) {
  app.use(
    "/*",
    serveStatic({
      root: path.relative(process.cwd(), webDistDir),
    }),
  );
  app.get("*", (c) => {
    const indexPath = path.join(webDistDir, "index.html");
    const html = fs.readFileSync(indexPath, "utf-8");
    return c.html(html);
  });
}

const port = Number(process.env.PORT ?? 3001);
const hostname = process.env.HOST ?? "0.0.0.0";
console.log(`[cangting-agent] Server listening on http://${hostname}:${port}`);
serve({
  fetch: app.fetch,
  hostname,
  port,
});
