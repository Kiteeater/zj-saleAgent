import type { SourceMaterialType } from "@cangting/shared";
import {
  ChevronDown,
  ChevronRight,
  Edit3,
  FileText,
  MessageSquare,
  Mic,
  Plus,
  RefreshCw,
  Save,
  StickyNote,
  Trash2,
  X,
} from "lucide-react";
import { useState } from "react";
import { type MaterialDTO, useWorkspaceStore } from "../store/useWorkspaceStore";

const TYPE_LABELS: Record<SourceMaterialType, string> = {
  project_card: "项目卡",
  transcript: "录音转写",
  field_note: "随记",
  wechat_chat: "微信聊天",
  table_data: "表格",
  other: "补充材料",
};

const QUICK_SYNC_PRESETS: Array<{
  label: string;
  type: SourceMaterialType;
  title: string;
  sourceAuthor: string;
  content: string;
}> = [
  {
    label: "模拟：吕师傅发来水深8米与去字近照",
    type: "wechat_chat",
    title: "微信新消息｜吕师傅（运行班）",
    sourceAuthor: "微信 · 吕师傅",
    content: `12月23日 09:40 吕师傅：小林，刚让小方把平板照片上面的编号字去掉了发你。我们查了水尺，进水口拦污栅外侧那块水深大概 7 到 8 米，冬季平时水流不急，基本停机时可以下水看。
12月23日 09:42 吕师傅：迎水面上次重点拍过的接缝一共 4 条，都在东侧坝段，旧照片上用红笔标了点位号（J1-J4），你们元旦后过来直接在资料室对着看就行。`,
  },
  {
    label: "模拟：研发回复机械爪评估结论",
    type: "wechat_chat",
    title: "内部同步｜研发工具组（赵工）",
    sourceAuthor: "内部 · 研发工具组",
    content: `12月23日 11:15 研发-赵工：看了你同步的砚湖情况，明确两点：
1. 展会那个夹瓶子的标准演示爪绝对不能去抓水下渔网/大塑料袋，极易缠绕推进器导致失联，禁止答应客户直接清理。
2. 建议分两步：先用 S2 标准包（7-8米水深线缆完全够用，若水质偏浑建议备一套图像声呐）下水把 4 条接缝和拦污栅缠绕物拍清楚，回来我们根据实际画面再评估是否要做防缠绕切割器或定制挂钩。`,
  },
  {
    label: "模拟：贺工补充维修框架清单与预算动向",
    type: "wechat_chat",
    title: "微信新消息｜贺旭（沅砺工程）",
    sourceAuthor: "微信 · 贺旭",
    content: `12月23日 14:05 贺旭：小林，刚翻了我们和水库的维修框架，里面只包“进水口清淤与机电小修”，确实不包含大坝主体结构水下安全检查。
12月23日 14:08 贺旭：所以周五中午前你给我的估价，把“大坝接缝检查”单列一份（我好报给邱主任单独走检测预算），清杂物那项你先空着等你们研发定论。望桐7号墩的 PDF 麻烦也抓紧发我一下。`,
  },
];

function renderHighlightedContent(content: string, quote: string | null) {
  if (!quote || quote.trim().length < 2) {
    return content;
  }
  const cleanQuote = quote.trim();
  const idx = content.indexOf(cleanQuote);
  if (idx !== -1) {
    return (
      <>
        {content.slice(0, idx)}
        <mark className="evidence-mark">{content.slice(idx, idx + cleanQuote.length)}</mark>
        {content.slice(idx + cleanQuote.length)}
      </>
    );
  }
  // Fuzzy fallback: match the first 8+ char fragment
  const fragment = cleanQuote.split(/[…，。！？\s]/).find((seg) => seg.length >= 4);
  if (fragment) {
    const fIdx = content.indexOf(fragment);
    if (fIdx !== -1) {
      return (
        <>
          {content.slice(0, fIdx)}
          <mark className="evidence-mark">{content.slice(fIdx, fIdx + fragment.length)}</mark>
          {content.slice(fIdx + fragment.length)}
        </>
      );
    }
  }
  return content;
}

