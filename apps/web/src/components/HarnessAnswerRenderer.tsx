import type {
  ChatCitationItem,
  HarnessAnswerPart,
  HarnessAnswerV1,
  HarnessEvidenceItem,
  KnownHarnessAnswerPart,
} from "@cangting/shared";
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  FileText,
  Lightbulb,
  ListTodo,
  Lock,
  ShieldAlert,
} from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { useWorkspaceStore } from "../store/useWorkspaceStore";
import { WikilinkText } from "./WikilinkText";

const KNOWN_PART_TYPES = new Set([
  "markdown",
  "change",
  "task",
  "risk",
  "timeline",
  "evidence",
  "confirmation",
]);

function isKnownAnswerPart(part: HarnessAnswerPart): part is KnownHarnessAnswerPart {
  return KNOWN_PART_TYPES.has(part.type);
}

function renderGroupedNumericText(text: string, keyPrefix: string): ReactNode[] {
  const tokenRe =
    /([+-−]?\d+(?:,\d{3})*(?:\.\d+)?\s*(?:万元|万|元|米|m|cm|mm|天|小时|%|条|项|人))/g;
  const chunks = text.split(tokenRe);
  return chunks.map((chunk, idx) => {
    const key = `${keyPrefix}-${idx}`;
    if (!chunk) return null;
    if (tokenRe.test(chunk)) {
      tokenRe.lastIndex = 0;
      return (
        <span key={key} className="num-grouped num-tabular">
          {chunk}
        </span>
      );
    }
    tokenRe.lastIndex = 0;
    return <span key={key}>{chunk}</span>;
  });
}

function evidenceToCitation(ev: HarnessEvidenceItem): ChatCitationItem {
  return {
    evidenceId: ev.id,
    segmentId: ev.segmentId ?? null,
    projectId: ev.projectId,
    materialId: ev.materialId,
    materialTitle: ev.materialTitle,
    quote: ev.quote,
    speaker: ev.speaker,
    timestamp: ev.occurredAt,
    startOffset: ev.startOffset,
    endOffset: ev.endOffset,
    lineStart: ev.lineStart,
    lineEnd: ev.lineEnd,
    parseVersion: ev.parseVersion,
    contentHash: ev.contentHash ?? null,
    paragraphIndex: ev.paragraphIndex ?? null,
    sheetName: ev.sheetName ?? null,
    cellRef: ev.cellRef ?? null,
  };
}

const CHANGE_STATUS_META: Record<
  Extract<KnownHarnessAnswerPart, { type: "change" }>["status"],
  { label: string; cls: string; icon: "ok" | "warn" | "danger" }
> = {
  confirmed: { label: "已核实变更", cls: "badge-ok", icon: "ok" },
  pending_confirmation: { label: "待确认变更", cls: "badge-warn", icon: "warn" },
  disputed: { label: "口径差异", cls: "badge-danger", icon: "danger" },
};

const TASK_STATUS_META: Record<
  Extract<KnownHarnessAnswerPart, { type: "task" }>["status"],
  { label: string; cls: string }
> = {
  requested: { label: "客户请求（未承诺）", cls: "badge-warn" },
  confirmed: { label: "已确认待办", cls: "badge--constant" },
  in_progress: { label: "推进中", cls: "badge--constant" },
  done: { label: "已完成", cls: "badge-ok" },
  blocked: { label: "存在阻塞", cls: "badge-danger" },
};

const RISK_GAP_LABELS: Record<string, string> = {
  unverified: "证据待补齐",
  missing_param: "缺失关键参数",
  capability_risk: "能力与口径风险",
  not_found: "未找到核实记录",
  budget_truncated: "检索预算截断",
  source_unavailable: "原件不可用",
};

function TimelineBlock({
  part,
}: {
  part: Extract<KnownHarnessAnswerPart, { type: "timeline" }>;
}) {
  const [expanded, setExpanded] = useState(false);
  if (part.items.length === 0) return null;
  const collapsible = part.items.length > 3;
  const visibleItems = collapsible && !expanded ? part.items.slice(0, 3) : part.items;

  return (
    <section className="harness-part harness-part--timeline" data-part-type="timeline">
      <div className="harness-part-head">
        <span className="harness-part-title">
          <Clock size={14} aria-hidden="true" />
          <span>时间线</span>
        </span>
        <span className="badge badge-neutral num-tabular">{part.items.length} 个节点</span>
      </div>
      <ol className="harness-timeline-list">
        {visibleItems.map((item, idx) => (
          <li key={`${item.label}-${item.timeText ?? idx}`} className="harness-timeline-item">
            <div className="harness-timeline-top">
              <span className="harness-timeline-label">{item.label}</span>
              {item.timeText && (
                <span className="harness-timeline-time num-grouped num-tabular">
                  {item.timeText}
                </span>
              )}
              {item.isInternalStatus && <span className="badge badge-neutral">内部系统状态</span>}
            </div>
            <p className="harness-timeline-text">
              {renderGroupedNumericText(item.text, `tl-${idx}`)}
            </p>
          </li>
        ))}
      </ol>
      {collapsible && (
        <button
          type="button"
          className="harness-disclosure-btn"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? (
            <ChevronDown size={13} aria-hidden="true" />
          ) : (
            <ChevronRight size={13} aria-hidden="true" />
          )}
          <span>{expanded ? "收起时间线" : `展开全部 ${part.items.length} 条时间线节点`}</span>
        </button>
      )}
    </section>
  );
}

