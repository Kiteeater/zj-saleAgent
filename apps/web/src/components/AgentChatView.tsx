import type { AgentTraceEvent, ArchiveJobItem, ChatMessage } from "@cangting/shared";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  FilePlus2,
  FileText,
  FolderPlus,
  Loader2,
  Paperclip,
  Send,
  Sparkles,
  Square,
  Upload,
  User,
  Wrench,
  X,
} from "lucide-react";
import { type DragEvent, useEffect, useRef, useState } from "react";
import { useWorkspaceStore } from "../store/useWorkspaceStore";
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
    <div className="chat-trace-wrap">
      <button
        type="button"
        className="chat-trace-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? (
          <ChevronDown size={13} aria-hidden="true" />
        ) : (
          <ChevronRight size={13} aria-hidden="true" />
        )}
        <Wrench size={12} aria-hidden="true" />
        <span>Harness 执行轨迹</span>
        <span className="num-tabular">({events.length} 步)</span>
      </button>
      {open && (
        <ul className="chat-trace-list">
          {events.map((ev, idx) => (
            <li key={`${ev.timestamp}-${idx}`} className={`trace-row trace-${ev.type}`}>
              <span className="trace-tag">{ev.type}</span>
              <span className="trace-text">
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

function ChatBubble({ message }: { message: ChatMessage }) {
  const { jumpToPerson, jumpToVaultNote, focusChatCitation } = useWorkspaceStore();
  const isUser = message.role === "user";

  return (
    <article className={`chat-bubble ${isUser ? "is-user" : "is-assistant"}`}>
      <div className="chat-bubble-meta">
        <span className="chat-role-badge">
          {isUser ? (
            <User size={12} aria-hidden="true" />
          ) : (
            <Sparkles size={12} aria-hidden="true" />
          )}
          {isUser ? "现场输入" : "沧汀 Vault Agent"}
        </span>
        <span className="badge badge-neutral">
          {message.mode === "ingest" ? "材料入库" : "对话/改稿"}
        </span>
        <span className="chat-time num-tabular">{formatClock(message.createdAt)}</span>
      </div>

      {message.attachments.length > 0 && (
        <div className="chat-attachments">
          {message.attachments.map((att) => (
            <span key={att.materialId} className="attachment-chip">
              <FileText size={13} aria-hidden="true" />
              <span className="attachment-name">{att.fileName}</span>
              <span className="attachment-meta num-tabular">{att.charCount} 字</span>
            </span>
          ))}
        </div>
      )}

      <div className="chat-bubble-content">
        <WikilinkText text={message.content} multiline />
      </div>

      {!isUser && message.citations && message.citations.length > 0 && (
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
        <div className="chat-effects">
          {message.updatedNotes.map((note) => (
            <button
              key={`${note.notePath}-${note.action}`}
              type="button"
              className="effect-chip is-note"
              onClick={() => void jumpToVaultNote(note.notePath)}
            >
              <FilePlus2 size={12} aria-hidden="true" />
              <span>{note.notePath.split("/").pop()}</span>
            </button>
          ))}
          {message.affectedPeople.map((p) => (
            <button
              key={p.personId}
              type="button"
              className="effect-chip is-person"
              onClick={() => void jumpToPerson(p.personId)}
            >
              {p.hasUnreadUpdate && <span className="dot-indicator dot-blue" aria-hidden="true" />}
              <span>[[{p.name}]] · 查看动态</span>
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

      {job.stageDetail && <p className="archive-job-detail">{job.stageDetail}</p>}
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
    peopleGraph,
    chatMessages,
    archiveJobs,
    activeArchiveJobId,
    submittingArchiveJob,
    pendingProjectCreation,
    isStreamingChat,
    streamingText,
    streamingTrace,
    streamingNotes,
    streamingPeople,
    chatError,
    health,
    llmOverride,
    vaultOverview,
    materials,
    sendChatTurn,
    cancelChatTurn,
    requestProjectCreationFromChat,
    cancelPendingProjectCreation,
    confirmPendingProjectCreation,
    subscribeArchiveJob,
    setShowSettingsModal,
    setShowCreateProjectModal,
    jumpToPerson,
    jumpToVaultNote,
  } = useWorkspaceStore();

  const [inputText, setInputText] = useState("");
  const [supplementText, setSupplementText] = useState("");
  const [showSupplement, setShowSupplement] = useState(false);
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
  const unreadPeople = (peopleGraph?.people ?? []).filter((p) => p.hasUnreadUpdate);
  const isDemoProject = project?.id === "scene-c-yanhu";
  const activeJob = archiveJobs.find((j) => j.id === activeArchiveJobId) ?? archiveJobs[0] ?? null;

  const autoScrollKey = `${chatMessages.length}:${archiveJobs.length}:${streamingText.length}:${streamingTrace.length}:${pendingProjectCreation ? 1 : 0}`;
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
        setStagedFiles([]);
        draftIdempotencyKeyRef.current = null;
      }
    } finally {
      setConfirmingCreate(false);
    }
  };

  const handlePresetUploadDepth = async () => {
    if (!isDemoProject) return;
    const sample =
      "12月24日 09:15 吕师傅：小林，刚查了运行记录，进水口拦污栅那块水深大概11到12米，缠住的不光是树枝，还有早年施工留下的细铁丝和编织袋，你们让研发评估机械爪的时候一定算进去。";
    const file = new File([sample], "吕师傅微信补充-水深与铁丝缠绕.txt", {
      type: "text/plain",
    });
    await sendChatTurn({
      message: "导入吕师傅刚发来的水深与杂物补充微信",
      files: [file],
      mode: "ingest",
    });
  };

  return (
    <div className="chat-view">
      <section className="chat-main-col" aria-label="Agent 对话与材料导入流">
        <header className="chat-stage-header">
          <div className="chat-stage-title">
            <h1>Agent 协同与材料整理台</h1>
            {project ? (
              <span className="badge badge--constant num-tabular">
                {project.code || project.name}
              </span>
            ) : (
              <span className="badge badge-neutral">空工作区 · 尚未建项</span>
            )}
          </div>

          <fieldset className="seg-group fieldset-bare" aria-label="消息处理模式">
            {(
              [
                { id: "auto", label: "自动识别" },
                { id: "ingest", label: "材料入库" },
                { id: "chat", label: "问答 / 纠错" },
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
        </header>

        <div className="chat-stream">
          <div className="chat-stream-inner">
            {!project && chatMessages.length === 0 && !pendingProjectCreation && (
              <div className="empty-module-card">
                <h2 className="doc-h2">欢迎来到空白知识库</h2>
                <p className="muted-copy">
                  当前工作区还没有任何项目与人物档案。你可以直接在下方粘贴现场对话或会议原话，系统将先请你确认新建项目名称，再在后台自动整理入库；也可以先手动新建空白项目。
                </p>
                <div className="inline-row">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => setShowCreateProjectModal(true)}
                  >
                    <FolderPlus size={14} aria-hidden="true" />
                    新建项目
                  </button>
                </div>
              </div>
            )}

            {chatMessages.map((msg) => (
              <ChatBubble key={msg.id} message={msg} />
            ))}

            {activeJob && <ArchiveJobCard job={activeJob} />}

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
              <article className="chat-bubble is-assistant is-streaming">
                <div className="chat-bubble-meta">
                  <span className="chat-role-badge">
                    <Loader2 size={12} className="spin" aria-hidden="true" />
                    沧汀 Vault Agent 正在处理…
                  </span>
                </div>
                {streamingTrace.length > 0 && <TraceAccordion events={streamingTrace} />}
                {streamingText && (
                  <div className="chat-bubble-content">
                    <WikilinkText text={streamingText} multiline />
                  </div>
                )}
                {(streamingNotes.length > 0 || streamingPeople.length > 0) && (
                  <div className="chat-effects">
                    {streamingNotes.map((n) => (
                      <button
                        key={n.notePath}
                        type="button"
                        className="effect-chip is-note"
                        onClick={() => void jumpToVaultNote(n.notePath)}
                      >
                        <FilePlus2 size={12} aria-hidden="true" />
                        <span>{n.notePath.split("/").pop()}</span>
                      </button>
                    ))}
                    {streamingPeople.map((p) => (
                      <button
                        key={p.personId}
                        type="button"
                        className="effect-chip is-person"
                        onClick={() => void jumpToPerson(p.personId)}
                      >
                        <span className="dot-indicator dot-blue" aria-hidden="true" />
                        <span>[[{p.name}]]</span>
                      </button>
                    ))}
                  </div>
                )}
              </article>
            )}

            {chatError && (
              <div className="chat-error-banner" role="alert">
                <div className="chat-error-text">
                  <AlertCircle size={15} aria-hidden="true" />
                  <span>{chatError}</span>
                </div>
                {chatError.includes("API Key") && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setShowSettingsModal(true)}
                  >
                    打开模型设置
                  </button>
                )}
              </div>
            )}

            <div ref={bottomRef} />
          </div>
        </div>

        <div className="chat-composer-wrap">
          <div
            className={`chat-composer ${dragActive ? "is-drag-active" : ""}`}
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

            <div className="composer-toolbar">
              <div className="composer-toolbar-left">
                <div className="composer-mode-switch" role="tablist" aria-label="对话模式">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode !== "chat"}
                    className={`composer-mode-btn ${mode !== "chat" ? "is-active" : ""}`}
                    onClick={() => setMode("auto")}
                  >
                    归档入库
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode === "chat"}
                    className={`composer-mode-btn ${mode === "chat" ? "is-active" : ""}`}
                    onClick={() => setMode("chat")}
                  >
                    只读问答
                  </button>
                </div>

                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept={ACCEPTED_EXT}
                  className="visually-hidden"
                  aria-label="选择要导入的会话或表格文件"
                  onChange={(e) => {
                    if (e.target.files) appendFiles(e.target.files);
                    e.target.value = "";
                  }}
                />
                {mode !== "chat" && (
                  <>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={!project}
                      title={project ? "选择文件导入当前项目" : "请先创建项目或粘贴原话触发新建"}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <Paperclip size={13} aria-hidden="true" />
                      导入会话 / 表格文件
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setShowSupplement((prev) => !prev)}
                    >
                      补充说明
                    </button>
                  </>
                )}
              </div>

              <span className="field-hint">
                {mode === "chat"
                  ? "仅查询已发布事实与原件出处，不改写知识库 · ⌘/Ctrl + Enter 发送"
                  : "支持直接粘贴现场原话入库，或拖入 .docx / .xlsx / .txt / .md · ⌘/Ctrl + Enter 发送"}
              </span>
            </div>

            {mode !== "chat" && (showSupplement || supplementText.trim().length > 0) && (
              <input
                type="text"
                className="composer-supplement-input"
                aria-label="补充背景或归属说明"
                placeholder="补充背景或归属说明（仅作归档提示，不计入原件证据池）"
                value={supplementText}
                onChange={(e) => setSupplementText(e.target.value)}
              />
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

            <div className="composer-input-row">
              <textarea
                className="composer-textarea"
                rows={2}
                aria-label="输入消息或粘贴原始会话材料"
                placeholder={
                  project
                    ? mode === "chat"
                      ? "输入关于当前项目已核实事实、人物口径或原件出处的问题（只读问答，附可点击引用）…"
                      : "粘贴微信聊天、现场实测原话或拖入文档，后台将自动归档并点亮人物蓝点…"
                    : "直接粘贴第一段项目原话（例如：青岚泵站 QL-01，现场负责人陈工 09:15 说：进水口实测水深 12 米。）…"
                }
                value={inputText}
                onChange={(e) => {
                  setInputText(e.target.value);
                  draftIdempotencyKeyRef.current = null;
                }}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
              />

              {isStreamingChat ? (
                <button type="button" className="btn btn-danger" onClick={cancelChatTurn}>
                  <Square size={14} aria-hidden="true" />
                  停止
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={submittingArchiveJob || (!inputText.trim() && stagedFiles.length === 0)}
                  onClick={() => void handleSend()}
                >
                  {submittingArchiveJob ? (
                    <Loader2 size={14} className="spin" aria-hidden="true" />
                  ) : (
                    <Send size={14} aria-hidden="true" />
                  )}
                  {submittingArchiveJob ? "提交中…" : "发送"}
                </button>
              )}
            </div>
          </div>
        </div>
      </section>

      <aside className="chat-side-panel" aria-label="Vault 状态与后台任务">
        <div className="side-card">
          <h2 className="side-card-title">
            <span>Vault 知识库索引</span>
            <span className="badge badge-neutral">隔离存储</span>
          </h2>
          <dl className="stat-list">
            <div className="stat-row">
              <dt>当前项目笔记</dt>
              <dd className="num-tabular">{vaultOverview?.notes.length ?? 0} 篇</dd>
            </div>
            <div className="stat-row">
              <dt>只读原始材料</dt>
              <dd className="num-tabular">{materials.length} 份</dd>
            </div>
            <div className="stat-row">
              <dt>后台归档任务</dt>
              <dd className="num-tabular">{archiveJobs.length} 个</dd>
            </div>
            <div className="stat-row">
              <dt>待阅人物动态</dt>
              <dd className="num-tabular">{unreadPeople.length} 位</dd>
            </div>
          </dl>
        </div>

        {archiveJobs.length > 0 && project && (
          <div className="side-card">
            <h2 className="side-card-title">
              <span>后台归档任务</span>
              <span className="badge badge-neutral num-tabular">{archiveJobs.length}</span>
            </h2>
            <div className="archive-job-list">
              {archiveJobs.slice(0, 6).map((job) => {
                const meta = JOB_STATUS_META[job.status];
                const selected = job.id === activeJob?.id;
                return (
                  <button
                    key={job.id}
                    type="button"
                    className={`archive-job-mini ${selected ? "is-selected" : ""}`}
                    onClick={() => void subscribeArchiveJob(project.id, job.id)}
                  >
                    <div className="archive-job-mini-top">
                      <span className="num-tabular">{job.id}</span>
                      <span className={`badge ${meta.cls}`}>{meta.label}</span>
                    </div>
                    {job.stageDetail && (
                      <span className="archive-job-mini-sub">{job.stageDetail}</span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className={`side-card ${llmReady ? "side-card-ok" : "side-card-warn"}`}>
          <h2 className="side-card-title">
            <span>{llmReady ? "Harness 模型已就绪" : "模型 API Key 未配置"}</span>
            <span className={`dot-indicator ${llmReady ? "dot-ok" : "dot-warn"}`} />
          </h2>
          <p className="side-card-copy">
            {llmReady
              ? `已连接 ${llmOverride.model || health?.model}，后台归档任务将在无 Shell 沙箱下自动提取事实与人物并原子发布。`
              : "未检测到 LLM_API_KEY。原话接收与只读落盘可立即完成，但语义抽取与自动发布需要配置 OpenAI 兼容 API Key。"}
          </p>
          {!llmReady && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setShowSettingsModal(true)}
            >
              配置 API Key
            </button>
          )}
        </div>

        {unreadPeople.length > 0 && (
          <div className="side-card">
            <h2 className="side-card-title">
              <span>待查阅人物（蓝点）</span>
              <span className="badge badge--constant num-tabular">{unreadPeople.length}</span>
            </h2>
            <div className="chip-wrap">
              {unreadPeople.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="effect-chip is-person"
                  onClick={() => void jumpToPerson(p.id)}
                >
                  <span className="dot-indicator dot-blue" aria-hidden="true" />
                  <span>{p.name}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {isDemoProject && (
          <div className="side-card">
            <h2 className="side-card-title">场景 C 快捷体验</h2>
            <div className="quick-preset-list">
              <button
                type="button"
                className="preset-action-btn"
                disabled={isStreamingChat}
                onClick={() => void handlePresetUploadDepth()}
              >
                <strong>模拟上传：吕师傅补报 12 米水深微信</strong>
                <span>解析 .txt → 写入证据池 → 点亮 [[吕师傅]] 蓝点</span>
              </button>
              <button
                type="button"
                className="preset-action-btn"
                onClick={() => {
                  setMode("chat");
                  setInputText("周五中午前我该先推进哪些事？分别要守住什么口径红线？");
                }}
              >
                <strong>沟通进度：周五前关键待办与口径</strong>
                <span>填入问答指令（需已配置 API Key）</span>
              </button>
              <button
                type="button"
                className="preset-action-btn"
                onClick={() => {
                  setMode("chat");
                  setInputText("水深已由吕师傅确认为 11–12 米，帮我标记缺失参数并更新给研发的草稿");
                }}
              >
                <strong>纠错改稿：更新水深参数与研发草稿</strong>
                <span>触发 vault_patch_note 精准修改笔记并留痕</span>
              </button>
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}
