import { Loader2, MessageCircleQuestion, Send } from "lucide-react";
import { useState } from "react";
import { useWorkspaceStore } from "../store/useWorkspaceStore";

const STARTER_QUESTIONS = [
  "如果贺工明天催我先把“清杂物”也填个 5 万估价写进去，我该怎么回复既不得罪代理又不踩红线？",
  "去资料室看历史接缝照片时，林可应该提前准备哪 3 个问题问吕师傅？",
  "万一邱主任周四短会后问“能不能元旦前先派一台样机过来试抓一下”，按沧汀规矩怎么回？",
];

export function AdvisorTab() {
  const { advisorMessages, isAskingAdvisor, askAdvisor } = useWorkspaceStore();
  const [question, setQuestion] = useState("");

  const handleSend = async (q?: string) => {
    const target = (q ?? question).trim();
    if (!target || isAskingAdvisor) return;
    if (!q) setQuestion("");
    await askAdvisor(target);
  };

  return (
    <section className="k-card">
      <div className="k-card-header">
        <h3 className="k-card-title">
          <MessageCircleQuestion size={17} color="#0b6e7c" />
          销售副驾实时追问（基于当前知识卡片仓库 + 一手原始证据）
        </h3>
      </div>
      <div className="k-card-body advisor-box">
        {advisorMessages.length === 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ fontSize: 13, color: "#64748b" }}>
              你可以针对当前项目任意突发情况向副驾追问，或点击下方高频场景直接体验：
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {STARTER_QUESTIONS.map((q) => (
                <button
                  key={q}
                  type="button"
                  className="btn"
                  style={{ justifyContent: "flex-start", textAlign: "left", whiteSpace: "normal" }}
                  disabled={isAskingAdvisor}
                  onClick={() => void handleSend(q)}
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        )}

        {advisorMessages.map((msg) => (
          <div key={msg.id} className={`advisor-msg ${msg.role}`}>
            <div>{msg.content}</div>
            {msg.meta && (
              <div style={{ fontSize: 11, color: "#64748b", marginTop: 6 }}>{msg.meta}</div>
            )}
          </div>
        ))}

        {isAskingAdvisor && (
          <div
            className="advisor-msg assistant"
            style={{ display: "inline-flex", alignItems: "center", gap: 8 }}
          >
            <Loader2 size={14} className="spin" />
            正在检索项目知识卡片与沧汀产品规则……
          </div>
        )}

        <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
          <input
            className="input-field"
            placeholder="输入你的追问（例如：怎么回复贺工的报价催促？）"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void handleSend();
              }
            }}
          />
          <button
            type="button"
            className="btn btn-primary"
            disabled={isAskingAdvisor || !question.trim()}
            onClick={() => void handleSend()}
          >
            <Send size={14} />
            提问
          </button>
        </div>
      </div>
    </section>
  );
}
