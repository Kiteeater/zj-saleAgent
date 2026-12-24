import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import dotenv from "dotenv";
import { app } from "./app.js";
import { seedSceneC } from "./db/seed.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");
dotenv.config({ path: path.join(repoRoot, ".env") });
dotenv.config();

// Auto-initialize SQLite tables and Scene C seed data on boot
seedSceneC(false);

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
