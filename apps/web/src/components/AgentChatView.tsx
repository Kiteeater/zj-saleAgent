import type { AgentTraceEvent, ChatMessage } from "@cangting/shared";
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  FilePlus2,
  FileText,
  FolderKanban,
  Loader2,
  Paperclip,
  Send,
  SlidersHorizontal,
  Sparkles,
  Square,
  Upload,
  X,
} from "lucide-react";
import { type DragEvent, useEffect, useRef, useState } from "react";
import { useWorkspaceStore } from "../store/useWorkspaceStore";
import { WikilinkText } from "./WikilinkText";

const ACCEPTED_EXT = ".docx,.xlsx,.xls,.csv,.txt,.md";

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
  const { jumpToPerson, jumpToVaultNote } = useWorkspaceStore();
  const isUser = message.role === "user";

  return (
    <article className={`agent-turn ${isUser ? "is-user" : "is-assistant"}`}>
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

export function AgentChatView() {
  const {
    project,
    projectsList,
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
  const [stagedFiles, setStagedFiles] = useState<File[]>([]);
  const [dragActive, setDragActive] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const llmReady = Boolean(llmOverride.apiKey || health?.llmConfigured);
  const effectiveModel = llmOverride.model || health?.model || "离线解析态";
  const unreadPeople = (peopleGraph?.people ?? []).filter((p) => p.hasUnreadUpdate);
  const isSceneC = project?.id === "scene-c-yanhu";

  const autoScrollKey = `${chatMessages.length}:${streamingText.length}:${streamingTrace.length}`;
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
    if (!inputText.trim() && stagedFiles.length === 0) return;
    const msg = inputText;
    const files = stagedFiles;
    setInputText("");
    setStagedFiles([]);
    await sendChatTurn({ message: msg, files, mode: "auto" });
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
                  aria-label="选择 Agent 作用项目"
                  value={project.id}
                  onChange={(e) => void switchProject(e.target.value, { navigateTo: "chat" })}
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
      </header>

      <div className="agent-stream">
        <div className="agent-stream-inner">
          {unreadPeople.length > 0 && isSceneC && (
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
