import type {
  EvidenceQuote,
  IsolatedDraftItem,
  PersonRoleType,
  StakeholderProtocolPayload,
  VaultNoteMeta,
} from "@cangting/shared";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronRight,
  ClipboardCopy,
  FileCode2,
  History,
  LayoutList,
  MapPin,
  MoreHorizontal,
  Plus,
  Save,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { type CheckRedlinesResponse, checkDraftRedlines, patchVaultNote } from "../lib/api";
import { getProjectSalesKnowledge } from "../lib/salesKnowledgeBriefing";
import {
  DEFAULT_PROJECT_ID,
  type ProjectDTO,
  findProjectModuleNote,
  getProjectNotePaths,
  useWorkspaceStore,
} from "../store/useWorkspaceStore";
import { DecisionChainView } from "./DecisionChainView";
import { CapabilityBoundaryPanel, SalesTechKnowledgePanel } from "./ProjectReferencePanels";
import { WikilinkText } from "./WikilinkText";

type VerifyFilter = "all" | "conflict_noise" | "redline" | "boundary" | "asr";

const VERIFY_FILTER_LABELS: Record<VerifyFilter, string> = {
  all: "全部",
  conflict_noise: "冲突与串台",
  redline: "口径红线",
  boundary: "能力边界",
  asr: "转写纠偏",
};

const AUDIENCE_LABELS: Record<IsolatedDraftItem["audienceType"], string> = {
  owner: "业主口径",
  channel_partner: "渠道代理口径",
  internal_rd: "内部研发口径",
  internal_eng: "内部工程口径",
  internal_biz: "内部商务口径",
};

const MATRIX_AUDIENCE_LABELS: Record<string, string> = {
  owner: "对业主",
  channel_partner: "对渠道代理",
  internal: "对内部",
  all: "全局",
};

const BOUNDARY_LABELS: Record<string, { label: string; cls: string }> = {
  standard_s2: { label: "S2 标配", cls: "badge-ok" },
  engineering_schedule: { label: "工程排期", cls: "badge-owner" },
  rd_evaluation: { label: "研发评估", cls: "badge-warn" },
  out_of_scope: { label: "超范围", cls: "badge-danger" },
};

const ROLE_LABELS: Record<PersonRoleType, string> = {
  owner_decision: "业主决策",
  owner_ops: "一线运行",
  channel_partner: "渠道代理",
  internal: "内部协同",
  sales: "沧汀销售",
};

function roleBadgeClass(roleType: PersonRoleType): string {
  if (roleType === "owner_decision" || roleType === "owner_ops") return "badge-owner";
  if (roleType === "channel_partner") return "badge-channel";
  return "badge-internal";
}

function audienceForRole(roleType: PersonRoleType): "owner" | "channel_partner" | "internal" {
  if (roleType === "owner_decision" || roleType === "owner_ops") return "owner";
  if (roleType === "channel_partner") return "channel_partner";
  return "internal";
}

function redlineAppliesToDraft(
  redlineAudience: string,
  draftAudience: IsolatedDraftItem["audienceType"],
): boolean {
  if (redlineAudience === "all") return true;
  if (redlineAudience === "owner") return draftAudience === "owner";
  if (redlineAudience === "channel_partner") return draftAudience === "channel_partner";
  if (redlineAudience === "internal") return draftAudience.startsWith("internal_");
  return false;
}

function matchOtherProject(
  text: string,
  projectsList: ProjectDTO[],
  currentProjectId?: string,
): ProjectDTO | null {
  const upper = text.toUpperCase();
  return (
    projectsList.find(
      (p) =>
        p.id !== currentProjectId &&
        (upper.includes(p.code.toUpperCase()) ||
          (text.includes("望桐") && p.code === "CT-26110") ||
          (text.includes("砚湖") && p.code === "CT-26114") ||
          (text.includes("湾屿") && p.code === "CT-26108")),
    ) ?? null
  );
}

const STRUCTURED_SUFFIXES = [
  "/01-项目背景与能力边界.md",
  "/01-项目背景与边界.md",
  "/02-项目进展与快照.md",
  "/03-涉及人员.md",
  "/04-对话历史与事实索引.md",
];

function isStructuredPath(notePath: string): boolean {
  return STRUCTURED_SUFFIXES.some((s) => notePath.endsWith(s));
}

function cleanFactTitle(title: string): string {
  return title.replace(/^[^｜|]+[｜|]\s*/, "").trim() || title;
}

function formatDateTime(ms: number): string {
  return new Date(ms).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

interface VerifyItem {
  id: string;
  category: Exclude<VerifyFilter, "all">;
  badgeLabel: string;
  badgeClass: string;
  title: string;
  preview: string;
  detailLines: Array<{ label: string; value: string }>;
  mustNotMention?: string[];
  evidence: EvidenceQuote[];
}

function ProjectsDirectoryView() {
  const { projectsList, openProjectDetail, setShowCreateProjectModal } = useWorkspaceStore();

  return (
    <div className="projects-dir-scroll">
      <div className="projects-dir-shell">
        <header className="projects-dir-header">
          <div className="projects-dir-heading">
            <h1 className="projects-dir-title">项目</h1>
            <span className="section-count num-tabular">{projectsList.length} 个</span>
          </div>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => setShowCreateProjectModal(true)}
          >
            <Plus size={14} aria-hidden="true" />
            新建项目
          </button>
        </header>

        <div className="projects-dir-list">
          {projectsList.map((item) => {
            const stats = item.stats;
            const hasMaterials = (stats?.materialCount ?? 0) > 0;
            const blockerCount = stats?.blockerCount ?? 0;

            return (
              <button
                key={item.id}
                type="button"
                className="project-dir-card"
                onClick={() => void openProjectDetail(item.id, "overview")}
              >
                <div className="project-dir-card-top">
                  <div className="project-dir-badges">
                    <span className="project-switcher-code num-tabular">{item.code}</span>
                    <span className="badge badge-neutral">{item.currentStage}</span>
                  </div>
                  <span className="project-dir-enter">
                    <span>进入项目</span>
                    <ArrowRight size={14} aria-hidden="true" />
                  </span>
                </div>

                <h2 className="project-dir-name">{item.name}</h2>

                <p className="project-dir-org">
                  {item.ownerOrg || "业主待补充"}
                  {item.channelOrg ? ` · ${item.channelOrg}` : " · 直签"}
                </p>

                {hasMaterials && stats?.summary && (
                  <p className="project-dir-summary">{stats.summary}</p>
                )}

                <div className="project-dir-foot">
                  {hasMaterials ? (
                    <div className="project-dir-counters num-tabular">
                      <span>待办 {stats?.pendingActionCount ?? 0}</span>
                      <span className="project-dir-sep" aria-hidden="true">
                        ·
                      </span>
                      <span className={blockerCount > 0 ? "is-warn" : ""}>卡点 {blockerCount}</span>
                      <span className="project-dir-sep" aria-hidden="true">
                        ·
                      </span>
                      <span>材料 {stats?.materialCount ?? 0}</span>
                    </div>
                  ) : (
                    <span className="project-dir-empty-hint">待导入首份拜访材料</span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function DraftEditorPanel({
  drafts,
  redlines,
}: {
  drafts: IsolatedDraftItem[];
  redlines: StakeholderProtocolPayload["communicationRedlines"];
}) {
  const {
    project,
    vaultOverview,
    activeDraftIdHint,
    loadProjectsList,
    loadVaultOverview,
    loadProject,
    selectVaultNote,
    selectedNotePath,
    pushToast,
  } = useWorkspaceStore();
  const [selectedDraftId, setSelectedDraftId] = useState(drafts[0]?.id ?? "");

  useEffect(() => {
    if (!activeDraftIdHint) return;
    const hit = drafts.find(
      (d) => d.id === activeDraftIdHint || d.recipient.includes(activeDraftIdHint),
    );
    if (hit) {
      setSelectedDraftId(hit.id);
    }
    useWorkspaceStore.setState({ activeDraftIdHint: null });
  }, [activeDraftIdHint, drafts]);

  const activeDraft = drafts.find((d) => d.id === selectedDraftId) ?? drafts[0];

  const applicableRedlines = useMemo(() => {
    if (!activeDraft) return [];
    return redlines.filter((r) =>
      redlineAppliesToDraft(r.targetAudience, activeDraft.audienceType),
    );
  }, [activeDraft, redlines]);

  const applicableForbiddenTerms = useMemo(
    () => Array.from(new Set(applicableRedlines.flatMap((r) => r.mustNotMention))),
    [applicableRedlines],
  );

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
    if (!activeDraft) return;
    let cancelled = false;
    setChecking(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await checkDraftRedlines({
          projectId: project?.id ?? DEFAULT_PROJECT_ID,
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
  }, [draftText, activeDraft, project?.id]);

  if (!activeDraft) return <p className="muted-copy">暂无沟通草稿。</p>;

  const violatesPolicy = checkResult ? !checkResult.passed : false;
  const saveBlocked = violatesPolicy && activeDraft.audienceType === "owner";
  const currentPaths = getProjectNotePaths(project);
  const forbiddenSample = applicableForbiddenTerms[0] ?? "16万打包清干净方案";

  const handleSave = async () => {
    setSaving(true);
    setSaveFeedback(null);
    try {
      const res = await patchVaultNote({
        projectId: project?.id ?? DEFAULT_PROJECT_ID,
        path: currentPaths.progress,
        expectedVersion: vaultOverview?.notes.find((n) => n.path === currentPaths.progress)
          ?.version,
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
          text: `红线门禁已拦截：${res.violations.join("；")}`,
        });
        pushToast("error", "触发口径红线拦截，已阻止写入");
      } else {
        setSaveFeedback({ kind: "ok", text: "已保存修订" });
        pushToast("success", `已保存「${activeDraft.title}」修订`);
        await Promise.all([
          loadProjectsList(),
          loadProject(project?.id ?? DEFAULT_PROJECT_ID),
          loadVaultOverview(project?.id ?? DEFAULT_PROJECT_ID),
          selectedNotePath === currentPaths.progress
            ? selectVaultNote(currentPaths.progress, "structured")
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
    } catch {
      // ignore clipboard errors
    }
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
            <span className="draft-tab-audience">{AUDIENCE_LABELS[d.audienceType]}</span>
            <span className="draft-tab-recipient">{d.recipient}</span>
          </button>
        ))}
      </div>

      {applicableRedlines.length > 0 && (
        <section className="draft-redline-context" aria-label="当前受众口径边界">
          <div className="draft-redline-context-head">
            <ShieldAlert size={14} aria-hidden="true" />
            <strong>当前受众口径边界（{AUDIENCE_LABELS[activeDraft.audienceType]}）</strong>
          </div>
          <ul className="compact-list">
            {applicableRedlines.map((r) => (
              <li key={r.id}>{r.rule}</li>
            ))}
          </ul>
          {applicableForbiddenTerms.length > 0 && (
            <div className="chip-wrap">
              {applicableForbiddenTerms.map((term) => (
                <span key={term} className="badge badge-danger">
                  禁提：{term}
                </span>
              ))}
            </div>
          )}
        </section>
      )}

      <div className="draft-editor-plain">
        <div className="draft-editor-header">
          <div>
            <h4 className="draft-editor-title">{activeDraft.title}</h4>
            <p className="muted-copy">{activeDraft.purpose}</p>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setDraftText(activeDraft.content)}
          >
            恢复已存版本
          </button>
        </div>

        {violatesPolicy ? (
          <div className="guardrail-banner is-blocked" role="alert">
            <div className="guardrail-head">
              <ShieldAlert size={15} aria-hidden="true" />
              <strong>触发口径红线拦截，禁止按此口径外发</strong>
            </div>
            {checkResult && (
              <ul className="guardrail-violations">
                {checkResult.violations.map((v) => (
                  <li key={v}>{v}</li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          <output className="guardrail-quiet">
            <ShieldCheck size={14} aria-hidden="true" />
            <span>
              {checking
                ? "正在校验口径红线…"
                : `已通过 ${checkResult?.checkedRules.length ?? 0} 项口径红线校验`}
            </span>
          </output>
        )}

        <textarea
          className={`draft-textarea ${violatesPolicy ? "is-invalid" : ""}`}
          rows={10}
          aria-label={`编辑发给${activeDraft.recipient}的沟通草稿`}
          value={draftText}
          onChange={(e) => setDraftText(e.target.value)}
        />

        <div className="draft-footer">
          <div className="draft-footer-meta">
            <span className="num-tabular">{draftText.length} 字</span>
            <button
              type="button"
              className="text-action-link"
              onClick={() =>
                setDraftText(
                  `${draftText.trim()}\n（另外关于${forbiddenSample}我们也一并写进来供参考）`,
                )
              }
            >
              试填违禁词测试拦截
            </button>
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
              {copied ? "已复制" : "复制"}
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={saving || saveBlocked}
              onClick={() => void handleSave()}
            >
              <Save size={13} aria-hidden="true" />
              {saving ? "保存中…" : "保存修订"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function FactLinks() {
  const { vaultOverview, focusFactAnchor } = useWorkspaceStore();
  if (!vaultOverview?.currentRevisionId) return null;
  return (
    <div className="stack-list">
      {vaultOverview.deterministicFacts.map((f) => (
        <div className="recent-mention-item" key={f.id}>
          <strong>{f.title}</strong>
          <p>{f.statement}</p>
          {f.anchors.map((a) => (
            <button
              key={`${a.materialId}-${a.startOffset}-${a.quote}`}
              type="button"
              className="anchor-jump-btn"
              onClick={() => void focusFactAnchor(f, a)}
            >
              查看原话 ·{" "}
              {a.sheetName && a.cellRef
                ? `${a.sheetName}!${a.cellRef}`
                : a.timestamp || a.materialTitle}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}
function VerificationSplitView() {
  const {
    vaultOverview,
    selectedMaterialId,
    setSelectedMaterialId,
    focusedAnchor,
    focusEvidenceQuote,
    clearFocusedAnchor,
    setActiveNav,
    getTruthCard,
    getStakeholderCard,
    getTechCard,
  } = useWorkspaceStore();

  const [filter, setFilter] = useState<VerifyFilter>("all");
  const [query, setQuery] = useState("");
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const readerRef = useRef<HTMLDivElement | null>(null);

  const truth = getTruthCard()?.payload;
  const stakeholder = getStakeholderCard()?.payload;
  const tech = getTechCard()?.payload;
  const materials = vaultOverview?.materials ?? [];

  const verifyItems = useMemo<VerifyItem[]>(() => {
    const items: VerifyItem[] = [];

    for (const c of truth?.conflicts ?? []) {
      items.push({
        id: `conflict-${c.id}`,
        category: "conflict_noise",
        badgeLabel: c.severity === "high" ? "高危冲突" : "需核对",
        badgeClass: c.severity === "high" ? "badge-danger" : "badge-warn",
        title: c.field,
        preview: `${c.oldValue} → ${c.newValue}`,
        detailLines: [
          { label: "旧口径", value: c.oldValue },
          { label: "现口径", value: c.newValue },
          { label: "裁决说明", value: c.explanation },
        ],
        evidence: c.evidence,
      });
    }

    for (const n of truth?.crossProjectNoise ?? []) {
      items.push({
        id: `noise-${n.id}`,
        category: "conflict_noise",
        badgeLabel: "跨项目串台",
        badgeClass: "badge-warn",
        title: n.title,
        preview: `归属 ${n.relatedProject}`,
        detailLines: [
          { label: "归属项目", value: n.relatedProject },
          { label: "处理说明", value: n.actionNote },
        ],
        evidence: n.evidence,
      });
    }

    for (const r of stakeholder?.communicationRedlines ?? []) {
      items.push({
        id: `redline-${r.id}`,
        category: "redline",
        badgeLabel: MATRIX_AUDIENCE_LABELS[r.targetAudience] ?? r.targetAudience,
        badgeClass: "badge-danger",
        title: r.rule,
        preview: r.mustNotMention.length > 0 ? `禁提：${r.mustNotMention.join("、")}` : r.reason,
        detailLines: [
          { label: "正确动作", value: r.mustDo.join("；") },
          { label: "原因", value: r.reason },
        ],
        mustNotMention: r.mustNotMention,
        evidence: r.evidence,
      });
    }

    for (const item of tech?.capabilityItems ?? []) {
      const b = BOUNDARY_LABELS[item.boundaryStatus] ?? {
        label: item.boundaryStatus,
        cls: "badge-neutral",
      };
      items.push({
        id: `cap-${item.id}`,
        category: "boundary",
        badgeLabel: b.label,
        badgeClass: b.cls,
        title: item.customerPhrase,
        preview: `${item.plainTranslation} · ${item.ownerDept}`,
        detailLines: [
          { label: "需求转译", value: item.plainTranslation },
          { label: "归口部门", value: item.ownerDept },
          { label: "边界说明", value: item.explanation },
        ],
        evidence: item.evidence,
      });
    }

    for (const asr of tech?.asrCorrections ?? []) {
      items.push({
        id: `asr-${asr.wrongTerm}`,
        category: "asr",
        badgeLabel: "转写纠偏",
        badgeClass: "badge-neutral",
        title: `${asr.wrongTerm} → ${asr.correctTerm}`,
        preview: asr.context,
        detailLines: [{ label: "纠偏背景", value: asr.context }],
        evidence: asr.evidence,
      });
    }

    return items;
  }, [truth, stakeholder, tech]);

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return verifyItems.filter((item) => {
      if (filter !== "all" && item.category !== filter) return false;
      if (q) {
        const hay = [
          item.title,
          item.preview,
          item.badgeLabel,
          ...item.detailLines.map((d) => d.value),
          ...(item.mustNotMention ?? []),
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [verifyItems, filter, query]);

  const activeMaterial = materials.find((m) => m.id === selectedMaterialId) ?? materials[0] ?? null;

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

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  if (materials.length === 0 && verifyItems.length === 0) {
    return (
      <div className="doc-paper">
        <div className="empty-state-panel">
          <p className="empty-state-title">尚未导入原始沟通记录</p>
          <p className="muted-copy">
            将录音转写、表格或微信记录交给 Agent
            后，这里会统一汇总冲突、红线、边界与转写纠偏，并支持点击直达原文。
          </p>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => setActiveNav("chat")}
          >
            <Sparkles size={14} aria-hidden="true" />
            前往 Agent 导入材料
          </button>
        </div>
      </div>
    );
  }

  const renderAnchoredContent = () => {
    if (!activeMaterial) return <p className="muted-copy">暂无原始材料。</p>;
    const content = activeMaterial.content;

    if (
      focusedAnchor &&
      focusedAnchor.materialId === activeMaterial.id &&
      focusedAnchor.startOffset !== null &&
      focusedAnchor.endOffset !== null &&
      focusedAnchor.startOffset >= 0 &&
      focusedAnchor.endOffset <= content.length &&
      focusedAnchor.endOffset > focusedAnchor.startOffset
    ) {
      const before = content.slice(0, focusedAnchor.startOffset);
      const hit = content.slice(focusedAnchor.startOffset, focusedAnchor.endOffset);
      const after = content.slice(focusedAnchor.endOffset);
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

    return <pre className="raw-dialogue-pre">{content}</pre>;
  };

  return (
    <div className="facts-split-grid">
      <div className="facts-index-col">
        <FactLinks />
        <div className="facts-filter-head">
          <input
            type="search"
            className="input"
            aria-label="筛选核查记录"
            placeholder="筛选冲突、红线、能力或纠偏…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="facts-cat-row">
            {(Object.keys(VERIFY_FILTER_LABELS) as VerifyFilter[]).map((key) => (
              <button
                key={key}
                type="button"
                className={`chip chip-compact ${filter === key ? "active" : ""}`}
                onClick={() => setFilter(key)}
              >
                {VERIFY_FILTER_LABELS[key]}
              </button>
            ))}
          </div>
        </div>

        <div className="facts-list">
          {filteredItems.map((item) => {
            const expanded = expandedIds.has(item.id);
            const firstEvidence = item.evidence[0];
            const isHighlighted = Boolean(
              focusedAnchor &&
                firstEvidence &&
                focusedAnchor.materialId === firstEvidence.materialId &&
                focusedAnchor.quote === firstEvidence.quote,
            );

            return (
              <article
                key={item.id}
                className={`compact-expand-row verify-row ${expanded ? "is-open" : ""} ${
                  isHighlighted ? "is-active" : ""
                }`}
              >
                <div className="compact-row-bar">
                  <button
                    type="button"
                    className="compact-row-trigger"
                    aria-expanded={expanded}
                    onClick={() => toggleExpand(item.id)}
                  >
                    <ChevronRight
                      size={14}
                      className={`disclosure-caret ${expanded ? "is-open" : ""}`}
                      aria-hidden="true"
                    />
                    <span className={`badge ${item.badgeClass}`}>{item.badgeLabel}</span>
                    <span className="compact-row-title">{item.title}</span>
                  </button>

                  {firstEvidence && (
                    <button
                      type="button"
                      className="anchor-jump-btn shrink-0"
                      onClick={() => void focusEvidenceQuote(firstEvidence, item.title)}
                    >
                      <span>原话</span>
                      <ArrowUpRight size={12} aria-hidden="true" />
                    </button>
                  )}
                </div>

                {!expanded && <p className="verify-row-preview">{item.preview}</p>}

                {expanded && (
                  <div className="compact-row-detail">
                    {item.detailLines.map((line) => (
                      <p key={line.label} className="verify-detail-line">
                        <span className="verify-detail-label">{line.label}：</span>
                        <span>{line.value}</span>
                      </p>
                    ))}
                    {item.mustNotMention && item.mustNotMention.length > 0 && (
                      <div className="chip-wrap">
                        {item.mustNotMention.map((term) => (
                          <span key={term} className="badge badge-danger">
                            禁提：{term}
                          </span>
                        ))}
                      </div>
                    )}
                    {item.evidence.length > 1 && (
                      <div className="evidence-link-row">
                        {item.evidence.map((ev, idx) => (
                          <button
                            key={`${item.id}-ev-${idx}`}
                            type="button"
                            className="anchor-jump-btn"
                            onClick={() => void focusEvidenceQuote(ev, item.title)}
                          >
                            <MapPin size={12} aria-hidden="true" />
                            <span>{ev.materialTitle}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}
          {filteredItems.length === 0 && <p className="muted-copy pad-sm">没有匹配的核查记录。</p>}
        </div>
      </div>

      <div className="dialogue-reader-col">
        <div className="material-tabs" role="tablist" aria-label="原始记录">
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
                已定位：<strong>{cleanFactTitle(focusedAnchor.factTitle)}</strong>
                {focusedAnchor.lineStart ? `（第 ${focusedAnchor.lineStart} 行）` : ""}
              </span>
            </div>
            <button type="button" className="btn btn-ghost btn-sm" onClick={clearFocusedAnchor}>
              <X size={13} aria-hidden="true" />
              清除
            </button>
          </div>
        )}

        <div ref={readerRef} className="dialogue-reader-body">
          {activeMaterial && (
            <div className="dialogue-meta-strip">
              <span>来源：{activeMaterial.sourceAuthor}</span>
              <span className="num-tabular">{activeMaterial.recordedAt}</span>
              <span className="num-tabular">{activeMaterial.content.length} 字</span>
            </div>
          )}
          {renderAnchoredContent()}
        </div>
      </div>
    </div>
  );
}

export function ProjectVaultView() {
  const {
    project,
    projectsList,
    vaultOverview,
    projectsSubView,
    projectTab,
    verifySection,
    selectedNotePath,
    selectedNoteDetail,
    loadingNoteDetail,
    projectViewMode,
    setProjectsSubView,
    setProjectTab,
    setVerifySection,
    openDraftForRecipient,
    openProjectDetail,
    focusEvidenceQuote,
    selectVaultNote,
    setProjectViewMode,
    getTruthCard,
    getStakeholderCard,
    getTechCard,
    getRoadmapCard,
    getDraftsCard,
    toggleActionItem,
    jumpToPerson,
    loadProjectsList,
    loadProject,
    loadVaultOverview,
    setActiveNav,
    pushToast,
  } = useWorkspaceStore();

  const [rawContent, setRawContent] = useState("");
  const [rawSaving, setRawSaving] = useState(false);
  const [rawFeedback, setRawFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(
    null,
  );
  const [moreOpen, setMoreOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [expandedSnapId, setExpandedSnapId] = useState<string | null>(null);
  const [expandedRowIds, setExpandedRowIds] = useState<Set<string>>(() => new Set());
  const moreWrapRef = useRef<HTMLDivElement | null>(null);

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

  useEffect(() => {
    if (!moreOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (moreWrapRef.current && !moreWrapRef.current.contains(e.target as Node)) {
        setMoreOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMoreOpen(false);
    };
    document.addEventListener("mousedown", onOutside);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onOutside);
      window.removeEventListener("keydown", onKey);
    };
  }, [moreOpen]);

  useEffect(() => {
    if (!historyOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setHistoryOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [historyOpen]);

  const currentProjectId = project?.id ?? "";
  useEffect(() => {
    if (!currentProjectId) return;
    setExpandedRowIds(new Set());
    setMoreOpen(false);
    setHistoryOpen(false);
  }, [currentProjectId]);

  const notes = vaultOverview?.notes ?? [];
  const people = vaultOverview?.people ?? [];
  const snapshots = vaultOverview?.snapshots ?? [];

  const allEditableNotes = useMemo(() => {
    const projectNotes: VaultNoteMeta[] = [];
    const ruleNotes: VaultNoteMeta[] = [];
    for (const n of notes) {
      if (n.category === "projects" && n.projectId === project?.id) {
        projectNotes.push(n);
      } else if (n.category === "rules") {
        ruleNotes.push(n);
      }
    }
    return [...projectNotes, ...ruleNotes];
  }, [notes, project?.id]);

  const truth = getTruthCard()?.payload;
  const stakeholder = getStakeholderCard()?.payload;
  const tech = getTechCard()?.payload;
  const roadmap = getRoadmapCard()?.payload;
  const drafts = getDraftsCard()?.payload;

  const knowledgeInfo = useMemo(() => getProjectSalesKnowledge(project), [project]);
  const ownerForbiddenTerms = useMemo(() => {
    const terms = (stakeholder?.communicationRedlines ?? [])
      .filter((r) => r.targetAudience === "owner" || r.targetAudience === "all")
      .flatMap((r) => r.mustNotMention);
    return Array.from(new Set(terms));
  }, [stakeholder]);

  if (projectsSubView === "list") {
    return <ProjectsDirectoryView />;
  }

  const paths = getProjectNotePaths(project);
  const currentPaths = {
    ...paths,
    background:
      findProjectModuleNote(vaultOverview?.notes, project?.id ?? null, "background")?.path ??
      paths.background,
  };
  const canShowStructured = !selectedNotePath || isStructuredPath(selectedNotePath);
  const isMarkdownMode = projectViewMode === "markdown" || !canShowStructured;

  const isEmptyProject =
    (vaultOverview?.materials.length ?? 0) === 0 &&
    (truth?.conflicts.length ?? 0) === 0 &&
    (tech?.capabilityItems.length ?? 0) === 0 &&
    (tech?.missingParameters.length ?? 0) === 0 &&
    (roadmap?.actions.length ?? 0) === 0;

  const draftCount = drafts?.drafts.length ?? 0;
  const verifyCount =
    (truth?.conflicts.length ?? 0) +
    (truth?.crossProjectNoise.length ?? 0) +
    (stakeholder?.communicationRedlines.length ?? 0) +
    (tech?.capabilityItems.length ?? 0) +
    (tech?.asrCorrections.length ?? 0);

  const toggleRow = (rowId: string) => {
    setExpandedRowIds((prev) => {
      const next = new Set(prev);
      if (next.has(rowId)) next.delete(rowId);
      else next.add(rowId);
      return next;
    });
  };

  const handleSaveRawMarkdown = async () => {
    if (!selectedNoteDetail) return;
    setRawSaving(true);
    setRawFeedback(null);
    try {
      const res = await patchVaultNote({
        projectId: project?.id ?? DEFAULT_PROJECT_ID,
        path: selectedNoteDetail.path,
        expectedVersion: selectedNoteDetail.version,
        operation: "overwrite_full",
        newText: rawContent,
        reason: `用户直接编辑 Markdown 笔记「${selectedNoteDetail.title}」`,
      });
      if (res.policyBlocked) {
        setRawFeedback({
          kind: "error",
          text: `红线拦截：${res.violations.join("；")}`,
        });
        pushToast("error", "保存被口径红线拦截");
      } else {
        setRawFeedback({ kind: "ok", text: "Markdown 已保存" });
        pushToast("success", "Markdown 笔记已保存");
        await Promise.all([
          selectVaultNote(selectedNoteDetail.path, "markdown"),
          loadVaultOverview(project?.id ?? DEFAULT_PROJECT_ID),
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
    await patchVaultNote({
      projectId: project?.id ?? DEFAULT_PROJECT_ID,
      path: currentPaths.background,
      expectedVersion: vaultOverview?.notes.find((n) => n.path === currentPaths.background)
        ?.version,
      structuredPatch: { resolveMissingParam: paramName },
      reason: `标记关键参数「${paramName}」已确认`,
    });
    pushToast("success", `已将「${paramName}」标为已确认`);
    await Promise.all([
      loadProjectsList(),
      loadProject(project?.id ?? DEFAULT_PROJECT_ID),
      loadVaultOverview(project?.id ?? DEFAULT_PROJECT_ID),
      selectVaultNote(currentPaths.background, "structured"),
    ]);
  };

  const shellWidthClass = !isMarkdownMode && projectTab === "verify" ? "is-wide" : "is-narrow";
  const requestedPath =
    projectTab === "verify"
      ? currentPaths.facts
      : projectTab === "drafts"
        ? currentPaths.progress
        : currentPaths.background;

  const currentTabNotePath = vaultOverview?.notes.some((n) => n.path === requestedPath)
    ? requestedPath
    : currentPaths.background;
  const renderOverview = () => {
    if (isEmptyProject) {
      return (
        <div className="doc-paper">
          <div className="empty-state-panel">
            <p className="empty-state-title">项目档案已就绪，等待导入第一份材料</p>
            <p className="muted-copy">
              你可以直接去 Agent 拖入录音转写、需求表格，或粘贴一段微信沟通记录。Agent
              会自动梳理项目背景、识别能力边界、列明缺失参数与干系人红线。
            </p>
            <div className="empty-state-actions">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => setActiveNav("chat")}
              >
                <Sparkles size={14} aria-hidden="true" />
                前往 Agent 导入材料
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  setVerifySection("boundary");
                  setProjectTab("verify");
                }}
              >
                先看 S2 能力边界与摸底清单
                <ArrowRight size={13} aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      );
    }

    const actions = roadmap?.actions ?? [];
    const missingParams = tech?.missingParameters ?? [];
    const pendingActionCount = actions.filter((a) => !a.completed).length;
    const conflicts = truth?.conflicts ?? [];
    const crossNoise = truth?.crossProjectNoise ?? [];
    const stakeholders = stakeholder?.stakeholders.length
      ? stakeholder.stakeholders
      : people.map((p) => ({ ...p, speakerAlias: "" }));
    const redlines = stakeholder?.communicationRedlines ?? [];
    const draftItems = drafts?.drafts ?? [];

    return (
      <div className="doc-paper">
        {/* 1. 待办与卡点（进项目第一眼） */}
        <section className="paper-section">
          <div className="paper-section-head">
            <h2 className="paper-h2">待办与卡点</h2>
            <span className="section-count num-tabular">
              {pendingActionCount} 项待办 · {missingParams.length} 项卡点
            </span>
          </div>

          {actions.length === 0 && missingParams.length === 0 ? (
            <p className="muted-copy">当前暂无待办事项或缺失参数。</p>
          ) : (
            <div className="compact-list-rows">
              {actions.map((action) => {
                const rowId = `act-${action.id}`;
                const expanded = expandedRowIds.has(rowId);
                const linkedOtherProj = matchOtherProject(
                  `${action.title} ${action.targetParty}`,
                  projectsList,
                  project?.id,
                );
                const firstEvidence = action.evidence[0];

                return (
                  <div
                    key={action.id}
                    className={`compact-expand-row ${action.completed ? "is-done" : ""} ${
                      expanded ? "is-open" : ""
                    }`}
                  >
                    <div className="compact-row-bar">
                      <input
                        type="checkbox"
                        className="compact-row-check"
                        checked={action.completed}
                        aria-label={`完成待办：${action.title}`}
                        onChange={(e) => void toggleActionItem(action.id, e.target.checked)}
                      />
                      <button
                        type="button"
                        className="compact-row-trigger"
                        aria-expanded={expanded}
                        onClick={() => toggleRow(rowId)}
                      >
                        {action.category === "cross_project" && (
                          <span className="badge badge-warn shrink-0">跨项目分流</span>
                        )}
                        <span className="compact-row-title">{action.title}</span>
                        <span
                          className={`badge shrink-0 ${
                            action.urgency === "urgent" ? "badge-danger" : "badge-neutral"
                          }`}
                        >
                          {action.deadline}
                        </span>
                        <ChevronRight
                          size={14}
                          className={`disclosure-caret ${expanded ? "is-open" : ""}`}
                          aria-hidden="true"
                        />
                      </button>
                    </div>
                    {expanded && (
                      <div className="compact-row-detail with-check-indent">
                        <p className="muted-copy">{action.details}</p>
                        <span className="action-item-meta">
                          负责人：
                          <WikilinkText text={`[[${action.owner}]]`} /> · 对接：{action.targetParty}
                          {action.dependsOn ? ` · 前置依赖：${action.dependsOn}` : ""}
                        </span>
                        {(linkedOtherProj || firstEvidence) && (
                          <div className="evidence-link-row">
                            {linkedOtherProj && (
                              <button
                                type="button"
                                className="anchor-jump-btn"
                                onClick={() =>
                                  void openProjectDetail(linkedOtherProj.id, "overview")
                                }
                              >
                                <span>前往 {linkedOtherProj.code}</span>
                                <ArrowUpRight size={12} aria-hidden="true" />
                              </button>
                            )}
                            {firstEvidence && (
                              <button
                                type="button"
                                className="anchor-jump-btn"
                                onClick={() => void focusEvidenceQuote(firstEvidence, action.title)}
                              >
                                <span>原话</span>
                                <ArrowUpRight size={12} aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              {missingParams.map((mp) => {
                const rowId = `mp-${mp.id}`;
                const expanded = expandedRowIds.has(rowId);
                const firstEvidence = mp.evidence[0];
                return (
                  <div key={mp.id} className={`compact-expand-row ${expanded ? "is-open" : ""}`}>
                    <div className="compact-row-bar">
                      <button
                        type="button"
                        className="compact-row-trigger"
                        aria-expanded={expanded}
                        onClick={() => toggleRow(rowId)}
                      >
                        <span className="badge badge-warn shrink-0">待补卡点</span>
                        <span className="compact-row-title">{mp.paramName}</span>
                        <ChevronRight
                          size={14}
                          className={`disclosure-caret ${expanded ? "is-open" : ""}`}
                          aria-hidden="true"
                        />
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm shrink-0"
                        onClick={() => void handleResolveMissing(mp.paramName)}
                      >
                        <CheckCircle2 size={13} aria-hidden="true" />
                        已确认
                      </button>
                    </div>
                    {expanded && (
                      <div className="compact-row-detail">
                        <p className="muted-copy">影响：{mp.whyCritical}</p>
                        <span className="action-item-meta">
                          阻塞环节：{mp.blockingStep} · 追问：
                          <WikilinkText text={`[[${mp.askWhom}]]`} />
                        </span>
                        {firstEvidence && (
                          <div className="evidence-link-row">
                            <button
                              type="button"
                              className="anchor-jump-btn"
                              onClick={() => void focusEvidenceQuote(firstEvidence, mp.paramName)}
                            >
                              <span>原话</span>
                              <ArrowUpRight size={12} aria-hidden="true" />
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* 2. 项目进展（含原项目卡 vs 拜访后实情 & 双层报价隔离） */}
        {truth && (
          <section className="paper-section">
            <div className="paper-section-head">
              <h2 className="paper-h2">项目进展</h2>
              <div className="progress-head-badges">
                <span className="badge badge-neutral">{truth.projectStage}</span>
                {project?.channelOrg ? (
                  <span className="badge badge-channel">渠道协同 · 双层报价隔离</span>
                ) : (
                  <span className="badge badge-neutral">业主直签</span>
                )}
              </div>
            </div>

            <p className="lead-summary">{truth.summary}</p>
            <FactLinks />

            <dl className="brief-kv-grid">
              <div className="meta-dl-item">
                <dt>预算与商务口径</dt>
                <dd>{truth.budgetStatus}</dd>
              </div>
              <div className="meta-dl-item">
                <dt>关键推进节点</dt>
                <dd>{truth.timelineOverview}</dd>
              </div>
            </dl>

            {project?.channelOrg && (
              <div className="isolation-callout-strip">
                <ShieldAlert size={14} aria-hidden="true" />
                <span>
                  本项目存在渠道代理（<strong>{project.channelOrg}</strong>
                  ），对外须执行双层报价与口径隔离
                  {ownerForbiddenTerms.length > 0
                    ? `，对业主严禁混入：${ownerForbiddenTerms.slice(0, 3).join("、")}`
                    : "，未经业主确认的代理估价与框架清单不得直接对业主复述"}
                  。
                </span>
              </div>
            )}

            {(conflicts.length > 0 || crossNoise.length > 0) && (
              <div className="calibration-block">
                <div className="sub-block-head">
                  <h3 className="paper-h3">原记录 vs 拜访后实情</h3>
                  <span className="section-count num-tabular">
                    {conflicts.length + crossNoise.length} 项纠偏与隔离
                  </span>
                </div>

                <div className="compact-list-rows">
                  {conflicts.map((c) => {
                    const rowId = `cf-${c.id}`;
                    const expanded = expandedRowIds.has(rowId);
                    const firstEvidence = c.evidence[0];
                    return (
                      <article
                        key={c.id}
                        className={`calibration-row ${expanded ? "is-open" : ""}`}
                      >
                        <div className="compact-row-bar">
                          <button
                            type="button"
                            className="compact-row-trigger"
                            aria-expanded={expanded}
                            onClick={() => toggleRow(rowId)}
                          >
                            <ChevronRight
                              size={14}
                              className={`disclosure-caret ${expanded ? "is-open" : ""}`}
                              aria-hidden="true"
                            />
                            <span className="compact-row-title">{c.field}</span>
                            <span
                              className={`badge shrink-0 ${
                                c.severity === "high" ? "badge-danger" : "badge-warn"
                              }`}
                            >
                              {c.severity === "high" ? "关键纠偏" : "口径更新"}
                            </span>
                          </button>
                          {firstEvidence && (
                            <button
                              type="button"
                              className="anchor-jump-btn shrink-0"
                              onClick={() => void focusEvidenceQuote(firstEvidence, c.field)}
                            >
                              <span>原话</span>
                              <ArrowUpRight size={12} aria-hidden="true" />
                            </button>
                          )}
                        </div>

                        <div className="calibration-diff-pair">
                          <p className="cal-item-old">
                            <span className="cal-label">原记录</span>
                            <span>{c.oldValue}</span>
                          </p>
                          <p className="cal-item-new">
                            <span className="cal-label">现核实</span>
                            <span>{c.newValue}</span>
                          </p>
                        </div>

                        {expanded && (
                          <p className="calibration-explanation">纠偏依据：{c.explanation}</p>
                        )}
                      </article>
                    );
                  })}

                  {crossNoise.map((n) => {
                    const linkedOtherProj = matchOtherProject(
                      `${n.relatedProject} ${n.title}`,
                      projectsList,
                      project?.id,
                    );
                    const firstEvidence = n.evidence[0];
                    return (
                      <article key={n.id} className="calibration-row is-noise">
                        <div className="compact-row-bar">
                          <div className="noise-row-main">
                            <span className="badge badge-warn shrink-0">串台剥离</span>
                            <span className="compact-row-title">{n.title}</span>
                            <span className="section-count shrink-0">归属 {n.relatedProject}</span>
                          </div>
                          <div className="noise-row-actions">
                            {linkedOtherProj && (
                              <button
                                type="button"
                                className="anchor-jump-btn shrink-0"
                                onClick={() =>
                                  void openProjectDetail(linkedOtherProj.id, "overview")
                                }
                              >
                                <span>前往 {linkedOtherProj.code}</span>
                                <ArrowUpRight size={12} aria-hidden="true" />
                              </button>
                            )}
                            {firstEvidence && (
                              <button
                                type="button"
                                className="anchor-jump-btn shrink-0"
                                onClick={() => void focusEvidenceQuote(firstEvidence, n.title)}
                              >
                                <span>原话</span>
                                <ArrowUpRight size={12} aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        </div>
                        <p className="calibration-explanation">{n.actionNote}</p>
                      </article>
                    );
                  })}
                </div>
              </div>
            )}
          </section>
        )}

        {/* 3. 参与人员 */}
        <section className="paper-section">
          <div className="paper-section-head">
            <h2 className="paper-h2">参与人员</h2>
            <span className="section-count num-tabular">{stakeholders.length} 位干系人</span>
          </div>

          {currentProjectId && vaultOverview?.project.id === currentProjectId && (
            <DecisionChainView
              key={`${currentProjectId}:${vaultOverview.currentRevisionId}`}
              projectId={currentProjectId}
            />
          )}
          {stakeholders.length === 0 ? (
            <p className="muted-copy">暂未识别到具体参与人员。</p>
          ) : (
            <div className="stakeholder-roster-list">
              {stakeholders.map((st) => {
                const matchedGlobal = people.find(
                  (gp) =>
                    st.name.includes(gp.name) ||
                    gp.name.includes(st.name) ||
                    gp.aliases.includes(st.name),
                );
                const roleAudience = audienceForRole(st.roleType);
                const applicableForbidden = Array.from(
                  new Set(
                    redlines
                      .filter(
                        (r) => r.targetAudience === roleAudience || r.targetAudience === "all",
                      )
                      .flatMap((r) => r.mustNotMention),
                  ),
                );
                const matchedDraft = draftItems.find((d) => d.recipient.includes(st.name));

                return (
                  <div key={st.id} className="stakeholder-roster-row">
                    <button
                      type="button"
                      className="stakeholder-roster-main"
                      onClick={() => void jumpToPerson(matchedGlobal?.id ?? st.name)}
                    >
                      <div className="stakeholder-roster-top">
                        {matchedGlobal?.hasUnreadUpdate && (
                          <span className="dot-indicator dot-blue" aria-hidden="true" />
                        )}
                        {matchedGlobal?.hasRedlineAlert && (
                          <span className="dot-indicator dot-red" aria-hidden="true" />
                        )}
                        <strong className="stakeholder-roster-name">{st.name}</strong>
                        <span className={`badge ${roleBadgeClass(st.roleType)}`}>
                          {ROLE_LABELS[st.roleType]}
                        </span>
                        <span className="stakeholder-roster-org">{st.org}</span>
                        {st.speakerAlias && (
                          <span className="stakeholder-alias">录音：{st.speakerAlias}</span>
                        )}
                      </div>
                      <p className="stakeholder-roster-stance">{st.stance}</p>
                      {applicableForbidden.length > 0 && (
                        <div className="chip-wrap stakeholder-roster-tags">
                          {applicableForbidden.slice(0, 3).map((term) => (
                            <span key={term} className="badge badge-danger">
                              禁提：{term}
                            </span>
                          ))}
                          {applicableForbidden.length > 3 && (
                            <span className="badge badge-neutral">
                              +{applicableForbidden.length - 3}
                            </span>
                          )}
                        </div>
                      )}
                    </button>

                    {matchedDraft && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm shrink-0 stakeholder-draft-btn"
                        onClick={() => openDraftForRecipient(matchedDraft.id)}
                      >
                        沟通草稿
                        <ArrowRight size={13} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    );
  };

  const renderDraftsTab = () => {
    const draftItems = drafts?.drafts ?? [];
    return (
      <div className="doc-paper">
        {draftItems.length > 0 ? (
          <DraftEditorPanel
            drafts={draftItems}
            redlines={stakeholder?.communicationRedlines ?? []}
          />
        ) : (
          <div className="empty-state-panel">
            <p className="empty-state-title">暂无隔离沟通草稿</p>
            <p className="muted-copy">
              前往 Agent 导入拜访材料后，会自动按业主、渠道代理和内部团队生成隔离口径草稿。
            </p>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => setActiveNav("chat")}
            >
              <Sparkles size={14} aria-hidden="true" />
              前往 Agent 生成草稿
            </button>
          </div>
        )}
      </div>
    );
  };

  const renderVerifyTab = () => {
    const capCount = tech?.capabilityItems.length ?? 0;
    const knowledgeCount = (tech?.asrCorrections.length ?? 0) + knowledgeInfo.cards.length;
    const materialCount = vaultOverview?.materials.length ?? 0;

    return (
      <div className="verify-tab-shell">
        <div className="verify-subnav-bar">
          <div className="seg-group verify-seg-group" role="tablist" aria-label="材料与核查子视图">
            <button
              type="button"
              role="tab"
              aria-selected={verifySection === "boundary"}
              className={`seg-tab ${verifySection === "boundary" ? "seg-tab--active" : ""}`}
              onClick={() => setVerifySection("boundary")}
            >
              <span>S2 能力与归口</span>
              <span className="tab-count num-tabular">{capCount}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={verifySection === "knowledge"}
              className={`seg-tab ${verifySection === "knowledge" ? "seg-tab--active" : ""}`}
              onClick={() => setVerifySection("knowledge")}
            >
              <span>技术与业务知识</span>
              <span className="tab-count num-tabular">{knowledgeCount}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={verifySection === "materials"}
              className={`seg-tab ${verifySection === "materials" ? "seg-tab--active" : ""}`}
              onClick={() => setVerifySection("materials")}
            >
              <span>原始材料与核查</span>
              <span className="tab-count num-tabular">{materialCount} 份</span>
            </button>
          </div>
        </div>

        {verifySection === "boundary" ? (
          <CapabilityBoundaryPanel
            capabilityItems={tech?.capabilityItems ?? []}
            onJumpQuote={(q, hint) => void focusEvidenceQuote(q, hint)}
          />
        ) : verifySection === "knowledge" ? (
          <SalesTechKnowledgePanel
            project={project}
            asrCorrections={tech?.asrCorrections ?? []}
            onJumpQuote={(q, hint) => void focusEvidenceQuote(q, hint)}
          />
        ) : (
          <VerificationSplitView />
        )}
      </div>
    );
  };

  return (
    <div className="project-detail-scroll">
      <div className={`project-detail-shell ${shellWidthClass}`}>
        <header className="project-detail-header">
          <div className="project-detail-topbar">
            <div className="project-detail-nav-left">
              <button
                type="button"
                className="back-link-btn"
                onClick={() => setProjectsSubView("list")}
              >
                <ArrowLeft size={14} aria-hidden="true" />
                <span>所有项目</span>
              </button>
              <span className="project-switcher-code num-tabular">{project?.code}</span>
              {project?.currentStage && (
                <span className="badge badge-neutral">{project.currentStage}</span>
              )}
            </div>

            <div className="project-detail-actions">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setActiveNav("chat")}
              >
                <Sparkles size={13} aria-hidden="true" />
                交给 Agent 整理
              </button>

              <div ref={moreWrapRef} className="more-menu-wrap">
                <button
                  type="button"
                  className={`btn btn-ghost btn-sm btn-icon more-menu-trigger ${
                    moreOpen ? "is-open" : ""
                  }`}
                  aria-label="更多操作"
                  aria-expanded={moreOpen}
                  onClick={() => setMoreOpen((v) => !v)}
                >
                  <MoreHorizontal size={16} aria-hidden="true" />
                </button>

                {moreOpen && (
                  <div className="more-menu-popover">
                    <button
                      type="button"
                      className="more-menu-item"
                      onClick={() => {
                        setMoreOpen(false);
                        setHistoryOpen(true);
                      }}
                    >
                      <History size={14} aria-hidden="true" />
                      <span>查看变更历史 ({snapshots.length})</span>
                    </button>
                    <button
                      type="button"
                      className="more-menu-item"
                      onClick={() => {
                        setMoreOpen(false);
                        if (isMarkdownMode) {
                          void selectVaultNote(currentTabNotePath, "structured");
                        } else {
                          void selectVaultNote(currentTabNotePath, "markdown");
                        }
                      }}
                    >
                      {isMarkdownMode ? (
                        <LayoutList size={14} aria-hidden="true" />
                      ) : (
                        <FileCode2 size={14} aria-hidden="true" />
                      )}
                      <span>{isMarkdownMode ? "返回结构化视图" : "查看 Markdown 源码"}</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>

          <h1 className="project-detail-title">
            {isMarkdownMode ? (selectedNoteDetail?.title ?? selectedNotePath) : project?.name}
          </h1>

          {!isMarkdownMode && project && (
            <div className="project-submeta-row">
              <div className="project-submeta-text">
                <span>业主：{project.ownerOrg || "待补充"}</span>
                <span>
                  渠道：
                  {project.channelOrg ? `${project.channelOrg}（双层口径隔离）` : "直签"}
                </span>
                <span>经办：{project.salesRep || "待补充"}</span>
              </div>
            </div>
          )}

          {!isMarkdownMode && (
            <nav className="vault-module-bar is-detail" aria-label="项目详情视图">
              <button
                type="button"
                className={`vault-module-tab ${projectTab === "overview" ? "active" : ""}`}
                onClick={() => setProjectTab("overview")}
              >
                项目概览
              </button>
              <button
                type="button"
                className={`vault-module-tab ${projectTab === "drafts" ? "active" : ""}`}
                onClick={() => setProjectTab("drafts")}
              >
                沟通草稿
                {draftCount > 0 && <span className="tab-count num-tabular">{draftCount}</span>}
              </button>
              <button
                type="button"
                className={`vault-module-tab ${projectTab === "verify" ? "active" : ""}`}
                onClick={() => setProjectTab("verify")}
              >
                材料与核查
                {verifyCount > 0 && <span className="tab-count num-tabular">{verifyCount}</span>}
              </button>
            </nav>
          )}
        </header>

        <div className="project-detail-body">
          {loadingNoteDetail && !selectedNoteDetail && isMarkdownMode ? (
            <p className="muted-copy pad-lg">正在加载源码…</p>
          ) : isMarkdownMode ? (
            <div className="markdown-editor-shell">
              <div className="markdown-editor-bar">
                <div className="markdown-editor-bar-left">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      setProjectViewMode("structured");
                      if (!selectedNotePath || !isStructuredPath(selectedNotePath)) {
                        void selectVaultNote(currentTabNotePath, "structured");
                      }
                    }}
                  >
                    <ArrowLeft size={13} aria-hidden="true" />
                    返回视图
                  </button>
                  <select
                    className="select markdown-note-select"
                    aria-label="选择 Markdown 文档"
                    value={selectedNotePath ?? ""}
                    onChange={(e) => void selectVaultNote(e.target.value, "markdown")}
                  >
                    {allEditableNotes.map((n) => (
                      <option key={n.path} value={n.path}>
                        {n.path.split("/").pop() ?? n.path} (v{n.version})
                      </option>
                    ))}
                  </select>
                </div>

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
                aria-label="编辑 Markdown 源码"
                value={rawContent}
                onChange={(e) => setRawContent(e.target.value)}
              />
            </div>
          ) : projectTab === "verify" ? (
            renderVerifyTab()
          ) : projectTab === "drafts" ? (
            renderDraftsTab()
          ) : (
            renderOverview()
          )}
        </div>
      </div>

      {historyOpen && (
        <div className="backdrop">
          <button
            type="button"
            className="backdrop-dismiss"
            aria-label="关闭变更历史"
            onClick={() => setHistoryOpen(false)}
          />
          <dialog open className="modal" aria-label="变更历史">
            <div className="overlay-header">
              <div>
                <h2>变更历史</h2>
                <p className="overlay-sub">
                  {project?.code} · {snapshots.length} 条档案快照
                </p>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm btn-icon"
                aria-label="关闭"
                onClick={() => setHistoryOpen(false)}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            <div className="overlay-body">
              {snapshots.length === 0 ? (
                <p className="muted-copy">暂无变更快照记录。</p>
              ) : (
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
                            <span className="snapshot-reason">{snap.triggerReason}</span>
                          </div>
                          <div className="snapshot-head-right">
                            {snap.policyViolationsIntercepted > 0 && (
                              <span className="badge badge-warn num-tabular">
                                拦截 {snap.policyViolationsIntercepted} 次
                              </span>
                            )}
                            <ChevronRight
                              size={14}
                              className={`snapshot-caret ${expanded ? "is-open" : ""}`}
                              aria-hidden="true"
                            />
                          </div>
                        </button>
                        {expanded && (
                          <div className="snapshot-diff-body">
                            {snap.diffSummary.length > 0 ? (
                              snap.diffSummary.map((d) => (
                                <div key={d.cardType} className="snapshot-diff-row">
                                  <strong>{d.cardTitle}</strong>
                                  <span className="muted-copy">{d.summary}</span>
                                </div>
                              ))
                            ) : (
                              <p className="muted-copy">初始基线快照。</p>
                            )}
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          </dialog>
        </div>
      )}
    </div>
  );
}
