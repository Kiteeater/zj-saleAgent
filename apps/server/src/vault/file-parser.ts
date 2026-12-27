import { createRequire } from "node:module";
import path from "node:path";
import zlib from "node:zlib";
import type {
  MaterialCoordinateMap,
  MaterialSegmentSpeakerStatus,
  NormToRawSegment,
  ParagraphCoordinateEntry,
  ParsedFileResult,
  SourceMaterialType,
  TableCellCoordinateEntry,
} from "@cangting/shared";

const require = createRequire(import.meta.url);
const mammoth = require("mammoth") as typeof import("mammoth");
const XLSX = require("xlsx") as typeof import("xlsx");

export const SUPPORTED_FILE_EXTENSIONS = [".docx", ".xlsx", ".xls", ".csv", ".txt", ".md"] as const;
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const DEFAULT_MAX_UNCOMPRESSED_BYTES = 32 * 1024 * 1024;
const DEFAULT_MAX_ZIP_ENTRIES = 500;
const DEFAULT_MAX_ZIP_RATIO = 120;

const CROSS_PROJECT_KEYWORDS = [
  { term: "望桐", hint: "望桐桥（北洄河跨河桥梁巡查 CT-26110）" },
  { term: "7号墩", hint: "7号墩巡查表（CT-26110）" },
  { term: "七号墩", hint: "七号墩巡查表（CT-26110）" },
  { term: "北洄河", hint: "北洄河桥梁巡查（CT-26110）" },
  { term: "CT-26110", hint: "CT-26110 桥梁巡查项目" },
  { term: "湾屿", hint: "湾屿理工高校科研项目" },
  { term: "南渡", hint: "南渡相关项目" },
];

const NON_PERSON_HEADINGS =
  /^(时间|项目|阶段|业主|代理|备注|地址|标题|来源|问题|说明|结论|注意|总结|日期|单位|工作表|附件|编号|预算|金额|业主单位|项目编号|项目名称|记录人|背景|诉求|现状|风险|任务|请求)$/;

export interface ZipBudgetOptions {
  maxUncompressedBytes?: number;
  maxEntries?: number;
  maxRatio?: number;
}

export interface ZipInspectionResult {
  entryCount: number;
  declaredUncompressedBytes: number;
  actualUncompressedBytes: number;
  entryNames: string[];
}

function getZipBudgetLimits(options?: ZipBudgetOptions): {
  maxUncompressedBytes: number;
  maxEntries: number;
  maxRatio: number;
} {
  const envBytes = Number(process.env.VAULT_MAX_UNCOMPRESSED_BYTES ?? "");
  const envEntries = Number(process.env.VAULT_MAX_ZIP_ENTRIES ?? "");
  return {
    maxUncompressedBytes:
      options?.maxUncompressedBytes ??
      (Number.isFinite(envBytes) && envBytes > 0 ? envBytes : DEFAULT_MAX_UNCOMPRESSED_BYTES),
    maxEntries:
      options?.maxEntries ??
      (Number.isFinite(envEntries) && envEntries > 0 ? envEntries : DEFAULT_MAX_ZIP_ENTRIES),
    maxRatio: options?.maxRatio ?? DEFAULT_MAX_ZIP_RATIO,
  };
}

function findEocdOffset(buffer: Buffer): number {
  const minOffset = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= minOffset; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      return i;
    }
  }
  return -1;
}

export function inspectZipDecompressionBudget(
  buffer: Buffer,
  options?: ZipBudgetOptions,
): ZipInspectionResult {
  const limits = getZipBudgetLimits(options);
  if (buffer.length < 22 || buffer.readUInt32LE(0) !== 0x04034b50) {
    throw new Error("压缩文档格式损坏：缺少有效的 ZIP 文件头。");
  }
  const eocdOffset = findEocdOffset(buffer);
  if (eocdOffset === -1) {
    throw new Error("压缩文档格式损坏：未找到 EOCD 目录尾标记。");
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error("暂不支持 ZIP64 超大压缩包，请拆分后重新导入。");
  }
  if (totalEntries > limits.maxEntries) {
    throw new Error(`压缩文档条目数超限（${totalEntries} > ${limits.maxEntries}），已拒绝解析。`);
  }
  if (cdOffset + cdSize > buffer.length) {
    throw new Error("压缩文档格式损坏：中央目录长度越界。");
  }

  let cursor = cdOffset;
  let declaredTotal = 0;
  let actualTotal = 0;
  const entryNames: string[] = [];

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error("压缩文档格式损坏：中央目录条目无效。");
    }
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = buffer.readUInt32LE(cursor + 42);

    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      throw new Error("暂不支持含 ZIP64 条目的压缩文档，已拒绝解析。");
    }
    if (cursor + 46 + nameLen + extraLen + commentLen > buffer.length) {
      throw new Error("压缩文档格式损坏：目录项元数据截断。");
    }
    const entryName = buffer.toString("utf8", cursor + 46, cursor + 46 + nameLen);
    if (
      entryName.includes("\0") ||
      entryName.startsWith("/") ||
      entryName.startsWith("\\") ||
      entryName.split(/[\\/]/).includes("..")
    ) {
      throw new Error(`压缩文档包含非法路径条目：${entryName}`);
    }

    declaredTotal += uncompressedSize;
    if (declaredTotal > limits.maxUncompressedBytes) {
      throw new Error(
        `压缩文档超出解压体积预算（声明 ${declaredTotal} 字节 > ${limits.maxUncompressedBytes} 字节）。`,
      );
    }

    if (
      localHeaderOffset + 30 > buffer.length ||
      buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50
    ) {
      throw new Error("压缩文档格式损坏：本地文件头越界或无效。");
    }
    const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buffer.length) {
      throw new Error("压缩文档格式损坏：压缩数据区截断。");
    }

    const remainingBudget = limits.maxUncompressedBytes - actualTotal;
    if (method === 0) {
      if (compressedSize > remainingBudget) {
        throw new Error(`压缩文档超出解压体积预算（上限 ${limits.maxUncompressedBytes} 字节）。`);
      }
      actualTotal += compressedSize;
    } else if (method === 8) {
      let inflated: Buffer;
      try {
        inflated = zlib.inflateRawSync(buffer.subarray(dataStart, dataEnd), {
          maxOutputLength: Math.max(1, remainingBudget),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("maxOutputLength") || msg.includes("ERR_BUFFER_TOO_LARGE")) {
          throw new Error(`压缩文档实际解压超出预算（上限 ${limits.maxUncompressedBytes} 字节）。`);
        }
        throw new Error(`压缩文档条目「${entryName}」解压失败：${msg}`);
      }
      if (
        compressedSize > 0 &&
        inflated.byteLength > Math.max(16384, compressedSize * limits.maxRatio)
      ) {
        throw new Error(`压缩文档条目「${entryName}」压缩比异常过高，已拒绝解析。`);
      }
      actualTotal += inflated.byteLength;
      if (actualTotal > limits.maxUncompressedBytes) {
        throw new Error(`压缩文档实际解压超出预算（上限 ${limits.maxUncompressedBytes} 字节）。`);
      }
    } else {
      throw new Error(`不支持的压缩方法 (${method})：${entryName}`);
    }

    entryNames.push(entryName);
    cursor += 46 + nameLen + extraLen + commentLen;
  }

  return {
    entryCount: totalEntries,
    declaredUncompressedBytes: declaredTotal,
    actualUncompressedBytes: actualTotal,
    entryNames,
  };
}

function assertValidOle2OrBiff(buffer: Buffer, fileName: string): void {
  if (buffer.length < 8) {
    throw new Error(`表格文件「${fileName}」内容损坏或过短。`);
  }
  const ole2Magic = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  const isOle2 = buffer.subarray(0, 8).equals(ole2Magic);
  const biffSig = buffer.readUInt16LE(0);
  const isBiff =
    biffSig === 0x0809 || biffSig === 0x0009 || biffSig === 0x0209 || biffSig === 0x0409;
  if (!isOle2 && !isBiff) {
    throw new Error(`表格文件「${fileName}」不是有效的 .xls 二进制格式。`);
  }
}

function formatNowShort(): string {
  return new Date().toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function computeLineOffsets(text: string): number[] {
  const lineOffsets: number[] = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") {
      lineOffsets.push(i + 1);
    }
  }
  return lineOffsets;
}

function lineNumberFromOffsets(lineOffsets: number[], offset: number): number {
  let lo = 0;
  let hi = lineOffsets.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const val = lineOffsets[mid] ?? 0;
    if (val <= offset) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return Math.max(1, lo);
}

function compactSegments(rawPairs: Array<{ normIdx: number; rawIdx: number }>): NormToRawSegment[] {
  const segments: NormToRawSegment[] = [];
  for (const pair of rawPairs) {
    const prev = segments[segments.length - 1];
    if (
      prev &&
      prev.normStart + prev.length === pair.normIdx &&
      prev.rawStart + prev.length === pair.rawIdx
    ) {
      prev.length += 1;
    } else {
      segments.push({ normStart: pair.normIdx, rawStart: pair.rawIdx, length: 1 });
    }
  }
  return segments;
}

export function mapNormalizedSpanToRaw(
  coordinateMap: MaterialCoordinateMap | undefined,
  normStart: number,
  normEnd: number,
): { rawStartOffset: number | null; rawEndOffset: number | null } {
  const segments = coordinateMap?.normToRawSegments;
  if (!segments || segments.length === 0 || normEnd <= normStart) {
    return { rawStartOffset: null, rawEndOffset: null };
  }
  let rawStart: number | null = null;
  let rawEnd: number | null = null;
  const lastIdx = normEnd - 1;
  for (const seg of segments) {
    const segEnd = seg.normStart + seg.length;
    if (rawStart === null && normStart >= seg.normStart && normStart < segEnd) {
      rawStart = seg.rawStart + (normStart - seg.normStart);
    }
    if (rawEnd === null && lastIdx >= seg.normStart && lastIdx < segEnd) {
      rawEnd = seg.rawStart + (lastIdx - seg.normStart) + 1;
    }
    if (rawStart !== null && rawEnd !== null) break;
  }
  return { rawStartOffset: rawStart, rawEndOffset: rawEnd };
}

export function normalizeTextWithCoordinateMap(
  rawText: string,
  format: "text" | "docx" = "text",
): { content: string; coordinateMap: MaterialCoordinateMap } {
  const pairs: Array<{ normIdx: number; rawIdx: number }> = [];
  let normChars = "";
  let i = rawText.startsWith("\uFEFF") ? 1 : 0;
  let consecutiveNewlines = 0;

  while (i < rawText.length) {
    const ch = rawText[i] ?? "";
    if (ch === "\r") {
      const hasLf = rawText[i + 1] === "\n";
      const rawPos = hasLf ? i + 1 : i;
      if (consecutiveNewlines < 2) {
        pairs.push({ normIdx: normChars.length, rawIdx: rawPos });
        normChars += "\n";
      }
      consecutiveNewlines += 1;
      i += hasLf ? 2 : 1;
      continue;
    }
    if (ch === "\n") {
      if (consecutiveNewlines < 2) {
        pairs.push({ normIdx: normChars.length, rawIdx: i });
        normChars += "\n";
      }
      consecutiveNewlines += 1;
      i += 1;
      continue;
    }
    consecutiveNewlines = 0;
    pairs.push({ normIdx: normChars.length, rawIdx: i });
    normChars += ch;
    i += 1;
  }

  let leadTrim = 0;
  while (leadTrim < normChars.length && /\s/.test(normChars[leadTrim] ?? "")) {
    leadTrim += 1;
  }
  let trailTrim = normChars.length;
  while (trailTrim > leadTrim && /\s/.test(normChars[trailTrim - 1] ?? "")) {
    trailTrim -= 1;
  }

  const content = normChars.slice(leadTrim, trailTrim);
  const trimmedPairs = pairs
    .slice(leadTrim, trailTrim)
    .map((p) => ({ normIdx: p.normIdx - leadTrim, rawIdx: p.rawIdx }));
  const segments = compactSegments(trimmedPairs);
  const lineOffsets = computeLineOffsets(content);

  const paragraphs: ParagraphCoordinateEntry[] = [];
  let paraStart = 0;
  let paraIndex = 1;
  const pushPara = (start: number, end: number) => {
    let s = start;
    let e = end;
    while (s < e && /\s/.test(content[s] ?? "")) s += 1;
    while (e > s && /\s/.test(content[e - 1] ?? "")) e -= 1;
    if (e <= s) return;
    const rawSpan = mapNormalizedSpanToRaw(
      {
        format,
        parseVersion: 1,
        lineCount: lineOffsets.length,
        charLength: content.length,
        lineOffsets,
        normToRawSegments: segments,
      },
      s,
      e,
    );
    paragraphs.push({
      index: paraIndex++,
      startOffset: s,
      endOffset: e,
      lineStart: lineNumberFromOffsets(lineOffsets, s),
      rawStartOffset: rawSpan.rawStartOffset ?? s,
      rawEndOffset: rawSpan.rawEndOffset ?? e,
    });
  };

  for (let idx = 0; idx < content.length; idx++) {
    if (content[idx] === "\n" && content[idx + 1] === "\n") {
      pushPara(paraStart, idx);
      idx += 1;
      paraStart = idx + 1;
    }
  }
  pushPara(paraStart, content.length);

  return {
    content,
    coordinateMap: {
      format,
      parseVersion: 1,
      lineCount: lineOffsets.length,
      charLength: content.length,
      lineOffsets,
      normToRawSegments: segments,
      paragraphs,
    },
  };
}

function escapeMarkdownCell(value: unknown): string {
  return String(value ?? "")
    .replace(/\r?\n/g, " ")
    .replace(/\|/g, "\\|")
    .trim();
}

export function workbookToMarkdownWithCoordinates(workbook: import("xlsx").WorkBook): {
  content: string;
  coordinateMap: MaterialCoordinateMap;
} {
  const parts: string[] = [];
  const cells: TableCellCoordinateEntry[] = [];
  let cursor = 0;
  let lineCursor = 1;

  const appendText = (text: string) => {
    parts.push(text);
    cursor += text.length;
    for (let i = 0; i < text.length; i++) {
      if (text[i] === "\n") lineCursor += 1;
    }
  };

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;
    const rawRows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      defval: "",
    });
    const indexedRows = rawRows
      .map((row, rawRowIdx) => ({ row, rawRowIdx }))
      .filter((entry) => entry.row.some((cell) => String(cell ?? "").trim().length > 0));
    if (indexedRows.length === 0) continue;

    let maxCols = 0;
    for (const entry of indexedRows) {
      let lastNonEmpty = -1;
      for (let c = entry.row.length - 1; c >= 0; c--) {
        if (String(entry.row[c] ?? "").trim().length > 0) {
          lastNonEmpty = c;
          break;
        }
      }
      if (lastNonEmpty + 1 > maxCols) {
        maxCols = lastNonEmpty + 1;
      }
    }
    if (maxCols === 0) continue;

    if (parts.length > 0) {
      appendText("\n\n");
    }
    appendText(`### 工作表：${sheetName}\n\n`);

    const renderRow = (rowEntry: { row: unknown[]; rawRowIdx: number }) => {
      const rowLine = lineCursor;
      appendText("| ");
      for (let colIdx = 0; colIdx < maxCols; colIdx++) {
        if (colIdx > 0) {
          appendText(" | ");
        }
        const rawVal = escapeMarkdownCell(rowEntry.row[colIdx] ?? "");
        const cellStart = cursor;
        appendText(rawVal);
        const cellEnd = cursor;
        if (rawVal.length > 0) {
          cells.push({
            sheetName,
            cellRef: XLSX.utils.encode_cell({ r: rowEntry.rawRowIdx, c: colIdx }),
            row: rowEntry.rawRowIdx,
            col: colIdx,
            startOffset: cellStart,
            endOffset: cellEnd,
            lineStart: rowLine,
            value: rawVal,
          });
        }
      }
      appendText(" |\n");
    };

    const headerRow = indexedRows[0];
    if (headerRow) {
      renderRow(headerRow);
    }
    appendText(`| ${Array.from({ length: maxCols }, () => "---").join(" | ")} |\n`);
    for (const bodyRow of indexedRows.slice(1)) {
      renderRow(bodyRow);
    }
  }

  let content = parts.join("");
  if (content.endsWith("\n")) {
    content = content.slice(0, -1);
  }
  const lineOffsets = computeLineOffsets(content);

  return {
    content,
    coordinateMap: {
      format: "table",
      parseVersion: 1,
      lineCount: lineOffsets.length,
      charLength: content.length,
      lineOffsets,
      cells,
    },
  };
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