function typeIcon(type: SourceMaterialType) {
  switch (type) {
    case "transcript":
      return <Mic size={13} />;
    case "wechat_chat":
      return <MessageSquare size={13} />;
    case "field_note":
      return <StickyNote size={13} />;
    default:
      return <FileText size={13} />;
  }
}

export function MaterialsPane() {
  const {
    materials,
    highlightedEvidence,
    expandedMaterialId,
    hasPendingMaterialChanges,
    isRunningAgent,
    setExpandedMaterialId,
    clearEvidence,
    addMaterial,
    updateMaterial,
    deleteMaterial,
    runAgent,
  } = useWorkspaceStore();

  const [filterType, setFilterType] = useState<"all" | SourceMaterialType>("all");
  const [showComposer, setShowComposer] = useState(false);
  const [newType, setNewType] = useState<SourceMaterialType>("wechat_chat");
  const [newTitle, setNewTitle] = useState("");
  const [newAuthor, setNewAuthor] = useState("微信 · 新消息");
  const [newContent, setNewContent] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");

  const filtered =
    filterType === "all" ? materials : materials.filter((m) => m.type === filterType);

  const handleAdd = async (andRun: boolean) => {
    if (!newTitle.trim() || !newContent.trim()) return;
    setSubmitting(true);
    try {
      await addMaterial({
        type: newType,
        title: newTitle.trim(),
        sourceAuthor: newAuthor.trim() || "手动同步",
        content: newContent.trim(),
      });
      setNewTitle("");
      setNewContent("");
      setShowComposer(false);
      if (andRun) {
        void runAgent(`同步新信息「${newTitle.trim()}」后自动整理知识卡片仓库`);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleStartEdit = (mat: MaterialDTO) => {
    setEditingId(mat.id);
    setEditDraft(mat.content);
    setExpandedMaterialId(mat.id);
  };

  const handleSaveEdit = async (mat: MaterialDTO) => {
    if (!editDraft.trim()) return;
    await updateMaterial(mat.id, editDraft);
    setEditingId(null);
  };

  return (
    <aside className="materials-pane">
      <div className="pane-header">
        <div>
          <h2 className="pane-title">
            多方信息同步流
            <span className="badge badge-neutral">{materials.length} 份</span>
          </h2>
          <div className="pane-sub">随时编辑原文或同步新聊天，一键触发 Agent 重新对账</div>
        </div>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => setShowComposer((v) => !v)}
        >
          {showComposer ? <X size={14} /> : <Plus size={14} />}
          {showComposer ? "收起" : "同步新信息"}
        </button>
      </div>

      {hasPendingMaterialChanges && (
        <div className="pending-banner">
          <span>原始材料已发生变更，建议立即重跑 Agent 更新知识卡片与变更 Diff</span>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={isRunningAgent}
            onClick={() => void runAgent("编辑或新增同步材料后重跑 Agent")}
          >
            <RefreshCw size={13} className={isRunningAgent ? "spin" : ""} />
            立即重跑
          </button>
        </div>
      )}

      {showComposer && (
        <div className="composer-box">
          <div className="section-label">快捷测试预设（点击自动填入，体验动态重跑）</div>
          <div className="preset-row">
            {QUICK_SYNC_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                className="preset-btn"
                onClick={() => {
                  setNewType(preset.type);
                  setNewTitle(preset.title);
                  setNewAuthor(preset.sourceAuthor);
                  setNewContent(preset.content);
                }}
              >
                + {preset.label}
              </button>
            ))}
          </div>

          <div className="field-grid">
            <select
              className="input-field"
              value={newType}
              onChange={(e) => setNewType(e.target.value as SourceMaterialType)}
            >
              <option value="wechat_chat">微信聊天</option>
              <option value="field_note">销售随记</option>
              <option value="transcript">补充录音转写</option>
              <option value="project_card">系统项目卡更新</option>
              <option value="other">其他资料</option>
            </select>
            <input
              className="input-field"
              placeholder="来源方（如：微信 · 邱主任）"
              value={newAuthor}
              onChange={(e) => setNewAuthor(e.target.value)}
            />
          </div>

          <input
            className="input-field"
            placeholder="信息标题（如：微信新消息｜吕师傅发来水深）"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
          />

          <textarea
            className="input-field"
            rows={4}
            placeholder="粘贴微信聊天、补充随记或内部研发答复……"
            value={newContent}
            onChange={(e) => setNewContent(e.target.value)}
          />

          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
            <button
              type="button"
              className="btn btn-sm"
              disabled={submitting || !newTitle.trim() || !newContent.trim()}
              onClick={() => void handleAdd(false)}
            >
              仅同步入库
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={submitting || isRunningAgent || !newTitle.trim() || !newContent.trim()}
              onClick={() => void handleAdd(true)}
            >
              <RefreshCw size={13} />
              同步并立即重跑 Agent
            </button>
          </div>
        </div>
      )}

      <div className="filter-strip">
        {(["all", "project_card", "transcript", "field_note", "wechat_chat"] as const).map((t) => (
          <button
            key={t}
            type="button"
            className={`chip ${filterType === t ? "active" : ""}`}
            onClick={() => setFilterType(t)}
          >
            {t === "all" ? `全部 (${materials.length})` : TYPE_LABELS[t]}
          </button>
        ))}
        {highlightedEvidence && (
          <button
            type="button"
            className="chip"
            style={{ background: "#fef3c7", borderColor: "#f59e0b", color: "#92400e" }}
            onClick={clearEvidence}
          >
            清除溯源高亮 ×
          </button>
        )}
      </div>

      <div className="materials-list">
        {filtered.map((mat) => {
          const isExpanded = expandedMaterialId === mat.id;
          const isHighlighted = highlightedEvidence?.materialId === mat.id;
          const isEditing = editingId === mat.id;

          return (
            <div
              key={mat.id}
              id={`material-item-${mat.id}`}
              className={`material-card ${isHighlighted ? "highlighted" : ""}`}
            >
              <div className="material-head">
                <button
                  type="button"
                  style={{
                    minWidth: 0,
                    flex: 1,
                    background: "none",
                    border: "none",
                    padding: 0,
                    textAlign: "left",
                    cursor: "pointer",
                    fontFamily: "inherit",
                  }}
                  onClick={() => setExpandedMaterialId(isExpanded ? null : mat.id)}
                >
                  <div className="material-title-row">
                    {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    {typeIcon(mat.type)}
                    <span className="material-title">{mat.title}</span>
                    {mat.isUserAdded && <span className="badge badge-brand">新同步</span>}
                    {isHighlighted && <span className="badge badge-warn">证据命中</span>}
                  </div>
                  <div className="material-meta">
                    <span>{mat.sourceAuthor}</span>
                    <span>·</span>
                    <span>{mat.recordedAt}</span>
                    <span>·</span>
                    <span>{mat.content.length} 字</span>
                  </div>
                </button>
                <div style={{ display: "flex", gap: 4 }}>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    title="编辑此材料"
                    onClick={() => handleStartEdit(mat)}
                  >
                    <Edit3 size={13} />
                  </button>
                  {mat.isUserAdded && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      title="删除此材料"
                      onClick={() => void deleteMaterial(mat.id)}
                    >
                      <Trash2 size={13} />
                    </button>
                  )}
                </div>
              </div>

              {isExpanded && (
                <div className="material-body">
                  {isEditing ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      <textarea
                        className="material-editor"
                        value={editDraft}
                        onChange={(e) => setEditDraft(e.target.value)}
                      />
                      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => setEditingId(null)}
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => void handleSaveEdit(mat)}
                        >
                          <Save size={13} />
                          保存修改
                        </button>
                      </div>
                    </div>
                  ) : (
                    <pre className="material-pre">
                      {renderHighlightedContent(
                        mat.content,
                        isHighlighted ? (highlightedEvidence?.quote ?? null) : null,
                      )}
                    </pre>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </aside>
  );
}
