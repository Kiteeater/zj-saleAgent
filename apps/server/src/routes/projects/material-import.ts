import type { ParsedFileResult } from "@cangting/shared";
import { Hono } from "hono";
import {
  type MaterialImportEntry,
  importMaterials,
} from "../../services/projects/material-import.js";
import { getProject } from "../../services/projects/projects.js";
import { parseRawTextImport, parseUploadedFileBuffer } from "../../vault/file-parser.js";
import { collectUploadedFiles } from "../shared/uploads.js";

export const materialImportRoutes = new Hono()
  .post("/:projectId/files/parse", async (c) => {
    const projectId = c.req.param("projectId");
    const project = getProject(projectId);
    if (!project) {
      return c.json({ error: "项目不存在" }, 404);
    }

    try {
      const contentType = c.req.header("content-type") ?? "";
      const parsed: ParsedFileResult[] = [];

      if (contentType.includes("multipart/form-data")) {
        const formBody = (await c.req.parseBody({ all: true })) as Record<string, unknown>;
        const files = collectUploadedFiles(formBody);
        if (files.length === 0) {
          return c.json({ error: "未检测到上传文件" }, 400);
        }
        for (const f of files) {
          const buf = Buffer.from(await f.arrayBuffer());
          parsed.push(await parseUploadedFileBuffer({ fileName: f.name, buffer: buf }));
        }
      } else {
        const json = (await c.req.json()) as {
          fileName?: string;
          base64?: string;
          rawText?: string;
        };
        if (json.base64 && json.fileName) {
          const buf = Buffer.from(json.base64, "base64");
          parsed.push(await parseUploadedFileBuffer({ fileName: json.fileName, buffer: buf }));
        } else if (json.rawText) {
          parsed.push(parseRawTextImport({ rawText: json.rawText, fileName: json.fileName }));
        } else {
          return c.json({ error: "请提供上传文件、base64 或 rawText" }, 400);
        }
      }

      return c.json({ parsed });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  })
  .post("/:projectId/materials/import", async (c) => {
    const projectId = c.req.param("projectId");
    const project = getProject(projectId);
    if (!project) {
      return c.json({ error: "项目不存在" }, 404);
    }

    try {
      const contentType = c.req.header("content-type") ?? "";
      const entries: MaterialImportEntry[] = [];

      if (contentType.includes("multipart/form-data")) {
        const formBody = (await c.req.parseBody({ all: true })) as Record<string, unknown>;
        const files = collectUploadedFiles(formBody);
        const rawText = typeof formBody.rawText === "string" ? formBody.rawText : "";
        for (const f of files) {
          const buf = Buffer.from(await f.arrayBuffer());
          entries.push({
            parsed: await parseUploadedFileBuffer({ fileName: f.name, buffer: buf }),
            rawBuffer: buf,
            mimeType: f.type || "application/octet-stream",
            sourceType: "upload",
          });
        }
        if (rawText.trim()) {
          entries.push({
            parsed: parseRawTextImport({ rawText }),
            mimeType: "text/plain; charset=utf-8",
            sourceType: "paste",
          });
        }
      } else {
        const json = (await c.req.json()) as {
          fileName?: string;
          base64?: string;
          rawText?: string;
          title?: string;
          sourceAuthor?: string;
        };
        if (json.base64 && json.fileName) {
          const buf = Buffer.from(json.base64, "base64");
          entries.push({
            parsed: await parseUploadedFileBuffer({ fileName: json.fileName, buffer: buf }),
            rawBuffer: buf,
            mimeType: "application/octet-stream",
            sourceType: "upload",
          });
        } else if (json.rawText) {
          entries.push({
            parsed: parseRawTextImport({
              rawText: json.rawText,
              fileName: json.fileName,
              title: json.title,
              sourceAuthor: json.sourceAuthor,
            }),
            mimeType: "text/plain; charset=utf-8",
            sourceType: "paste",
          });
        }
      }

      if (entries.length === 0) {
        return c.json({ error: "未提供可导入的文件或文本" }, 400);
      }

      return c.json(importMaterials(project, entries), 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });
