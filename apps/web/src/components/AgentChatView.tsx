import type { AgentTraceEvent, ArchiveJobItem, ChatMessage } from "@cangting/shared";
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  FilePlus2,
  FileText,
  FolderKanban,
  FolderPlus,
  Loader2,
  Paperclip,
  Send,
  Sparkles,
  Square,
  Upload,
  X,
} from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { type DragEvent, useEffect, useRef, useState } from "react";
import { useWorkspaceStore } from "../store/useWorkspaceStore";
import { AttentionControls } from "./AttentionControls";
import { DailyBriefing } from "./DailyBriefing";
import { AnimatedCollapse, EASE_OUT } from "./MotionPrimitives";
import { WikilinkText } from "./WikilinkText";

const ACCEPTED_EXT = ".docx,.xlsx,.xls,.csv,.txt,.md";

const JOB_STATUS_META: Record<
  ArchiveJobItem["status"],
  { label: string; cls: string; active: boolean }
> = {
  queued: { label: "排队中", cls: "badge-neutral", active: true },
  parsing: { label: "读取原件", cls: "badge--constant", active: true },
  planning: { label: "整理内容", cls: "badge--constant", active: true },
  validating: { label: "红线检查", cls: "badge--constant", active: true },
  publishing: { label: "保存更新", cls: "badge--constant", active: true },
  succeeded: { label: "已完成", cls: "badge-ok", active: false },
  waiting: { label: "等你确认", cls: "badge-warn", active: false },
  failed: { label: "处理失败", cls: "badge-danger", active: false },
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
        <ChevronRight
          size={13}
          className={`chevron-rotatable ${open ? "is-open" : ""}`}
          aria-hidden="true"
        />
        <span>执行步骤</span>
        <span className="num-tabular">({events.length})</span>
      </button>
      <AnimatedCollapse open={open}>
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
      </AnimatedCollapse>
    </div>
  );
}

function AgentTurn({ message }: { message: ChatMessage }) {
  const { focusChatCitation, jumpToPerson, jumpToVaultNote } = useWorkspaceStore();
  const isUser = message.role === "user";
  const reduced = useReducedMotion();

  return (
    <motion.article
      className={`agent-turn ${isUser ? "is-user" : "is-assistant"}`}
      initial={reduced ? { opacity: 0 } : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0, transition: { duration: 0.22, ease: EASE_OUT } }}
    >
      <div className="agent-turn-meta">
        <span className="agent-turn-author">
          {!isUser && <Sparkles size={13} className="agent-turn-spark" aria-hidden="true" />}
          {isUser ? "林可" : "Agent"}
        </span>
        {message.mode === "ingest" && <span className="meta-pill">材料归档</span>}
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
        <div className="agent-receipts">
          {message.updatedNotes.slice(0, 3).map((note) => {
            const rawName = note.notePath.split("/").pop()?.replace(/\.md$/, "") ?? note.notePath;
            const cleanName = rawName.replace(/^\d+-/, "");
            return (
              <button
                key={`${note.notePath}-${note.action}`}
                type="button"
                className="receipt-chip"
                onClick={() => void jumpToVaultNote(note.notePath)}
              >
                <FilePlus2 size={12} aria-hidden="true" />
                <span>{cleanName}</span>
              </button>
            );
          })}
          {message.affectedPeople.slice(0, 4).map((p) => (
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
    </motion.article>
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
    decideBusiness,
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
    <motion.article
      className="archive-job-card"
      data-job-id={job.id}
      data-job-status={job.status}
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0, transition: { duration: 0.22, ease: EASE_OUT } }}
    >
      <div className="archive-job-head">
        <div className="archive-job-title-row">
          {meta.active ? (
            <Loader2 size={14} className="spin" aria-hidden="true" />
          ) : job.status === "succeeded" ? (
            <CheckCircle2 size={14} className="text-ok" aria-hidden="true" />
          ) : (
            <AlertCircle size={14} className="text-danger" aria-hidden="true" />
          )}
          <span className={`badge ${meta.cls}`}>{meta.label}</span>
          {summary && (
            <span className="muted-copy num-tabular">归档 {summary.factIds.length} 条事实</span>
          )}
          {impactDecision && <span className="badge badge-neutral">{impactDecision}</span>}
        </div>
        <span className="chat-time num-tabular">{formatClock(job.updatedAt)}</span>
      </div>

      {job.attention && ["brief", "decision", "todo"].includes(job.attention.level) && (
        <AttentionControls item={job.attention} />
      )}
      {job.supplementNote && (
        <div className="archive-supplement-banner">
          <strong>补充说明（不计为证据原文）：</strong>
          <span>{job.supplementNote}</span>
        </div>
      )}

      {job.stageDetail && job.stageDetail !== job.errorMessage && (
        <p className="archive-job-detail">{job.stageDetail}</p>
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

      {job.businessEvents?.map((event) => (
        <details key={event.id} className="archive-job-detail">
          <summary>
            {event.before && `${event.before.basis} ${event.before.value} → `}
            {event.after.basis} {event.after.value}{" "}
            {event.deltaCny !== undefined && `（数值差 ${event.deltaCny / 10000} 万，口径不同）`} ·{" "}
            {
              {
                proposed: "待确认",
                published: "已记录",
                accepted: "已采用",
                rejected: "已拒绝",
                undone: "已撤销 · 待确认",
              }[event.state]
            }{" "}
            · 查看原话
          </summary>
          {[...(event.before?.evidence ?? []), ...event.after.evidence].map((e, i) => (
            <blockquote key={event.evidenceIds[i]}>
              {e.materialTitle} · {e.speaker} {e.lineStart && `第${e.lineStart}行`}「{e.quote}」
            </blockquote>
          ))}
          {event.kind === "budget_limit_proposed" &&
            (["accept", "reject", "undo"] as const)
              .filter(
                (a) =>
                  (a === "undo") === (event.state === "accepted" || event.state === "rejected"),
              )
              .map((action) => (
                <button
                  key={action}
                  type="button"
                  className="btn btn-sm"
                  disabled={acting}
                  onClick={() => {
                    const reason =
                      action === "reject"
                        ? window.prompt("拒绝原因")
                        : action === "undo"
                          ? "撤销预算裁决"
                          : "确认上限并重算方案";
                    if (reason?.trim())
                      void runAction(() =>
                        decideBusiness(job.id, {
                          action,
                          eventId: event.id,
                          base: event.base,
                          key: crypto.randomUUID(),
                          reason,
                        }),
                      );
                  }}
                >
                  {{ accept: "采用上限", reject: "拒绝", undo: "撤销裁决" }[action]}
                </button>
              ))}
        </details>
      ))}
      {pending && job.status === "waiting" && (
        <section className="archive-confirm-box" aria-label="需要你确认">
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

      {job.status === "succeeded" && (
        <div className="chat-effects">
          <button
            type="button"
            className="effect-chip is-note"
            onClick={() => void jumpToVaultNote("background", "structured")}
          >
            <FilePlus2 size={12} aria-hidden="true" />
            <span>项目概览</span>
          </button>
          <button
            type="button"
            className="effect-chip is-note"
            onClick={() => void jumpToVaultNote("facts", "structured")}
          >
            <FileText size={12} aria-hidden="true" />
            <span>原话核对</span>
          </button>
          {(summary?.affectedPeople ?? []).map((p) => (
            <button
              key={p.personId}
              type="button"
              className="effect-chip is-person"
              onClick={() => void jumpToPerson(p.personId)}
            >
              {p.hasUnreadUpdate && <span className="dot-indicator dot-blue" aria-hidden="true" />}
              <span>{p.name}</span>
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
            <ChevronRight
              size={13}
              className={`chevron-rotatable ${eventsOpen ? "is-open" : ""}`}
              aria-hidden="true"
            />
            <Clock size={12} aria-hidden="true" />
            <span>处理记录</span>
            <span className="num-tabular">({events.length} 条)</span>
          </button>
          <AnimatedCollapse open={eventsOpen}>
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
          </AnimatedCollapse>
        </div>
      )}
    </motion.article>
  );
}

export function AgentChatView() {
  const {
    project,
    projectsList,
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
    sendChatTurn,
    cancelChatTurn,
    switchProject,
    openProjectDetail,
    setShowSettingsModal,
    jumpToPerson,
    jumpToVaultNote,
    pendingAgentPrompt,
    consumePendingAgentPrompt,
  } = useWorkspaceStore();

  const [inputText, setInputText] = useState("");
  const [supplementText, setSupplementText] = useState("");

  const [stagedFiles, setStagedFiles] = useState<File[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const [confirmName, setConfirmName] = useState("");
  const [confirmCode, setConfirmCode] = useState("");
  const [confirmingCreate, setConfirmingCreate] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const draftIdempotencyKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!pendingAgentPrompt) return;
    const consumed = consumePendingAgentPrompt();
    if (consumed) {
      setInputText(consumed);
    }
  }, [pendingAgentPrompt, consumePendingAgentPrompt]);

  useEffect(() => {
    if (!pendingProjectCreation) return;
    setConfirmName(pendingProjectCreation.suggestedName);
    setConfirmCode(pendingProjectCreation.suggestedCode);
  }, [pendingProjectCreation]);

  const unreadPeople = (peopleGraph?.people ?? []).filter(
    (p) => p.hasUnreadUpdate && p.linkedProjects.some((link) => link.projectId === project?.id),
  );
  const isSceneC = project?.id === "scene-c-yanhu";
  const activeProjectMeta = projectsList.find((p) => p.id === project?.id);
  const isInitialWelcomeOnly =
    chatMessages.length === 1 &&
    chatMessages[0]?.role === "assistant" &&
    archiveJobs.length === 0 &&
    !isStreamingChat &&
    (chatMessages[0].content.includes("已初始化") || chatMessages[0].content.includes("已切换到"));

  const autoScrollKey = `${archiveJobs.length}:${!!pendingProjectCreation}:${chatMessages.length}:${streamingText.length}:${streamingTrace.length}`;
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
    await sendChatTurn({ message: msg, supplementNote, files, mode: "auto", idempotencyKey });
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
            {projectsList.length > 0 && project && (
              <div className="agent-project-select-wrap">
                <FolderKanban size={13} className="agent-project-icon" aria-hidden="true" />
                <select
                  className="agent-project-select"
                  aria-label="选择当前项目"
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

          {project && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => void openProjectDetail(project.id, "overview")}
            >
              项目概览
              <ArrowRight size={13} aria-hidden="true" />
            </button>
          )}
        </div>
      </header>

      <div className="agent-stream">
        <div className="agent-stream-inner">
          <DailyBriefing />

          {isInitialWelcomeOnly && project ? (
            <section className="agent-welcome-card" aria-label="当前项目速览">
              <div className="agent-welcome-top">
                <span className="project-switcher-code num-tabular">{project.code}</span>
                {activeProjectMeta?.stats?.stageLabel && (
                  <span className="badge badge-owner">
                    {activeProjectMeta.stats.stageLabel} · {activeProjectMeta.stats.stageIndex ?? 2}
                    /5
                  </span>
                )}
              </div>
              <h2 className="agent-welcome-title">{project.name}</h2>

              {activeProjectMeta?.stats && (
                <div className="agent-welcome-kpis num-tabular">
                  <span>
                    <strong>{activeProjectMeta.stats.pendingActionCount ?? 0}</strong> 待办
                  </span>
                  <span className={activeProjectMeta.stats.highConflictCount ? "is-danger" : ""}>
                    <strong>{activeProjectMeta.stats.highConflictCount ?? 0}</strong> 冲突
                  </span>
                  <span>
                    <strong>{activeProjectMeta.stats.materialCount ?? 0}</strong> 材料
                  </span>
                </div>
              )}

              {unreadPeople.length > 0 && (
                <div className="agent-welcome-unread">
                  <span className="muted-copy">待阅</span>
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
              )}
            </section>
          ) : (
            <>
              {unreadPeople.length > 0 && (
                <div className="agent-unread-strip">
                  <span className="agent-unread-label">待阅</span>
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
            </>
          )}

          {!project && !pendingProjectCreation && (
            <p className="muted-copy">粘贴记录或拖入文件，即可新建项目并归档。</p>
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
                  Agent 正在处理…
                </span>
              </div>
              {streamingTrace.length > 0 && <TraceAccordion events={streamingTrace} />}
              {streamingText && (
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
          {!isStreamingChat && isInitialWelcomeOnly && (
            <div className="agent-prompt-chips" aria-label="快捷指令">
              {isSceneC ? (
                <>
                  <button
                    type="button"
                    className="prompt-chip"
                    onClick={() => void handlePresetUploadDepth()}
                  >
                    导入演示：补报 12 米水深
                  </button>
                  <button
                    type="button"
                    className="prompt-chip"
                    onClick={() =>
                      setInputText("周五中午前我该先推进哪些事？分别有哪些不能说的话？")
                    }
                  >
                    周五前先做什么？
                  </button>
                  <button
                    type="button"
                    className="prompt-chip"
                    onClick={() =>
                      setInputText(
                        "水深已由吕师傅确认为 11–12 米，请同步更新项目记录与给研发的草稿",
                      )
                    }
                  >
                    同步水深并改研发草稿
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="prompt-chip"
                    onClick={() => setInputText("帮我总结这个项目当前的推进重点与风险冲突")}
                  >
                    推进重点与风险
                  </button>
                  <button
                    type="button"
                    className="prompt-chip"
                    onClick={() => setInputText("帮我列一下这个项目对外沟通不能说的话")}
                  >
                    沟通红线提醒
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
            <AnimatePresence>
              {dragActive && (
                <motion.div
                  className="drop-overlay"
                  initial={{ opacity: 0, scale: 0.98 }}
                  animate={{ opacity: 1, scale: 1, transition: { duration: 0.16, ease: EASE_OUT } }}
                  exit={{ opacity: 0, scale: 0.98, transition: { duration: 0.12, ease: EASE_OUT } }}
                >
                  <Upload size={22} aria-hidden="true" />
                  <span>松开导入文件</span>
                </motion.div>
              )}
            </AnimatePresence>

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

            {stagedFiles.length > 0 && (
              <input
                className="agent-supplement-inline"
                placeholder="补充说明（可选，不计入原话）"
                value={supplementText}
                onChange={(e) => setSupplementText(e.target.value)}
              />
            )}

            <textarea
              className="agent-textarea"
              rows={2}
              aria-label="向 Agent 输入指令或粘贴材料"
              placeholder="问进度、改草稿，或拖入文件…"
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
                  title="支持 .docx / .xlsx / .csv / .txt / .md"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Paperclip size={14} aria-hidden="true" />
                  添加文件
                </button>
                <span className="composer-hint">⌘↵</span>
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
