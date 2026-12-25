import { createRequire } from "node:module";
import path from "node:path";
import type { ParsedFileResult, SourceMaterialType } from "@cangting/shared";

const require = createRequire(import.meta.url);
const mammoth = require("mammoth") as typeof import("mammoth");
const XLSX = require("xlsx") as typeof import("xlsx");

export const SUPPORTED_FILE_EXTENSIONS = [".docx", ".xlsx", ".xls", ".csv", ".txt", ".md"] as const;
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

const KNOWN_PERSON_ALIASES: Array<{ canonical: string; patterns: RegExp[] }> = [
  { canonical: "邱主任", patterns: [/邱主任/, /老邱/, /我邱/] },
  { canonical: "吕师傅", patterns: [/吕师傅/, /老吕/] },
  { canonical: "贺旭", patterns: [/贺旭/, /贺工/, /贺总/, /老贺/] },
  { canonical: "林可", patterns: [/林可/, /小林/, /林工/] },
  { canonical: "小方", patterns: [/小方/] },
  { canonical: "许工", patterns: [/许工/] },
];

const CROSS_PROJECT_KEYWORDS = [
  { term: "望桐", hint: "望桐桥（北洄河跨河桥梁巡查 CT-26110）" },
  { term: "7号墩", hint: "7号墩巡查表（CT-26110）" },
  { term: "七号墩", hint: "七号墩巡查表（CT-26110）" },
  { term: "北洄河", hint: "北洄河桥梁巡查（CT-26110）" },
  { term: "CT-26110", hint: "CT-26110 桥梁巡查项目" },
  { term: "湾屿", hint: "湾屿理工高校科研项目" },
  { term: "南渡", hint: "南渡相关项目" },
];

function formatNowShort(): string {
  return new Date().toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function normalizeNewlines(text: string): string {
  return text
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function escapeMarkdownCell(value: unknown): string {
  return String(value ?? "")
    .replace(/\r?\n/g, " ")
    .replace(/\|/g, "\\|")
    .trim();
}

function workbookToMarkdown(workbook: import("xlsx").WorkBook): string {
  const sections: string[] = [];

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;
    const rawRows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      defval: "",
    });

    const nonEmptyRows = rawRows.filter((row) =>
      row.some((cell) => String(cell ?? "").trim().length > 0),
    );
    if (nonEmptyRows.length === 0) continue;

    let maxCols = 0;
    for (const row of nonEmptyRows) {
      let lastNonEmpty = -1;
      for (let i = row.length - 1; i >= 0; i--) {
        if (String(row[i] ?? "").trim().length > 0) {
          lastNonEmpty = i;
          break;
        }
      }
      if (lastNonEmpty + 1 > maxCols) {
        maxCols = lastNonEmpty + 1;
      }
    }
    if (maxCols === 0) continue;

    const normalizedRows = nonEmptyRows.map((row) => {
      const cells: string[] = [];
      for (let i = 0; i < maxCols; i++) {
        cells.push(escapeMarkdownCell(row[i] ?? ""));
      }
      return cells;
    });

    const header = normalizedRows[0] ?? [];
    const divider = header.map(() => "---");
    const body = normalizedRows.slice(1);

    const lines = [
      `### 工作表：${sheetName}`,
      "",
      `| ${header.join(" | ")} |`,
      `| ${divider.join(" | ")} |`,
      ...body.map((row) => `| ${row.join(" | ")} |`),
    ];
    sections.push(lines.join("\n"));
  }

  return sections.join("\n\n").trim();
}

