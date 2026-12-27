import type {
  AgentTraceEvent,
  ArchiveJobItem,
  ChatMessage,
  ConversationAudience,
} from "@cangting/shared";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Eye,
  FilePlus2,
  FileText,
  FolderKanban,
  FolderPlus,
  Loader2,
  MessageSquarePlus,
  MessagesSquare,
  Paperclip,
  Send,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Square,
  Upload,
  X,
} from "lucide-react";
import { type DragEvent, useEffect, useRef, useState } from "react";
import { useWorkspaceStore } from "../store/useWorkspaceStore";
import { HarnessAnswerRenderer } from "./HarnessAnswerRenderer";
import { WikilinkText } from "./WikilinkText";

const ACCEPTED_EXT = ".docx,.xlsx,.xls,.csv,.txt,.md";

const JOB_STATUS_META: Record<
  ArchiveJobItem["status"],
  { label: string; cls: string; active: boolean }
> = {
  queued: { label: "排队中", cls: "badge-neutral", active: true },
  parsing: { label: "解析原话", cls: "badge--constant", active: true },
  planning: { label: "生成提案", cls: "badge--constant", active: true },
  validating: { label: "门禁校验", cls: "badge--constant", active: true },
  publishing: { label: "原子发布", cls: "badge--constant", active: true },
  succeeded: { label: "已完成", cls: "badge-ok", active: false },
  waiting: { label: "待补充/确认", cls: "badge-warn", active: false },
  failed: { label: "执行失败", cls: "badge-danger", active: false },
  cancelled: { label: "已取消", cls: "badge-neutral", active: false },
};

