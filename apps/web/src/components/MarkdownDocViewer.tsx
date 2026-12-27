import type {
  SourceMaterialType,
  StakeholderProtocolPayload,
  TechBoundaryPayload,
} from "@cangting/shared";
import { FileText, MapPin, User } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { S2_PRODUCT_BASELINE, getProjectSalesKnowledge } from "../lib/salesKnowledgeBriefing";
import {
  type FocusedAnchorState,
  type MaterialDTO,
  type ProjectDTO,
  useWorkspaceStore,
} from "../store/useWorkspaceStore";

export const MATERIAL_TYPE_LABELS: Record<SourceMaterialType, string> = {
  project_card: "项目卡",
  transcript: "录音转写",
  field_note: "随手记",
  wechat_chat: "微信记录",
  table_data: "表格数据",
  other: "其他记录",
};

const BOUNDARY_LABELS: Record<string, string> = {
  standard_s2: "S2 标配",
  engineering_schedule: "工程排期",
  rd_evaluation: "研发评估",
  out_of_scope: "超范围",
};

export interface IndustryKnowledgeDoc {
  id: string;
  fileName: string;
  title: string;
  category: string;
  markdown: string;
}

export function sanitizeFileName(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[\\/:*?"<>|]/g, "-")
    .replace(/\s+/g, " ");
  return cleaned.endsWith(".md") ? cleaned : `${cleaned}.md`;
}

export function buildMaterialMarkdownDoc(material: MaterialDTO): string {
  const typeLabel = MATERIAL_TYPE_LABELS[material.type] ?? material.type;
  const header = [
    `# ${material.title}`,
    "",
    `> 类型：${typeLabel} · 来源：${material.sourceAuthor} · 时间：${material.recordedAt} · 字数：${material.content.length}`,
    "",
    "---",
    "",
  ];
  const bodyLines = material.content.split(/\r?\n/).map((line) => {
    const trimmed = line.trim();
    if (!trimmed) return "";
    // Format transcript timestamp lines cleanly in markdown source
    const trMatch = /^(\d{2}:\d{2}:\d{2})\s+([^\s]+)\s+(.*)$/.exec(trimmed);
    if (trMatch) {
      return `- \`${trMatch[1]}\` **${trMatch[2]}**：${trMatch[3]}`;
    }
    // Format wechat timestamp lines cleanly in markdown source
    const wcMatch = /^(\d{1,2}:\d{2})\s+([^：:]+)[：:]\s*(.*)$/.exec(trimmed);
    if (wcMatch) {
      return `- \`${wcMatch[1]}\` **${wcMatch[2]}**：${wcMatch[3]}`;
    }
    return line;
  });
  return [...header, ...bodyLines].join("\n");
}

export function buildIndustryKnowledgeDocs(
  project: ProjectDTO | null,
  tech: TechBoundaryPayload | undefined,
): IndustryKnowledgeDoc[] {
  const docs: IndustryKnowledgeDoc[] = [];

  // 1. S2 Product & Project Capability Boundary doc
  const boundaryLines: string[] = [
    `# 汐眼 S2 产品与${project?.code ? ` ${project.code} ` : "本项目"}能力边界`,
    "",
    `> ${S2_PRODUCT_BASELINE.productName}通用基准与当前项目需求判定。`,
    "",
    "## 产品通用基准",
    "",
    "| 档位 | 说明 | 内容 |",
    "| --- | --- | --- |",
    ...S2_PRODUCT_BASELINE.items.map(
      (item) => `| ${item.tag} | ${item.title} | ${item.description} |`,
    ),
  ];

  if (tech && tech.capabilityItems.length > 0) {
    boundaryLines.push(
      "",
      "## 本项目需求边界",
      "",
      "| 判定 | 客户说法 | 大白话转译 | 归口部门 | 边界说明 |",
      "| --- | --- | --- | --- | --- |",
      ...tech.capabilityItems.map(
        (cap) =>
          `| ${BOUNDARY_LABELS[cap.boundaryStatus] ?? cap.boundaryStatus} | ${cap.customerPhrase} | ${cap.plainTranslation} | ${cap.ownerDept} | ${cap.explanation} |`,
      ),
    );
  }

  if (tech && tech.asrCorrections.length > 0) {
    boundaryLines.push(
      "",
      "## 录音错词与传话纠偏",
      "",
      "| 原误词 | 正确说法 | 上下文 |",
      "| --- | --- | --- |",
      ...tech.asrCorrections.map(
        (asr) => `| ${asr.wrongTerm} | **${asr.correctTerm}** | ${asr.context} |`,
      ),
    );
  }

  docs.push({
    id: "industry:s2-boundary",
    fileName: "汐眼S2产品与本项目能力边界.md",
    title: "汐眼 S2 产品与本项目能力边界",
    category: "产品边界",
    markdown: boundaryLines.join("\n"),
  });

  // 2. Scene-specific sales/industry knowledge cards
  const { sceneLabel, cards } = getProjectSalesKnowledge(project);
  for (const card of cards) {
    const md = [
      `# ${card.title}`,
      "",
      `> 分类：${card.category} · 适用场景：${sceneLabel}`,
      "",
      card.summary,
      "",
      "## 关键要点",
      "",
      ...card.keyPoints.map((pt) => `- ${pt}`),
    ].join("\n");

    docs.push({
      id: `industry:${card.id}`,
      fileName: sanitizeFileName(card.title),
      title: card.title,
      category: card.category,
      markdown: md,
    });
  }

  return docs;
}

function isPersonTarget(target: string): boolean {
  if (target.endsWith(".md")) return target.startsWith("people/");
  if (target.startsWith("people/")) return true;
  const state = useWorkspaceStore.getState();
  const candidates = [...(state.peopleGraph?.people ?? []), ...(state.vaultOverview?.people ?? [])];
  return candidates.some(
    (p) => p.id === target || p.slug === target || p.name === target || p.aliases.includes(target),
  );
}

function renderWithSearchHighlight(text: string, query: string | undefined, keyPrefix: string) {
  const q = query?.trim();
  if (!q) return text;
  const lower = text.toLowerCase();
  const qLower = q.toLowerCase();
  if (!lower.includes(qLower)) return text;

  const nodes: ReactNode[] = [];
  let cursor = 0;
  let idx = lower.indexOf(qLower, cursor);
  let part = 0;
  while (idx !== -1) {
    if (idx > cursor) nodes.push(text.slice(cursor, idx));
    nodes.push(
      <mark key={`${keyPrefix}-q-${part++}`} className="kb-search-mark">
        {text.slice(idx, idx + q.length)}
      </mark>,
    );
    cursor = idx + q.length;
    idx = lower.indexOf(qLower, cursor);
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}

function renderInlineMarkdown(
  text: string,
  keyPrefix: string,
  opts?: {
    highlightQuery?: string;
    onOpenAnchor?: (materialId: string, lineStart: number | null, quoteHint?: string) => void;
    onOpenNote?: (target: string) => void;
  },
): ReactNode[] {
  const { jumpToPerson, jumpToVaultNote } = useWorkspaceStore.getState();
  const tokenRegex =
    /(\[锚点:\s*[^\]#]+(?:#L\d+)?\]|\[\[[^\]|]+(?:\|[^\]]+)?\]\]|\*\*[^*]+\*\*|`[^`]+`)/g;
  const parts = text.split(tokenRegex);

  return parts.map((part, idx) => {
    const key = `${keyPrefix}-${idx}`;
    if (!part) return null;

    if (part.startsWith("[锚点:") && part.endsWith("]")) {
      const m = /^\[锚点:\s*([^\]#\s]+)(?:#L(\d+))?\]$/.exec(part);
      if (m?.[1]) {
        const matId = m[1];
        const lineNo = m[2] ? Number(m[2]) : null;
        return (
          <button
            key={key}
            type="button"
            className="kb-anchor-chip"
            title={`定位源文件 ${matId}${lineNo ? ` 第 ${lineNo} 行` : ""}`}
            onClick={() => {
              if (opts?.onOpenAnchor) {
                const quoteMatch = /「([^」]+)」/.exec(text);
                opts.onOpenAnchor(matId, lineNo, quoteMatch?.[1]);
              }
            }}
          >
            <MapPin size={11} aria-hidden="true" />
            <span className="num-tabular">
              {matId}
              {lineNo ? `#L${lineNo}` : ""}
            </span>
          </button>
        );
      }
    }

    if (part.startsWith("[[") && part.endsWith("]]")) {
      const inner = part.slice(2, -2);
      const [rawTarget = "", rawLabel] = inner.split("|");
      const target = rawTarget.trim();
      const label = (rawLabel ?? rawTarget).trim();
      const person = isPersonTarget(target);

      return (
        <button
          key={key}
          type="button"
          className={`wikilink-chip ${person ? "is-person" : "is-note"}`}
          onClick={() => {
            if (person) {
              void jumpToPerson(target);
            } else if (opts?.onOpenNote) {
              opts.onOpenNote(target);
            } else {
              void jumpToVaultNote(target);
            }
          }}
        >
          {person ? (
            <User size={11} aria-hidden="true" />
          ) : (
            <FileText size={11} aria-hidden="true" />
          )}
          <span>{renderWithSearchHighlight(label, opts?.highlightQuery, key)}</span>
        </button>
      );
    }

    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <strong key={key}>
          {renderWithSearchHighlight(part.slice(2, -2), opts?.highlightQuery, key)}
        </strong>
      );
    }

    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code key={key} className="inline-code">
          {renderWithSearchHighlight(part.slice(1, -1), opts?.highlightQuery, key)}
        </code>
      );
    }

    return (
      <Fragment key={key}>{renderWithSearchHighlight(part, opts?.highlightQuery, key)}</Fragment>
    );
  });
}

function parseFrontmatter(content: string): {
  meta: Array<{ key: string; value: string }>;
  body: string;
} {
  const normalized = content.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { meta: [], body: normalized };
  }
  const endIdx = normalized.indexOf("\n---\n", 4);
  if (endIdx === -1) {
    return { meta: [], body: normalized };
  }
  const rawMeta = normalized.slice(4, endIdx).trim();
  const body = normalized.slice(endIdx + 5).replace(/^\n+/, "");
  const meta: Array<{ key: string; value: string }> = [];
  for (const line of rawMeta.split("\n")) {
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim();
    const val = line
      .slice(colon + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    if (!key || !val || key === "tags") continue;
    meta.push({ key, value: val });
  }
  return { meta, body };
}

const FRONTMATTER_KEY_LABELS: Record<string, string> = {
  title: "标题",
  project_code: "编号",
  project_id: "ID",
  stage: "阶段",
  category: "分类",
};

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

export function MarkdownDocViewer({
  content,
  highlightQuery,
  onOpenAnchor,
  onOpenNote,
}: {
  content: string;
  highlightQuery?: string;
  onOpenAnchor?: (materialId: string, lineStart: number | null, quoteHint?: string) => void;
  onOpenNote?: (target: string) => void;
}) {
  const { meta, body } = parseFrontmatter(content);
  const lines = body.split("\n");
  const blocks: ReactNode[] = [];
  const inlineOpts = { highlightQuery, onOpenAnchor, onOpenNote };

  let i = 0;
  let blockKey = 0;

  while (i < lines.length) {
    const rawLine = lines[i] ?? "";
    const trimmed = rawLine.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Code block
    if (trimmed.startsWith("```")) {
      const lang = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
        codeLines.push(lines[i] ?? "");
        i++;
      }
      i++; // consume closing fence
      blocks.push(
        <div key={`b-${blockKey++}`} className="md-code-block">
          {lang && <span className="md-code-lang">{lang}</span>}
          <pre>
            <code>{codeLines.join("\n")}</code>
          </pre>
        </div>,
      );
      continue;
    }

    // Horizontal rule
    if (/^-{3,}$/.test(trimmed) || /^\*{3,}$/.test(trimmed)) {
      blocks.push(<hr key={`b-${blockKey++}`} className="md-hr" />);
      i++;
      continue;
    }

    // Headings
    const hMatch = /^(#{1,4})\s+(.*)$/.exec(trimmed);
    if (hMatch?.[1] && hMatch[2] !== undefined) {
      const level = hMatch[1].length;
      const text = hMatch[2];
      const key = `b-${blockKey++}`;
      const rendered = renderInlineMarkdown(text, key, inlineOpts);
      if (level === 1)
        blocks.push(
          <h1 key={key} className="md-h1">
            {rendered}
          </h1>,
        );
      else if (level === 2)
        blocks.push(
          <h2 key={key} className="md-h2">
            {rendered}
          </h2>,
        );
      else if (level === 3)
        blocks.push(
          <h3 key={key} className="md-h3">
            {rendered}
          </h3>,
        );
      else
        blocks.push(
          <h4 key={key} className="md-h4">
            {rendered}
          </h4>,
        );
      i++;
      continue;
    }

    // Table
    if (
      trimmed.startsWith("|") &&
      i + 1 < lines.length &&
      /^\|?[\s:|-]+\|[\s:|-]*$/.test((lines[i + 1] ?? "").trim())
    ) {
      const headers = splitTableRow(rawLine).map((text, pos) => ({
        key: `h-${blockKey}-${pos}-${text.slice(0, 8)}`,
        text,
      }));
      i += 2;
      const rows: Array<{ key: string; cells: Array<{ key: string; text: string }> }> = [];
      let rowNum = 0;
      while (i < lines.length && (lines[i] ?? "").trim().startsWith("|")) {
        const rawRow = splitTableRow(lines[i] ?? "");
        const rowKey = `r-${blockKey}-${rowNum++}`;
        rows.push({
          key: rowKey,
          cells: headers.map((h, ci) => ({
            key: `${rowKey}-${h.key}`,
            text: rawRow[ci] ?? "",
          })),
        });
        i++;
      }
      const tKey = `b-${blockKey++}`;
      blocks.push(
        <div key={tKey} className="md-table-wrap">
          <table className="md-table">
            <thead>
              <tr>
                {headers.map((h) => (
                  <th key={h.key}>{renderInlineMarkdown(h.text, h.key, inlineOpts)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key}>
                  {row.cells.map((cell) => (
                    <td key={cell.key}>{renderInlineMarkdown(cell.text, cell.key, inlineOpts)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const quoteLines: Array<{ key: string; text: string }> = [];
      let qLineNo = i;
      while (i < lines.length && (lines[i] ?? "").trim().startsWith(">")) {
        quoteLines.push({
          key: `q-${blockKey}-${qLineNo++}`,
          text: (lines[i] ?? "").trim().replace(/^>\s?/, ""),
        });
        i++;
      }
      const qKey = `b-${blockKey++}`;
      blocks.push(
        <blockquote key={qKey} className="md-blockquote">
          {quoteLines.map((ql) => (
            <p key={ql.key}>{renderInlineMarkdown(ql.text, ql.key, inlineOpts)}</p>
          ))}
        </blockquote>,
      );
      continue;
    }

    // Unordered / Task list
    if (/^[-*]\s+/.test(trimmed)) {
      const listItems: Array<{ key: string; indent: number; checked?: boolean; text: string }> = [];
      while (i < lines.length) {
        const cur = lines[i] ?? "";
        const curTrim = cur.trim();
        const m = /^(\s*)[-*]\s+(.*)$/.exec(cur);
        if (!m || m[2] === undefined) break;
        const indent = Math.min(2, Math.floor((m[1]?.length ?? 0) / 2));
        const bodyText = m[2];
        const key = `li-${blockKey}-${i}`;
        if (bodyText.startsWith("[ ] ")) {
          listItems.push({ key, indent, checked: false, text: bodyText.slice(4) });
        } else if (/^\[[xX]\]\s/.test(bodyText)) {
          listItems.push({ key, indent, checked: true, text: bodyText.slice(4) });
        } else {
          listItems.push({ key, indent, text: curTrim.replace(/^[-*]\s+/, "") });
        }
        i++;
      }
      const lKey = `b-${blockKey++}`;
      blocks.push(
        <ul key={lKey} className="md-list">
          {listItems.map((item) => (
            <li
              key={item.key}
              className={`md-list-item ${item.indent > 0 ? "is-nested" : ""} ${
                item.checked ? "is-checked" : ""
              }`}
            >
              {item.checked !== undefined ? (
                <span className={`md-checkbox ${item.checked ? "is-on" : ""}`} aria-hidden="true">
                  {item.checked ? "✓" : ""}
                </span>
              ) : (
                <span className="md-bullet" aria-hidden="true" />
              )}
              <span>{renderInlineMarkdown(item.text, item.key, inlineOpts)}</span>
            </li>
          ))}
        </ul>,
      );
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const olItems: Array<{ key: string; text: string }> = [];
      while (i < lines.length) {
        const curTrim = (lines[i] ?? "").trim();
        const m = /^\d+\.\s+(.*)$/.exec(curTrim);
        if (!m || m[1] === undefined) break;
        olItems.push({ key: `ol-${blockKey}-${i}`, text: m[1] });
        i++;
      }
      const oKey = `b-${blockKey++}`;
      blocks.push(
        <ol key={oKey} className="md-ol">
          {olItems.map((item) => (
            <li key={item.key}>{renderInlineMarkdown(item.text, item.key, inlineOpts)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    // Paragraph
    const pKey = `b-${blockKey++}`;
    blocks.push(
      <p key={pKey} className="md-p">
        {renderInlineMarkdown(trimmed, pKey, inlineOpts)}
      </p>,
    );
    i++;
  }

  return (
    <article className="md-doc-viewer">
      {meta.length > 0 && (
        <div className="md-frontmatter-strip">
          {meta
            .filter((m) => m.key !== "project_id")
            .slice(0, 4)
            .map((m) => (
              <span key={m.key} className="md-meta-pill">
                <span className="md-meta-key">{FRONTMATTER_KEY_LABELS[m.key] ?? m.key}</span>
                <span>{m.value}</span>
              </span>
            ))}
        </div>
      )}
      {blocks}
    </article>
  );
}

function resolveAnchorRange(
  content: string,
  focusedAnchor: FocusedAnchorState | null,
  materialId: string,
): { start: number; end: number } | null {
  if (!focusedAnchor || focusedAnchor.materialId !== materialId) return null;
  if (
    focusedAnchor.startOffset !== null &&
    focusedAnchor.endOffset !== null &&
    focusedAnchor.startOffset >= 0 &&
    focusedAnchor.endOffset <= content.length &&
    focusedAnchor.endOffset > focusedAnchor.startOffset
  ) {
    return { start: focusedAnchor.startOffset, end: focusedAnchor.endOffset };
  }
  const q = focusedAnchor.quote.trim();
  if (!q) return null;
  const idx = content.indexOf(q);
  if (idx !== -1) {
    return { start: idx, end: idx + q.length };
  }
  return null;
}

function renderSlicedWithAnchorAndSearch(params: {
  text: string;
  absStart: number;
  anchor: { start: number; end: number } | null;
  highlightQuery?: string;
  markPlacedRef: { placed: boolean };
  keyPrefix: string;
}): ReactNode {
  const { text, absStart, anchor, highlightQuery, markPlacedRef, keyPrefix } = params;
  const absEnd = absStart + text.length;
  if (!anchor || anchor.end <= absStart || anchor.start >= absEnd) {
    return renderWithSearchHighlight(text, highlightQuery, keyPrefix);
  }
  const localStart = Math.max(0, anchor.start - absStart);
  const localEnd = Math.min(text.length, anchor.end - absStart);
  const before = text.slice(0, localStart);
  const hit = text.slice(localStart, localEnd);
  const after = text.slice(localEnd);
  const id = markPlacedRef.placed ? undefined : "vault-active-anchor";
  markPlacedRef.placed = true;
  return (
    <>
      {before && renderWithSearchHighlight(before, highlightQuery, `${keyPrefix}-b`)}
      <mark id={id} className="fact-anchor-mark">
        {hit}
      </mark>
      {after && renderWithSearchHighlight(after, highlightQuery, `${keyPrefix}-a`)}
    </>
  );
}

/**
 * Renders a raw dialogue/source material in clean Markdown-styled layout while preserving
 * EXACT character offset anchoring against `material.content`.
 */
export function MaterialMarkdownViewer({
  material,
  stakeholders,
  focusedAnchor,
  highlightQuery,
}: {
  material: MaterialDTO;
  stakeholders?: StakeholderProtocolPayload["stakeholders"];
  focusedAnchor: FocusedAnchorState | null;
  highlightQuery?: string;
}) {
  const content = material.content;
  const anchor = resolveAnchorRange(content, focusedAnchor, material.id);
  const markPlacedRef = { placed: false };
  const aliasMap = new Map<string, string>();
  for (const st of stakeholders ?? []) {
    if (st.speakerAlias) {
      aliasMap.set(st.speakerAlias.trim(), st.name);
    }
  }

  // Build exact character offset per line matching original string (handles \r\n or \n)
  const rawLines: Array<{ text: string; start: number; lineNo: number }> = [];
  let cursor = 0;
  let lineNo = 1;
  while (cursor <= content.length) {
    const nlIdx = content.indexOf("\n", cursor);
    if (nlIdx === -1) {
      rawLines.push({ text: content.slice(cursor), start: cursor, lineNo });
      break;
    }
    const rawLine = content.slice(cursor, nlIdx);
    const cleanedLine = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    rawLines.push({ text: cleanedLine, start: cursor, lineNo });
    cursor = nlIdx + 1;
    lineNo++;
  }

  const typeLabel = MATERIAL_TYPE_LABELS[material.type] ?? material.type;

  return (
    <article className="md-doc-viewer is-material-doc">
      <h1 className="md-h1">{material.title}</h1>
      <blockquote className="md-blockquote is-source-meta">
        <p>
          <span>{typeLabel}</span>
          <span> · 来源：{material.sourceAuthor}</span>
          <span className="num-tabular"> · {material.recordedAt}</span>
          <span className="num-tabular"> · {material.content.length} 字</span>
        </p>
      </blockquote>

      <div className="md-material-lines">
        {rawLines.map((ln) => {
          const trimmed = ln.text.trim();
          if (!trimmed) {
            return <div key={`ln-${ln.lineNo}`} className="md-material-gap" aria-hidden="true" />;
          }

          const trMatch = /^(\d{2}:\d{2}:\d{2})\s+([^\s]+)\s+([\s\S]*)$/.exec(ln.text);
          if (trMatch?.[1] && trMatch[2] && trMatch[3] !== undefined) {
            const timePart = trMatch[1];
            const speakerPart = trMatch[2];
            const textPart = trMatch[3];
            const textAbsStart =
              ln.start + ln.text.indexOf(textPart, timePart.length + speakerPart.length);
            const realName = aliasMap.get(speakerPart);
            const lineInAnchor = Boolean(
              anchor && anchor.start < ln.start + ln.text.length && anchor.end > ln.start,
            );
            return (
              <div
                key={`ln-${ln.lineNo}`}
                className={`md-dialogue-row ${lineInAnchor ? "is-anchor-hit" : ""}`}
              >
                <span className="md-dialogue-gutter num-tabular">{ln.lineNo}</span>
                <span className="md-dialogue-time num-tabular">{timePart}</span>
                <div className="md-dialogue-content">
                  <strong className="md-dialogue-speaker">
                    {speakerPart}
                    {realName && <span className="md-dialogue-alias">（{realName}）</span>}
                  </strong>
                  <span className="md-dialogue-text">
                    {renderSlicedWithAnchorAndSearch({
                      text: textPart,
                      absStart: textAbsStart,
                      anchor,
                      highlightQuery,
                      markPlacedRef,
                      keyPrefix: `tr-${ln.lineNo}`,
                    })}
                  </span>
                </div>
              </div>
            );
          }

          const wcMatch = /^(\d{1,2}:\d{2})\s+([^：:]+)[：:]\s*([\s\S]*)$/.exec(ln.text);
          if (wcMatch?.[1] && wcMatch[2] && wcMatch[3] !== undefined) {
            const timePart = wcMatch[1];
            const speakerPart = wcMatch[2];
            const textPart = wcMatch[3];
            const textAbsStart =
              ln.start + ln.text.indexOf(textPart, timePart.length + speakerPart.length);
            const lineInAnchor = Boolean(
              anchor && anchor.start < ln.start + ln.text.length && anchor.end > ln.start,
            );
            return (
              <div
                key={`ln-${ln.lineNo}`}
                className={`md-dialogue-row ${lineInAnchor ? "is-anchor-hit" : ""}`}
              >
                <span className="md-dialogue-gutter num-tabular">{ln.lineNo}</span>
                <span className="md-dialogue-time num-tabular">{timePart}</span>
                <div className="md-dialogue-content">
                  <strong className="md-dialogue-speaker">{speakerPart}</strong>
                  <span className="md-dialogue-text">
                    {renderSlicedWithAnchorAndSearch({
                      text: textPart,
                      absStart: textAbsStart,
                      anchor,
                      highlightQuery,
                      markPlacedRef,
                      keyPrefix: `wc-${ln.lineNo}`,
                    })}
                  </span>
                </div>
              </div>
            );
          }

          const lineInAnchor = Boolean(
            anchor && anchor.start < ln.start + ln.text.length && anchor.end > ln.start,
          );
          return (
            <div
              key={`ln-${ln.lineNo}`}
              className={`md-dialogue-plain ${lineInAnchor ? "is-anchor-hit" : ""}`}
            >
              <span className="md-dialogue-gutter num-tabular">{ln.lineNo}</span>
              <span className="md-dialogue-plain-text">
                {renderSlicedWithAnchorAndSearch({
                  text: ln.text,
                  absStart: ln.start,
                  anchor,
                  highlightQuery,
                  markPlacedRef,
                  keyPrefix: `pl-${ln.lineNo}`,
                })}
              </span>
            </div>
          );
        })}
      </div>
    </article>
  );
}
