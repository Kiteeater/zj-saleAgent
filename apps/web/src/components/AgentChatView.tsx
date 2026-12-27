import type { AgentTraceEvent, ChatMessage } from "@cangting/shared";
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  FilePlus2,
  FileText,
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
  const { jumpToPerson, jumpToVaultNote } = useWorkspaceStore();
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
          {isUser ? "林可" : "沧汀 Vault Agent"}
        </span>
        <span className="badge badge-neutral">
          {message.mode === "ingest" ? "材料导入" : "对话/改稿"}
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

export function AgentChatView() {
  const {
    project,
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
    vaultOverview,
    materials,
    sendChatTurn,
    cancelChatTurn,
    setShowSettingsModal,
    jumpToPerson,
    jumpToVaultNote,
  } = useWorkspaceStore();

  const [inputText, setInputText] = useState("");
  const [stagedFiles, setStagedFiles] = useState<File[]>([]);
  const [mode, setMode] = useState<"auto" | "ingest" | "chat">("auto");
  const [dragActive, setDragActive] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const llmReady = Boolean(llmOverride.apiKey || health?.llmConfigured);
  const unreadPeople = (peopleGraph?.people ?? []).filter((p) => p.hasUnreadUpdate);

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
    await sendChatTurn({ message: msg, files, mode });
  };

  const handlePresetUploadDepth = async () => {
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
            {project && <span className="badge badge--constant num-tabular">{project.code}</span>}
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
            {chatMessages.map((msg) => (
              <ChatBubble key={msg.id} message={msg} />
            ))}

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
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => fileInputRef.current?.click()}
              >
                <Paperclip size={13} aria-hidden="true" />
                导入会话 / 表格文件
              </button>

              <span className="field-hint">
                支持拖入 .docx / .xlsx / .txt / .md · ⌘/Ctrl + Enter 发送
              </span>
            </div>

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
                placeholder="拖入录音转写/表格，或粘贴微信聊天直接让 Agent 整理入库；也可沟通项目进度、纠错修改已有笔记…"
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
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
                  disabled={!inputText.trim() && stagedFiles.length === 0}
                  onClick={() => void handleSend()}
                >
                  <Send size={14} aria-hidden="true" />
                  发送
                </button>
              )}
            </div>
          </div>
        </div>
      </section>

      <aside className="chat-side-panel" aria-label="Vault 状态与快捷测试">
        <div className="side-card">
          <h2 className="side-card-title">
            <span>Vault 知识库索引</span>
            <span className="badge badge-neutral">Skill 检索</span>
          </h2>
          <dl className="stat-list">
            <div className="stat-row">
              <dt>规整 Markdown 笔记</dt>
              <dd className="num-tabular">{vaultOverview?.notes.length ?? 0} 篇</dd>
            </div>
            <div className="stat-row">
              <dt>原始证据材料</dt>
              <dd className="num-tabular">{materials.length} 份</dd>
            </div>
            <div className="stat-row">
              <dt>待阅人物动态</dt>
              <dd className="num-tabular">{unreadPeople.length} 位</dd>
            </div>
            <div className="stat-row">
              <dt>Agent 运行边界</dt>
              <dd>无 Shell 沙箱</dd>
            </div>
          </dl>
        </div>

        <div className={`side-card ${llmReady ? "side-card-ok" : "side-card-warn"}`}>
          <h2 className="side-card-title">
            <span>{llmReady ? "Harness 模型已就绪" : "当前处于离线解析态"}</span>
            <span className={`dot-indicator ${llmReady ? "dot-ok" : "dot-warn"}`} />
          </h2>
          <p className="side-card-copy">
            {llmReady
              ? `已连接 ${llmOverride.model || health?.model}，支持导入后全量重整理、自由进度问答与 Vault 纠错改稿。`
              : "未检测到 LLM_API_KEY。文件上传解析、识别人物并点亮蓝点可直接使用；自由问答与自动改稿需配置 OpenAI 兼容 API Key。"}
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
      </aside>
    </div>
  );
}
