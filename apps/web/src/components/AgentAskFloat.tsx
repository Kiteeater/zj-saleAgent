import { FileText, Loader2, Send, Sparkles, Trash2, X } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { askProjectAgentApi } from "../lib/api";
import { type FloatingQaMessage, useWorkspaceStore } from "../store/useWorkspaceStore";
import { EASE_OUT } from "./MotionPrimitives";
import { WikilinkText } from "./WikilinkText";

const EMPTY_MESSAGES: FloatingQaMessage[] = [];

export function AgentAskFloat() {
  const {
    project,
    health,
    llmOverride,
    agentFloatOpen,
    agentFloatContext,
    agentFloatDraftQuestion,
    agentFloatAutoSendSeq,
    floatingQaByProject,
    closeAgentFloat,
    clearAgentFloatContext,
    clearAgentFloatDraftQuestion,
    appendFloatingQaMessage,
    clearFloatingQa,
    focusChatCitation,
    setShowSettingsModal,
  } = useWorkspaceStore();

  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const lastAutoSeqRef = useRef(0);
  const listEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const reduced = useReducedMotion();

  const projectId = project?.id ?? "";
  const messages = projectId ? (floatingQaByProject[projectId] ?? EMPTY_MESSAGES) : EMPTY_MESSAGES;
  const llmReady = Boolean(llmOverride.apiKey || health?.llmConfigured);

  useEffect(() => {
    if (!agentFloatOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeAgentFloat();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [agentFloatOpen, closeAgentFloat]);

  useEffect(() => {
    if (!agentFloatOpen) return;
    if (messages.length === 0 && !sending) return;
    listEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [agentFloatOpen, messages.length, sending]);

  const sendQuestion = useCallback(
    async (rawQuestion: string) => {
      const q = rawQuestion.trim();
      if (!q || !projectId || sending) return;

      const userMsgId = `fq-u-${Date.now()}`;
      appendFloatingQaMessage(projectId, {
        id: userMsgId,
        role: "user",
        content: q,
        contextDocTitle: agentFloatContext?.docTitle,
        createdAt: Date.now(),
      });
      setInput("");
      setErrorText(null);
      setSending(true);

      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;

      try {
        const history = messages.slice(-6).map((m) => ({ role: m.role, content: m.content }));
        const res = await askProjectAgentApi(
          projectId,
          {
            question: q,
            contextDocTitle: agentFloatContext?.docTitle,
            contextDocExcerpt: agentFloatContext?.excerpt,
            history,
            llmOverride: llmOverride.apiKey ? llmOverride : undefined,
          },
          ctrl.signal,
        );
        appendFloatingQaMessage(projectId, {
          id: `fq-a-${Date.now()}`,
          role: "assistant",
          content: res.answer,
          mode: res.mode,
          citations: res.citations,
          createdAt: Date.now(),
        });
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") return;
        setErrorText(err instanceof Error ? err.message : String(err));
      } finally {
        setSending(false);
      }
    },
    [projectId, sending, messages, agentFloatContext, llmOverride, appendFloatingQaMessage],
  );

  useEffect(() => {
    if (!agentFloatOpen) return;
    if (agentFloatDraftQuestion) {
      if (agentFloatAutoSendSeq > lastAutoSeqRef.current) {
        lastAutoSeqRef.current = agentFloatAutoSendSeq;
        const promptToSend = agentFloatDraftQuestion;
        clearAgentFloatDraftQuestion();
        void sendQuestion(promptToSend);
      } else {
        setInput(agentFloatDraftQuestion);
        clearAgentFloatDraftQuestion();
        window.setTimeout(() => inputRef.current?.focus(), 60);
      }
    }
  }, [
    agentFloatOpen,
    agentFloatDraftQuestion,
    agentFloatAutoSendSeq,
    clearAgentFloatDraftQuestion,
    sendQuestion,
  ]);

  const quickPrompts = agentFloatContext
    ? [
        "提炼这篇文档的核心要点",
        "这里有哪些不能说的红线或风险？",
        "结合这篇内容，下一步最急做什么？",
      ]
    : [
        "当前最急推进哪几件事？",
        "对业主沟通有哪些禁提红线？",
        "汐眼 S2 在这个项目的能力边界是什么？",
      ];

  const hasLocalOnlyReply = messages.some((m) => m.mode === "local_vault");

  return (
    <AnimatePresence>
      {agentFloatOpen && project && (
        <motion.dialog
          open
          key="agent-ask-float"
          className="agent-float-panel"
          aria-modal="false"
          aria-label="问 Agent 悬浮解答窗"
          initial={reduced ? { opacity: 0 } : { opacity: 0, y: 16, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1, transition: { duration: 0.2, ease: EASE_OUT } }}
          exit={
            reduced
              ? { opacity: 0, transition: { duration: 0.14 } }
              : { opacity: 0, y: 12, scale: 0.98, transition: { duration: 0.16, ease: EASE_OUT } }
          }
        >
          <header className="agent-float-header">
            <div className="agent-float-title-row">
              <Sparkles size={14} className="agent-turn-spark" aria-hidden="true" />
              <strong>问 Agent</strong>
              <span className="project-switcher-code num-tabular">{project.code}</span>
            </div>
            <div className="agent-float-head-actions">
              {messages.length > 0 && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm btn-icon"
                  title="清空对话"
                  aria-label="清空对话"
                  onClick={() => clearFloatingQa(project.id)}
                >
                  <Trash2 size={13} aria-hidden="true" />
                </button>
              )}
              <button
                type="button"
                className="btn btn-ghost btn-sm btn-icon"
                title="关闭悬浮窗"
                aria-label="关闭悬浮窗"
                onClick={closeAgentFloat}
              >
                <X size={15} aria-hidden="true" />
              </button>
            </div>
          </header>

          {agentFloatContext && (
            <div className="agent-float-context-bar">
              <FileText size={12} className="shrink-0" aria-hidden="true" />
              <span className="agent-float-context-text">参考：{agentFloatContext.docTitle}</span>
              <button
                type="button"
                className="agent-float-context-clear"
                aria-label="移除参考文档"
                onClick={clearAgentFloatContext}
              >
                <X size={11} aria-hidden="true" />
              </button>
            </div>
          )}

          <div className="agent-float-body">
            {messages.length === 0 ? (
              <div className="agent-float-empty">
                <p className="muted-copy">
                  直接提问当前项目的进度、红线、产品边界或对话原话。录入新材料请去左侧「Agent」。
                </p>
                <div className="agent-float-chips">
                  {quickPrompts.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      className="prompt-chip"
                      onClick={() => void sendQuestion(prompt)}
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="agent-float-messages">
                {messages.map((msg) => (
                  <div
                    key={msg.id}
                    className={`agent-float-msg ${msg.role === "user" ? "is-user" : "is-assistant"}`}
                  >
                    <div className="agent-float-bubble">
                      {msg.role === "assistant" ? (
                        <WikilinkText text={msg.content} multiline />
                      ) : (
                        <span>{msg.content}</span>
                      )}
                    </div>
                    {msg.role === "assistant" && msg.citations && msg.citations.length > 0 && (
                      <div className="agent-float-citations">
                        {msg.citations.map((cit, idx) => (
                          <button
                            key={`${cit.materialId}-${idx}`}
                            type="button"
                            className="citation-chip"
                            onClick={() => void focusChatCitation(cit)}
                          >
                            <FileText size={10} aria-hidden="true" />
                            <span>
                              {cit.materialTitle}
                              {cit.lineStart ? ` · L${cit.lineStart}` : ""}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ))}

                {sending && (
                  <div className="agent-float-msg is-assistant">
                    <div className="agent-float-bubble is-loading">
                      <Loader2 size={13} className="spin" aria-hidden="true" />
                      <span>正在查资料并整理回答…</span>
                    </div>
                  </div>
                )}

                {errorText && <p className="agent-float-error">{errorText}</p>}
                <div ref={listEndRef} />
              </div>
            )}
          </div>

          {!llmReady && (hasLocalOnlyReply || messages.length === 0) && (
            <div className="agent-float-mode-note">
              <span>基于本地知识库检索直答</span>
              <button
                type="button"
                className="text-action-link"
                onClick={() => setShowSettingsModal(true)}
              >
                配置模型
              </button>
            </div>
          )}

          <div className="agent-float-composer">
            <textarea
              ref={inputRef}
              rows={2}
              className="agent-float-input"
              aria-label="向 Agent 提问"
              placeholder="输入问题，Enter 发送…"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void sendQuestion(input);
                }
              }}
            />
            <button
              type="button"
              className="btn btn-primary btn-sm agent-float-send"
              disabled={sending || !input.trim()}
              aria-label="发送问题"
              onClick={() => void sendQuestion(input)}
            >
              <Send size={13} aria-hidden="true" />
            </button>
          </div>
        </motion.dialog>
      )}
    </AnimatePresence>
  );
}