function detectPeopleGeneric(
  content: string,
  knownAliases?: Array<{ canonical: string; aliases: string[] }>,
): string[] {
  const found = new Set<string>();

  if (knownAliases && knownAliases.length > 0) {
    for (const entry of knownAliases) {
      if (
        entry.canonical &&
        (content.includes(entry.canonical) ||
          entry.aliases.some((a) => a.length >= 2 && content.includes(a)))
      ) {
        found.add(entry.canonical);
      }
    }
  }

  const chatSpeakerRegex =
    /^\s*(?:\d{1,2}:\d{2}\s+|\d{1,2}月\d{1,2}日\s*)?(?:发言人[A-Z0-9]|[\u4e00-\u9fa5]{2,5})[：:]\s*\S+/gm;
  for (const match of content.matchAll(chatSpeakerRegex)) {
    const speakerMatch = match[0].match(/(发言人[A-Z0-9]|[\u4e00-\u9fa5]{2,5})[：:]/);
    const rawSpeaker = speakerMatch?.[1]?.trim();
    if (!rawSpeaker || NON_PERSON_HEADINGS.test(rawSpeaker)) continue;
    found.add(rawSpeaker);
  }

  const titledPersonRegex = /([\u4e00-\u9fa5]{1,2}(?:工|主任|师傅|总|经理|队长|值班长))/g;
  for (const match of content.matchAll(titledPersonRegex)) {
    const candidate = match[1]?.trim().replace(/^人(?=.[工总]$)/u, "");
    if (!candidate || candidate.length < 2) continue;
    if (/^(施工|人工|返工|完工|加工|分工|工程|员工|停工|开工|总工|汇总)$/.test(candidate)) {
      continue;
    }
    found.add(candidate);
  }

  return [...found].slice(0, 20);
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
  const timeOnlyMatch = head.match(/\b([01]?\d|2[0-3]):[0-5]\d\b/);
  if (timeOnlyMatch?.[0]) {
    return timeOnlyMatch[0];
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
  knownAliases?: Array<{ canonical: string; aliases: string[] }>;
}): Omit<ParsedFileResult, "content" | "charCount" | "coordinateMap"> {
  const fileName = params.fileName?.trim() || "直接粘贴文本.txt";
  const ext = path.extname(fileName).toLowerCase() || ".txt";
  const stem = path.basename(fileName, ext).trim();
  const inferredType = inferMaterialType(ext, params.content);
  const detectedPeople = detectPeopleGeneric(params.content, params.knownAliases);
  const crossProjectHints = detectCrossProjectHints(params.content);
  const inferredRecordedAt = inferRecordedAt(params.content);

  let inferredAuthor: string;
  if (detectedPeople.length === 1 && inferredType === "wechat_chat") {
    inferredAuthor = `微信 · ${detectedPeople[0]}`;
  } else if (detectedPeople.length > 0) {
    inferredAuthor = detectedPeople.slice(0, 3).join(" / ");
  } else if (params.fileName && stem) {
    inferredAuthor = stem.slice(0, 40);
  } else {
    inferredAuthor = "现场导入";
  }

  let inferredTitle: string;
  if (params.fileName && stem && fileName !== "直接粘贴文本.txt") {
    inferredTitle = stem.slice(0, 60);
  } else if (detectedPeople.length > 0) {
    inferredTitle = `${TYPE_LABEL_MAP[inferredType]}｜${detectedPeople.slice(0, 2).join("、")}`;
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
  knownAliases?: Array<{ canonical: string; aliases: string[] }>;
  zipBudget?: ZipBudgetOptions;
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
  let coordinateMap: MaterialCoordinateMap;

  if (ext === ".docx") {
    const zipInfo = inspectZipDecompressionBudget(params.buffer, params.zipBudget);
    if (!zipInfo.entryNames.includes("word/document.xml")) {
      throw new Error(`Word 文档「${params.fileName}」结构异常：缺少 word/document.xml。`);
    }
    const res = await mammoth.extractRawText({ buffer: params.buffer });
    const normalized = normalizeTextWithCoordinateMap(res.value, "docx");
    extracted = normalized.content;
    coordinateMap = normalized.coordinateMap;
    if (!extracted) {
      throw new Error(`Word 文档「${params.fileName}」未提取到可用正文文本。`);
    }
  } else if (ext === ".xlsx") {
    const zipInfo = inspectZipDecompressionBudget(params.buffer, params.zipBudget);
    if (!zipInfo.entryNames.some((n) => n.startsWith("xl/"))) {
      throw new Error(`表格文件「${params.fileName}」结构异常：缺少 xl/ 工作簿数据。`);
    }
    let wb: import("xlsx").WorkBook;
    try {
      wb = XLSX.read(params.buffer, { type: "buffer" });
    } catch (err) {
      throw new Error(
        `表格文件「${params.fileName}」解析失败：${err instanceof Error ? err.message : String(err)}`,
      );
    }
    const normalized = workbookToMarkdownWithCoordinates(wb);
    extracted = normalized.content;
    coordinateMap = normalized.coordinateMap;
    if (!extracted) {
      throw new Error(`表格文件「${params.fileName}」不包含有效数据行。`);
    }
  } else if (ext === ".xls") {
    assertValidOle2OrBiff(params.buffer, params.fileName);
    let wb: import("xlsx").WorkBook;
    try {
      wb = XLSX.read(params.buffer, { type: "buffer" });
    } catch (err) {
      throw new Error(
        `表格文件「${params.fileName}」解析失败：${err instanceof Error ? err.message : String(err)}`,
      );
    }
    const normalized = workbookToMarkdownWithCoordinates(wb);
    extracted = normalized.content;
    coordinateMap = normalized.coordinateMap;
    if (!extracted) {
      throw new Error(`表格文件「${params.fileName}」不包含有效数据行。`);
    }
  } else if (ext === ".csv") {
    const csvString = params.buffer.toString("utf8").replace(/^\uFEFF/, "");
    const wb = XLSX.read(csvString, { type: "string" });
    const normalized = workbookToMarkdownWithCoordinates(wb);
    extracted = normalized.content;
    coordinateMap = normalized.coordinateMap;
    if (!extracted) {
      throw new Error(`CSV 文件「${params.fileName}」不包含有效数据行。`);
    }
  } else {
    const normalized = normalizeTextWithCoordinateMap(params.buffer.toString("utf8"), "text");
    extracted = normalized.content;
    coordinateMap = normalized.coordinateMap;
    if (!extracted) {
      throw new Error(`文本文件「${params.fileName}」内容为空。`);
    }
  }

  const meta = inferMaterialMetadata({
    fileName: params.fileName,
    content: extracted,
    knownAliases: params.knownAliases,
  });

  return {
    ...meta,
    charCount: extracted.length,
    content: extracted,
    coordinateMap,
  };
}

export function parseRawTextImport(params: {
  rawText: string;
  fileName?: string;
  title?: string;
  sourceAuthor?: string;
  knownAliases?: Array<{ canonical: string; aliases: string[] }>;
}): ParsedFileResult {
  const normalized = normalizeTextWithCoordinateMap(params.rawText, "text");
  if (!normalized.content) {
    throw new Error("导入内容不能为空。");
  }

  const meta = inferMaterialMetadata({
    fileName: params.fileName,
    content: normalized.content,
    knownAliases: params.knownAliases,
  });

  return {
    ...meta,
    inferredTitle: params.title?.trim() || meta.inferredTitle,
    inferredAuthor: params.sourceAuthor?.trim() || meta.inferredAuthor,
    charCount: normalized.content.length,
    content: normalized.content,
    coordinateMap: normalized.coordinateMap,
  };
}

export interface ExtractedMaterialSegmentDraft {
  id: string;
  ordinal: number;
  rawSpeakerLabel: string | null;
  speakerStatus: MaterialSegmentSpeakerStatus;
  occurredAtText: string | null;
  occurredAtMs: number | null;
  timezoneText: string | null;
  lineStart: number;
  lineEnd: number;
  startOffset: number;
  endOffset: number;
  rawStartOffset: number | null;
  rawEndOffset: number | null;
  paragraphIndex: number | null;
  sheetName: string | null;
  cellRef: string | null;
  text: string;
}

function parseExplicitTimestampMs(rawTime: string | null): {
  ms: number | null;
  tz: string | null;
} {
  if (!rawTime) return { ms: null, tz: null };
  const tzMatch = rawTime.match(/([+-]\d{2}:?\d{2}|Z)$/i);
  const tz = tzMatch?.[1] ?? null;
  const isoMatch = rawTime.match(
    /^(20\d{2})[./-](\d{1,2})[./-](\d{1,2})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/,
  );
  if (!isoMatch) {
    return { ms: null, tz };
  }
  const [, y, mo, d, h, mi, s] = isoMatch;
  const isoStr = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}T${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}:${String(s ?? "00").padStart(2, "0")}${tz ? (tz.includes(":") || tz === "Z" ? tz : `${tz.slice(0, 3)}:${tz.slice(3)}`) : "+08:00"}`;
  const parsed = Date.parse(isoStr);
  return { ms: Number.isFinite(parsed) ? parsed : null, tz: tz ?? "+08:00" };
}

function classifyLiteralSpeaker(rawSpeaker: string | null): MaterialSegmentSpeakerStatus {
  if (!rawSpeaker) return "narration";
  if (/^发言人[A-Za-z0-9]+$/i.test(rawSpeaker) || /^说话人[A-Za-z0-9]+$/i.test(rawSpeaker)) {
    return "anonymous_code";
  }
  return "explicit";
}

function parseDialogueLineHeader(line: string): {
  speaker: string;
  occurredAt: string | null;
} | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("|")) return null;

  const tsFirst = trimmed.match(
    /^\[?((?:20\d{2}[./-]\d{1,2}[./-]\d{1,2}\s+|\d{1,2}\s*月\s*\d{1,2}\s*日\s+)?(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?:\s*[+-]\d{2}:?\d{2})?)\]?\s+(发言人[A-Za-z0-9]+|说话人[A-Za-z0-9]+|[\u4e00-\u9fa5A-Za-z0-9_.-]{1,14}(?:[（(][\u4e00-\u9fa5A-Za-z0-9_.-]{1,12}[)）])?)\s*(?:说)?[：:]\s*\S*/u,
  );
  if (tsFirst?.[2]) {
    const cleanSpeaker = tsFirst[2].trim();
    const baseName = cleanSpeaker.replace(/[（(][^）)]*[)）]/g, "").trim();
    if (!NON_PERSON_HEADINGS.test(baseName)) {
      return { speaker: cleanSpeaker, occurredAt: tsFirst[1]?.trim() || null };
    }
  }

  const speakerFirstWithTime = trimmed.match(
    /^(发言人[A-Za-z0-9]+|说话人[A-Za-z0-9]+|[\u4e00-\u9fa5A-Za-z0-9_.-]{1,14}(?:[（(][\u4e00-\u9fa5A-Za-z0-9_.-]{1,12}[)）])?)\s+[（(\[]?((?:20\d{2}[./-]\d{1,2}[./-]\d{1,2}\s+|\d{1,2}\s*月\s*\d{1,2}\s*日\s+)?(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?:\s*[+-]\d{2}:?\d{2})?)[)）\]]?\s*(?:说)?[：:]\s*\S*/u,
  );
  if (speakerFirstWithTime?.[1]) {
    const cleanSpeaker = speakerFirstWithTime[1].trim();
    const baseName = cleanSpeaker.replace(/[（(][^）)]*[)）]/g, "").trim();
    if (!NON_PERSON_HEADINGS.test(baseName)) {
      return {
        speaker: cleanSpeaker,
        occurredAt: speakerFirstWithTime[2]?.trim() || null,
      };
    }
  }

  const plainSpeaker = trimmed.match(
    /^(发言人[A-Za-z0-9]+|说话人[A-Za-z0-9]+|[\u4e00-\u9fa5A-Za-z0-9_.-]{2,12}(?:[（(][\u4e00-\u9fa5A-Za-z0-9_.-]{1,10}[)）])?)\s*[：:]\s*\S+/u,
  );
  if (plainSpeaker?.[1]) {
    const cleanSpeaker = plainSpeaker[1].trim();
    const baseName = cleanSpeaker.replace(/[（(][^）)]*[)）]/g, "").trim();
    if (!NON_PERSON_HEADINGS.test(baseName) && !/^https?$/i.test(baseName)) {
      return { speaker: cleanSpeaker, occurredAt: null };
    }
  }

  return null;
}

function parseStandaloneTimestampDivider(line: string): string | null {
  const trimmed = line.trim().replace(/^[-—=\s]+|[-—=\s]+$/g, "");
  if (!trimmed) return null;
  if (
    /^(?:20\d{2}[./-]\d{1,2}[./-]\d{1,2}\s+|\d{1,2}\s*月\s*\d{1,2}\s*日\s+)?(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?:\s*[+-]\d{2}:?\d{2})?$/.test(
      trimmed,
    )
  ) {
    return trimmed;
  }
  return null;
}

export function extractMaterialSegments(params: {
  materialId: string;
  content: string;
  coordinateMap?: MaterialCoordinateMap;
}): ExtractedMaterialSegmentDraft[] {
  const { materialId, content, coordinateMap } = params;
  if (!content) return [];
  const lineOffsets = coordinateMap?.lineOffsets?.length
    ? coordinateMap.lineOffsets
    : computeLineOffsets(content);

  const findParaIdx = (startOffset: number, endOffset: number): number | null => {
    const paras = coordinateMap?.paragraphs;
    if (!paras || paras.length === 0) return null;
    const hit =
      paras.find((p) => startOffset >= p.startOffset && endOffset <= p.endOffset) ??
      paras.find((p) => p.startOffset < endOffset && p.endOffset > startOffset);
    return hit ? hit.index : null;
  };

  const drafts: ExtractedMaterialSegmentDraft[] = [];

  if (coordinateMap?.format === "table" && coordinateMap.cells && coordinateMap.cells.length > 0) {
    const rowBuckets = new Map<string, TableCellCoordinateEntry[]>();
    for (const cell of coordinateMap.cells) {
      const key = `${cell.sheetName}\0${cell.row}`;
      const list = rowBuckets.get(key);
      if (list) list.push(cell);
      else rowBuckets.set(key, [cell]);
    }
    let ordinal = 1;
    for (const cells of rowBuckets.values()) {
      const first = cells[0];
      const last = cells[cells.length - 1];
      if (!first || !last) continue;
      const lineIdx = Math.max(0, first.lineStart - 1);
      const lineStartOffset = lineOffsets[lineIdx] ?? first.startOffset;
      const nextLineOffset =
        lineIdx + 1 < lineOffsets.length
          ? (lineOffsets[lineIdx + 1] ?? content.length) - 1
          : content.length;
      let s = Math.min(lineStartOffset, first.startOffset);
      let e = Math.max(nextLineOffset, last.endOffset);
      while (s < e && /\s/.test(content[s] ?? "")) s += 1;
      while (e > s && /\s/.test(content[e - 1] ?? "")) e -= 1;
      if (e <= s) continue;
      const rawSpan = mapNormalizedSpanToRaw(coordinateMap, s, e);
      const cellRef = cells.length === 1 ? first.cellRef : `${first.cellRef}:${last.cellRef}`;
      drafts.push({
        id: `${materialId}:${ordinal}`,
        ordinal,
        rawSpeakerLabel: null,
        speakerStatus: "narration",
        occurredAtText: null,
        occurredAtMs: null,
        timezoneText: null,
        lineStart: lineNumberFromOffsets(lineOffsets, s),
        lineEnd: lineNumberFromOffsets(lineOffsets, Math.max(s, e - 1)),
        startOffset: s,
        endOffset: e,
        rawStartOffset: rawSpan.rawStartOffset,
        rawEndOffset: rawSpan.rawEndOffset,
        paragraphIndex: null,
        sheetName: first.sheetName,
        cellRef,
        text: content.slice(s, e),
      });
      ordinal += 1;
    }
    if (drafts.length > 0) {
      return drafts;
    }
  }

  interface LineSlice {
    lineNo: number;
    start: number;
    end: number;
    text: string;
  }
  const lines: LineSlice[] = [];
  for (let idx = 0; idx < lineOffsets.length; idx++) {
    const start = lineOffsets[idx] ?? 0;
    const rawEnd =
      idx + 1 < lineOffsets.length ? (lineOffsets[idx + 1] ?? content.length) - 1 : content.length;
    const end = Math.max(start, rawEnd);
    lines.push({
      lineNo: idx + 1,
      start,
      end,
      text: content.slice(start, end),
    });
  }

  let ordinal = 1;
  let pendingDivider: { timeText: string; start: number; lineNo: number } | null = null;
  let current: {
    start: number;
    end: number;
    lineStart: number;
    lineEnd: number;
    speaker: string | null;
    occurredAt: string | null;
    isDialogue: boolean;
  } | null = null;

  const flushCurrent = () => {
    if (!current) return;
    let s = current.start;
    let e = current.end;
    while (s < e && /\s/.test(content[s] ?? "")) s += 1;
    while (e > s && /\s/.test(content[e - 1] ?? "")) e -= 1;
    if (e > s) {
      const rawSpan = mapNormalizedSpanToRaw(coordinateMap, s, e);
      const tsParsed = parseExplicitTimestampMs(current.occurredAt);
      drafts.push({
        id: `${materialId}:${ordinal}`,
        ordinal,
        rawSpeakerLabel: current.speaker,
        speakerStatus: classifyLiteralSpeaker(current.speaker),
        occurredAtText: current.occurredAt,
        occurredAtMs: tsParsed.ms,
        timezoneText: tsParsed.tz,
        lineStart: lineNumberFromOffsets(lineOffsets, s),
        lineEnd: lineNumberFromOffsets(lineOffsets, Math.max(s, e - 1)),
        startOffset: s,
        endOffset: e,
        rawStartOffset: rawSpan.rawStartOffset,
        rawEndOffset: rawSpan.rawEndOffset,
        paragraphIndex: findParaIdx(s, e),
        sheetName: null,
        cellRef: null,
        text: content.slice(s, e),
      });
      ordinal += 1;
    }
    current = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (!ln) continue;
    const trimmed = ln.text.trim();

    if (!trimmed) {
      if (current && !current.isDialogue) {
        flushCurrent();
      } else if (current?.isDialogue) {
        const nextNonEmpty = lines.slice(i + 1).find((cand) => cand.text.trim().length > 0);
        if (
          !nextNonEmpty ||
          parseDialogueLineHeader(nextNonEmpty.text) !== null ||
          parseStandaloneTimestampDivider(nextNonEmpty.text) !== null ||
          nextNonEmpty.text.trim().startsWith("#")
        ) {
          flushCurrent();
        }
      }
      continue;
    }

    const dividerTime = parseStandaloneTimestampDivider(ln.text);
    if (dividerTime) {
      flushCurrent();
      pendingDivider = { timeText: dividerTime, start: ln.start, lineNo: ln.lineNo };
      continue;
    }

    const header = parseDialogueLineHeader(ln.text);
    if (header) {
      flushCurrent();
      current = {
        start: pendingDivider ? pendingDivider.start : ln.start,
        end: ln.end,
        lineStart: pendingDivider ? pendingDivider.lineNo : ln.lineNo,
        lineEnd: ln.lineNo,
        speaker: header.speaker,
        occurredAt: header.occurredAt ?? pendingDivider?.timeText ?? null,
        isDialogue: true,
      };
      pendingDivider = null;
      continue;
    }

    if (trimmed.startsWith("#")) {
      flushCurrent();
      pendingDivider = null;
      current = {
        start: ln.start,
        end: ln.end,
        lineStart: ln.lineNo,
        lineEnd: ln.lineNo,
        speaker: null,
        occurredAt: null,
        isDialogue: false,
      };
      flushCurrent();
      continue;
    }

    if (current) {
      current.end = ln.end;
      current.lineEnd = ln.lineNo;
    } else {
      const inlineSpeaker = trimmed.match(
        /([\u4e00-\u9fa5]{1,3}(?:工|主任|师傅|总|经理))\s+((?:[01]?\d|2[0-3]):[0-5]\d)\s*说[：:]/u,
      );
      current = {
        start: pendingDivider ? pendingDivider.start : ln.start,
        end: ln.end,
        lineStart: pendingDivider ? pendingDivider.lineNo : ln.lineNo,
        lineEnd: ln.lineNo,
        speaker: inlineSpeaker?.[1] ?? null,
        occurredAt: inlineSpeaker?.[2] ?? pendingDivider?.timeText ?? null,
        isDialogue: Boolean(inlineSpeaker),
      };
      pendingDivider = null;
    }
  }

  flushCurrent();
  return drafts;
}