function inferMaterialType(ext: string, content: string): SourceMaterialType {
  if (ext === ".xlsx" || ext === ".xls" || ext === ".csv") {
    return "table_data";
  }

  const hasMdTable = /^\|.+\|\s*\n\|\s*[-:| ]+\|/m.test(content);
  if (hasMdTable && content.includes("### 工作表：")) {
    return "table_data";
  }

  const hmsMatches = content.match(/\b\d{2}:\d{2}:\d{2}\b/g) ?? [];
  if (hmsMatches.length >= 2 || /发言人[A-Z0-9]/.test(content) || content.includes("自动转写")) {
    return "transcript";
  }

  const chatLineRegex =
    /^\s*(?:(?:20\d{2}[./-]\d{1,2}[./-]\d{1,2}|\d{1,2}月\d{1,2}日)\s+)?(?:\d{1,2}:\d{2}\s+)?[\u4e00-\u9fa5A-Za-z0-9（）()]{2,14}[：:]\s*\S+/gm;
  const chatLines = content.match(chatLineRegex) ?? [];
  if (content.includes("微信") || chatLines.length >= 2) {
    return "wechat_chat";
  }

  if (content.includes("项目卡") || (content.includes("业主单位") && content.includes("阶段"))) {
    return "project_card";
  }

  return "field_note";
}

function detectPeople(content: string): string[] {
  const found = new Set<string>();
  for (const entry of KNOWN_PERSON_ALIASES) {
    if (entry.patterns.some((re) => re.test(content))) {
      found.add(entry.canonical);
    }
  }

  const chatSpeakerRegex =
    /^\s*(?:\d{1,2}:\d{2}\s+|\d{1,2}月\d{1,2}日\s*)?([\u4e00-\u9fa5]{2,5})[：:]\s*\S+/gm;
  for (const match of content.matchAll(chatSpeakerRegex)) {
    const rawSpeaker = match[1]?.trim();
    if (!rawSpeaker) continue;
    if (
      /^(时间|项目|阶段|业主|代理|备注|地址|标题|来源|问题|说明|结论|注意|总结|日期|单位)$/.test(
        rawSpeaker,
      )
    ) {
      continue;
    }
    const matchedCanonical = KNOWN_PERSON_ALIASES.find((p) =>
      p.patterns.some((re) => re.test(rawSpeaker)),
    );
    found.add(matchedCanonical ? matchedCanonical.canonical : rawSpeaker);
  }

  return [...found];
}

function detectCrossProjectHints(content: string): string[] {
  const hints = new Set<string>();
  for (const kw of CROSS_PROJECT_KEYWORDS) {
    if (content.includes(kw.term)) {
      hints.add(kw.hint);
    }
  }
  return [...hints];
}

