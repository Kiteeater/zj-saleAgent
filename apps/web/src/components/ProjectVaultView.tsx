import type {
  DeterministicFactCategory,
  DeterministicFactItem,
  IsolatedDraftItem,
  VaultNoteMeta,
} from "@cangting/shared";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ClipboardCopy,
  FileCode2,
  FileText,
  FolderOpen,
  FolderPlus,
  History,
  LayoutList,
  MapPin,
  MessageSquareText,
  Save,
  ShieldAlert,
  ShieldCheck,
  Users,
  X,
  Zap,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { type CheckRedlinesResponse, checkDraftRedlines, patchVaultNote } from "../lib/api";
import {
  type ProjectModuleKey,
  findProjectModuleNote,
  resolveNoteModuleKey,
  useWorkspaceStore,
} from "../store/useWorkspaceStore";
import { WikilinkText } from "./WikilinkText";

const FACT_CATEGORY_LABELS: Record<DeterministicFactCategory | "all", string> = {
  all: "全部",
  confirmed_fact: "核实事实",
  conflict_ruling: "冲突裁决",
  redline_rule: "口径红线",
  capability_boundary: "能力边界",
  missing_param: "缺失参数",
  confirmed_action: "确认动作",
  asr_correction: "转写纠偏",
};

const BOUNDARY_LABELS: Record<string, { label: string; cls: string }> = {
  standard_s2: { label: "S2 标配", cls: "badge-ok" },
  engineering_schedule: { label: "工程排期", cls: "badge-owner" },
  rd_evaluation: { label: "研发评估", cls: "badge-warn" },
  out_of_scope: { label: "超范围", cls: "badge-danger" },
};

const PROJECT_MODULES: Array<{ key: ProjectModuleKey; label: string }> = [
  { key: "background", label: "项目背景与能力边界" },
  { key: "progress", label: "当前进展与历史快照" },
  { key: "people", label: "涉及人员与口径红线" },
  { key: "facts", label: "对话历史与事实索引" },
];

