import { firstAction } from "@cangting/shared";
import type {
  ActionRoadmapPayload,
  IsolatedDraftItem,
  PersonRoleType,
  StakeholderProtocolPayload,
} from "@cangting/shared";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  History,
  MoreHorizontal,
  Network,
  Play,
  Plus,
  RotateCcw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wand2,
  X,
} from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { patchVaultNote } from "../lib/api";
import {
  DEMO_SAMPLE_VISIT_TRANSCRIPT,
  PIPELINE_STAGES,
  cleanActionTitle,
  computeProjectProgress,
  sanitizeDraftContent,
} from "../lib/projectProgress";
import { useDraftReview } from "../lib/useDraftReview";
import {
  DEFAULT_PROJECT_ID,
  type ProjectDTO,
  findProjectModuleNote,
  getProjectNotePaths,
  useWorkspaceStore,
} from "../store/useWorkspaceStore";
import { DecisionChainView, DecisionProgress } from "./DecisionChainView";
import { FollowUp } from "./FollowUp";
import {
  AnimatedCollapse,
  AnimatedModal,
  AnimatedNumber,
  AnimatedPopover,
  EASE_OUT,
  SPRING_PILL,
} from "./MotionPrimitives";
import { ProjectKnowledgeIdeView } from "./ProjectKnowledgeIdeView";
import { ProjectTimelineView } from "./ProjectTimelineView";
import { WikilinkText } from "./WikilinkText";

const AUDIENCE_LABELS: Record<IsolatedDraftItem["audienceType"], string> = {
  owner: "业主",
  channel_partner: "代理",
  internal_rd: "研发",
  internal_eng: "工程",
  internal_biz: "商务",
};

const ROLE_LABELS: Record<PersonRoleType, string> = {
  owner_decision: "业主决策",
  owner_ops: "一线实操",
  channel_partner: "渠道代理",
  internal: "内部协同",
  sales: "我方销售",
};