function inferRecordedAt(content: string): string {
  const head = content.slice(0, 400);
  const fullDateMatch = head.match(/20\d{2}[./-]\d{1,2}[./-]\d{1,2}(?:\s+\d{1,2}:\d{2})?/);
  if (fullDateMatch?.[0]) {
    return fullDateMatch[0].replace(/\./g, "-").replace(/\//g, "-");
  }
  const zhDateMatch = head.match(/\d{1,2}\s*月\s*\d{1,2}\s*日(?:\s+\d{1,2}:\d{2})?/);
  if (zhDateMatch?.[0]) {
    return zhDateMatch[0].replace(/\s+/g, " ").trim();
  }
  return formatNowShort();
}

const TYPE_LABEL_MAP: Record<SourceMaterialType, string> = {
  project_card: "项目卡",
  transcript: "录音转写",
  field_note: "现场随记",
  wechat_chat: "微信沟通",
  table_data: "表格资料",
  other: "补充材料",
};

export function inferMaterialMetadata(params: {
  fileName?: string;
  content: string;
}): Omit<ParsedFileResult, "content" | "charCount"> {
  const fileName = params.fileName?.trim() || "直接粘贴文本.txt";
  const ext = path.extname(fileName).toLowerCase() || ".txt";
  const stem = path.basename(fileName, ext).trim();
  const inferredType = inferMaterialType(ext, params.content);
  const detectedPeople = detectPeople(params.content);
  const crossProjectHints = detectCrossProjectHints(params.content);
  const inferredRecordedAt = inferRecordedAt(params.content);

  const externalPeople = detectedPeople.filter((p) => p !== "林可");
  const primaryPeople = externalPeople.length > 0 ? externalPeople : detectedPeople;

  let inferredAuthor: string;
  if (primaryPeople.length === 1 && inferredType === "wechat_chat") {
    inferredAuthor = `微信 · ${primaryPeople[0]}`;
  } else if (primaryPeople.length > 0) {
    inferredAuthor = primaryPeople.slice(0, 3).join(" / ");
  } else if (params.fileName && stem) {
    inferredAuthor = stem.slice(0, 40);
  } else {
    inferredAuthor = "林可随手导入";
  }

  let inferredTitle: string;
  if (params.fileName && stem && fileName !== "直接粘贴文本.txt") {
    inferredTitle = stem.slice(0, 60);
  } else if (primaryPeople.length > 0) {
    inferredTitle = `${TYPE_LABEL_MAP[inferredType]}｜${primaryPeople.slice(0, 2).join("、")}`;
  } else {
    const firstLine =
      params.content
        .split("\n")
        .map((line) => line.trim())
        .find((line) => line.length > 0) ?? "新同步材料";
    inferredTitle = firstLine.slice(0, 48);
  }

  return {
    fileName,
    extension: ext,
    inferredType,
    inferredTitle,
    inferredAuthor,
    inferredRecordedAt,
    detectedPeople,
    crossProjectHints,
  };
}

export async function parseUploadedFileBuffer(params: {
  fileName: string;
  buffer: Buffer;
}): Promise<ParsedFileResult> {
  if (params.buffer.byteLength > MAX_UPLOAD_BYTES) {
    throw new Error(`文件「${params.fileName}」超过 10MB 大小限制，请拆分后再导入。`);
  }

  const ext = path.extname(params.fileName).toLowerCase();
  if (!(SUPPORTED_FILE_EXTENSIONS as readonly string[]).includes(ext)) {
    throw new Error(
      `不支持的文件格式「${ext || "未知"}」，请上传 .docx / .xlsx / .xls / .csv / .txt / .md 文件`,
    );
  }

  let extracted = "";
  if (ext === ".docx") {
    const res = await mammoth.extractRawText({ buffer: params.buffer });
    extracted = normalizeNewlines(res.value);
    if (!extracted) {
      throw new Error(`Word 文档「${params.fileName}」未提取到可用正文文本。`);
    }
  } else if (ext === ".xlsx" || ext === ".xls") {
    const wb = XLSX.read(params.buffer, { type: "buffer" });
    extracted = workbookToMarkdown(wb);
    if (!extracted) {
      throw new Error(`表格文件「${params.fileName}」不包含有效数据行。`);
    }
  } else if (ext === ".csv") {
    const csvString = params.buffer.toString("utf8").replace(/^\uFEFF/, "");
    const wb = XLSX.read(csvString, { type: "string" });
    extracted = workbookToMarkdown(wb);
    if (!extracted) {
      throw new Error(`CSV 文件「${params.fileName}」不包含有效数据行。`);
    }
  } else {
    extracted = normalizeNewlines(params.buffer.toString("utf8"));
    if (!extracted) {
      throw new Error(`文本文件「${params.fileName}」内容为空。`);
    }
  }

  const meta = inferMaterialMetadata({
    fileName: params.fileName,
    content: extracted,
  });

  return {
    ...meta,
    charCount: extracted.length,
    content: extracted,
  };
}

export function parseRawTextImport(params: {
  rawText: string;
  fileName?: string;
  title?: string;
  sourceAuthor?: string;
}): ParsedFileResult {
  const normalized = normalizeNewlines(params.rawText);
  if (!normalized) {
    throw new Error("导入内容不能为空。");
  }

  const meta = inferMaterialMetadata({
    fileName: params.fileName,
    content: normalized,
  });

  return {
    ...meta,
    inferredTitle: params.title?.trim() || meta.inferredTitle,
    inferredAuthor: params.sourceAuthor?.trim() || meta.inferredAuthor,
    charCount: normalized.length,
    content: normalized,
  };
}