function formatClock(ms: number): string {
  return new Date(ms).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function TraceAccordion({ events }: { events: AgentTraceEvent[] }) {
  const [open, setOpen] = useState(false);
  if (events.length === 0) return null;

  return (
    <div className="agent-trace-wrap">
      <button
        type="button"
        className="agent-trace-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? (
          <ChevronDown size={13} aria-hidden="true" />
        ) : (
          <ChevronRight size={13} aria-hidden="true" />
        )}
        <span>执行步骤</span>
        <span className="num-tabular">({events.length})</span>
      </button>
      {open && (
        <ul className="agent-trace-list">
          {events.map((ev, idx) => (
            <li key={`${ev.timestamp}-${idx}`} className="agent-trace-row">
              <span className="agent-trace-tag">
                {ev.type === "stage"
                  ? "阶段"
                  : ev.type === "tool_call"
                    ? "调用"
                    : ev.type === "tool_result"
                      ? "结果"
                      : ev.type === "policy_check"
                        ? "校验"
                        : ev.type === "complete"
                          ? "完成"
                          : "错误"}
              </span>
              <span className="agent-trace-text">
                {"title" in ev
                  ? `${ev.title}${ev.detail ? ` — ${ev.detail}` : ""}`
                  : "summary" in ev
                    ? `${ev.toolName}: ${ev.summary}`
                    : ev.type === "policy_check"
                      ? `${ev.recipient}: ${ev.passed ? "通过" : ev.violations.join("；")}`
                      : ev.type === "complete"
                        ? `完成（${(ev.durationMs / 1000).toFixed(1)}s）`
                        : ev.message}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function AgentTurn({ message }: { message: ChatMessage }) {
  const { focusChatCitation, jumpToPerson, jumpToVaultNote } = useWorkspaceStore();
  const isUser = message.role === "user";
  const hasRichAnswer = !isUser && Boolean(message.answer);
  const answerHasEvidenceBlock = Boolean(
    message.answer?.richRenderEnabled && message.answer.parts.some((p) => p.type === "evidence"),
  );

  return (
    <article
      className={`agent-turn ${isUser ? "is-user" : "is-assistant"}`}
      data-turn-id={message.turnId ?? undefined}
      data-conversation-id={message.conversationId ?? undefined}
    >
      <div className="agent-turn-meta">
        <span className="agent-turn-author">
          {!isUser && <Sparkles size={13} className="agent-turn-spark" aria-hidden="true" />}
          {isUser ? "林可" : "Agent"}
        </span>
        {message.mode === "ingest" && <span className="meta-pill">材料归档</span>}
        {message.scope?.label && (
          <span className="meta-pill is-scope" title="本轮锁定范围">
            {message.scope.label}
            {message.scope.revisionId ? ` @ ${message.scope.revisionId}` : ""}
          </span>
        )}
        <span className="agent-turn-time num-tabular">{formatClock(message.createdAt)}</span>
      </div>

      {message.attachments.length > 0 && (
        <div className="agent-attachments">
          {message.attachments.map((att) => (
            <span key={att.materialId} className="attachment-chip">
              <FileText size={13} aria-hidden="true" />
              <span className="attachment-name">{att.fileName}</span>
              <span className="attachment-meta num-tabular">{att.charCount} 字</span>
            </span>
          ))}
        </div>
      )}

      <div className="agent-turn-body">
        {hasRichAnswer && message.answer ? (
          <HarnessAnswerRenderer answer={message.answer} />
        ) : (
          <WikilinkText text={message.content} multiline />
        )}
      </div>

      {!isUser && !answerHasEvidenceBlock && message.citations && message.citations.length > 0 && (
        <div className="chat-citations-row">
          {message.citations.map((cit, idx) => (
            <button
              key={`${cit.materialId}-${cit.startOffset ?? idx}`}
              type="button"
              className="citation-chip"
              onClick={() => void focusChatCitation(cit)}
            >
              <FileText size={11} aria-hidden="true" />
              <span>
                {cit.materialTitle}
                {cit.sheetName && cit.cellRef
                  ? ` · ${cit.sheetName}!${cit.cellRef}`
                  : cit.paragraphIndex
                    ? ` · ¶${cit.paragraphIndex}`
                    : cit.lineStart
                      ? ` · L${cit.lineStart}`
                      : ""}
              </span>
            </button>
          ))}
        </div>
      )}
      {!isUser && <TraceAccordion events={message.traceEvents} />}

      {(message.updatedNotes.length > 0 || message.affectedPeople.length > 0) && (
        <div className="agent-receipts">
          {message.updatedNotes.map((note) => (
            <button
              key={`${note.notePath}-${note.action}`}
              type="button"
              className="receipt-chip"
              onClick={() => void jumpToVaultNote(note.notePath)}
            >
              <FilePlus2 size={12} aria-hidden="true" />
              <span>{note.notePath.split("/").pop()?.replace(/\.md$/, "")}</span>
            </button>
          ))}
          {message.affectedPeople.map((p) => (
            <button
              key={p.personId}
              type="button"
              className="receipt-chip is-person"
              onClick={() => void jumpToPerson(p.personId)}
            >
              {p.hasUnreadUpdate && <span className="dot-indicator dot-blue" aria-hidden="true" />}
              <span>{p.name}</span>
            </button>
          ))}
        </div>
      )}
    </article>
  );
}

const ATT_STATUS_META: Record<string, { label: string; cls: string }> = {
  queued: { label: "待解析", cls: "badge-neutral" },
  parsing: { label: "解析中", cls: "badge--constant" },
  parsed: { label: "已解析", cls: "badge-ok" },
  reused: { label: "已复用", cls: "badge-ok" },
  failed: { label: "失败", cls: "badge-danger" },
  skipped: { label: "已跳过", cls: "badge-neutral" },
};

function ArchiveJobCard({ job }: { job: ArchiveJobItem }) {
  const {
    archiveJobEventsByTask,
    jumpToPerson,
    jumpToVaultNote,
    setShowSettingsModal,
    retryArchiveJob,
    resumeArchiveJob,
    cancelArchiveJob,
    confirmArchiveJob,
  } = useWorkspaceStore();
  const meta = JOB_STATUS_META[job.status];
  const events = archiveJobEventsByTask[job.id] ?? [];
  const [eventsOpen, setEventsOpen] = useState(meta.active);
  const [supplementInput, setSupplementInput] = useState("");
  const [acting, setActing] = useState(false);
  const summary = job.resultSummary;
  const attachments = job.attachments ?? [];
  const failedAtts = attachments.filter((a) => a.status === "failed");
  const isTerminal = job.status === "succeeded" || job.status === "cancelled";
  const pending = job.pendingConfirmation ?? null;
  const impactDecision = job.impactPlan?.overallDecision ?? summary?.decision ?? null;

  const runAction = async (fn: () => Promise<unknown>) => {
    if (acting) return;
    setActing(true);
    try {
      await fn();
    } finally {
      setActing(false);
    }
  };

  return (
    <article className="archive-job-card" data-job-id={job.id} data-job-status={job.status}>
      <div className="archive-job-head">
        <div className="archive-job-title-row">
          {meta.active ? (
            <Loader2 size={14} className="spin" aria-hidden="true" />
          ) : job.status === "succeeded" ? (
            <CheckCircle2 size={14} className="text-ok" aria-hidden="true" />
          ) : (
            <AlertCircle size={14} className="text-danger" aria-hidden="true" />
          )}
          <span className="archive-job-id num-tabular">{job.id}</span>
          <span className={`badge ${meta.cls}`}>{meta.label}</span>
          {impactDecision && <span className="badge badge-neutral">决策：{impactDecision}</span>}
        </div>
        <span className="chat-time num-tabular">{formatClock(job.updatedAt)}</span>
      </div>

      {job.supplementNote && (
        <div className="archive-supplement-banner">
          <strong>补充说明（不计为证据原文）：</strong>
          <span>{job.supplementNote}</span>
        </div>
      )}

      {job.stageDetail && job.stageDetail !== job.errorMessage && (
        <p className="archive-job-detail">{job.stageDetail}</p>
      )}
      {job.groupCounts &&
        (job.groupCounts.publishedCount > 0 ||
          job.groupCounts.pendingCount > 0 ||
          job.groupCounts.linkOnlyCount > 0 ||
          job.groupCounts.noOpCount > 0 ||
          job.groupCounts.failedCount > 0) && (
          <div className="archive-group-counts" aria-label="增量分组发布统计">
            {job.groupCounts.publishedCount > 0 && (
              <span className="badge badge-ok num-grouped num-tabular">
                已自动发布 {job.groupCounts.publishedCount} 项
              </span>
            )}
            {job.groupCounts.pendingCount > 0 && (
              <span className="badge badge-warn num-grouped num-tabular">
                待确认 {job.groupCounts.pendingCount} 项
              </span>
            )}
            {job.groupCounts.linkOnlyCount > 0 && (
              <span className="badge badge--constant num-grouped num-tabular">
                仅补链 {job.groupCounts.linkOnlyCount} 项
              </span>
            )}
            {job.groupCounts.noOpCount > 0 && (
              <span className="badge badge-neutral num-grouped num-tabular">
                已跳过 {job.groupCounts.noOpCount} 项
              </span>
            )}
            {job.groupCounts.failedCount > 0 && (
              <span className="badge badge-danger num-grouped num-tabular">
                已拦截 {job.groupCounts.failedCount} 项
              </span>
            )}
          </div>
        )}
      {job.planItems && job.planItems.length > 0 && (
        <ul className="archive-plan-items-list" aria-label="同批归档分组明细">
          {job.planItems.map((item) => {
            const statusMeta =
              item.status === "published" || item.status === "auto_approved"
                ? { label: "已发布", cls: "badge-ok" }
                : item.status === "pending_confirmation"
                  ? { label: "挂起待确认", cls: "badge-warn" }
                  : item.status === "link_only"
                    ? { label: "补链出处", cls: "badge--constant" }
                    : item.status === "failed"
                      ? { label: "安全拦截", cls: "badge-danger" }
                      : { label: "无变更跳过", cls: "badge-neutral" };
            return (
              <li key={item.id} className="archive-plan-item-row">
                <div className="archive-plan-item-top">
                  <span className={`badge ${statusMeta.cls}`}>{statusMeta.label}</span>
                  <strong className="archive-plan-item-title">{item.title}</strong>
                  {item.publishedRevisionId && (
                    <span className="archive-plan-item-rev num-tabular">
                      {item.publishedRevisionId}
                    </span>
                  )}
                </div>
                <p className="archive-plan-item-summary">{item.summary}</p>
              </li>
            );
          })}
        </ul>
      )}
      {job.errorMessage && (
        <div className="archive-job-error">
          <span>{job.errorMessage}</span>
          {(job.errorMessage.includes("API Key") ||
            job.waitingReason === "missing_api_key" ||
            job.waitingReason === "invalid_api_key") && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setShowSettingsModal(true)}
            >
              配置 API Key
            </button>
          )}
        </div>
      )}

      {attachments.length > 0 && (
        <ul className="archive-attachment-list">
          {attachments.map((att) => {
            const aMeta = ATT_STATUS_META[att.status] ?? ATT_STATUS_META.queued;
            return (
              <li key={att.id} className="archive-attachment-row">
                <span className="archive-att-name">
                  <FileText size={12} aria-hidden="true" />
                  <span>{att.fileName}</span>
                  {att.sourceKind === "supplement" && (
                    <span className="badge badge-neutral">补充说明</span>
                  )}
                </span>
                <span className="archive-att-right">
                  {att.errorMessage && <span className="text-danger">{att.errorMessage}</span>}
                  <span className={`badge ${aMeta.cls}`}>{aMeta.label}</span>
                </span>
              </li>
            );
          })}
        </ul>
      )}

      {pending && job.status === "waiting" && (
        <section className="archive-confirm-box" aria-label="待确认裁决">
          <div className="archive-confirm-head">
            <strong>{pending.prompt}</strong>
            <span className="badge badge-warn">{pending.kind}</span>
          </div>
          {pending.impactSummary.length > 0 && (
            <ul className="archive-confirm-impact">
              {pending.impactSummary.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          )}
          <div className="archive-confirm-actions">
            {pending.candidates.map((cand) => (
              <button
                key={cand.id}
                type="button"
                className="btn btn-primary btn-sm"
                disabled={acting}
                onClick={() =>
                  void runAction(() =>
                    confirmArchiveJob(job.id, {
                      expectedBaseRevisionId: job.baseRevisionId ?? null,
                      action:
                        pending.allowSplit && cand.actionKind === "keep_current_project"
                          ? "split"
                          : "select_candidate",
                      selectedCandidateId: cand.id,
                    }),
                  )
                }
              >
                {cand.label}
              </button>
            ))}
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={acting}
              onClick={() =>
                void runAction(() =>
                  confirmArchiveJob(job.id, {
                    expectedBaseRevisionId: job.baseRevisionId ?? null,
                    action: "reject",
                  }),
                )
              }
            >
              拒绝并取消
            </button>
          </div>
          <div className="archive-confirm-supplement">
            <input
              type="text"
              className="input"
              aria-label="补充说明文本"
              placeholder="补充说明（将重新规划，不计为证据原文）…"
              value={supplementInput}
              onChange={(e) => setSupplementInput(e.target.value)}
            />
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={acting || !supplementInput.trim()}
              onClick={() =>
                void runAction(async () => {
                  const text = supplementInput.trim();
                  setSupplementInput("");
                  await confirmArchiveJob(job.id, {
                    expectedBaseRevisionId: job.baseRevisionId ?? null,
                    action: "supplement",
                    supplementText: text,
                  });
                })
              }
            >
              提交补充
            </button>
          </div>
        </section>
      )}

      {!isTerminal && (
        <div className="archive-job-controls">
          {(job.status === "failed" || job.waitingReason === "attachment_parse_failed") && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={acting}
              onClick={() => void runAction(() => retryArchiveJob({ taskId: job.id }))}
            >
              重试
            </button>
          )}
          {failedAtts.length > 0 && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={acting}
              onClick={() =>
                void runAction(() =>
                  retryArchiveJob({ taskId: job.id, skipFailedAttachments: true }),
                )
              }
            >
              跳过失败附件继续
            </button>
          )}
          {(job.waitingReason === "missing_api_key" ||
            job.waitingReason === "invalid_api_key" ||
            job.waitingReason === "revision_conflict") && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={acting}
              onClick={() => void runAction(() => resumeArchiveJob(job.id))}
            >
              从检查点恢复
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={acting}
            onClick={() => void runAction(() => cancelArchiveJob(job.id))}
          >
            取消任务
          </button>
        </div>
      )}

      <div className="archive-job-meta-row num-tabular">
        <span>原料：{job.materialId}</span>
        {job.publishedRevisionId && <span>版本：{job.publishedRevisionId}</span>}
        {summary && <span>事实：{summary.factIds.length} 条</span>}
      </div>

      {job.status === "succeeded" && (
        <div className="chat-effects">
          <button
            type="button"
            className="effect-chip is-note"
            onClick={() => void jumpToVaultNote("background", "structured")}
          >
            <FilePlus2 size={12} aria-hidden="true" />
            <span>项目背景 (01)</span>
          </button>
          <button
            type="button"
            className="effect-chip is-note"
            onClick={() => void jumpToVaultNote("facts", "structured")}
          >
            <FileText size={12} aria-hidden="true" />
            <span>事实索引与原话 (04)</span>
          </button>
          {(summary?.affectedPeople ?? []).map((p) => (
            <button
              key={p.personId}
              type="button"
              className="effect-chip is-person"
              onClick={() => void jumpToPerson(p.personId)}
            >
              {p.hasUnreadUpdate && <span className="dot-indicator dot-blue" aria-hidden="true" />}
              <span>[[{p.name}]] · 查看人物档案</span>
            </button>
          ))}
        </div>
      )}

      {events.length > 0 && (
        <div className="chat-trace-wrap">
          <button
            type="button"
            className="chat-trace-toggle"
            aria-expanded={eventsOpen}
            onClick={() => setEventsOpen((v) => !v)}
          >
            {eventsOpen ? (
              <ChevronDown size={13} aria-hidden="true" />
            ) : (
              <ChevronRight size={13} aria-hidden="true" />
            )}
            <Clock size={12} aria-hidden="true" />
            <span>后台任务事件流</span>
            <span className="num-tabular">({events.length} 条)</span>
          </button>
          {eventsOpen && (
            <ul className="archive-job-events">
              {events.map((ev) => (
                <li key={`${ev.taskId}-${ev.seq}`} className="archive-job-event-row">
                  <span className="badge badge-neutral num-tabular">#{ev.seq}</span>
                  <span className="trace-tag">{ev.eventType}</span>
                  <span className="trace-text">
                    {typeof ev.payload.message === "string"
                      ? ev.payload.message
                      : JSON.stringify(ev.payload)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </article>
  );
}

export function AgentChatView() {
  const {
    project,
    projectsList,
    vaultOverview,
    conversations,
    activeConversationId,
    conversationAudience,
    activeTurnProgress,
    createNewConversation,
    selectConversation,
    setConversationAudience,
    archiveJobs,
    pendingProjectCreation,
    requestProjectCreationFromChat,
    confirmPendingProjectCreation,
    cancelPendingProjectCreation,
    submittingArchiveJob,
    peopleGraph,
    chatMessages,
    isStreamingChat,
    streamingText,
    streamingTrace,
    streamingNotes,
    streamingPeople,
    chatError,
    health,
    llmOverride,
    sendChatTurn,
    cancelChatTurn,
    switchProject,
    setShowSettingsModal,
    jumpToPerson,
    jumpToVaultNote,
  } = useWorkspaceStore();

  const [inputText, setInputText] = useState("");
  const [supplementText, setSupplementText] = useState("");

  const [stagedFiles, setStagedFiles] = useState<File[]>([]);
  const [mode, setMode] = useState<"auto" | "ingest" | "chat">("auto");
  const [dragActive, setDragActive] = useState(false);
  const [confirmName, setConfirmName] = useState("");
  const [confirmCode, setConfirmCode] = useState("");
  const [confirmingCreate, setConfirmingCreate] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const draftIdempotencyKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!pendingProjectCreation) return;
    setConfirmName(pendingProjectCreation.suggestedName);
    setConfirmCode(pendingProjectCreation.suggestedCode);
  }, [pendingProjectCreation]);
  const llmReady = Boolean(llmOverride.apiKey || health?.llmConfigured);
  const effectiveModel = llmOverride.model || health?.model || "离线解析态";
  const unreadPeople = (peopleGraph?.people ?? []).filter(
    (p) => p.hasUnreadUpdate && p.linkedProjects.some((link) => link.projectId === project?.id),
  );
  const isSceneC = project?.id === "scene-c-yanhu";

  const autoScrollKey = `${activeConversationId ?? "none"}:${archiveJobs.length}:${!!pendingProjectCreation}:${chatMessages.length}:${activeTurnProgress?.seq ?? 0}:${streamingTrace.length}`;
  useEffect(() => {
    if (!autoScrollKey) return;
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [autoScrollKey]);

  const appendFiles = (incoming: FileList | File[]) => {
    const arr = Array.from(incoming);
    if (arr.length === 0) return;
    setStagedFiles((prev) => {
      const seen = new Set(prev.map((f) => `${f.name}-${f.size}`));
      const unique = arr.filter((f) => !seen.has(`${f.name}-${f.size}`));
      return [...prev, ...unique];
    });
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    if (e.dataTransfer.files?.length) {
      appendFiles(e.dataTransfer.files);
    }
  };

  const handleSend = async () => {
    if (submittingArchiveJob || isStreamingChat) return;
    if (!inputText.trim() && stagedFiles.length === 0) return;

    if (!project) {
      requestProjectCreationFromChat(inputText, stagedFiles, supplementText.trim() || undefined);
      return;
    }

    if (!draftIdempotencyKeyRef.current) {
      draftIdempotencyKeyRef.current = `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    }
    const idempotencyKey = draftIdempotencyKeyRef.current;
    const msg = inputText;
    const files = stagedFiles;
    const supplementNote = supplementText.trim() || undefined;
    setInputText("");
    setSupplementText("");
    setStagedFiles([]);
    draftIdempotencyKeyRef.current = null;
    await sendChatTurn({ message: msg, supplementNote, files, mode, idempotencyKey });
  };

  const handleConfirmProjectCreation = async () => {
    if (!confirmName.trim() || confirmingCreate) return;
    setConfirmingCreate(true);
    try {
      const ok = await confirmPendingProjectCreation({
        name: confirmName,
        code: confirmCode,
      });
      if (ok) {
        setInputText("");
        setSupplementText("");
        setStagedFiles([]);
        draftIdempotencyKeyRef.current = null;
      }
    } finally {
      setConfirmingCreate(false);
    }
  };

  const handlePresetUploadDepth = async () => {
    const sample =
      "12月24日 09:15 吕师傅：小林，刚查了运行记录，进水口拦污栅那块水深大概11到12米，缠住的不光是树枝，还有早年施工留下的细铁丝和编织袋，你们让研发评估机械爪的时候一定算进去。";
    const file = new File([sample], "吕师傅微信补充-水深与铁丝缠绕.txt", {
      type: "text/plain",
    });
    await sendChatTurn({
      message: "导入吕师傅刚发来的水深与杂物补充记录",
      files: [file],
      mode: "ingest",
    });
  };

  return (
    <section className="agent-view" aria-label="Agent 协同工作台">
      <header className="agent-header">
        <div className="agent-header-inner">
          <div className="agent-header-left">
            <h1 className="agent-page-title">Agent</h1>

            <div className="agent-conv-controls">
              <div className="agent-project-select-wrap">
                <MessagesSquare size={13} className="agent-project-icon" aria-hidden="true" />
                <select
                  className="agent-project-select"
                  aria-label="切换当前会话"
                  value={activeConversationId ?? ""}
                  onChange={(e) => {
                    if (e.target.value) {
                      void selectConversation(e.target.value);
                    }
                  }}
                >
                  {conversations.length === 0 && <option value="">新对话（待发起）</option>}
                  {conversations.map((conv) => (
                    <option key={conv.id} value={conv.id}>
                      {conv.title} ({conv.messageCount})
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void createNewConversation()}
                title="新建独立会话（互不串话）"
              >
                <MessageSquarePlus size={13} aria-hidden="true" />
                <span>新建会话</span>
              </button>
            </div>

            {projectsList.length > 0 && project && (
              <div className="agent-project-select-wrap">
                <FolderKanban size={13} className="agent-project-icon" aria-hidden="true" />
                <select
                  className="agent-project-select"
                  aria-label="选择下一轮作用项目范围"
                  value={project.id}
                  onChange={(e) => {
                    setInputText("");
                    setSupplementText("");
                    setStagedFiles([]);
                    void switchProject(e.target.value, { navigateTo: "chat" });
                  }}
                >
                  {projectsList.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.code} · {p.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <button
            type="button"
            className="agent-model-pill"
            onClick={() => setShowSettingsModal(true)}
            title="点击调整模型配置"
          >
            <span
              className={`dot-indicator ${llmReady ? "dot-ok" : "dot-warn"}`}
              aria-hidden="true"
            />
            <span>{llmReady ? effectiveModel : "离线解析态"}</span>
            <SlidersHorizontal size={12} aria-hidden="true" />
          </button>
        </div>

        <div className="agent-header-subbar">
          <fieldset className="seg-group fieldset-bare" aria-label="消息处理模式">
            {(
              [
                { id: "auto", label: "自动识别" },
                { id: "ingest", label: "材料入库" },
                { id: "chat", label: "只读问答" },
              ] as const
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                className={`seg-tab ${mode === m.id ? "seg-tab--active" : ""}`}
                aria-pressed={mode === m.id}
                onClick={() => setMode(m.id)}
              >
                {m.label}
              </button>
            ))}
          </fieldset>

          <div className="agent-audience-select-wrap">
            <Shield size={13} aria-hidden="true" />
            <select
              className="agent-audience-select"
              aria-label="选择本轮回答受众口径"
              value={conversationAudience}
              onChange={(e) => setConversationAudience(e.target.value as ConversationAudience)}
            >
              <option value="internal">受众：内部复盘口径</option>
              <option value="owner">受众：对业主口径</option>
              <option value="channel_partner">受众：对渠道代理口径</option>
            </select>
          </div>
        </div>
      </header>

      {(stagedFiles.length > 0 || mode === "ingest") && (
        <input
          className="input"
          placeholder="补充说明（不计入原话）"
          value={supplementText}
          onChange={(e) => setSupplementText(e.target.value)}
        />
      )}
      <div className="agent-stream">
        <div className="agent-stream-inner">
          {unreadPeople.length > 0 && (
            <div className="agent-unread-strip">
              <span className="agent-unread-label">待查阅人物动态：</span>
              <div className="chip-wrap">
                {unreadPeople.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="receipt-chip is-person"
                    onClick={() => void jumpToPerson(p.id)}
                  >
                    <span className="dot-indicator dot-blue" aria-hidden="true" />
                    <span>{p.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {chatMessages.map((msg) => (
            <AgentTurn key={msg.id} message={msg} />
          ))}

          {!project && !pendingProjectCreation && (
            <p className="muted-copy">暂无项目。粘贴原话或添加附件，确认新建项目后开始归档。</p>
          )}
          {archiveJobs.map((job) => (
            <ArchiveJobCard key={job.id} job={job} />
          ))}
          {pendingProjectCreation && (
            <section className="inline-confirm-card" aria-label="确认新建项目并开始归档">
              <div className="inline-confirm-head">
                <strong>当前尚无归属项目，确认新建并归档这段原话？</strong>
                <span className="badge badge--constant">待确认</span>
              </div>
              <blockquote className="rich-text-quote">
                {pendingProjectCreation.originalMessage}
              </blockquote>
              <div className="inline-confirm-grid">
                <label className="field">
                  <span className="field-label">项目名称 *</span>
                  <input
                    className="input"
                    aria-label="待新建项目名称"
                    value={confirmName}
                    onChange={(e) => setConfirmName(e.target.value)}
                    placeholder="例如：青岚泵站"
                  />
                </label>
                <label className="field">
                  <span className="field-label">项目代号</span>
                  <input
                    className="input"
                    aria-label="待新建项目代号"
                    value={confirmCode}
                    onChange={(e) => setConfirmCode(e.target.value)}
                    placeholder="例如：QL-01"
                  />
                </label>
              </div>
              <div className="inline-confirm-actions">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={confirmingCreate}
                  onClick={cancelPendingProjectCreation}
                >
                  取消（保留输入）
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={confirmingCreate || !confirmName.trim()}
                  onClick={() => void handleConfirmProjectCreation()}
                >
                  <FolderPlus size={14} aria-hidden="true" />
                  {confirmingCreate ? "创建并提交中…" : "确认新建并归档"}
                </button>
              </div>
            </section>
          )}
          {isStreamingChat && (
            <article className="agent-turn is-assistant is-streaming">
              <div className="agent-turn-meta">
                <span className="agent-turn-author">
                  <Loader2 size={13} className="spin" aria-hidden="true" />
                  <span>
                    {activeTurnProgress
                      ? `阶段：${activeTurnProgress.message}`
                      : "正在锁定范围与执行核验…"}
                  </span>
                </span>
                {activeTurnProgress && (
                  <span className="badge badge--constant num-tabular">
                    #{activeTurnProgress.seq} · {activeTurnProgress.stage}
                  </span>
                )}
              </div>
              {activeTurnProgress?.counts && (
                <div className="harness-progress-counts">
                  {Object.entries(activeTurnProgress.counts).map(([k, v]) => (
                    <span key={k} className="badge badge-neutral num-grouped num-tabular">
                      {k}: {v}
                    </span>
                  ))}
                </div>
              )}
              {streamingTrace.length > 0 && <TraceAccordion events={streamingTrace} />}
              {streamingText && !activeTurnProgress && (
                <div className="agent-turn-body">
                  <WikilinkText text={streamingText} multiline />
                </div>
              )}
              {(streamingNotes.length > 0 || streamingPeople.length > 0) && (
                <div className="agent-receipts">
                  {streamingNotes.map((n) => (
                    <button
                      key={n.notePath}
                      type="button"
                      className="receipt-chip"
                      onClick={() => void jumpToVaultNote(n.notePath)}
                    >
                      <FilePlus2 size={12} aria-hidden="true" />
                      <span>{n.notePath.split("/").pop()?.replace(/\.md$/, "")}</span>
                    </button>
                  ))}
                  {streamingPeople.map((p) => (
                    <button
                      key={p.personId}
                      type="button"
                      className="receipt-chip is-person"
                      onClick={() => void jumpToPerson(p.personId)}
                    >
                      <span className="dot-indicator dot-blue" aria-hidden="true" />
                      <span>{p.name}</span>
                    </button>
                  ))}
                </div>
              )}
            </article>
          )}

          {chatError && (
            <div className="agent-error-banner" role="alert">
              <div className="agent-error-text">
                <AlertCircle size={15} aria-hidden="true" />
                <span>{chatError}</span>
              </div>
              {chatError.includes("API Key") && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setShowSettingsModal(true)}
                >
                  配置模型
                </button>
              )}
            </div>
          )}

          <div ref={bottomRef} />
        </div>
      </div>

      <div className="agent-composer-wrap">
        <div className="agent-composer-inner">
          <div
            className="harness-scope-bar"
            data-testid="harness-scope-bar"
            aria-label="本轮范围栏"
          >
            <span className="harness-scope-chip">
              <FolderKanban size={12} aria-hidden="true" />
              <span>
                本轮范围：
                {project
                  ? `${project.code} · ${project.name}${
                      vaultOverview?.currentRevisionId
                        ? ` (${vaultOverview.currentRevisionId})`
                        : ""
                    }`
                  : "未选择项目"}
              </span>
            </span>
            <span className="harness-scope-chip">
              <Shield size={12} aria-hidden="true" />
              <span>
                {conversationAudience === "owner"
                  ? "对业主口径"
                  : conversationAudience === "channel_partner"
                    ? "对渠道口径"
                    : "内部复盘口径"}
              </span>
            </span>
            <span className="harness-scope-chip">
              <Eye size={12} aria-hidden="true" />
              <span>
                {mode === "ingest" || stagedFiles.length > 0 ? "后台增量归档" : "只读核验问答"}
              </span>
            </span>
          </div>

          {!isStreamingChat && (
            <div className="agent-prompt-chips" aria-label="快捷指令">
              {isSceneC ? (
                <>
                  <button
                    type="button"
                    className="prompt-chip"
                    onClick={() => void handlePresetUploadDepth()}
                  >
                    模拟导入：吕师傅补报 12 米水深
                  </button>
                  <button
                    type="button"
                    className="prompt-chip"
                    onClick={() =>
                      setInputText("周五中午前我该先推进哪些事？分别要守住什么口径红线？")
                    }
                  >
                    梳理周五前待办与口径红线
                  </button>
                  <button
                    type="button"
                    className="prompt-chip"
                    onClick={() =>
                      setInputText(
                        "水深已由吕师傅确认为 11–12 米，请标记缺失参数并更新给研发的草稿",
                      )
                    }
                  >
                    纠错：更新水深参数与研发草稿
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="prompt-chip"
                    onClick={() => setInputText("帮我总结这个项目当前的推进卡点与缺失信息")}
                  >
                    总结当前卡点与缺失信息
                  </button>
                  <button
                    type="button"
                    className="prompt-chip"
                    onClick={() => setInputText("梳理本项目对外沟通需要注意的口径红线")}
                  >
                    检查对外口径红线
                  </button>
                </>
              )}
            </div>
          )}

          <div
            className={`agent-composer ${dragActive ? "is-drag-active" : ""}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={handleDrop}
          >
            {dragActive && (
              <div className="drop-overlay">
                <Upload size={22} aria-hidden="true" />
                <span>松开以导入 .docx / .xlsx / .csv / .txt / .md 材料</span>
              </div>
            )}

            {stagedFiles.length > 0 && (
              <div className="staged-files-row">
                {stagedFiles.map((file) => (
                  <span key={`${file.name}-${file.size}`} className="staged-file-chip">
                    <FileText size={12} aria-hidden="true" />
                    <span className="staged-file-name">{file.name}</span>
                    <button
                      type="button"
                      className="staged-remove-btn"
                      aria-label={`移除文件 ${file.name}`}
                      onClick={() =>
                        setStagedFiles((prev) =>
                          prev.filter((f) => !(f.name === file.name && f.size === file.size)),
                        )
                      }
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            )}

            <textarea
              className="agent-textarea"
              rows={2}
              aria-label="向 Agent 输入指令或粘贴材料"
              placeholder={`向 Agent 提问「${project?.name ?? "当前项目"}」进度、纠错改稿，或直接拖入/粘贴新沟通材料…`}
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  void handleSend();
                }
              }}
            />

            <div className="agent-composer-bar">
              <div className="agent-composer-tools">
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept={ACCEPTED_EXT}
                  className="visually-hidden"
                  aria-label="选择要导入的文档或表格文件"
                  onChange={(e) => {
                    if (e.target.files) appendFiles(e.target.files);
                    e.target.value = "";
                  }}
                />
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Paperclip size={14} aria-hidden="true" />
                  导入文件
                </button>
                <span className="composer-hint">支持 docx / xlsx / txt / md · ⌘Enter 发送</span>
              </div>

              {isStreamingChat ? (
                <button type="button" className="btn btn-danger btn-sm" onClick={cancelChatTurn}>
                  <Square size={13} aria-hidden="true" />
                  停止
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={!inputText.trim() && stagedFiles.length === 0}
                  onClick={() => void handleSend()}
                >
                  <Send size={13} aria-hidden="true" />
                  发送
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