function roleBadgeClass(roleType: PersonRoleType): string {
  if (roleType === "owner_decision" || roleType === "owner_ops") return "badge-owner";
  if (roleType === "channel_partner") return "badge-channel";
  return "badge-internal";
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

function matchDraftForAction(
  action: ActionRoadmapPayload["actions"][number],
  drafts: IsolatedDraftItem[],
): IsolatedDraftItem | null {
  return (
    drafts.find(
      (d) =>
        !d.invalidReason &&
        d.id === action.binding?.draftId &&
        d.memberId === action.binding.memberId,
    ) ?? null
  );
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

function formatDateTime(ms: number): string {
  return new Date(ms).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function ProjectsDirectoryView() {
  const { projectsList, openProjectDetail, setShowCreateProjectModal } = useWorkspaceStore();

  return (
    <div className="projects-dir-scroll">
      <div className="projects-dir-shell">
        <header className="projects-dir-header">
          <div className="projects-dir-heading">
            <h1 className="projects-dir-title">项目</h1>
            <span className="section-count num-tabular">{projectsList.length}</span>
          </div>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => setShowCreateProjectModal(true)}
          >
            <Plus size={14} aria-hidden="true" />
            新建
          </button>
        </header>

        <div className="projects-dir-list">
          {projectsList.map((item, idx) => {
            const stats = item.stats;
            const hasMaterials = (stats?.materialCount ?? 0) > 0;
            const highConflictCount = stats?.highConflictCount ?? 0;
            const stageIndex = stats?.stageIndex ?? (hasMaterials ? 2 : 1);
            const stageLabel = stats?.stageLabel ?? (hasMaterials ? "核实需求" : "初次摸底");
            const readinessPct = stats?.readinessPct ?? (hasMaterials ? 24 : 10);

            return (
              <motion.button
                key={item.id}
                type="button"
                className="project-dir-card"
                initial={{ opacity: 0, y: 8 }}
                animate={{
                  opacity: 1,
                  y: 0,
                  transition: { duration: 0.24, delay: Math.min(idx * 0.04, 0.16), ease: EASE_OUT },
                }}
                onClick={() => void openProjectDetail(item.id, "overview")}
              >
                <div className="project-dir-card-top">
                  <div className="project-dir-badges">
                    <span className="project-switcher-code num-tabular">{item.code}</span>
                    <span className="badge badge-owner num-tabular">
                      {stageIndex}/5 {stageLabel}
                    </span>
                    {stats?.nextDeadline && (
                      <span
                        className={`badge ${
                          (stats.urgentCount ?? 0) > 0 ? "badge-danger" : "badge-warn"
                        }`}
                      >
                        <CalendarClock size={11} aria-hidden="true" />
                        {stats.nextDeadline}
                      </span>
                    )}
                  </div>
                  <ArrowRight size={15} className="project-dir-arrow" aria-hidden="true" />
                </div>

                <h2 className="project-dir-name">{item.name}</h2>

                <p className="project-dir-org">
                  {item.ownerOrg || "业主待补"}
                  {item.channelOrg ? ` · 代理 ${item.channelOrg}` : " · 直签"}
                </p>

                <div className="dir-stage-meter" aria-label={`推进就绪度 ${readinessPct}%`}>
                  <div className="dir-stage-segments">
                    {PIPELINE_STAGES.map((st) => (
                      <span
                        key={st.index}
                        className={`dir-stage-seg ${
                          st.index < stageIndex
                            ? "is-done"
                            : st.index === stageIndex
                              ? "is-active"
                              : ""
                        }`}
                      />
                    ))}
                  </div>
                  <span className="dir-stage-pct num-tabular">
                    <AnimatedNumber value={readinessPct} suffix="%" />
                  </span>
                </div>

                <div className="project-dir-foot">
                  {hasMaterials ? (
                    <div className="project-dir-counters num-tabular">
                      <span>待办 {stats?.pendingActionCount ?? 0}</span>
                      {highConflictCount > 0 && (
                        <>
                          <span className="project-dir-sep" aria-hidden="true">
                            ·
                          </span>
                          <span className="is-danger">冲突 {highConflictCount}</span>
                        </>
                      )}
                    </div>
                  ) : (
                    <span className="project-dir-empty-hint">空项目 · 点击进入导入材料</span>
                  )}
                </div>
              </motion.button>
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
  actions,
}: {
  drafts: IsolatedDraftItem[];
  redlines: StakeholderProtocolPayload["communicationRedlines"];
  actions: ActionRoadmapPayload["actions"];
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

    completeOnboardingStep,
    pushToast,
  } = useWorkspaceStore();

  const [selectedDraftId, setSelectedDraftId] = useState(drafts[0]?.id ?? "");
  const [pendingSwitchId, setPendingSwitchId] = useState<string | null>(null);
  const [shieldExpanded, setShieldExpanded] = useState(false);

  useEffect(() => {
    if (!activeDraftIdHint) return;
    const hit = drafts.find(
      (d) => d.id === activeDraftIdHint || d.recipient.includes(activeDraftIdHint),
    );
    if (hit) {
      setSelectedDraftId(hit.id);
      setPendingSwitchId(null);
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
  const { checkResult, checking, credential, recheck, retry, copy, reset } = useDraftReview(
    project?.id,
    activeDraft,
    draftText,
  );
  const [saving, setSaving] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(
    null,
  );
  const [copied, setCopied] = useState(false);
  const [copiedActionPromptId, setCopiedActionPromptId] = useState<string | null>(null);

  const activeDraftId = activeDraft?.id ?? "";
  const activeDraftContent = activeDraft?.content ?? "";
  useEffect(() => {
    if (!activeDraftId) return;
    setDraftText(activeDraftContent);
    setCopied(false);
    setSaveFeedback(null);
    setPendingSwitchId(null);
    setCopiedActionPromptId(null);
  }, [activeDraftId, activeDraftContent]);

  if (!activeDraft) return <p className="muted-copy">暂无沟通草稿。</p>;

  const isDirty = draftText !== activeDraft.content;
  const violatesPolicy = checkResult ? !checkResult.passed : false;
  // Poka-yoke: lock BOTH Copy and Save on ANY audience violation
  const isLockedByRedline = !credential;
  const currentPaths = {
    ...getProjectNotePaths(project),
    progress:
      findProjectModuleNote(vaultOverview?.notes, project?.id ?? null, "progress")?.path ??
      getProjectNotePaths(project).progress,
  };
  const forbiddenSample = applicableForbiddenTerms[0] ?? "16万打包清干净方案";

  const requestSwitchDraft = (nextId: string) => {
    if (nextId === activeDraft.id) return;
    if (isDirty) {
      setPendingSwitchId(nextId);
      return;
    }
    setSelectedDraftId(nextId);
  };

  const handleSanitize = () => {
    const { sanitized, replacedCount } = sanitizeDraftContent(draftText, [
      ...applicableForbiddenTerms,
      ...(activeDraft.audienceType === "owner" ? ["16万", "十六万", "望桐桥", "7号墩"] : []),
    ]);
    setDraftText(sanitized);
    if (replacedCount > 0) {
      pushToast("success", "已按合规口径自动清理违禁表述，请复核语义后发送");
    } else {
      pushToast("info", "请手动调整高亮违规语句后再保存或复制");
    }
  };

  const handleSave = async () => {
    if (isLockedByRedline) return;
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
            credential,
            recheck,
            draftIdOrRecipient: activeDraft.id,
            newContent: draftText,
          },
        },
        reason: `在线修订「${activeDraft.title}」草稿`,
      });
      reset();
      if (res.policyBlocked) {
        setSaveFeedback({
          kind: "error",
          text: `触碰红线已拦下：${res.violations.join("；")}`,
        });
        pushToast("error", "触碰沟通红线，未保存");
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
      reset();
      setSaveFeedback({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSaving(false);
    }
  };

  const handleCopy = async () => {
    if (isLockedByRedline) {
      pushToast("error", "草稿触发口径红线拦截，请先清理违禁词再复制外发");
      return;
    }
    try {
      if (!(await copy())) return;
      setCopied(true);
      completeOnboardingStep("copiedSafeDraft");
      pushToast("success", "已通过红线体检并安全复制到剪贴板");
      setCopiedActionPromptId(activeDraft.id);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      reset();
      pushToast("error", "未复制，请重新审核并检查剪贴板权限");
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
            onClick={() => requestSwitchDraft(d.id)}
          >
            <span className="draft-tab-audience">{AUDIENCE_LABELS[d.audienceType]}</span>
            <span className="draft-tab-recipient">{d.recipient}</span>
          </button>
        ))}
      </div>

      {pendingSwitchId && (
        <div className="unsaved-guard-strip" role="alert">
          <span>当前草稿有未保存修改，切换受众将放弃本次编辑。</span>
          <div className="unsaved-guard-actions">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setPendingSwitchId(null)}
            >
              继续编辑
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => {
                setSelectedDraftId(pendingSwitchId);
                setPendingSwitchId(null);
              }}
            >
              放弃并切换
            </button>
          </div>
        </div>
      )}

      {/* Compact 1-Line Expandable Safety Shield */}
      <section
        className={`safety-shield-bar ${isLockedByRedline ? "is-blocked" : "is-safe"}`}
        aria-label="口径安全盾"
      >
        <div className="safety-shield-top">
          <div className="safety-shield-status">
            {isLockedByRedline ? (
              <ShieldAlert size={15} className="shrink-0" aria-hidden="true" />
            ) : (
              <ShieldCheck size={15} className="shrink-0" aria-hidden="true" />
            )}
            <strong className="safety-shield-title">
              {violatesPolicy
                ? `有 ${checkResult?.violations.length ?? 1} 项待核对，暂不能复制或保存`
                : checking
                  ? "红线校验中…"
                  : isLockedByRedline
                    ? "检查失败或已过期，请重新审核"
                    : `红线通过 · ${checkResult?.checkedRules.length ?? 0} 项`}
            </strong>
          </div>

          <div className="safety-shield-actions">
            {isLockedByRedline && !checking && (
              <button type="button" className="btn btn-secondary btn-sm" onClick={retry}>
                重新审核
              </button>
            )}
            {violatesPolicy && checkResult?.checkedRules.length !== 0 && (
              <button type="button" className="btn btn-primary btn-sm" onClick={handleSanitize}>
                <Wand2 size={13} aria-hidden="true" />
                一键清理
              </button>
            )}
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              aria-expanded={shieldExpanded}
              onClick={() => setShieldExpanded((v) => !v)}
            >
              <span>{shieldExpanded ? "收起" : "规则"}</span>
              {shieldExpanded ? (
                <ChevronDown size={13} aria-hidden="true" />
              ) : (
                <ChevronRight size={13} aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        {violatesPolicy && checkResult && checkResult.violations.length > 0 && (
          <ul className="guardrail-violations">
            {checkResult.violations.map((v) => (
              <li key={v}>{v}</li>
            ))}
          </ul>
        )}

        {shieldExpanded && (
          <div className="safety-shield-details">
            {applicableForbiddenTerms.length > 0 && (
              <div className="chip-wrap">
                {applicableForbiddenTerms.map((term) => (
                  <span key={term} className="badge badge-danger">
                    禁提：{term}
                  </span>
                ))}
              </div>
            )}

            {applicableRedlines.length > 0 && (
              <ul className="compact-list">
                {applicableRedlines.map((r) => (
                  <li key={r.id}>{r.rule}</li>
                ))}
              </ul>
            )}

            <div className="shield-sandbox-row">
              <button
                type="button"
                className="text-action-link"
                onClick={() =>
                  setDraftText(
                    `${draftText.trim()}\n（另外关于${forbiddenSample}我们也一并写进来供参考）`,
                  )
                }
              >
                插入违禁词测试拦截
              </button>
            </div>
          </div>
        )}
      </section>

      <div className="draft-editor-plain">
        <div className="draft-editor-header">
          <h4 className="draft-editor-title">{activeDraft.title}</h4>
          {isDirty && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setDraftText(activeDraft.content)}
            >
              <RotateCcw size={13} aria-hidden="true" />
              撤销
            </button>
          )}
        </div>

        <textarea
          className={`draft-textarea ${violatesPolicy ? "is-invalid" : ""}`}
          rows={11}
          aria-label={`编辑发给${activeDraft.recipient}的沟通草稿`}
          onCopy={(e) => {
            e.preventDefault();
            if (!isLockedByRedline) void handleCopy();
          }}
          onCut={(e) => e.preventDefault()}
          onDragStart={(e) => e.preventDefault()}
          value={draftText}
          onChange={(e) => {
            setCopied(false);
            setSaveFeedback(null);
            setDraftText(e.target.value);
          }}
        />

        {project && (
          <details>
            <summary>
              {copiedActionPromptId ? "已复制，联系后再记录" : "关联待办或记录联系"}
            </summary>
            {actions
              .filter((a) => !a.completed && (!a.binding || a.binding.draftId === activeDraft.id))
              .map((a) => (
                <div key={a.id}>
                  {a.title} · {a.targetParty}
                  <FollowUp
                    projectId={project.id}
                    action={a}
                    draftId={a.binding ? undefined : activeDraft.id}
                  />
                </div>
              ))}
          </details>
        )}

        <div className="draft-footer">
          <div className="draft-footer-meta">
            <span className="num-tabular">{draftText.length} 字</span>
            {isDirty && <span className="badge badge-warn">未保存</span>}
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
              disabled={isLockedByRedline}
              title={isLockedByRedline ? "请先清理违禁词通过安全盾体检后再复制" : "安全复制草稿"}
              onClick={() => void handleCopy()}
            >
              {copied ? (
                <Check size={13} aria-hidden="true" />
              ) : (
                <ClipboardCopy size={13} aria-hidden="true" />
              )}
              {isLockedByRedline ? "红线锁定" : copied ? "已安全复制" : "安全复制"}
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={saving || isLockedByRedline || !isDirty}
              title={isLockedByRedline ? "触发口径红线拦截，无法保存" : "保存修订至项目档案"}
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

export function ProjectVaultView() {
  const {
    project,
    projectsList,
    vaultOverview,
    projectsSubView,
    projectTab,
    setProjectsSubView,
    setProjectTab,
    openDraftForRecipient,
    openProjectDetail,
    openPeopleGraphForProject,
    openAgentFloat,
    submitArchiveInput,
    focusEvidenceQuote,
    getTruthCard,
    getStakeholderCard,
    getTechCard,
    getRoadmapCard,
    getDraftsCard,
    toggleActionItem,
    jumpToPerson,
    completeOnboardingStep,
    setActiveNav,
  } = useWorkspaceStore();

  const [moreOpen, setMoreOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [expandedSnapId, setExpandedSnapId] = useState<string | null>(null);
  const [expandedRowIds, setExpandedRowIds] = useState<Set<string>>(() => new Set());
  const [showCompletedActions, setShowCompletedActions] = useState(false);
  const [showAllChanges, setShowAllChanges] = useState(false);
  const [showAllRedlines, setShowAllRedlines] = useState(false);
  const [loadingDemoTranscript, setLoadingDemoTranscript] = useState(false);
  const moreWrapRef = useRef<HTMLDivElement | null>(null);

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
    setShowCompletedActions(false);
    setShowAllChanges(false);
    setShowAllRedlines(false);
  }, [currentProjectId]);

  // Mark Quest #1 complete when opening any project overview
  useEffect(() => {
    if (projectsSubView === "detail" && project?.id) {
      completeOnboardingStep("inspectedProgress");
    }
  }, [projectsSubView, project?.id, completeOnboardingStep]);

  const people = vaultOverview?.people ?? [];
  const snapshots = vaultOverview?.snapshots ?? [];

  const truth = getTruthCard()?.payload;
  const stakeholder = getStakeholderCard()?.payload;
  const tech = getTechCard()?.payload;
  const roadmap = getRoadmapCard()?.payload;
  const drafts = getDraftsCard()?.payload;

  const ownerForbiddenTerms = useMemo(() => {
    const terms = (stakeholder?.communicationRedlines ?? [])
      .filter((r) => r.targetAudience === "owner" || r.targetAudience === "all")
      .flatMap((r) => r.mustNotMention);
    return Array.from(new Set(terms));
  }, [stakeholder]);

  const actions = roadmap?.actions ?? [];
  const materialCount = vaultOverview?.materials.length ?? 0;
  const completedActionsCount = actions.filter((a) => a.completed).length;

  const progress = useMemo(
    () =>
      computeProjectProgress({
        stageText: truth?.projectStage || project?.currentStage || "",
        materialCount,
        totalActions: actions.length,
        completedActions: completedActionsCount,
      }),
    [
      truth?.projectStage,
      project?.currentStage,
      materialCount,
      actions.length,
      completedActionsCount,
    ],
  );

  if (projectsSubView === "list") {
    return <ProjectsDirectoryView />;
  }

  const normalizedTab =
    projectTab === "progress"
      ? "progress"
      : projectTab === "drafts"
        ? "drafts"
        : projectTab === "knowledge" ||
            projectTab === "verify" ||
            projectTab === "boundary" ||
            projectTab === "materials"
          ? "knowledge"
          : "overview";

  const isEmptyProject =
    materialCount === 0 &&
    (truth?.conflicts.length ?? 0) === 0 &&
    (tech?.capabilityItems.length ?? 0) === 0 &&
    actions.length === 0;

  const draftCount = drafts?.drafts.length ?? 0;

  const toggleRow = (rowId: string) => {
    setExpandedRowIds((prev) => {
      const next = new Set(prev);
      if (next.has(rowId)) next.delete(rowId);
      else next.add(rowId);
      return next;
    });
  };

  const handleLoadDemoVisit = async () => {
    setLoadingDemoTranscript(true);
    try {
      await submitArchiveInput({
        message: DEMO_SAMPLE_VISIT_TRANSCRIPT,
      });
      setActiveNav("chat");
    } finally {
      setLoadingDemoTranscript(false);
    }
  };

  const shellWidthClass = normalizedTab === "knowledge" ? "is-ide" : "is-narrow";

  const renderOverview = () => {
    if (isEmptyProject) {
      return (
        <div className="doc-paper">
          <div className="empty-state-panel">
            <p className="empty-state-title">1/5 初次摸底 · 等待首份材料</p>
            <p className="muted-copy">导入录音、微信记录或表格后，自动生成进度、卡点与合规草稿。</p>
            <div className="empty-state-actions">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={loadingDemoTranscript}
                onClick={() => void handleLoadDemoVisit()}
              >
                <Play size={13} aria-hidden="true" />
                {loadingDemoTranscript ? "载入中…" : "载入模拟记录"}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setActiveNav("chat")}
              >
                <Sparkles size={14} aria-hidden="true" />去 Agent 导入
              </button>
            </div>
          </div>
        </div>
      );
    }

    const pendingActions = actions.filter((a) => !a.completed);
    const completedActions = actions.filter((a) => a.completed);
    const topAction = firstAction(actions);
    const remainingPendingActions = topAction
      ? pendingActions.filter((a) => a.id !== topAction.id)
      : pendingActions;
    const draftItems = drafts?.drafts ?? [];
    const topActionDraft = topAction ? matchDraftForAction(topAction, draftItems) : null;

    const conflicts = [...(truth?.conflicts ?? [])].sort((a, b) =>
      a.severity === b.severity ? 0 : a.severity === "high" ? -1 : 1,
    );
    const crossNoise = truth?.crossProjectNoise ?? [];
    const changeItems = [
      ...conflicts.map((c) => ({
        id: `cf-${c.id}`,
        severity: c.severity === "high" ? ("danger" as const) : ("warn" as const),
        title: c.field,
        summary: c.newValue,
        detailLabel: "原说法",
        detailText: c.oldValue,
        evidence: c.evidence[0],
        otherProj: null as ProjectDTO | null,
      })),
      ...crossNoise.map((n) => ({
        id: `ns-${n.id}`,
        severity: "warn" as const,
        title: n.title,
        summary: `归属 ${n.relatedProject}`,
        detailLabel: "处理",
        detailText: n.actionNote,
        evidence: n.evidence[0],
        otherProj: matchOtherProject(`${n.relatedProject} ${n.title}`, projectsList, project?.id),
      })),
    ];
    const visibleChanges = showAllChanges ? changeItems : changeItems.slice(0, 3);
    const hiddenChangeCount = Math.max(0, changeItems.length - 3);
    const visibleRedlines = showAllRedlines ? ownerForbiddenTerms : ownerForbiddenTerms.slice(0, 4);
    const hiddenRedlineCount = Math.max(0, ownerForbiddenTerms.length - 4);
    const stakeholders = stakeholder?.stakeholders.length
      ? stakeholder.stakeholders
      : people.filter((p) => p.roleType !== "sales").map((p) => ({ ...p, speakerAlias: "" }));

    return (
      <div className="doc-paper">
        {/* 1. Ultra-Scannable Progress & KPI Bar */}
        <DecisionProgress
          data={
            vaultOverview?.project.id === currentProjectId
              ? vaultOverview?.decisionProgress
              : undefined
          }
        />
        <section className="paper-section progress-hero-section">
          <div className="progress-compact-head">
            <ol className="pipeline-stepper-compact" aria-label="销售推进五阶段进度">
              {PIPELINE_STAGES.map((stage) => {
                const isDone = stage.index < progress.stageIndex;
                const isActive = stage.index === progress.stageIndex;
                return (
                  <li
                    key={stage.index}
                    className={`pipeline-pill ${isDone ? "is-done" : ""} ${
                      isActive ? "is-active" : ""
                    }`}
                  >
                    <span className="pipeline-pill-dot" aria-hidden="true">
                      {isDone ? <Check size={10} /> : stage.index}
                    </span>
                    <span>{stage.label}</span>
                  </li>
                );
              })}
            </ol>

            <div className="overview-kpi-strip num-tabular">
              <div className="overview-kpi">
                <strong>
                  <AnimatedNumber value={progress.readinessPct} suffix="%" />
                </strong>
                <span>就绪</span>
              </div>
              <div className="overview-kpi">
                <strong>
                  <AnimatedNumber value={pendingActions.length} />
                </strong>
                <span>待办</span>
              </div>
              <div className={`overview-kpi ${conflicts.length > 0 ? "is-danger" : ""}`}>
                <strong>
                  <AnimatedNumber value={conflicts.length} />
                </strong>
                <span>冲突</span>
              </div>
            </div>
          </div>

          <div className="readiness-track" aria-hidden="true">
            <motion.div
              className="readiness-fill"
              initial={false}
              animate={{ width: `${progress.readinessPct}%` }}
              transition={{ duration: 0.42, ease: EASE_OUT }}
            />
          </div>

          <div className="overview-progress-foot">
            <span className="overview-unlock-hint">{progress.unlockHint}</span>
            <button
              type="button"
              className="overview-inline-link"
              onClick={() => setProjectTab("progress")}
            >
              详细进度
              <ArrowRight size={13} aria-hidden="true" />
            </button>
          </div>
        </section>

        {/* 2. Focus Card: Next Best Action (1-line scannable) */}
        {topAction && (
          <section className="next-action-hero" aria-label="当前最急">
            <div className="next-action-hero-head">
              <div className="next-action-hero-badges">
                <span className="badge badge-danger">优先处理</span>
                <span className="badge badge-neutral">
                  <CalendarClock size={11} aria-hidden="true" />
                  {topAction.deadline}
                </span>
                <span className="muted-copy">{topAction.targetParty}</span>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={!!topAction.follow || !!topAction.reviewReason}
                onClick={() => void toggleActionItem(topAction.id, true)}
              >
                <CheckCircle2 size={14} aria-hidden="true" />
                完成
              </button>
            </div>

            {project && <FollowUp projectId={project.id} action={topAction} />}
            <h3 className="next-action-hero-title">{cleanActionTitle(topAction.title)}</h3>

            <div className="next-action-hero-cta">
              {topActionDraft ? (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => openDraftForRecipient(topActionDraft.id)}
                >
                  <ShieldCheck size={14} aria-hidden="true" />
                  去发草稿
                  <ArrowRight size={13} aria-hidden="true" />
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() =>
                    openAgentFloat({
                      prompt: `请帮我推进当前头号任务：「${cleanActionTitle(topAction.title)}」（截止：${topAction.deadline}），给出一份可直接发送的沟通话术与核查要点。`,
                      autoSend: true,
                    })
                  }
                >
                  <Sparkles size={14} aria-hidden="true" />问 Agent
                </button>
              )}
              {topAction.evidence[0] && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    const ev = topAction.evidence[0];
                    if (ev) void focusEvidenceQuote(ev, topAction.title);
                  }}
                >
                  原话
                  <ArrowUpRight size={12} aria-hidden="true" />
                </button>
              )}
            </div>
          </section>
        )}

        {/* 3. Pending Action List (completed collapsed) */}
        {(remainingPendingActions.length > 0 || completedActions.length > 0) && (
          <section className="paper-section">
            <div className="paper-section-head">
              <h2 className="paper-h2">其余待办</h2>
              <span className="section-count num-tabular">
                {pendingActions.length} 待办
                {completedActions.length > 0 ? ` · ${completedActions.length} 已完成` : ""}
              </span>
            </div>

            {remainingPendingActions.length > 0 && (
              <div className="compact-list-rows">
                {remainingPendingActions.map((action) => {
                  const rowId = `act-${action.id}`;
                  const expanded = expandedRowIds.has(rowId);
                  const linkedOtherProj = matchOtherProject(
                    `${action.title} ${action.targetParty}`,
                    projectsList,
                    project?.id,
                  );
                  const matchedDraft = matchDraftForAction(action, draftItems);
                  const firstEvidence = action.evidence[0];

                  return (
                    <div
                      key={action.id}
                      className={`compact-expand-row ${expanded ? "is-open" : ""}`}
                    >
                      <div className="compact-row-bar">
                        <input
                          type="checkbox"
                          className="compact-row-check"
                          disabled={!!action.follow || !!action.reviewReason}
                          checked={action.completed}
                          aria-label={`完成待办：${cleanActionTitle(action.title)}`}
                          onChange={(e) => void toggleActionItem(action.id, e.target.checked)}
                        />
                        <button
                          type="button"
                          className="compact-row-trigger"
                          aria-expanded={expanded}
                          onClick={() => toggleRow(rowId)}
                        >
                          {action.category === "cross_project" && (
                            <span className="badge badge-warn shrink-0">串台</span>
                          )}
                          <span className="compact-row-title">
                            {cleanActionTitle(action.title)}
                          </span>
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
                          {project && <FollowUp projectId={project.id} action={action} />}
                          <span className="action-item-meta">
                            <WikilinkText text={`[[${action.owner}]]`} /> → {action.targetParty}
                          </span>
                          {(matchedDraft || linkedOtherProj || firstEvidence) && (
                            <div className="evidence-link-row">
                              {matchedDraft && (
                                <button
                                  type="button"
                                  className="anchor-jump-btn"
                                  onClick={() => openDraftForRecipient(matchedDraft.id)}
                                >
                                  <span>草稿</span>
                                  <ArrowRight size={12} aria-hidden="true" />
                                </button>
                              )}
                              {linkedOtherProj && (
                                <button
                                  type="button"
                                  className="anchor-jump-btn"
                                  onClick={() =>
                                    void openProjectDetail(linkedOtherProj.id, "overview")
                                  }
                                >
                                  <span>{linkedOtherProj.code}</span>
                                  <ArrowUpRight size={12} aria-hidden="true" />
                                </button>
                              )}
                              {firstEvidence && (
                                <button
                                  type="button"
                                  className="anchor-jump-btn"
                                  onClick={() =>
                                    void focusEvidenceQuote(firstEvidence, action.title)
                                  }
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
              </div>
            )}

            {completedActions.length > 0 && (
              <div className="completed-toggle-wrap">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  aria-expanded={showCompletedActions}
                  onClick={() => setShowCompletedActions((v) => !v)}
                >
                  {showCompletedActions ? (
                    <ChevronDown size={13} aria-hidden="true" />
                  ) : (
                    <ChevronRight size={13} aria-hidden="true" />
                  )}
                  已完成 ({completedActions.length})
                </button>

                {showCompletedActions && (
                  <div className="compact-list-rows">
                    {completedActions.map((action) => (
                      <div key={action.id} className="compact-expand-row is-done">
                        <div className="compact-row-bar">
                          <input
                            type="checkbox"
                            className="compact-row-check"
                            checked={action.completed}
                            aria-label={`重新打开：${cleanActionTitle(action.title)}`}
                            onChange={(e) => void toggleActionItem(action.id, e.target.checked)}
                          />
                          <span className="compact-row-title">
                            {cleanActionTitle(action.title)}
                          </span>
                          <span className="muted-copy shrink-0">{action.deadline}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        {/* 5. Simplified Key Changes & Redlines (Low Visual Density) */}
        {truth && (
          <section className="paper-section">
            <div className="paper-section-head">
              <h2 className="paper-h2">重点变化与红线</h2>
              {changeItems.length > 0 && (
                <span className="section-count num-tabular">{changeItems.length} 项</span>
              )}
            </div>

            {(ownerForbiddenTerms.length > 0 || truth.budgetStatus) && (
              <div className="overview-redline-strip">
                {ownerForbiddenTerms.length > 0 && (
                  <div className="overview-redline-line">
                    <ShieldAlert
                      size={13}
                      className="overview-redline-icon shrink-0"
                      aria-hidden="true"
                    />
                    <span className="overview-redline-label shrink-0">对业主禁提：</span>
                    <div className="overview-redline-tags">
                      {visibleRedlines.map((term) => (
                        <span key={term} className="overview-redline-tag">
                          {term}
                        </span>
                      ))}
                      {hiddenRedlineCount > 0 && (
                        <button
                          type="button"
                          className="overview-redline-more"
                          onClick={() => setShowAllRedlines((v) => !v)}
                        >
                          {showAllRedlines ? "收起" : `+${hiddenRedlineCount}`}
                        </button>
                      )}
                    </div>
                  </div>
                )}
                {truth.budgetStatus && (
                  <p className="overview-budget-line">
                    <span className="overview-budget-label">预算口径：</span>
                    <span>{truth.budgetStatus}</span>
                  </p>
                )}
              </div>
            )}

            {changeItems.length > 0 && (
              <ul className="overview-change-list">
                {visibleChanges.map((item) => {
                  const expanded = expandedRowIds.has(item.id);
                  return (
                    <li
                      key={item.id}
                      className={`overview-change-item ${expanded ? "is-open" : ""}`}
                    >
                      <div className="overview-change-row">
                        <button
                          type="button"
                          className="overview-change-trigger"
                          aria-expanded={expanded}
                          onClick={() => toggleRow(item.id)}
                        >
                          <span
                            className={`change-dot ${
                              item.severity === "danger" ? "is-danger" : "is-warn"
                            }`}
                            aria-hidden="true"
                          />
                          <span className="overview-change-text">
                            <strong>{item.title}</strong>：{item.summary}
                          </span>
                        </button>
                        <div className="overview-change-actions">
                          {item.otherProj && (
                            <button
                              type="button"
                              className="anchor-jump-btn shrink-0"
                              onClick={() => {
                                if (item.otherProj) {
                                  void openProjectDetail(item.otherProj.id, "overview");
                                }
                              }}
                            >
                              <span>{item.otherProj.code}</span>
                              <ArrowUpRight size={11} aria-hidden="true" />
                            </button>
                          )}
                          {item.evidence && (
                            <button
                              type="button"
                              className="anchor-jump-btn shrink-0"
                              onClick={() => {
                                if (item.evidence) {
                                  void focusEvidenceQuote(item.evidence, item.title);
                                }
                              }}
                            >
                              <span>原话</span>
                              <ArrowUpRight size={11} aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </div>
                      {expanded && (
                        <p className="overview-change-detail">
                          {item.detailLabel}：{item.detailText}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}

            {hiddenChangeCount > 0 && (
              <button
                type="button"
                className="overview-expand-btn"
                onClick={() => setShowAllChanges((v) => !v)}
              >
                {showAllChanges ? "收起" : `展开其余 ${hiddenChangeCount} 项`}
              </button>
            )}
          </section>
        )}

        {/* 6. Stakeholders Compact Roster + Collapsed Decision Chain */}
        <section className="paper-section">
          <div className="paper-section-head">
            <h2 className="paper-h2">相关人员</h2>
            <div className="progress-head-badges">
              <span className="section-count num-tabular">{stakeholders.length} 人</span>
              {project?.id && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => void openPeopleGraphForProject(project.id)}
                >
                  <Network size={13} aria-hidden="true" />
                  关系网
                </button>
              )}
            </div>
          </div>

          {stakeholders.length === 0 ? (
            <p className="muted-copy">还没识别到相关人员。</p>
          ) : (
            <div className="stakeholder-roster-list">
              {stakeholders.map((st) => {
                const matchedGlobal = people.find(
                  (gp) =>
                    st.name.includes(gp.name) ||
                    gp.name.includes(st.name) ||
                    gp.aliases.includes(st.name),
                );
                const matchedDraft = draftItems.find((d) => d.recipient.includes(st.name));

                return (
                  <div key={st.id} className="stakeholder-roster-row is-compact">
                    <button
                      type="button"
                      className="stakeholder-roster-main"
                      onClick={() => void jumpToPerson(matchedGlobal?.id ?? st.name)}
                    >
                      <div className="stakeholder-roster-top">
                        {matchedGlobal?.hasRedlineAlert && (
                          <span className="dot-indicator dot-red" aria-hidden="true" />
                        )}
                        <strong className="stakeholder-roster-name">{st.name}</strong>
                        <span className={`badge ${roleBadgeClass(st.roleType)}`}>
                          {ROLE_LABELS[st.roleType]}
                        </span>
                        {matchedGlobal?.hasUnreadUpdate && (
                          <span className="badge badge-unread-solid">
                            <span className="unread-pulse-dot-white" aria-hidden="true" />
                            新信息
                          </span>
                        )}
                        <span className="stakeholder-roster-org">{st.org}</span>
                      </div>
                    </button>

                    {matchedDraft && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm shrink-0 stakeholder-draft-btn"
                        onClick={() => openDraftForRecipient(matchedDraft.id)}
                      >
                        草稿
                        <ArrowRight size={12} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {currentProjectId && vaultOverview?.project.id === currentProjectId && (
            <DecisionChainView
              key={`${currentProjectId}:${vaultOverview.currentRevisionId}`}
              projectId={currentProjectId}
            />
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
            key={project?.id}
            drafts={draftItems}
            redlines={stakeholder?.communicationRedlines ?? []}
            actions={actions}
          />
        ) : (
          <div className="empty-state-panel">
            <p className="empty-state-title">暂无隔离沟通草稿</p>
            <p className="muted-copy">
              前往 Agent 导入拜访材料后，会自动按业主、渠道代理和内部团队生成通过安全盾体检的草稿。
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
                <span>项目</span>
              </button>
              <span className="project-switcher-code num-tabular">{project?.code}</span>
              <span className="badge badge-owner num-tabular">
                {progress.stageIndex}/5 {progress.stageLabel}
              </span>
            </div>

            <div className="project-detail-actions">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => openAgentFloat()}
              >
                <Sparkles size={13} aria-hidden="true" />问 Agent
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

                <AnimatedPopover open={moreOpen} className="more-menu-popover" origin="top right">
                  <button
                    type="button"
                    className="more-menu-item"
                    onClick={() => {
                      setMoreOpen(false);
                      setProjectTab("progress");
                    }}
                  >
                    <CalendarClock size={14} aria-hidden="true" />
                    <span>查看详细进度</span>
                  </button>
                  <button
                    type="button"
                    className="more-menu-item"
                    onClick={() => {
                      setMoreOpen(false);
                      setProjectTab("knowledge");
                    }}
                  >
                    <BookOpen size={14} aria-hidden="true" />
                    <span>打开知识库源文件</span>
                  </button>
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
                </AnimatedPopover>
              </div>
            </div>
          </div>

          <h1 className="project-detail-title">{project?.name}</h1>

          {project && (
            <div className="project-submeta-row">
              <div className="project-submeta-text">
                <span>{project.ownerOrg || "业主待补"}</span>
                <span>·</span>
                <span>{project.channelOrg ? `代理 ${project.channelOrg}` : "直签"}</span>
                {project.salesRep && (
                  <>
                    <span>·</span>
                    <span>{project.salesRep}</span>
                  </>
                )}
              </div>
            </div>
          )}

          <nav className="vault-module-bar is-detail" aria-label="项目详情视图">
            <button
              type="button"
              className={`vault-module-tab ${normalizedTab === "overview" ? "active" : ""}`}
              onClick={() => setProjectTab("overview")}
            >
              概览
              {normalizedTab === "overview" && (
                <motion.span
                  layoutId="vault-tab-indicator"
                  className="vault-tab-indicator"
                  transition={SPRING_PILL}
                  aria-hidden="true"
                />
              )}
            </button>
            <button
              type="button"
              className={`vault-module-tab ${normalizedTab === "progress" ? "active" : ""}`}
              onClick={() => setProjectTab("progress")}
            >
              详细进度
              {normalizedTab === "progress" && (
                <motion.span
                  layoutId="vault-tab-indicator"
                  className="vault-tab-indicator"
                  transition={SPRING_PILL}
                  aria-hidden="true"
                />
              )}
            </button>
            <button
              type="button"
              className={`vault-module-tab ${normalizedTab === "knowledge" ? "active" : ""}`}
              onClick={() => setProjectTab("knowledge")}
            >
              知识库
              {materialCount > 0 && <span className="tab-count num-tabular">{materialCount}</span>}
              {normalizedTab === "knowledge" && (
                <motion.span
                  layoutId="vault-tab-indicator"
                  className="vault-tab-indicator"
                  transition={SPRING_PILL}
                  aria-hidden="true"
                />
              )}
            </button>
            <button
              type="button"
              className={`vault-module-tab ${normalizedTab === "drafts" ? "active" : ""}`}
              onClick={() => setProjectTab("drafts")}
            >
              草稿
              {draftCount > 0 && <span className="tab-count num-tabular">{draftCount}</span>}
              {normalizedTab === "drafts" && (
                <motion.span
                  layoutId="vault-tab-indicator"
                  className="vault-tab-indicator"
                  transition={SPRING_PILL}
                  aria-hidden="true"
                />
              )}
            </button>
          </nav>
        </header>

        <div className="project-detail-body">
          {normalizedTab === "progress" ? (
            <ProjectTimelineView
              stageIndex={progress.stageIndex}
              readinessPct={progress.readinessPct}
              unlockHint={progress.unlockHint}
            />
          ) : normalizedTab === "knowledge" ? (
            <ProjectKnowledgeIdeView />
          ) : normalizedTab === "drafts" ? (
            renderDraftsTab()
          ) : (
            renderOverview()
          )}
        </div>
      </div>

      <AnimatedModal
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        ariaLabel="变更历史"
        dismissLabel="关闭变更历史"
      >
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
                            <AlertTriangle size={11} aria-hidden="true" />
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
                    <AnimatedCollapse open={expanded}>
                      <div className="snapshot-diff-body">
                        {snap.diffSummary.length > 0 ? (
                          snap.diffSummary.map((d) => (
                            <div key={d.cardType} className="snapshot-diff-row">
                              <strong>{d.cardTitle}</strong>
                              <span className="muted-copy">{d.summary}</span>
                            </div>
                          ))
                        ) : (
                          <p className="muted-copy">初始版本。</p>
                        )}
                      </div>
                    </AnimatedCollapse>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </AnimatedModal>
    </div>
  );
}
