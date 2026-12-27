import type {
  AgentTraceEvent,
  ArchiveJobItem,
  ChatMessage,
  ConversationAudience,
} from "@cangting/shared";
import {
  AlertCircle,
  ArrowRight,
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
import { PERSON_ROLE_LABELS, Select } from "./Dropdown";
import { FollowUp } from "./FollowUp";
import { HarnessAnswerRenderer } from "./HarnessAnswerRenderer";
import { ImpactReceipt } from "./ImpactReceipt";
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
  const hasRichAnswer = !isUser && Boolean(message.answer);
  const answerHasEvidenceBlock = Boolean(
    message.answer?.richRenderEnabled && message.answer.parts.some((p) => p.type === "evidence"),
  );

  const pilot = useWorkspaceStore((s) => s.vaultOverview?.attentionEnabled);
  const reduced = useReducedMotion();

  return (
    <motion.article
      className={`agent-turn ${isUser ? "is-user" : "is-assistant"}`}
      initial={reduced ? { opacity: 0 } : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0, transition: { duration: 0.22, ease: EASE_OUT } }}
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
        ) : pilot ? (
          <span style={{ whiteSpace: "pre-wrap" }}>{message.content}</span>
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

  if (job.answer) return <ImpactReceipt job={job} />;
  if (job.attention?.level === "silent") return <p className="muted-copy">已记录，没有新增待办</p>;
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
    vaultOverview,
    conversations,
    activeConversationId,
    conversationAudience,
    activeTurnProgress,
    createNewConversation,
    selectConversation,
    setConversationAudience,
    archiveJobs,
    getRoadmapCard,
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
    conversation,
    switchConversation,
    chatPerson,
    pushToast,
    consumePendingAgentPrompt,
  } = useWorkspaceStore();

  const pilot =
    vaultOverview?.attentionEnabled ??
    projectsList.find((p) => p.id === project?.id)?.attentionEnabled;
  const [entity, setEntity] = useState(chatPerson);
  const [archive, setArchive] = useState(false);
  const [compare, setCompare] = useState("");
  const [columns, setColumns] = useState<{ id: string; changes: string[] }[]>([]);
  useEffect(() => {
    setColumns([]);
    if (!compare || !project) return;
    const ctrl = new AbortController();
    void fetch(
      `/api/projects/${encodeURIComponent(project.id)}/chat/compare?compare=${encodeURIComponent(compare)}&conversation=${conversation}`,
      { signal: ctrl.signal },
    )
      .then(async (r) => {
        if (!r.ok) throw new Error();
        const data = await r.json();
        if (!ctrl.signal.aborted) setColumns(data.columns);
      })
      .catch(() => {
        if (!ctrl.signal.aborted) pushToast("warn", "请重选可比较的项目");
      });
    return () => ctrl.abort();
  }, [compare, project, conversation, pushToast]);
  const [inputText, setInputText] = useState("");
  const [supplementText, setSupplementText] = useState("");

  const [stagedFiles, setStagedFiles] = useState<File[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const [confirmName, setConfirmName] = useState("");
  const [confirmCode, setConfirmCode] = useState("");
  const [confirmingCreate, setConfirmingCreate] = useState(false);

  const threadKey = [project?.id, conversation, activeConversationId].join("|");
  const previousThread = useRef(threadKey);
  useEffect(() => {
    if (previousThread.current === threadKey) return;
    previousThread.current = threadKey;
    setInputText("");
    setSupplementText("");
    setStagedFiles([]);
    setArchive(false);
    setCompare("");
    setEntity(chatPerson);
  }, [threadKey, chatPerson]);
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

    if (pilot && compare) return;
    if (
      pilot &&
      entity &&
      !vaultOverview?.people.some((p) => `person-${p.id}` === entity) &&
      !vaultOverview?.materials.some((m) => `material-${m.id}` === entity)
    ) {
      pushToast("warn", "限定对象不在当前项目，请重新选择");
      return;
    }
    if (pilot && /(?:^|\s)@[^\s]+/.test(inputText)) {
      pushToast("warn", "请用上方范围菜单选择具体项目、人物或材料，并移除文字中的 @");
      return;
    }
    if (
      archive &&
      !window.confirm(
        `${
          /更正|纠错|修订/.test(inputText)
            ? `请先核对原记录：\n${archiveJobs
                .flatMap((j) => (j.answer ? [j.answer.fallbackText] : []))
                .slice(0, 3)
                .join("\n")}\n`
            : ""
        }整理到${project.name}（${project.code}）？请先拆开涉及其他项目的材料。\n${inputText}\n${stagedFiles.map((f) => f.name).join("、")}`,
      )
    )
      return;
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
    setArchive(false);
    await sendChatTurn({
      message: msg,
      supplementNote,
      files,
      entity: pilot ? entity : undefined,
      mode: archive ? "ingest" : "chat",
      idempotencyKey,
    });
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
            <h1 className="agent-page-title">Agent · 信息录入</h1>

            <div className="agent-conv-controls">
              <Select
                ariaLabel="切换当前会话"
                size="sm"
                className="agent-header-select agent-header-select--conv"
                leadingIcon={<MessagesSquare size={13} aria-hidden="true" />}
                value={activeConversationId ?? ""}
                menuMinWidth={220}
                onChange={(v) => {
                  if (v) {
                    void selectConversation(v);
                  } else void switchConversation(conversation);
                }}
                options={[
                  { value: "", label: "项目对话" },
                  ...conversations.map((conv) => ({
                    value: conv.id,
                    label: conv.title,
                    badge: String(conv.messageCount),
                  })),
                ]}
              />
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
              <Select
                ariaLabel="选择当前项目"
                size="sm"
                className="agent-header-select"
                leadingIcon={<FolderKanban size={13} aria-hidden="true" />}
                value={project.id}
                menuMinWidth={240}
                onChange={(v) => {
                  setInputText("");
                  setSupplementText("");
                  setStagedFiles([]);
                  void switchProject(v, { navigateTo: "chat" });
                }}
                options={projectsList.map((p) => ({
                  value: p.id,
                  label: `${p.code} · ${p.name}`,
                }))}
              />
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
          {!pilot && project && (
            <Select
              ariaLabel="本轮操作"
              size="sm"
              className="agent-header-select"
              value={archive ? "ingest" : "chat"}
              onChange={(v) => setArchive(v === "ingest")}
              options={[
                { value: "chat", label: "仅分析" },
                { value: "ingest", label: `整理到${project.name}` },
              ]}
            />
          )}
          <Select
            ariaLabel="选择本轮回答受众口径"
            size="sm"
            className="agent-header-select agent-header-select--audience"
            leadingIcon={<Shield size={13} aria-hidden="true" />}
            value={conversationAudience}
            menuMinWidth={200}
            onChange={(v) => setConversationAudience(v as ConversationAudience)}
            options={[
              { value: "internal", label: "受众：内部复盘口径" },
              { value: "owner", label: "受众：对业主口径" },
              { value: "channel_partner", label: "受众：对渠道代理口径" },
            ]}
          />
        </div>
      </header>

      {pilot && project && (
        <div
          className="agent-header-inner"
          style={{ display: "flex", flexWrap: "wrap", gap: 6, height: "auto", padding: "6px 12px" }}
        >
          <Select
            ariaLabel="会话"
            size="sm"
            className="agent-header-select"
            value={activeConversationId ? "" : conversation}
            onChange={(v) => void switchConversation(v)}
            options={[
              ...(activeConversationId ? [{ value: "", label: "独立会话", disabled: true }] : []),
              { value: "default", label: "会话一" },
              { value: "second", label: "会话二" },
            ]}
          />
          <Select
            ariaLabel="本轮范围"
            size="sm"
            className="agent-header-select agent-header-select--scope"
            menuMinWidth={260}
            value={compare ? `compare-${compare}` : entity}
            onChange={(v) => {
              setArchive(false);
              setCompare(v.startsWith("compare-") ? v.slice(8) : "");
              setEntity(v.startsWith("compare-") ? "" : v);
            }}
            options={[
              ...(entity &&
              !vaultOverview?.people.some((p) => `person-${p.id}` === entity) &&
              !vaultOverview?.materials.some((m) => `material-${m.id}` === entity)
                ? [{ value: entity, label: "请重新选择范围" }]
                : []),
              {
                value: "",
                label: `@ 当前项目 · ${project.name}`,
                description: project.code,
              },
              ...(vaultOverview?.people ?? []).map((p) => {
                const link = p.linkedProjects.find(
                  (l) => l.projectId === project.id && !l.isCrossProject,
                );
                const roleLabel = link?.relationLabel || PERSON_ROLE_LABELS[p.roleType];
                return {
                  value: `person-${p.id}`,
                  group: "项目人员",
                  label: `@${p.name}`,
                  description: [roleLabel, p.org].filter(Boolean).join(" · "),
                };
              }),
              ...(vaultOverview?.materials ?? []).map((m) => ({
                value: `material-${m.id}`,
                group: "原始材料",
                label: `@${m.title}`,
                description:
                  [m.sourceAuthor, m.recordedAt].filter(Boolean).join(" · ") || undefined,
              })),
              ...projectsList
                .filter((p) => p.id !== project.id && p.attentionEnabled)
                .map((p) => ({
                  value: `compare-${p.id}`,
                  group: "跨项目对比",
                  label: `只读比较 · ${p.name}`,
                  description: p.code,
                })),
            ]}
          />
          {entity || compare ? (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setEntity("");
                setCompare("");
              }}
            >
              清除限定 ×
            </button>
          ) : (
            <Select
              ariaLabel="本轮操作"
              size="sm"
              className="agent-header-select"
              value={archive ? "ingest" : "chat"}
              onChange={(v) => setArchive(v === "ingest")}
              options={[
                { value: "chat", label: "仅分析" },
                { value: "ingest", label: `整理到${project.name}` },
              ]}
            />
          )}
        </div>
      )}
      {project &&
        !compare &&
        conversationAudience === "internal" &&
        !entity &&
        (!activeConversationId ||
          !conversations.find((c) => c.id === activeConversationId)?.isLegacyReadonly) &&
        !!getRoadmapCard()?.payload.actions.length && (
          <details
            key={threadKey}
            style={{ maxHeight: "35vh", overflow: "auto", padding: "6px 16px" }}
          >
            <summary>记录跟进 · {project.name}</summary>
            {getRoadmapCard()?.payload.actions.map((a) => (
              <div key={a.id}>
                {a.title} · {a.targetParty}
                <FollowUp key={inputText} projectId={project.id} action={a} entry={inputText} />
              </div>
            ))}
          </details>
        )}
      <div className="agent-stream">
        <div className="agent-stream-inner">
          {compare ? (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit,minmax(min(100%,240px),1fr))",
                gap: 12,
              }}
            >
              {columns.map((c) => (
                <section className="archive-job-card" key={c.id}>
                  <strong>{projectsList.find((p) => p.id === c.id)?.name} · 近期变化</strong>
                  {c.changes.length
                    ? c.changes.map((t) => (
                        <p key={t} style={{ whiteSpace: "pre-wrap" }}>
                          {t}
                        </p>
                      ))
                    : "暂无变化"}
                </section>
              ))}
            </div>
          ) : (
            <>
              <DailyBriefing />

              {isInitialWelcomeOnly && project ? (
                <section className="agent-welcome-card" aria-label="当前项目速览">
                  <div className="agent-welcome-top">
                    <span className="project-switcher-code num-tabular">{project.code}</span>
                    {activeProjectMeta?.stats?.stageLabel && (
                      <span className="badge badge-owner">
                        {activeProjectMeta.stats.stageLabel} ·{" "}
                        {activeProjectMeta.stats.stageIndex ?? 2}
                        /5
                      </span>
                    )}
                  </div>
                  <h2 className="agent-welcome-title">{project.name}</h2>
                  <p className="agent-welcome-desc">
                    {pilot
                      ? "默认仅分析。要归档微信记录、拜访笔记或文件，请先选择「整理到」并确认项目。"
                      : "默认仅分析。选择「整理到」并确认项目后，微信记录、拜访笔记和文件才会归档到项目时间轴与知识库。"}
                    查细节请点项目页的「问 Agent」。
                  </p>

                  {activeProjectMeta?.stats && (
                    <div className="agent-welcome-kpis num-tabular">
                      <span>
                        <strong>{activeProjectMeta.stats.pendingActionCount ?? 0}</strong> 待办
                      </span>
                      <span
                        className={activeProjectMeta.stats.highConflictCount ? "is-danger" : ""}
                      >
                        <strong>{activeProjectMeta.stats.highConflictCount ?? 0}</strong> 冲突
                      </span>
                      <span>
                        <strong>{activeProjectMeta.stats.materialCount ?? 0}</strong> 材料
                      </span>
                    </div>
                  )}

                  <div className="agent-welcome-actions">
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <Upload size={13} aria-hidden="true" />
                      {!archive ? "选择参考文件" : "选择文件导入"}
                    </button>
                  </div>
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

                  {chatMessages.map((msg) => {
                    const job = archiveJobs.find(
                      (j) => j.assistantMessageId === msg.id && j.attention,
                    );
                    return job ? (
                      <ArchiveJobCard key={job.id} job={job} />
                    ) : (
                      <AgentTurn key={msg.id} message={msg} />
                    );
                  })}
                </>
              )}

              {!project && !pendingProjectCreation && (
                <p className="muted-copy">粘贴记录或拖入文件，即可新建项目并归档。</p>
              )}
              {archiveJobs
                .filter(
                  (j) => !j.attention || !chatMessages.some((m) => m.id === j.assistantMessageId),
                )
                .map((job) => (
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
              {activeTurnProgress && <output>{activeTurnProgress.message}</output>}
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
                      {pilot ? streamingText : <WikilinkText text={streamingText} multiline />}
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
            </>
          )}
          <div ref={bottomRef} />
        </div>
      </div>

      <div className="agent-composer-wrap" style={compare ? { display: "none" } : undefined}>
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
              <span>{archive ? "后台增量归档" : "只读核验问答"}</span>
            </span>
          </div>

          {!isStreamingChat && isInitialWelcomeOnly && (
            <div className="agent-prompt-chips" aria-label="快捷指令">
              {isSceneC ? (
                <>
                  <button
                    type="button"
                    className="prompt-chip"
                    onClick={() => void handlePresetUploadDepth()}
                  >
                    导入演示：补报 12 米水深与铁丝缠绕
                  </button>
                  <button
                    type="button"
                    className="prompt-chip"
                    onClick={() => setInputText("补充一条刚收到的客户反馈：")}
                  >
                    口头补充：记录一条客户新反馈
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
                    纠错更新：同步水深并改研发草稿
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="prompt-chip"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    {!archive ? "选择参考文件" : "选择文件导入"}
                  </button>
                  <button
                    type="button"
                    className="prompt-chip"
                    onClick={() => setInputText("记录一条最新跟进情况：")}
                  >
                    口头补充跟进记录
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
              placeholder={
                pilot
                  ? archive
                    ? "粘贴原话或拖入同一项目的文件…"
                    : "问进度或拖入参考文件，仅分析不归档…"
                  : archive
                    ? "粘贴微信记录、拜访笔记，或拖入文件归档…"
                    : "粘贴微信记录、拜访笔记，或拖入文件，仅分析不归档…"
              }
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