function EvidenceDrawerBlock({
  part,
  evidenceMap,
}: {
  part: Extract<KnownHarnessAnswerPart, { type: "evidence" }>;
  evidenceMap: Map<string, HarnessEvidenceItem>;
}) {
  const { focusChatCitation } = useWorkspaceStore();
  const [open, setOpen] = useState(false);

  const items = part.evidenceIds
    .map((id) => evidenceMap.get(id))
    .filter((e): e is HarnessEvidenceItem => Boolean(e));

  if (items.length === 0) return null;
  const totalCount = part.totalCount ?? items.length;

  return (
    <section className="harness-part harness-part--evidence" data-part-type="evidence">
      <button
        type="button"
        className="harness-disclosure-btn is-header"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? (
          <ChevronDown size={14} aria-hidden="true" />
        ) : (
          <ChevronRight size={14} aria-hidden="true" />
        )}
        <FileText size={14} aria-hidden="true" />
        <span>原文证据引用</span>
        <span className="badge badge--constant num-tabular">{totalCount} 条</span>
      </button>

      {open && (
        <ul className="harness-evidence-list">
          {items.map((ev) => {
            const coordLabel =
              ev.sheetName && ev.cellRef
                ? `${ev.sheetName}!${ev.cellRef}`
                : ev.paragraphIndex
                  ? `第 ${ev.paragraphIndex} 段`
                  : ev.lineStart
                    ? ev.lineEnd && ev.lineEnd !== ev.lineStart
                      ? `L${ev.lineStart}-L${ev.lineEnd}`
                      : `L${ev.lineStart}`
                    : "原件片段";

            return (
              <li key={ev.id} className="harness-evidence-card">
                <div className="harness-evidence-meta">
                  <span className="harness-evidence-source">
                    <strong>{ev.materialTitle}</strong>
                    <span className="badge badge-neutral num-tabular">{coordLabel}</span>
                    {ev.speaker && <span className="badge badge-neutral">发言：{ev.speaker}</span>}
                    {ev.occurredAt && (
                      <span className="harness-evidence-time num-grouped num-tabular">
                        {ev.occurredAt}
                      </span>
                    )}
                  </span>
                  <button
                    type="button"
                    className="anchor-jump-btn"
                    onClick={() => void focusChatCitation(evidenceToCitation(ev))}
                  >
                    <span>定位 04 原文</span>
                    <ArrowUpRight size={12} aria-hidden="true" />
                  </button>
                </div>
                <blockquote className="harness-evidence-quote">{ev.quote}</blockquote>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function HarnessAnswerRenderer({ answer }: { answer: HarnessAnswerV1 }) {
  const claimMap = useMemo(() => new Map(answer.claims.map((c) => [c.id, c])), [answer.claims]);
  const evidenceMap = useMemo(
    () => new Map(answer.evidences.map((e) => [e.id, e])),
    [answer.evidences],
  );

  const hasUnknownPart = useMemo(
    () => answer.parts.some((p) => !isKnownAnswerPart(p)),
    [answer.parts],
  );

  if (!answer.richRenderEnabled || answer.parts.length === 0 || hasUnknownPart) {
    return (
      <div
        className="harness-fallback-body"
        data-render-mode={!answer.richRenderEnabled ? "flag-fallback" : "safe-fallback"}
      >
        <WikilinkText text={answer.fallbackText} multiline />
      </div>
    );
  }

  return (
    <div className="harness-answer-stack" data-schema-version={answer.schemaVersion}>
      {answer.parts.filter(isKnownAnswerPart).map((part, idx) => {
        const key = `${part.type}-${idx}`;

        if (part.type === "markdown") {
          return (
            <div
              key={key}
              className={`harness-part harness-part--markdown ${
                part.isSuggestion ? "is-suggestion" : ""
              }`}
              data-part-type="markdown"
            >
              {part.isSuggestion && (
                <div className="harness-suggestion-tag">
                  <Lightbulb size={13} aria-hidden="true" />
                  <span>跟进建议（非项目既定事实）</span>
                </div>
              )}
              <WikilinkText text={part.text} multiline />
            </div>
          );
        }

        if (part.type === "change") {
          const meta = CHANGE_STATUS_META[part.status];
          return (
            <section
              key={key}
              className={`harness-part harness-part--change is-${part.status}`}
              data-part-type="change"
            >
              <div className="harness-part-head">
                <span className="harness-part-title">
                  {meta.icon === "ok" ? (
                    <CheckCircle2 size={14} aria-hidden="true" />
                  ) : meta.icon === "danger" ? (
                    <AlertTriangle size={14} aria-hidden="true" />
                  ) : (
                    <Clock size={14} aria-hidden="true" />
                  )}
                  <span>{part.label || part.field}</span>
                </span>
                <span className={`badge ${meta.cls}`}>{meta.label}</span>
              </div>

              <div className="harness-change-grid">
                <div className="harness-change-cell is-before">
                  <span className="harness-change-caption">原口径 / 基线</span>
                  <span className="harness-change-val">
                    {renderGroupedNumericText(part.beforeText, `${key}-before`)}
                  </span>
                </div>
                <ArrowRight size={14} className="harness-change-arrow" aria-hidden="true" />
                <div className="harness-change-cell is-after">
                  <span className="harness-change-caption">新口径 / 现值</span>
                  <span className="harness-change-val">
                    {renderGroupedNumericText(part.afterText, `${key}-after`)}
                  </span>
                </div>
              </div>

              {(part.deltaText || part.basisNote) && (
                <div className="harness-change-foot">
                  {part.deltaText && (
                    <span className="badge badge--constant num-grouped num-tabular">
                      差值：{part.deltaText}
                    </span>
                  )}
                  {part.basisNote && <span className="harness-basis-note">{part.basisNote}</span>}
                </div>
              )}
            </section>
          );
        }

        if (part.type === "task") {
          const meta = TASK_STATUS_META[part.status];
          const linkedText = part.claimIds
            .map((cid) => claimMap.get(cid)?.text)
            .filter((t): t is string => Boolean(t))
            .join("；");
          const taskTitle = part.title || linkedText || "推进事项";

          return (
            <section
              key={key}
              className={`harness-part harness-part--task is-${part.status}`}
              data-part-type="task"
            >
              <div className="harness-part-head">
                <span className="harness-part-title">
                  <ListTodo size={14} aria-hidden="true" />
                  <span>推进事项与承诺边界</span>
                </span>
                <span className={`badge ${meta.cls}`}>{meta.label}</span>
              </div>
              <p className="harness-task-body">
                {renderGroupedNumericText(taskTitle, `${key}-task`)}
              </p>
              <div className="harness-task-meta">
                <span>责任人：{part.ownerLabel || part.ownerId || "待指派"}</span>
                {part.dueText && <span className="num-grouped">期望节点：{part.dueText}</span>}
              </div>
            </section>
          );
        }

        if (part.type === "risk") {
          const label = RISK_GAP_LABELS[part.gapKind ?? "unverified"] ?? "风险与待核实缺口";
          return (
            <section key={key} className="harness-part harness-part--risk" data-part-type="risk">
              <div className="harness-part-head">
                <span className="harness-part-title">
                  <ShieldAlert size={14} aria-hidden="true" />
                  <span>{label}</span>
                </span>
                <span className="badge badge-warn">风险 / 缺口</span>
              </div>
              <p className="harness-risk-summary">
                {renderGroupedNumericText(part.summary, `${key}-risk`)}
              </p>
              {part.detail && <p className="harness-risk-detail">{part.detail}</p>}
            </section>
          );
        }

        if (part.type === "timeline") {
          return <TimelineBlock key={key} part={part} />;
        }

        if (part.type === "evidence") {
          return <EvidenceDrawerBlock key={key} part={part} evidenceMap={evidenceMap} />;
        }

        if (part.type === "confirmation") {
          const actionLabels: Record<"confirm" | "revise" | "reject", string> = {
            confirm: "确认合入",
            revise: "补充修订",
            reject: "拒绝提案",
          };
          return (
            <section
              key={key}
              className="harness-part harness-part--confirmation"
              data-part-type="confirmation"
            >
              <div className="harness-part-head">
                <span className="harness-part-title">
                  <AlertCircle size={14} aria-hidden="true" />
                  <span>待确认归档提案</span>
                </span>
                <span className="badge badge-warn">待人工确认</span>
              </div>
              <p className="harness-confirm-summary">{part.summary}</p>
              {part.diffText && <pre className="harness-confirm-diff">{part.diffText}</pre>}
              <div className="harness-confirm-meta num-tabular">
                <span>提案项：{part.itemId}</span>
                {part.baseRevision && <span>基线版本：{part.baseRevision}</span>}
              </div>
              <div className="harness-confirm-actions">
                {part.allowedActions.map((act) => (
                  <button
                    key={act}
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={part.actionsDisabled !== false}
                  >
                    <Lock size={12} aria-hidden="true" />
                    <span>{actionLabels[act]}</span>
                  </button>
                ))}
              </div>
              {part.disabledReason && <p className="harness-confirm-hint">{part.disabledReason}</p>}
            </section>
          );
        }

        return null;
      })}
    </div>
  );
}