function formatDateTime(ms: number): string {
  return new Date(ms).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function DraftEditorPanel({ drafts }: { drafts: IsolatedDraftItem[] }) {
  const {
    project,
    vaultOverview,
    loadVaultOverview,
    loadProject,
    selectVaultNote,
    selectedNotePath,
    pushToast,
  } = useWorkspaceStore();
  const [selectedDraftId, setSelectedDraftId] = useState(drafts[0]?.id ?? "");
  const activeDraft = drafts.find((d) => d.id === selectedDraftId) ?? drafts[0];

  const [draftText, setDraftText] = useState(activeDraft?.content ?? "");
  const [checkResult, setCheckResult] = useState<CheckRedlinesResponse | null>(null);
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(
    null,
  );
  const [copied, setCopied] = useState(false);

  const activeDraftId = activeDraft?.id ?? "";
  const activeDraftContent = activeDraft?.content ?? "";
  useEffect(() => {
    if (!activeDraftId) return;
    setDraftText(activeDraftContent);
    setSaveFeedback(null);
  }, [activeDraftId, activeDraftContent]);

  useEffect(() => {
    if (!activeDraft || !project) return;
    let cancelled = false;
    setChecking(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await checkDraftRedlines({
          projectId: project.id,
          audienceType: activeDraft.audienceType,
          recipient: activeDraft.recipient,
          title: activeDraft.title,
          content: draftText,
        });
        if (!cancelled) setCheckResult(res);
      } catch {
        if (!cancelled) setCheckResult(null);
      } finally {
        if (!cancelled) setChecking(false);
      }
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [draftText, activeDraft, project]);

  if (!activeDraft || !project) return <p className="muted-copy">暂无沟通草稿。</p>;

  const progressNotePath =
    findProjectModuleNote(vaultOverview?.notes, project.id, "progress")?.path ??
    `projects/${project.id}/02-当前进展与历史快照.md`;
  const violatesPolicy = checkResult ? !checkResult.passed : false;
  const saveBlocked = violatesPolicy && activeDraft.audienceType === "owner";

  const handleSave = async () => {
    setSaving(true);
    setSaveFeedback(null);
    try {
      const res = await patchVaultNote({
        projectId: project.id,
        path: progressNotePath,
        structuredPatch: {
          updateDraft: {
            draftIdOrRecipient: activeDraft.id,
            newContent: draftText,
          },
        },
        reason: `在线修订「${activeDraft.title}」草稿`,
      });
      if (res.policyBlocked) {
        setSaveFeedback({
          kind: "error",
          text: `后端红线门禁拦截 (422)：${res.violations.join("；")}`,
        });
        pushToast("error", "触发口径红线拦截，已阻止写入");
      } else {
        setSaveFeedback({ kind: "ok", text: "已保存修订至 Vault 与知识卡片" });
        pushToast("success", `已保存「${activeDraft.title}」修订`);
        await Promise.all([
          loadProject(project.id),
          loadVaultOverview(project.id),
          selectedNotePath === progressNotePath
            ? selectVaultNote(progressNotePath, "structured")
            : Promise.resolve(),
        ]);
      }
    } catch (err) {
      setSaveFeedback({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSaving(false);
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(draftText);
      setCopied(true);
      pushToast("info", "草稿已复制到剪贴板");
      window.setTimeout(() => setCopied(false), 1600);
    } catch {}
  };

  return (
    <div className="draft-workbench">
      <div className="draft-recipient-tabs" role="tablist" aria-label="切换草稿受众">
        {drafts.map((d) => (
          <button
            key={d.id}
            type="button"
            role="tab"
            aria-selected={d.id === activeDraft.id}
            className={`draft-tab ${d.id === activeDraft.id ? "active" : ""}`}
            onClick={() => setSelectedDraftId(d.id)}
          >
            <span className="draft-tab-title">{d.recipient}</span>
            <span className="draft-tab-sub">{d.audienceType}</span>
          </button>
        ))}
      </div>

      <div className="draft-editor-card">
        <div className="draft-editor-header">
          <div>
            <h4 className="draft-editor-title">{activeDraft.title}</h4>
            <p className="muted-copy">{activeDraft.purpose}</p>
          </div>
          <div className="draft-quick-actions">
            {project.id === "scene-c-yanhu" && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() =>
                  setDraftText(
                    `${draftText.trim()}\n（另外贺工之前提的16万打包清干净方案我们也一起报给您）`,
                  )
                }
              >
                <Zap size={13} aria-hidden="true" />
                试填违禁词验证护栏
              </button>
            )}
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setDraftText(activeDraft.content)}
            >
              恢复已存版本
            </button>
          </div>
        </div>

        <div
          className={`guardrail-banner ${violatesPolicy ? "is-blocked" : "is-passed"}`}
          role={violatesPolicy ? "alert" : "status"}
        >
          <div className="guardrail-head">
            {violatesPolicy ? (
              <>
                <ShieldAlert size={15} aria-hidden="true" />
                <strong>触发口径红线拦截，禁止按此口径外发</strong>
              </>
            ) : (
              <>
                <ShieldCheck size={15} aria-hidden="true" />
                <strong>
                  {checking
                    ? "正在校验口径红线…"
                    : `实时红线护栏通过（已校验 ${checkResult?.checkedRules.length ?? 0} 条口径规则）`}
                </strong>
              </>
            )}
          </div>
          {violatesPolicy && checkResult && (
            <ul className="guardrail-violations">
              {checkResult.violations.map((v) => (
                <li key={v}>{v}</li>
              ))}
            </ul>
          )}
        </div>

        <textarea
          className={`draft-textarea ${violatesPolicy ? "is-invalid" : ""}`}
          rows={9}
          aria-label={`编辑发给${activeDraft.recipient}的沟通草稿`}
          value={draftText}
          onChange={(e) => setDraftText(e.target.value)}
        />

        <div className="draft-footer">
          <div className="draft-footer-meta">
            <span className="num-tabular">{draftText.length} 字</span>
            {saveFeedback && (
              <span className={saveFeedback.kind === "error" ? "text-danger" : "text-ok"}>
                {saveFeedback.text}
              </span>
            )}
          </div>

          <div className="draft-footer-buttons">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => void handleCopy()}
            >
              {copied ? (
                <Check size={13} aria-hidden="true" />
              ) : (
                <ClipboardCopy size={13} aria-hidden="true" />
              )}
              {copied ? "已复制" : "复制草稿"}
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={saving || saveBlocked}
              onClick={() => void handleSave()}
            >
              <Save size={13} aria-hidden="true" />
              {saving ? "保存中…" : "保存修订至 Vault"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function FactsAnchorSplitView() {
  const {
    vaultOverview,
    chatMessages,
    selectedMaterialId,
    setSelectedMaterialId,
    focusedAnchor,
    focusFactAnchor,
    focusChatCitation,
    clearFocusedAnchor,
  } = useWorkspaceStore();

  const [catFilter, setCatFilter] = useState<DeterministicFactCategory | "all">("all");
  const [statusFilter, setStatusFilter] = useState<"all" | "verified" | "pending" | "disputed">(
    "all",
  );
  const [factQuery, setFactQuery] = useState("");
  const [focusedChatFactId, setFocusedChatFactId] = useState<string | null>(null);
  const readerRef = useRef<HTMLDivElement | null>(null);

  const facts = vaultOverview?.deterministicFacts ?? [];
  const materials = vaultOverview?.materials ?? [];

  const filteredFacts = useMemo(() => {
    const q = factQuery.trim().toLowerCase();
    return facts.filter((f) => {
      if (catFilter !== "all" && f.category !== catFilter) return false;
      if (statusFilter !== "all" && (f.status ?? "verified") !== statusFilter) return false;
      if (q) {
        const hay =
          `${f.subject ?? ""} ${f.predicate ?? ""} ${f.value ?? ""} ${f.title} ${f.statement} ${f.relatedPeople.join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [facts, catFilter, statusFilter, factQuery]);

  const activeMaterial = materials.find((m) => m.id === selectedMaterialId) ?? materials[0] ?? null;

  const reverseFacts = useMemo(() => {
    if (!activeMaterial) return [];
    return facts.filter((f) => f.anchors.some((a) => a.materialId === activeMaterial.id));
  }, [facts, activeMaterial]);

  const visibleMessages = useMemo(() => {
    if (!focusedChatFactId) return chatMessages;
    const fact = facts.find((f) => f.id === focusedChatFactId);
    if (!fact) return chatMessages;
    const matIds = new Set(fact.anchors.map((a) => a.materialId));
    return chatMessages.filter(
      (m) =>
        m.citations?.some((c) => c.factId === fact.id || matIds.has(c.materialId)) ||
        m.attachments.some((a) => matIds.has(a.materialId)) ||
        m.content.includes(fact.title) ||
        (fact.value ? m.content.includes(fact.value) : false),
    );
  }, [chatMessages, focusedChatFactId, facts]);

  useEffect(() => {
    if (!focusedAnchor || !activeMaterial || focusedAnchor.materialId !== activeMaterial.id) {
      return;
    }
    const raf = window.requestAnimationFrame(() => {
      const markEl = document.getElementById("vault-active-anchor");
      if (markEl) {
        markEl.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [focusedAnchor, activeMaterial]);

  if (facts.length === 0 && materials.length === 0) {
    return (
      <div className="empty-module-card pad-lg">
        <h2 className="doc-h2">暂无对话历史与确定性事实</h2>
        <p className="muted-copy">
          在聊天室粘贴现场原话或导入原始记录后，系统会自动建立逐字可溯源的事实索引与原话高亮锚点。
        </p>
      </div>
    );
  }

  const renderAnchoredContent = () => {
    if (!activeMaterial) return <p className="muted-copy">暂无原始材料。</p>;
    const content = activeMaterial.content;

    if (focusedAnchor && focusedAnchor.materialId === activeMaterial.id) {
      let start = focusedAnchor.startOffset;
      let end = focusedAnchor.endOffset;
      if (start === null || end === null || start < 0 || end > content.length || end <= start) {
        const needle = focusedAnchor.quote.trim();
        const foundIdx = needle ? content.indexOf(needle) : -1;
        if (foundIdx !== -1) {
          start = foundIdx;
          end = foundIdx + needle.length;
        }
      }
      if (start !== null && end !== null && start >= 0 && end <= content.length && end > start) {
        const before = content.slice(0, start);
        const hit = content.slice(start, end);
        const after = content.slice(end);
        return (
          <pre className="raw-dialogue-pre">
            {before}
            <mark id="vault-active-anchor" className="fact-anchor-mark">
              {hit}
            </mark>
            {after}
          </pre>
        );
      }
    }

    return <pre className="raw-dialogue-pre">{content}</pre>;
  };

  return (
    <div className="facts-tri-grid">
      <div className="facts-index-col">
        <div className="facts-filter-head">
          <input
            type="search"
            className="input"
            aria-label="搜索确定性事实"
            placeholder="筛选事实、主体、值、人物…"
            value={factQuery}
            onChange={(e) => setFactQuery(e.target.value)}
          />
          <div className="facts-cat-row">
            {(["all", "verified", "pending", "disputed"] as const).map((st) => (
              <button
                key={st}
                type="button"
                className={`chip ${statusFilter === st ? "active" : ""}`}
                onClick={() => setStatusFilter(st)}
              >
                {st === "all"
                  ? "全部状态"
                  : st === "verified"
                    ? "已核实"
                    : st === "pending"
                      ? "待确认"
                      : "有冲突"}
              </button>
            ))}
          </div>
          <div className="facts-cat-row">
            {(Object.keys(FACT_CATEGORY_LABELS) as Array<DeterministicFactCategory | "all">).map(
              (key) => (
                <button
                  key={key}
                  type="button"
                  className={`chip ${catFilter === key ? "active" : ""}`}
                  onClick={() => setCatFilter(key)}
                >
                  {FACT_CATEGORY_LABELS[key]}
                </button>
              ),
            )}
          </div>
        </div>

        <div className="facts-list">
          {filteredFacts.map((fact: DeterministicFactItem) => {
            const isActiveFact = focusedAnchor?.factId === fact.id;
            return (
              <article key={fact.id} className={`fact-card ${isActiveFact ? "is-active" : ""}`}>
                <div className="fact-card-head">
                  <span
                    className={`badge ${
                      fact.severity === "critical" || fact.severity === "high"
                        ? "badge-danger"
                        : "badge-neutral"
                    }`}
                  >
                    {FACT_CATEGORY_LABELS[fact.category] ?? fact.category}
                  </span>
                  {fact.status && (
                    <span
                      className={`badge ${
                        fact.status === "verified"
                          ? "badge-ok"
                          : fact.status === "disputed"
                            ? "badge-danger"
                            : "badge-warn"
                      }`}
                    >
                      {fact.status}
                    </span>
                  )}
                  <h4 className="fact-card-title">{fact.title}</h4>
                </div>
                {fact.subject && fact.predicate && fact.value && (
                  <div className="fact-triple-pill num-tabular">
                    {fact.subject} · {fact.predicate} = {fact.value}
                  </div>
                )}
                <p className="fact-card-statement">{fact.statement}</p>
                {(fact.validFrom ||
                  fact.validUntil ||
                  fact.supersedesFactId ||
                  fact.supersededByFactId) && (
                  <div className="fact-temporal-row num-tabular">
                    {fact.validFrom && <span>生效：{fact.validFrom}</span>}
                    {fact.validUntil && <span>截止：{fact.validUntil}</span>}
                    {fact.supersedesFactId && (
                      <button
                        type="button"
                        className="anchor-inline-link"
                        onClick={() => {
                          const target = facts.find((x) => x.id === fact.supersedesFactId);
                          if (target) void focusFactAnchor(target);
                        }}
                      >
                        替代旧事实
                      </button>
                    )}
                    {fact.supersededByFactId && (
                      <button
                        type="button"
                        className="anchor-inline-link"
                        onClick={() => {
                          const target = facts.find((x) => x.id === fact.supersededByFactId);
                          if (target) void focusFactAnchor(target);
                        }}
                      >
                        已被新事实替代
                      </button>
                    )}
                  </div>
                )}
                {fact.sources && fact.sources.length > 0 && (
                  <div className="fact-sources-row">
                    {fact.sources.map((src, sIdx) => (
                      <span key={`${fact.id}-src-${sIdx}`} className="micro-tag">
                        {src.kind === "user_confirmation"
                          ? "用户确认"
                          : src.kind === "historical_card"
                            ? "历史卡"
                            : "原件"}
                      </span>
                    ))}
                  </div>
                )}
                {fact.relatedPeople.length > 0 && (
                  <div className="fact-people-row">
                    <WikilinkText text={fact.relatedPeople.map((p) => `[[${p}]]`).join(" ")} />
                  </div>
                )}
                <div className="fact-anchors-row">
                  {fact.anchors.map((anchor, idx) => (
                    <button
                      key={`${fact.id}-${anchor.materialId}-${idx}`}
                      type="button"
                      className="anchor-jump-btn"
                      onClick={() => void focusFactAnchor(fact, anchor)}
                    >
                      <MapPin size={12} aria-hidden="true" />
                      <span>
                        {anchor.materialTitle}
                        {anchor.sheetName && anchor.cellRef
                          ? ` · ${anchor.sheetName}!${anchor.cellRef}`
                          : anchor.paragraphIndex
                            ? ` · ¶${anchor.paragraphIndex}`
                            : anchor.lineStart
                              ? ` · L${anchor.lineStart}`
                              : ""}
                        {anchor.speaker ? ` · ${anchor.speaker}` : ""}
                        {anchor.timestamp ? ` · ${anchor.timestamp}` : ""}
                      </span>
                    </button>
                  ))}
                  <button
                    type="button"
                    className="anchor-jump-btn"
                    onClick={() =>
                      setFocusedChatFactId((prev) => (prev === fact.id ? null : fact.id))
                    }
                  >
                    <MessageSquareText size={12} aria-hidden="true" />
                    <span>{focusedChatFactId === fact.id ? "取消对话筛选" : "定位对话"}</span>
                  </button>
                </div>
              </article>
            );
          })}
          {filteredFacts.length === 0 && <p className="muted-copy">没有匹配的确定性事实。</p>}
        </div>
      </div>

      <div className="dialogue-reader-col">
        <div className="material-tabs" role="tablist" aria-label="原始会话材料">
          {materials.map((m) => (
            <button
              key={m.id}
              type="button"
              role="tab"
              aria-selected={m.id === activeMaterial?.id}
              className={`material-tab ${m.id === activeMaterial?.id ? "active" : ""}`}
              onClick={() => setSelectedMaterialId(m.id)}
            >
              <span>{m.title}</span>
              {m.isUserAdded && <span className="micro-tag micro-tag-blue">新增</span>}
            </button>
          ))}
        </div>

        {focusedAnchor && activeMaterial && focusedAnchor.materialId === activeMaterial.id && (
          <div className="anchor-active-banner">
            <div className="anchor-banner-text">
              <MapPin size={14} aria-hidden="true" />
              <span>
                已定位原句：<strong>{focusedAnchor.factTitle}</strong>
                {focusedAnchor.sheetName && focusedAnchor.cellRef
                  ? `（${focusedAnchor.sheetName}!${focusedAnchor.cellRef}）`
                  : focusedAnchor.paragraphIndex
                    ? `（¶${focusedAnchor.paragraphIndex}）`
                    : focusedAnchor.lineStart
                      ? `（第 ${focusedAnchor.lineStart} 行）`
                      : ""}
              </span>
            </div>
            <button type="button" className="btn btn-ghost btn-sm" onClick={clearFocusedAnchor}>
              <X size={13} aria-hidden="true" />
              清除高亮
            </button>
          </div>
        )}

        <div ref={readerRef} className="dialogue-reader-body">
          {activeMaterial && (
            <div className="dialogue-meta-strip">
              <span>只读原件 · 来源：{activeMaterial.sourceAuthor}</span>
              <span className="num-tabular">时间：{activeMaterial.recordedAt}</span>
              <span className="num-tabular">{activeMaterial.content.length} 字</span>
            </div>
          )}
          {renderAnchoredContent()}
          {reverseFacts.length > 0 && (
            <div className="reverse-facts-strip">
              <span className="field-hint">引用本原件的事实：</span>
              <div className="chip-wrap">
                {reverseFacts.map((rf) => (
                  <button
                    key={rf.id}
                    type="button"
                    className="citation-chip"
                    onClick={() => {
                      const matched = rf.anchors.find((a) => a.materialId === activeMaterial?.id);
                      void focusFactAnchor(rf, matched);
                    }}
                  >
                    {rf.title}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      <aside className="facts-chat-col" aria-label="项目对话溯源">
        <div className="facts-chat-head">
          <strong>项目对话记录</strong>
          {focusedChatFactId && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setFocusedChatFactId(null)}
            >
              显示全部
            </button>
          )}
        </div>
        <div className="facts-chat-list">
          {visibleMessages.length === 0 ? (
            <p className="muted-copy">暂无匹配的项目对话。</p>
          ) : (
            visibleMessages.map((msg) => (
              <div
                key={msg.id}
                className={`mini-chat-item ${msg.role === "user" ? "is-user" : ""}`}
              >
                <div className="mini-chat-meta">
                  <span>{msg.role === "user" ? "输入" : "Agent"}</span>
                  <span className="num-tabular">{formatDateTime(msg.createdAt)}</span>
                </div>
                <p className="mini-chat-text">{msg.content.slice(0, 220)}</p>
                {msg.citations && msg.citations.length > 0 && (
                  <div className="chat-citations-row">
                    {msg.citations.map((cit, idx) => (
                      <button
                        key={`${msg.id}-cit-${idx}`}
                        type="button"
                        className="citation-chip"
                        onClick={() => void focusChatCitation(cit)}
                      >
                        {cit.sheetName && cit.cellRef
                          ? `${cit.sheetName}!${cit.cellRef}`
                          : cit.paragraphIndex
                            ? `¶${cit.paragraphIndex}`
                            : cit.lineStart
                              ? `L${cit.lineStart}`
                              : cit.materialTitle}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </aside>
    </div>
  );
}

export function ProjectVaultView() {
  const {
    project,
    vaultOverview,
    selectedModuleKey,
    selectedNotePath,
    selectedNoteDetail,
    loadingNoteDetail,
    projectViewMode,
    selectProjectModule,
    selectVaultNote,
    setProjectViewMode,
    setShowCreateProjectModal,
    setActiveNav,
    getTruthCard,
    getStakeholderCard,
    getTechCard,
    getRoadmapCard,
    getDraftsCard,
    toggleActionItem,
    focusFactAnchor,
    focusEvidenceQuote,
    jumpToPerson,
    loadProject,
    loadVaultOverview,
    pushToast,
  } = useWorkspaceStore();

  const [rawContent, setRawContent] = useState("");
  const [rawSaving, setRawSaving] = useState(false);
  const [rawFeedback, setRawFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(
    null,
  );
  const [expandedSnapId, setExpandedSnapId] = useState<string | null>(null);
  const [mobileTreeOpen, setMobileTreeOpen] = useState(false);

  const noteContent = selectedNoteDetail?.content ?? "";
  const noteKey = selectedNoteDetail
    ? `${selectedNoteDetail.path}@${selectedNoteDetail.version}`
    : "";
  useEffect(() => {
    if (!noteKey) {
      setRawContent("");
      setRawFeedback(null);
      return;
    }
    setRawContent(noteContent);
    setRawFeedback(null);
  }, [noteKey, noteContent]);

  const notes = vaultOverview?.notes ?? [];
  const people = vaultOverview?.people ?? [];
  const snapshots = vaultOverview?.snapshots ?? [];
  const deterministicFacts = vaultOverview?.deterministicFacts ?? [];

  const groupedNotes = useMemo(() => {
    const projectNotes: VaultNoteMeta[] = [];
    const ruleNotes: VaultNoteMeta[] = [];
    const peopleNotes: VaultNoteMeta[] = [];
    for (const n of notes) {
      if (n.category === "projects") projectNotes.push(n);
      else if (n.category === "rules") ruleNotes.push(n);
      else peopleNotes.push(n);
    }
    return { projectNotes, ruleNotes, peopleNotes };
  }, [notes]);

  const personUnreadById = useMemo(() => {
    const map = new Map<string, boolean>();
    for (const p of people) {
      map.set(p.id, p.hasUnreadUpdate);
    }
    return map;
  }, [people]);

  if (!project) {
    return (
      <div className="center-state">
        <div className="empty-module-card">
          <h2 className="doc-h2">当前工作区还没有项目</h2>
          <p className="muted-copy">
            新建一个空白项目，或去聊天室直接粘贴现场原话自动引导建项并归档。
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
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setActiveNav("chat")}
            >
              <MessageSquareText size={14} aria-hidden="true" />
              去聊天室粘贴原话
            </button>
          </div>
        </div>
      </div>
    );
  }

  const selectedMeta = selectedNotePath
    ? (notes.find((n) => n.path === selectedNotePath) ?? null)
    : null;
  const viewingProjectModule = !selectedMeta || resolveNoteModuleKey(selectedMeta) !== null;
  const activeModule: ProjectModuleKey =
    (selectedMeta ? resolveNoteModuleKey(selectedMeta) : null) ?? selectedModuleKey;
  const activeModuleNote = findProjectModuleNote(notes, project.id, activeModule);

  const handleSaveRawMarkdown = async () => {
    if (!selectedNoteDetail) return;
    setRawSaving(true);
    setRawFeedback(null);
    try {
      const res = await patchVaultNote({
        projectId: project.id,
        path: selectedNoteDetail.path,
        operation: "overwrite_full",
        newText: rawContent,
        reason: `用户直接编辑 Markdown 笔记「${selectedNoteDetail.title}」`,
      });
      if (res.policyBlocked) {
        setRawFeedback({
          kind: "error",
          text: `红线拦截 (422)：${res.violations.join("；")}`,
        });
        pushToast("error", "保存被口径红线拦截");
      } else {
        setRawFeedback({ kind: "ok", text: "Markdown 已保存并同步至磁盘 Vault" });
        pushToast("success", "Markdown 笔记已保存至 Vault");
        await Promise.all([
          selectVaultNote(selectedNoteDetail.path, "markdown"),
          loadVaultOverview(project.id),
        ]);
      }
    } catch (err) {
      setRawFeedback({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setRawSaving(false);
    }
  };

  const handleResolveMissing = async (paramName: string) => {
    const bgNotePath =
      findProjectModuleNote(notes, project.id, "background")?.path ??
      `projects/${project.id}/01-项目背景与能力边界.md`;
    await patchVaultNote({
      projectId: project.id,
      path: bgNotePath,
      structuredPatch: { resolveMissingParam: paramName },
      reason: `标记关键参数「${paramName}」已确认`,
    });
    pushToast("success", `已将缺失参数「${paramName}」标为已确认`);
    await Promise.all([
      loadProject(project.id),
      loadVaultOverview(project.id),
      selectProjectModule("background", "structured"),
    ]);
  };

  const truth = getTruthCard()?.payload;
  const stakeholder = getStakeholderCard()?.payload;
  const tech = getTechCard()?.payload;
  const roadmap = getRoadmapCard()?.payload;
  const drafts = getDraftsCard()?.payload;

  const renderTreeGroup = (title: string, items: VaultNoteMeta[]) => (
    <div className="tree-group">
      <div className="tree-folder-label">
        <FolderOpen size={13} aria-hidden="true" />
        <span>{title}</span>
      </div>
      {items.length === 0 ? (
        <p className="muted-copy tree-empty-hint">暂无已发布笔记</p>
      ) : (
        items.map((item) => {
          const active = selectedNotePath === item.path;
          const isUnread = item.personId ? Boolean(personUnreadById.get(item.personId)) : false;
          const shortName = item.path.split("/").pop() ?? item.path;
          return (
            <button
              key={item.path}
              type="button"
              className={`tree-file-btn ${active ? "active" : ""}`}
              onClick={() => {
                setMobileTreeOpen(false);
                void selectVaultNote(item.path);
              }}
            >
              <FileText size={13} className="tree-file-icon" aria-hidden="true" />
              <span className="tree-file-name">{shortName}</span>
              {isUnread && <span className="dot-indicator dot-blue" aria-label="人物有新动态" />}
              <span className="tree-file-ver num-tabular">v{item.version}</span>
            </button>
          );
        })
      )}
    </div>
  );

  const renderStructuredBody = () => {
    if (activeModule === "background") {
      if (!truth && !tech && deterministicFacts.length === 0 && people.length === 0) {
        return (
          <div className="empty-module-card">
            <h2 className="doc-h2">项目背景与核实事实尚未归档</h2>
            <p className="muted-copy">
              当前项目刚建立，尚无已发布事实或背景记录。去聊天室粘贴现场原话，系统将自动提取事实并回链原句。
            </p>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => setActiveNav("chat")}
            >
              <MessageSquareText size={14} aria-hidden="true" />
              去聊天室导入原话
            </button>
          </div>
        );
      }

      return (
        <div className="doc-content-stack">
          <section className="doc-section">
            <h2 className="doc-h2">项目概览与当前真相</h2>
            <p className="body-copy">
              {truth?.summary ??
                `项目「${project.name}${project.code ? ` (${project.code})` : ""}」已归档 ${deterministicFacts.length} 条可溯源事实与 ${people.length} 位相关人物。`}
            </p>
            <div className="kpi-grid-4">
              <div className="kpi-tile">
                <span className="kpi-tile-label">当前阶段</span>
                <span className="kpi-tile-value">
                  {truth?.projectStage ?? (project.currentStage || "新建待跟进")}
                </span>
              </div>
              <div className="kpi-tile">
                <span className="kpi-tile-label">预算口径</span>
                <span className="kpi-tile-value">
                  {truth?.budgetStatus ?? (project.estimatedAmount || "待补充")}
                </span>
              </div>
              <div className="kpi-tile">
                <span className="kpi-tile-label">已归档事实 / 材料</span>
                <span className="kpi-tile-value num-tabular">
                  {deterministicFacts.length} 条 / {vaultOverview?.materials.length ?? 0} 份
                </span>
              </div>
              <div className="kpi-tile">
                <span className="kpi-tile-label">业主 / 渠道</span>
                <span className="kpi-tile-value">
                  {project.ownerOrg || "待补充"}
                  {project.channelOrg ? ` · ${project.channelOrg}` : ""}
                </span>
              </div>
            </div>
          </section>

          {!truth && deterministicFacts.length > 0 && (
            <section className="doc-section">
              <h2 className="doc-h2">已归档核实事实（点击溯源原句）</h2>
              <div className="stack-list">
                {deterministicFacts.map((fact) => (
                  <article key={fact.id} className="fact-card">
                    <div className="fact-card-head">
                      <span className="badge badge-neutral">
                        {FACT_CATEGORY_LABELS[fact.category] ?? fact.category}
                      </span>
                      <h4 className="fact-card-title">{fact.title}</h4>
                    </div>
                    <p className="fact-card-statement">{fact.statement}</p>
                    {fact.relatedPeople.length > 0 && (
                      <div className="fact-people-row">
                        <WikilinkText text={fact.relatedPeople.map((p) => `[[${p}]]`).join(" ")} />
                      </div>
                    )}
                    <div className="fact-anchors-row">
                      {fact.anchors.map((anchor, idx) => (
                        <button
                          key={`${fact.id}-bg-${idx}`}
                          type="button"
                          className="anchor-jump-btn"
                          onClick={() => void focusFactAnchor(fact, anchor)}
                        >
                          <MapPin size={12} aria-hidden="true" />
                          <span>
                            定位原话：{anchor.speaker ? `${anchor.speaker} · ` : ""}
                            {anchor.timestamp || anchor.materialTitle}
                          </span>
                        </button>
                      ))}
                    </div>
                  </article>
                ))}
              </div>
            </section>
          )}

          {!truth && people.length > 0 && (
            <section className="doc-section">
              <h2 className="doc-h2">项目已识别人物</h2>
              <div className="chip-wrap">
                {people.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="effect-chip is-person"
                    onClick={() => void jumpToPerson(p.id)}
                  >
                    {p.hasUnreadUpdate && (
                      <span className="dot-indicator dot-blue" aria-hidden="true" />
                    )}
                    <span>
                      [[{p.name}]]{p.org ? ` · ${p.org}` : ""}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {truth && truth.conflicts.length > 0 && (
            <section className="doc-section">
              <h2 className="doc-h2">新旧信息冲突对账</h2>
              <div className="stack-list">
                {truth.conflicts.map((c) => (
                  <article key={c.id} className="conflict-card">
                    <div className="conflict-card-head">
                      <strong>{c.field}</strong>
                      <span
                        className={`badge ${c.severity === "high" ? "badge-danger" : "badge-warn"}`}
                      >
                        {c.severity === "high" ? "高危冲突" : "需核对"}
                      </span>
                    </div>
                    <div className="conflict-pair">
                      <div className="conflict-old">旧账：{c.oldValue}</div>
                      <div className="conflict-new">当前真相：{c.newValue}</div>
                    </div>
                    <p className="muted-copy">{c.explanation}</p>
                    {c.evidence.length > 0 && (
                      <div className="evidence-link-row">
                        {c.evidence.map((ev, idx) => (
                          <button
                            key={`${c.id}-${idx}`}
                            type="button"
                            className="anchor-jump-btn"
                            onClick={() => void focusEvidenceQuote(ev)}
                          >
                            <MapPin size={12} aria-hidden="true" />
                            <span>定位原话：{ev.materialTitle}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </article>
                ))}
              </div>
            </section>
          )}

          {tech && (
            <section className="doc-section">
              <h2 className="doc-h2">技术转译与能力边界</h2>
              <div className="table-scroll">
                <table className="vault-table">
                  <thead>
                    <tr>
                      <th>客户原话</th>
                      <th>人话转译</th>
                      <th>边界定性</th>
                      <th>归口部门</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tech.capabilityItems.map((item) => {
                      const b = BOUNDARY_LABELS[item.boundaryStatus] ?? {
                        label: item.boundaryStatus,
                        cls: "badge-neutral",
                      };
                      return (
                        <tr key={item.id}>
                          <td>{item.customerPhrase}</td>
                          <td>{item.plainTranslation}</td>
                          <td>
                            <span className={`badge ${b.cls}`}>{b.label}</span>
                          </td>
                          <td>{item.ownerDept}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {tech && tech.missingParameters.length > 0 && (
            <section className="doc-section">
              <h2 className="doc-h2">阻塞报价 / 研发的缺失参数</h2>
              <div className="stack-list">
                {tech.missingParameters.map((mp) => (
                  <div key={mp.id} className="missing-param-row">
                    <div className="missing-param-info">
                      <strong>{mp.paramName}</strong>
                      <p className="muted-copy">
                        {mp.whyCritical} · 追问对象：
                        <WikilinkText text={`[[${mp.askWhom}]]`} />
                      </p>
                    </div>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => void handleResolveMissing(mp.paramName)}
                    >
                      <CheckCircle2 size={13} aria-hidden="true" />
                      标记已确认
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}

          {tech && tech.asrCorrections.length > 0 && (
            <section className="doc-section">
              <h2 className="doc-h2">转写错词与传话纠偏</h2>
              <div className="stack-list">
                {tech.asrCorrections.map((asr) => (
                  <div key={asr.wrongTerm} className="asr-row">
                    <span className="asr-wrong">{asr.wrongTerm}</span>
                    <span aria-hidden="true">→</span>
                    <strong className="asr-right">{asr.correctTerm}</strong>
                    <span className="muted-copy">{asr.context}</span>
                  </div>
                ))}
              </div>
            </section>
          )}

          {truth && truth.crossProjectNoise.length > 0 && (
            <section className="doc-section">
              <h2 className="doc-h2">已剥离的跨项目串台噪声</h2>
              {truth.crossProjectNoise.map((noise) => (
                <div key={noise.id} className="noise-notice">
                  <AlertTriangle size={15} aria-hidden="true" />
                  <div>
                    <strong>{noise.title}</strong>
                    <p className="muted-copy">
                      关联项目：{noise.relatedProject} · {noise.actionNote}
                    </p>
                  </div>
                </div>
              ))}
            </section>
          )}
        </div>
      );
    }

    if (activeModule === "progress") {
      if (!roadmap && !drafts && snapshots.length === 0) {
        return (
          <div className="empty-module-card">
            <h2 className="doc-h2">当前进展与历史快照为空</h2>
            <p className="muted-copy">当前项目尚未生成推进路线、沟通草稿或历史版本快照。</p>
          </div>
        );
      }

      return (
        <div className="doc-content-stack">
          {roadmap && (
            <section className="doc-section">
              <h2 className="doc-h2">当前推进路线与 DDL 行动清单</h2>
              <div className="action-checklist">
                {roadmap.actions.map((action) => (
                  <label
                    key={action.id}
                    className={`action-item ${action.completed ? "is-done" : ""}`}
                  >
                    <input
                      type="checkbox"
                      checked={action.completed}
                      onChange={(e) => void toggleActionItem(action.id, e.target.checked)}
                    />
                    <div className="action-item-body">
                      <div className="action-item-top">
                        <span
                          className={`badge ${
                            action.urgency === "urgent" ? "badge-danger" : "badge-neutral"
                          }`}
                        >
                          {action.deadline}
                        </span>
                        <strong className="action-item-title">{action.title}</strong>
                      </div>
                      <p className="muted-copy">{action.details}</p>
                      <span className="action-item-meta">
                        负责人：
                        <WikilinkText text={`[[${action.owner}]]`} /> · 对接：
                        {action.targetParty}
                      </span>
                    </div>
                  </label>
                ))}
              </div>
            </section>
          )}

          {drafts && (
            <section className="doc-section">
              <h2 className="doc-h2">分口径沟通草稿（实时红线护栏）</h2>
              <DraftEditorPanel drafts={drafts.drafts} />
            </section>
          )}

          {snapshots.length > 0 && (
            <section className="doc-section">
              <h2 className="doc-h2">
                <History size={16} aria-hidden="true" />
                过往进度快照时间轴
              </h2>
              <div className="snapshot-timeline">
                {snapshots.map((snap) => {
                  const expanded = expandedSnapId === snap.id;
                  return (
                    <article key={snap.id} className="snapshot-item">
                      <button
                        type="button"
                        className="snapshot-head"
                        aria-expanded={expanded}
                        onClick={() => setExpandedSnapId(expanded ? null : snap.id)}
                      >
                        <div className="snapshot-head-left">
                          <span className="num-tabular snapshot-time">
                            {formatDateTime(snap.createdAt)}
                          </span>
                          <strong>{snap.triggerReason}</strong>
                        </div>
                        <div className="snapshot-head-right">
                          <span className="badge badge-neutral">{snap.modelName}</span>
                          {snap.policyViolationsIntercepted > 0 && (
                            <span className="badge badge-warn num-tabular">
                              拦截 {snap.policyViolationsIntercepted} 次
                            </span>
                          )}
                        </div>
                      </button>
                      {expanded && (
                        <div className="snapshot-diff-body">
                          {snap.diffSummary.length > 0 ? (
                            snap.diffSummary.map((d) => (
                              <div key={d.cardType} className="snapshot-diff-row">
                                <span
                                  className={`badge ${
                                    d.changeType === "unchanged" ? "badge-neutral" : "badge-brand"
                                  }`}
                                >
                                  {d.changeType}
                                </span>
                                <span>
                                  <strong>{d.cardTitle}</strong>：{d.summary}
                                </span>
                              </div>
                            ))
                          ) : (
                            <p className="muted-copy">初始基线快照（无上一版本差异）。</p>
                          )}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      );
    }

    if (activeModule === "people") {
      if (people.length === 0 && !stakeholder) {
        return (
          <div className="empty-module-card">
            <h2 className="doc-h2">涉及人员与口径红线为空</h2>
            <p className="muted-copy">当前项目尚未识别相关人物或沟通口径红线。</p>
          </div>
        );
      }

      return (
        <div className="doc-content-stack">
          <section className="doc-section">
            <h2 className="doc-h2">本项目涉及人员</h2>
            {people.length === 0 ? (
              <p className="muted-copy">暂无涉及人员。</p>
            ) : (
              <div className="people-cards-grid">
                {people.map((person) => (
                  <article
                    key={person.id}
                    className={`person-summary-card ${person.hasRedlineAlert ? "has-alert" : ""}`}
                  >
                    <div className="person-summary-head">
                      <div>
                        <h3 className="person-summary-name">{person.name}</h3>
                        <span className="muted-copy">{person.org}</span>
                      </div>
                      <div className="chip-wrap">
                        {person.hasUnreadUpdate && (
                          <span className="micro-tag micro-tag-blue">新动态</span>
                        )}
                        {person.hasRedlineAlert && (
                          <span className="micro-tag micro-tag-red">红线</span>
                        )}
                      </div>
                    </div>
                    <p className="body-copy">{person.stance}</p>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => void jumpToPerson(person.id)}
                    >
                      <Users size={13} aria-hidden="true" />
                      在人物组织网中打开
                    </button>
                  </article>
                ))}
              </div>
            )}
          </section>

          {stakeholder && (
            <section className="doc-section">
              <h2 className="doc-h2">口径红线矩阵</h2>
              <div className="table-scroll">
                <table className="vault-table">
                  <thead>
                    <tr>
                      <th>受众</th>
                      <th>红线规则</th>
                      <th>禁用词</th>
                      <th>正确动作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {stakeholder.communicationRedlines.map((r) => (
                      <tr key={r.id}>
                        <td>
                          <span className="badge badge-danger">{r.targetAudience}</span>
                        </td>
                        <td>{r.rule}</td>
                        <td>{r.mustNotMention.join("、") || "—"}</td>
                        <td>{r.mustDo.join("；")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      );
    }

    return <FactsAnchorSplitView />;
  };

  return (
    <div className="vault-explorer-view">
      <aside
        className={`vault-tree-pane ${mobileTreeOpen ? "is-open" : ""}`}
        aria-label="Vault 文件目录"
      >
        <div className="vault-tree-head">
          <div>
            {project.code && <span className="project-code num-tabular">{project.code}</span>}
            <h2 className="tree-project-title">{project.name}</h2>
            {project.currentStage && <div className="tree-project-sub">{project.currentStage}</div>}
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm btn-icon mobile-tree-close"
            aria-label="收起文件目录"
            onClick={() => setMobileTreeOpen(false)}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>

        <div className="vault-tree-scroll">
          {renderTreeGroup(`projects/${project.code || project.id}`, groupedNotes.projectNotes)}
          {groupedNotes.ruleNotes.length > 0 && renderTreeGroup("_rules", groupedNotes.ruleNotes)}
          {groupedNotes.peopleNotes.length > 0 &&
            renderTreeGroup("people", groupedNotes.peopleNotes)}
        </div>
      </aside>

      <section className="vault-doc-pane">
        <header className="vault-doc-header">
          <div className="doc-breadcrumb">
            <button
              type="button"
              className="btn btn-secondary btn-sm mobile-tree-toggle"
              onClick={() => setMobileTreeOpen((v) => !v)}
            >
              <FolderOpen size={14} aria-hidden="true" />
              目录
            </button>
            <span className="doc-path-text">
              {selectedNotePath ??
                `projects/${project.code || project.id}/${PROJECT_MODULES.find((m) => m.key === activeModule)?.label ?? ""}`}
            </span>
            {selectedNoteDetail && (
              <span className="badge badge-neutral num-tabular">v{selectedNoteDetail.version}</span>
            )}
            {selectedNoteDetail?.manualOverride && (
              <span className="badge badge-brand">手动修订</span>
            )}
          </div>

          {viewingProjectModule && (
            <fieldset className="seg-group fieldset-bare" aria-label="笔记显示模式">
              <button
                type="button"
                className={`seg-tab ${projectViewMode === "structured" ? "seg-tab--active" : ""}`}
                aria-pressed={projectViewMode === "structured"}
                onClick={() => setProjectViewMode("structured")}
              >
                <LayoutList size={13} aria-hidden="true" />
                结构化
              </button>
              <button
                type="button"
                className={`seg-tab ${projectViewMode === "markdown" ? "seg-tab--active" : ""}`}
                aria-pressed={projectViewMode === "markdown"}
                disabled={!activeModuleNote && !selectedNoteDetail}
                onClick={() => setProjectViewMode("markdown")}
              >
                <FileCode2 size={13} aria-hidden="true" />
                Markdown
              </button>
            </fieldset>
          )}
        </header>

        {viewingProjectModule && (
          <nav className="vault-module-bar" aria-label="项目详情四大模块">
            {PROJECT_MODULES.map((mod) => (
              <button
                key={mod.key}
                type="button"
                className={`vault-module-tab ${activeModule === mod.key ? "active" : ""}`}
                onClick={() => void selectProjectModule(mod.key, projectViewMode)}
              >
                {mod.label}
              </button>
            ))}
          </nav>
        )}

        <div
          className={`vault-doc-scroller ${
            viewingProjectModule && projectViewMode === "structured" && activeModule === "facts"
              ? "is-facts-split"
              : ""
          }`}
        >
          {loadingNoteDetail && !selectedNoteDetail ? (
            <p className="muted-copy pad-lg">正在读取笔记…</p>
          ) : viewingProjectModule && projectViewMode === "structured" ? (
            renderStructuredBody()
          ) : !selectedNoteDetail ? (
            <div className="empty-module-card pad-lg">
              <h2 className="doc-h2">该模块尚未生成 Markdown 文件</h2>
              <p className="muted-copy">归档新材料后将自动发布该模块的只读发布版本。</p>
            </div>
          ) : (
            <div className="markdown-editor-shell">
              <div className="markdown-editor-bar">
                <span className="muted-copy">
                  可直接编辑 Obsidian Markdown 源码，保存时将写入磁盘并记录修订历史。
                </span>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={rawSaving}
                  onClick={() => void handleSaveRawMarkdown()}
                >
                  <Save size={13} aria-hidden="true" />
                  {rawSaving ? "保存中…" : "保存 Markdown"}
                </button>
              </div>
              {rawFeedback && (
                <div
                  className={`guardrail-banner ${
                    rawFeedback.kind === "error" ? "is-blocked" : "is-passed"
                  }`}
                >
                  {rawFeedback.text}
                </div>
              )}
              <textarea
                className="markdown-source-textarea"
                aria-label="编辑 Vault Markdown 源码"
                value={rawContent}
                onChange={(e) => setRawContent(e.target.value)}
              />
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
