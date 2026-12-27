import type {
  ActionRoadmapPayload,
  EvidenceQuote,
  IsolatedDraftItem,
  PersonRoleType,
  StakeholderProtocolPayload,
  VaultNoteMeta,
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
  FileCode2,
  History,
  LayoutList,
  MapPin,
  MoreHorizontal,
  Network,
  PencilLine,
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
import { useEffect, useMemo, useRef, useState } from "react";
import { patchVaultNote } from "../lib/api";
import {
  DEMO_SAMPLE_VISIT_TRANSCRIPT,
  PIPELINE_STAGES,
  cleanActionTitle,
  computeProjectProgress,
  parseTimelineMilestones,
  sanitizeDraftContent,
} from "../lib/projectProgress";
import { getProjectSalesKnowledge } from "../lib/salesKnowledgeBriefing";
import { useDraftReview } from "../lib/useDraftReview";
import {
  DEFAULT_PROJECT_ID,
  type ProjectDTO,
  findProjectModuleNote,
  getProjectNotePaths,
  useWorkspaceStore,
} from "../store/useWorkspaceStore";
import { DecisionChainView } from "./DecisionChainView";
import { OnboardingQuestBar } from "./OnboardingQuestBar";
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

function matchDraftForAction(
  action: ActionRoadmapPayload["actions"][number],
  drafts: IsolatedDraftItem[],
): IsolatedDraftItem | null {
  const hay = `${action.targetParty} ${action.title}`;
  for (const d of drafts) {
    const recipientName = d.recipient.split(/[（(/]/)[0]?.trim() ?? "";
    if (recipientName.length >= 2 && hay.includes(recipientName)) {
      return d;
    }
  }
  if (action.category === "owner_delivery") {
    return drafts.find((d) => d.audienceType === "owner") ?? null;
  }
  if (action.category === "channel_sync") {
    return drafts.find((d) => d.audienceType === "channel_partner") ?? null;
  }
  if (action.category === "internal_align") {
    return drafts.find((d) => d.audienceType.startsWith("internal_")) ?? null;
  }
  return null;
}

function matchPendingActionForDraft(
  draft: IsolatedDraftItem,
  actions: ActionRoadmapPayload["actions"],
): ActionRoadmapPayload["actions"][number] | null {
  const pending = actions.filter((a) => !a.completed);
  const recipientName = draft.recipient.split(/[（(/]/)[0]?.trim() ?? "";
  if (recipientName.length >= 2) {
    const direct = pending.find(
      (a) => a.targetParty.includes(recipientName) || a.title.includes(recipientName),
    );
    if (direct) return direct;
  }
  if (draft.audienceType === "owner") {
    return pending.find((a) => a.category === "owner_delivery") ?? null;
  }
  if (draft.audienceType === "channel_partner") {
    return pending.find((a) => a.category === "channel_sync") ?? null;
  }
  if (draft.audienceType.startsWith("internal_")) {
    return pending.find((a) => a.category === "internal_align") ?? null;
  }
  return null;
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

interface ResolvedParamUndo {
  id: string;
  projectId: string;
  paramName: string;
  whyCritical: string;
  askWhom: string;
  blockingStep: string;
  confirmedValue?: string;
}

function ProjectsDirectoryView() {
  const { projectsList, openProjectDetail, setShowCreateProjectModal } = useWorkspaceStore();

  return (
    <div className="projects-dir-scroll">
      <div className="projects-dir-shell">
        <header className="projects-dir-header">
          <div className="projects-dir-heading">
            <h1 className="projects-dir-title">项目</h1>
            <span className="section-count num-tabular">{projectsList.length} 个进行中</span>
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

        <OnboardingQuestBar />

        <div className="projects-dir-list">
          {projectsList.map((item) => {
            const stats = item.stats;
            const hasMaterials = (stats?.materialCount ?? 0) > 0;
            const missingCount = stats?.missingParamCount ?? stats?.blockerCount ?? 0;
            const highConflictCount = stats?.highConflictCount ?? 0;
            const stageIndex = stats?.stageIndex ?? (hasMaterials ? 2 : 1);
            const stageLabel = stats?.stageLabel ?? (hasMaterials ? "纠偏补参" : "初次摸底");
            const readinessPct = stats?.readinessPct ?? (hasMaterials ? 24 : 10);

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
                    <span className="badge badge-owner num-tabular">
                      第 {stageIndex}/5 关 · {stageLabel}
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
                  <span className="project-dir-enter">
                    <span>进入推进</span>
                    <ArrowRight size={14} aria-hidden="true" />
                  </span>
                </div>

                <h2 className="project-dir-name">{item.name}</h2>

                <p className="project-dir-org">
                  {item.ownerOrg || "业主待补充"}
                  {item.channelOrg ? ` · 代理：${item.channelOrg}（双层隔离）` : " · 业主直签"}
                </p>

                {/* Mini 5-Stage Progress Meter */}
                <div className="dir-stage-meter" aria-label={`项目推进进度 ${readinessPct}%`}>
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
                  <span className="dir-stage-pct num-tabular">{readinessPct}%</span>
                </div>

                {hasMaterials && stats?.nextActionTitle && (
                  <div className="dir-next-action">
                    <span className="dir-next-label">下一步</span>
                    <span className="dir-next-text">{cleanActionTitle(stats.nextActionTitle)}</span>
                  </div>
                )}

                <div className="project-dir-foot">
                  {hasMaterials ? (
                    <div className="project-dir-counters num-tabular">
                      <span>待办 {stats?.pendingActionCount ?? 0}</span>
                      <span className="project-dir-sep" aria-hidden="true">
                        ·
                      </span>
                      <span className={missingCount > 0 ? "is-warn" : ""}>
                        待补参数 {missingCount}
                      </span>
                      {highConflictCount > 0 && (
                        <>
                          <span className="project-dir-sep" aria-hidden="true">
                            ·
                          </span>
                          <span className="is-danger">关键冲突 {highConflictCount}</span>
                        </>
                      )}
                      <span className="project-dir-sep" aria-hidden="true">
                        ·
                      </span>
                      <span>材料 {stats?.materialCount ?? 0}</span>
                    </div>
                  ) : (
                    <span className="project-dir-empty-hint">
                      空项目 · 进入后可一键载入模拟拜访记录试玩或导入真实材料
                    </span>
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
    toggleActionItem,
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
  const matchedPendingAction = matchPendingActionForDraft(activeDraft, actions);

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
      if (matchedPendingAction) {
        setCopiedActionPromptId(matchedPendingAction.id);
      }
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
              <ShieldAlert size={16} className="shrink-0" aria-hidden="true" />
            ) : (
              <ShieldCheck size={16} className="shrink-0" aria-hidden="true" />
            )}
            <div className="safety-shield-copy">
              <strong>
                {violatesPolicy
                  ? `审核未通过 · ${checkResult?.violations.length ?? 1} 项需处理（已锁定复制与保存）`
                  : checking
                    ? "口径安全盾正在实时体检…"
                    : isLockedByRedline
                      ? "审核未通过或已过期，已锁定复制与保存"
                      : `口径安全盾已守护 · 通过 ${checkResult?.checkedRules.length ?? 0} 项红线检验`}
              </strong>
              {!violatesPolicy && applicableRedlines.length > 0 && (
                <span className="safety-shield-meta">
                  适用 {applicableRedlines.length} 条{AUDIENCE_LABELS[activeDraft.audienceType]}规则
                  {applicableForbiddenTerms.length > 0
                    ? ` · 监控 ${applicableForbiddenTerms.length} 个禁用词`
                    : ""}
                </span>
              )}
            </div>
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
                一键清理违禁词
              </button>
            )}
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              aria-expanded={shieldExpanded}
              onClick={() => setShieldExpanded((v) => !v)}
            >
              <span>{shieldExpanded ? "收起规则" : "查看规则"}</span>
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
            {applicableRedlines.length > 0 ? (
              <ul className="compact-list">
                {applicableRedlines.map((r) => (
                  <li key={r.id}>{r.rule}</li>
                ))}
              </ul>
            ) : (
              <p className="muted-copy">当前受众执行沧汀通用产品与研发边界红线校验。</p>
            )}

            {applicableForbiddenTerms.length > 0 && (
              <div className="chip-wrap">
                {applicableForbiddenTerms.map((term) => (
                  <span key={term} className="badge badge-danger">
                    禁提：{term}
                  </span>
                ))}
              </div>
            )}

            <div className="shield-sandbox-row">
              <span className="muted-copy">想验证防呆拦截是否生效？</span>
              <button
                type="button"
                className="text-action-link"
                onClick={() =>
                  setDraftText(
                    `${draftText.trim()}\n（另外关于${forbiddenSample}我们也一并写进来供参考）`,
                  )
                }
              >
                插入示例违禁词演练拦截
              </button>
            </div>
          </div>
        )}
      </section>

      <div className="draft-editor-plain">
        <div className="draft-editor-header">
          <div>
            <h4 className="draft-editor-title">{activeDraft.title}</h4>
            <p className="muted-copy">{activeDraft.purpose}</p>
          </div>
          {isDirty && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setDraftText(activeDraft.content)}
            >
              <RotateCcw size={13} aria-hidden="true" />
              撤销未保存修改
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

        {copiedActionPromptId &&
          matchedPendingAction &&
          matchedPendingAction.id === copiedActionPromptId &&
          !matchedPendingAction.completed && (
            <div className="post-copy-closure">
              <span>
                已安全复制！是否顺手勾选关联待办「
                <strong>{cleanActionTitle(matchedPendingAction.title)}</strong>」？
              </span>
              <div className="post-copy-closure-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => {
                    void toggleActionItem(matchedPendingAction.id, true);
                    setCopiedActionPromptId(null);
                    pushToast("success", "已勾选完成关联待办，项目进度已更新");
                  }}
                >
                  <CheckCircle2 size={13} aria-hidden="true" />
                  一键标为已完成
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setCopiedActionPromptId(null)}
                >
                  稍后再勾
                </button>
              </div>
            </div>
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
  const [narrowQuoteModalOpen, setNarrowQuoteModalOpen] = useState(false);
  const [isNarrowScreen, setIsNarrowScreen] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(max-width: 960px)").matches : false,
  );
  const readerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 960px)");
    const onChange = () => setIsNarrowScreen(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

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
    if (isNarrowScreen) {
      setNarrowQuoteModalOpen(true);
    }
    const raf = window.requestAnimationFrame(() => {
      const markEl = document.getElementById("vault-active-anchor");
      if (markEl) {
        markEl.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [focusedAnchor, activeMaterial, isNarrowScreen]);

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
            后，这里会统一汇总冲突、红线、边界与转写纠偏，并支持点击直达原文高亮。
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

  const renderAnchoredContent = (anchorId = "vault-active-anchor") => {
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
          <mark id={anchorId} className="fact-anchor-mark">
            {hit}
          </mark>
          {after}
        </pre>
      );
    }

    return <pre className="raw-dialogue-pre">{content}</pre>;
  };

  return (
    <>
      <div className="facts-split-grid">
        <div className="facts-index-col">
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
                        onClick={() => {
                          void focusEvidenceQuote(firstEvidence, item.title);
                          if (isNarrowScreen) setNarrowQuoteModalOpen(true);
                        }}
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
                              onClick={() => {
                                void focusEvidenceQuote(ev, item.title);
                                if (isNarrowScreen) setNarrowQuoteModalOpen(true);
                              }}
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
            {filteredItems.length === 0 && (
              <p className="muted-copy pad-sm">没有匹配的核查记录。</p>
            )}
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
            {renderAnchoredContent("vault-active-anchor")}
          </div>
        </div>
      </div>

      {/* Narrow-screen immediate Quote Reader Sheet */}
      {isNarrowScreen && narrowQuoteModalOpen && activeMaterial && (
        <div className="backdrop">
          <button
            type="button"
            className="backdrop-dismiss"
            aria-label="关闭原话定位面板"
            onClick={() => setNarrowQuoteModalOpen(false)}
          />
          <dialog open className="modal modal--wide" aria-label="原话溯源定位">
            <div className="overlay-header">
              <div>
                <h2>{activeMaterial.title}</h2>
                <p className="overlay-sub">
                  {focusedAnchor
                    ? cleanFactTitle(focusedAnchor.factTitle)
                    : activeMaterial.sourceAuthor}
                  {focusedAnchor?.lineStart ? ` · 第 ${focusedAnchor.lineStart} 行` : ""}
                </p>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm btn-icon"
                aria-label="关闭"
                onClick={() => setNarrowQuoteModalOpen(false)}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
            <div className="overlay-body">{renderAnchoredContent("vault-modal-anchor")}</div>
          </dialog>
        </div>
      )}
    </>
  );
}

export function ProjectVaultView() {
  const {
    project,
    projectsList,
    vaultOverview,
    projectsSubView,
    projectTab,
    selectedNotePath,
    selectedNoteDetail,
    loadingNoteDetail,
    projectViewMode,
    setProjectsSubView,
    setProjectTab,
    openDraftForRecipient,
    openProjectDetail,
    openPeopleGraphForProject,
    openAgentWithPrompt,
    submitArchiveInput,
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
    completeOnboardingStep,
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
  const [fillingParamId, setFillingParamId] = useState<string | null>(null);
  const [paramValueInput, setParamValueInput] = useState("");
  const [submittingParam, setSubmittingParam] = useState(false);
  const [lastResolvedUndo, setLastResolvedUndo] = useState<ResolvedParamUndo | null>(null);
  const [knowledgeExpanded, setKnowledgeExpanded] = useState(false);
  const [loadingDemoTranscript, setLoadingDemoTranscript] = useState(false);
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
    setFillingParamId(null);
    setParamValueInput("");
    setLastResolvedUndo(null);
    setKnowledgeExpanded(false);
  }, [currentProjectId]);

  // Mark Quest #1 complete when opening any project overview
  useEffect(() => {
    if (projectsSubView === "detail" && project?.id) {
      completeOnboardingStep("inspectedProgress");
    }
  }, [projectsSubView, project?.id, completeOnboardingStep]);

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

  const actions = roadmap?.actions ?? [];
  const missingParams = tech?.missingParameters ?? [];
  const materialCount = vaultOverview?.materials.length ?? 0;
  const completedActionsCount = actions.filter((a) => a.completed).length;

  const progress = useMemo(
    () =>
      computeProjectProgress({
        stageText: truth?.projectStage || project?.currentStage || "",
        materialCount,
        missingCount: missingParams.length,
        totalActions: actions.length,
        completedActions: completedActionsCount,
      }),
    [
      truth?.projectStage,
      project?.currentStage,
      materialCount,
      missingParams.length,
      actions.length,
      completedActionsCount,
    ],
  );

  const milestones = useMemo(
    () => parseTimelineMilestones(truth?.timelineOverview ?? ""),
    [truth?.timelineOverview],
  );

  if (projectsSubView === "list") {
    return <ProjectsDirectoryView />;
  }

  const normalizedTab = projectTab === "verify" ? "materials" : projectTab;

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
    materialCount === 0 &&
    (truth?.conflicts.length ?? 0) === 0 &&
    (tech?.capabilityItems.length ?? 0) === 0 &&
    missingParams.length === 0 &&
    actions.length === 0;

  const draftCount = drafts?.drafts.length ?? 0;
  const capCount = tech?.capabilityItems.length ?? 0;
  const knowledgeCount = (tech?.asrCorrections.length ?? 0) + knowledgeInfo.cards.length;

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

  const handleConfirmMissingParam = async (mp: {
    id: string;
    paramName: string;
    whyCritical: string;
    askWhom: string;
    blockingStep: string;
  }) => {
    setSubmittingParam(true);
    try {
      const confirmedValue = paramValueInput.trim();
      await patchVaultNote({
        projectId: project?.id ?? DEFAULT_PROJECT_ID,
        path: currentPaths.background,
        expectedVersion: vaultOverview?.notes.find((n) => n.path === currentPaths.background)
          ?.version,
        structuredPatch: {
          resolveMissingParam: { id: mp.id, paramName: mp.paramName, confirmedValue },
        },
        reason: confirmedValue
          ? `补齐关键参数「${mp.paramName}」：${confirmedValue}`
          : `标记关键参数「${mp.paramName}」已确认`,
      });

      setFillingParamId(null);
      setParamValueInput("");
      setLastResolvedUndo({
        id: mp.id,
        projectId: project?.id ?? DEFAULT_PROJECT_ID,
        paramName: mp.paramName,
        whyCritical: mp.whyCritical,
        askWhom: mp.askWhom,
        blockingStep: mp.blockingStep,
        confirmedValue: confirmedValue || undefined,
      });
      completeOnboardingStep("resolvedParam");
      pushToast(
        "success",
        confirmedValue
          ? `已补齐「${mp.paramName}」：${confirmedValue}，进度条已更新`
          : `已确认「${mp.paramName}」，进度条已更新`,
      );
      await Promise.all([
        loadProjectsList(),
        loadProject(project?.id ?? DEFAULT_PROJECT_ID),
        loadVaultOverview(project?.id ?? DEFAULT_PROJECT_ID),
        selectVaultNote(currentPaths.background, "structured"),
      ]);
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "补齐参数失败");
    } finally {
      setSubmittingParam(false);
    }
  };

  const handleUndoResolvedParam = async () => {
    if (!lastResolvedUndo || lastResolvedUndo.projectId !== project?.id) return;
    const item = lastResolvedUndo;
    setLastResolvedUndo(null);
    try {
      await patchVaultNote({
        projectId: project?.id ?? DEFAULT_PROJECT_ID,
        path: currentPaths.background,
        expectedVersion: vaultOverview?.notes.find((n) => n.path === currentPaths.background)
          ?.version,
        structuredPatch: {
          upsertMissingParam: {
            id: item.id,
            paramName: item.paramName,
            whyCritical: item.whyCritical,
            askWhom: item.askWhom,
            blockingStep: item.blockingStep,
          },
        },
        reason: `撤销恢复待补参数「${item.paramName}」`,
      });
      pushToast("info", `已恢复待补参数「${item.paramName}」`);
      await Promise.all([
        loadProjectsList(),
        loadProject(project?.id ?? DEFAULT_PROJECT_ID),
        loadVaultOverview(project?.id ?? DEFAULT_PROJECT_ID),
        selectVaultNote(currentPaths.background, "structured"),
      ]);
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "撤销失败");
    }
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

  const shellWidthClass =
    !isMarkdownMode && normalizedTab === "materials" ? "is-wide" : "is-narrow";
  const requestedPath =
    normalizedTab === "materials"
      ? currentPaths.facts
      : normalizedTab === "drafts"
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
            <p className="empty-state-title">第 1/5 关：初次摸底 — 等待首份拜访材料</p>
            <p className="muted-copy">
              把录音转写、需求表格或微信聊天记录交给
              Agent，系统会自动提炼项目进度、能力边界、缺失参数、干系人关系与分口径防呆草稿。
            </p>
            <div className="empty-state-actions">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={loadingDemoTranscript}
                onClick={() => void handleLoadDemoVisit()}
              >
                <Play size={13} aria-hidden="true" />
                {loadingDemoTranscript ? "正在载入模拟记录…" : "一键载入模拟拜访记录试玩"}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setActiveNav("chat")}
              >
                <Sparkles size={14} aria-hidden="true" />去 Agent 粘贴真实材料
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setProjectTab("boundary")}
              >
                先看 S2 能力边界
                <ArrowRight size={13} aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      );
    }

    const pendingActions = actions.filter((a) => !a.completed);
    const urgencyRank = { urgent: 0, high: 1, normal: 2 } as const;
    const topAction = [...pendingActions].sort(
      (a, b) => (urgencyRank[a.urgency] ?? 2) - (urgencyRank[b.urgency] ?? 2),
    )[0];
    const draftItems = drafts?.drafts ?? [];
    const topActionDraft = topAction ? matchDraftForAction(topAction, draftItems) : null;

    const conflicts = truth?.conflicts ?? [];
    const crossNoise = truth?.crossProjectNoise ?? [];
    const stakeholders = stakeholder?.stakeholders.length
      ? stakeholder.stakeholders
      : people.filter((p) => p.roleType !== "sales").map((p) => ({ ...p, speakerAlias: "" }));
    const redlines = stakeholder?.communicationRedlines ?? [];

    return (
      <div className="doc-paper">
        <OnboardingQuestBar compact />

        {/* 1. 3-Second Progress Dashboard: 5-Stage Pipeline + Readiness + Visual Timeline */}
        <section className="paper-section progress-hero-section">
          <div className="progress-hero-top">
            <div>
              <h2 className="paper-h2">
                当前关卡：第 {progress.stageIndex}/5 关 · {progress.stageLabel}
              </h2>
              <p className="progress-unlock-hint">{progress.unlockHint}</p>
            </div>
            <div className="progress-pct-box">
              <span className="progress-pct-num num-tabular">{progress.readinessPct}%</span>
              <span className="progress-pct-label">推进就绪度</span>
            </div>
          </div>

          <ol className="pipeline-stepper" aria-label="销售推进五阶段进度">
            {PIPELINE_STAGES.map((stage) => {
              const isDone = stage.index < progress.stageIndex;
              const isActive = stage.index === progress.stageIndex;
              return (
                <li
                  key={stage.index}
                  className={`pipeline-step ${isDone ? "is-done" : ""} ${
                    isActive ? "is-active" : ""
                  }`}
                >
                  <span className="pipeline-step-dot" aria-hidden="true">
                    {isDone ? (
                      <Check size={12} />
                    ) : (
                      <span className="num-tabular">{stage.index}</span>
                    )}
                  </span>
                  <span className="pipeline-step-text">
                    <span className="pipeline-step-name">{stage.label}</span>
                    <span className="pipeline-step-desc">{stage.shortDesc}</span>
                  </span>
                </li>
              );
            })}
          </ol>

          <div className="readiness-track" aria-hidden="true">
            <div className="readiness-fill" style={{ width: `${progress.readinessPct}%` }} />
          </div>

          {milestones.length > 0 && (
            <div className="milestone-strip" aria-label="关键时间节点">
              {milestones.map((ms) => (
                <div key={ms.id} className={`milestone-chip ${ms.isUrgent ? "is-urgent" : ""}`}>
                  <span className="milestone-time">
                    <CalendarClock size={12} aria-hidden="true" />
                    {ms.timeLabel}
                  </span>
                  <span className="milestone-detail">{ms.detail}</span>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* 2. Next Best Action Hero Card */}
        {topAction && (
          <section className="next-action-hero" aria-label="当前头号任务">
            <div className="next-action-hero-head">
              <div className="next-action-hero-badges">
                <span className="badge badge-danger">当前头号任务</span>
                <span className="badge badge-neutral">
                  <CalendarClock size={11} aria-hidden="true" />
                  {topAction.deadline}
                </span>
                <span className="muted-copy">对接：{topAction.targetParty}</span>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => void toggleActionItem(topAction.id, true)}
              >
                <CheckCircle2 size={14} aria-hidden="true" />
                标为已完成
              </button>
            </div>

            <h3 className="next-action-hero-title">{cleanActionTitle(topAction.title)}</h3>
            <p className="next-action-hero-desc">{topAction.details}</p>

            <div className="next-action-hero-cta">
              {topActionDraft ? (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => openDraftForRecipient(topActionDraft.id)}
                >
                  <ShieldCheck size={14} aria-hidden="true" />
                  查看合规草稿并发送
                  <ArrowRight size={13} aria-hidden="true" />
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() =>
                    openAgentWithPrompt(
                      `请帮我推进当前头号任务：「${cleanActionTitle(topAction.title)}」（截止：${topAction.deadline}），给出一份可直接发送的沟通话术与核查要点。`,
                    )
                  }
                >
                  <Sparkles size={14} aria-hidden="true" />让 Agent 帮我推进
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
                  查对应原话
                  <ArrowUpRight size={13} aria-hidden="true" />
                </button>
              )}
            </div>
          </section>
        )}

        {/* 3. Poka-Yoke Missing Parameters (卡点补参 + 一键撤销) */}
        <section id="project-missing-params" className="paper-section">
          <div className="paper-section-head">
            <h2 className="paper-h2">待补关键参数（卡点）</h2>
            <span className="section-count num-tabular">
              {missingParams.length > 0
                ? `还差 ${missingParams.length} 项解锁下一关`
                : "已全部补齐"}
            </span>
          </div>

          {lastResolvedUndo && (
            <output className="undo-param-banner">
              <div className="undo-param-text">
                <CheckCircle2 size={15} className="text-ok shrink-0" aria-hidden="true" />
                <span>
                  已补齐「<strong>{lastResolvedUndo.paramName}</strong>」
                  {lastResolvedUndo.confirmedValue
                    ? `（已记入：${lastResolvedUndo.confirmedValue}）`
                    : ""}
                  ，推进就绪度已更新。
                </span>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void handleUndoResolvedParam()}
              >
                <RotateCcw size={13} aria-hidden="true" />
                撤销恢复
              </button>
            </output>
          )}

          {missingParams.length === 0 ? (
            <p className="muted-copy">当前没有阻塞报价或研发评估的缺失参数。</p>
          ) : (
            <div className="compact-list-rows">
              {missingParams.map((mp) => {
                const rowId = `mp-${mp.id}`;
                const expanded = expandedRowIds.has(rowId);
                const isFilling = fillingParamId === mp.id;
                const firstEvidence = mp.evidence[0];

                return (
                  <div
                    key={mp.id}
                    className={`compact-expand-row ${expanded || isFilling ? "is-open" : ""}`}
                  >
                    <div className="compact-row-bar">
                      <button
                        type="button"
                        className="compact-row-trigger"
                        aria-expanded={expanded}
                        onClick={() => toggleRow(rowId)}
                      >
                        <span className="badge badge-warn shrink-0">待补卡点</span>
                        <span className="compact-row-title">{mp.paramName}</span>
                        <span className="muted-copy shrink-0">问 {mp.askWhom}</span>
                        <ChevronRight
                          size={14}
                          className={`disclosure-caret ${expanded ? "is-open" : ""}`}
                          aria-hidden="true"
                        />
                      </button>

                      {!isFilling && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm shrink-0"
                          onClick={() => {
                            setFillingParamId(mp.id);
                            setParamValueInput("");
                          }}
                        >
                          <PencilLine size={13} aria-hidden="true" />
                          填入数值
                        </button>
                      )}
                    </div>

                    {isFilling && (
                      <div className="inline-param-fill-box">
                        <input
                          type="text"
                          className="input"
                          aria-label={`填入「${mp.paramName}」确认结果`}
                          placeholder="输入确认结果（例如：实测 12 米 / 已确认无异常），留空也可直接标记已核实…"
                          value={paramValueInput}
                          onChange={(e) => setParamValueInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") void handleConfirmMissingParam(mp);
                            if (e.key === "Escape") setFillingParamId(null);
                          }}
                        />
                        <div className="inline-param-fill-actions">
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            disabled={submittingParam}
                            onClick={() => void handleConfirmMissingParam(mp)}
                          >
                            <CheckCircle2 size={13} aria-hidden="true" />
                            {submittingParam ? "保存中…" : "确认补齐"}
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => setFillingParamId(null)}
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    )}

                    {expanded && (
                      <div className="compact-row-detail">
                        <p className="muted-copy">为什么关键：{mp.whyCritical}</p>
                        <span className="action-item-meta">
                          阻塞环节：{mp.blockingStep} · 追问对象：
                          <WikilinkText text={`[[${mp.askWhom}]]`} />
                        </span>
                        {firstEvidence && (
                          <div className="evidence-link-row">
                            <button
                              type="button"
                              className="anchor-jump-btn"
                              onClick={() => void focusEvidenceQuote(firstEvidence, mp.paramName)}
                            >
                              <span>查原话</span>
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

        {/* 4. Full Action Checklist */}
        <section className="paper-section">
          <div className="paper-section-head">
            <h2 className="paper-h2">全部行动清单</h2>
            <span className="section-count num-tabular">
              已完成 {completedActionsCount} / {actions.length} 项
            </span>
          </div>

          {actions.length === 0 ? (
            <p className="muted-copy">当前暂无待办事项。</p>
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
                const matchedDraft = matchDraftForAction(action, draftItems);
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
                          <span className="badge badge-warn shrink-0">跨项目分流</span>
                        )}
                        <span className="compact-row-title">{cleanActionTitle(action.title)}</span>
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
                        {(matchedDraft || linkedOtherProj || firstEvidence) && (
                          <div className="evidence-link-row">
                            {matchedDraft && (
                              <button
                                type="button"
                                className="anchor-jump-btn"
                                onClick={() => openDraftForRecipient(matchedDraft.id)}
                              >
                                <span>对应草稿</span>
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
                                <span>查原话</span>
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
        </section>

        {/* 5. Visit Changes & Business Summary */}
        {truth && (
          <section className="paper-section">
            <div className="paper-section-head">
              <h2 className="paper-h2">拜访核心变化与口径摘要</h2>
              <span className="section-count">
                {project?.channelOrg ? "渠道协同 · 双层口径隔离" : "业主直签"}
              </span>
            </div>

            <p className="lead-summary">{truth.summary}</p>

            <div className="budget-strip-box">
              <span className="budget-strip-label">预算与报价口径</span>
              <span className="budget-strip-value">{truth.budgetStatus}</span>
            </div>

            {project?.channelOrg && (
              <div className="isolation-callout-strip">
                <ShieldAlert size={14} aria-hidden="true" />
                <span>
                  存在渠道代理（<strong>{project.channelOrg}</strong>
                  ），须严格执行双层口径隔离
                  {ownerForbiddenTerms.length > 0
                    ? `，对业主严禁混入：${ownerForbiddenTerms.slice(0, 3).join("、")}`
                    : "，未经业主确认的代理估价不得直接对业主复述"}
                  。
                </span>
              </div>
            )}

            {(conflicts.length > 0 || crossNoise.length > 0) && (
              <div className="calibration-block">
                <div className="sub-block-head">
                  <h3 className="paper-h3">原记录 vs 拜访后核实</h3>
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

        {/* 6. Stakeholders Quick Roster + Jump to Faction Graph */}
        <section className="paper-section">
          <div className="paper-section-head">
            <h2 className="paper-h2">参与干系人</h2>
            <div className="progress-head-badges">
              <span className="section-count num-tabular">{stakeholders.length} 位关键人</span>
              {project?.id && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => void openPeopleGraphForProject(project.id)}
                >
                  <Network size={13} aria-hidden="true" />
                  在阵营关系网查看
                </button>
              )}
            </div>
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
                        发消息草稿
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

  const renderBoundaryTab = () => {
    return (
      <div className="boundary-flat-stack">
        <CapabilityBoundaryPanel
          capabilityItems={tech?.capabilityItems ?? []}
          onJumpQuote={(q, hint) => void focusEvidenceQuote(q, hint)}
        />

        <div className="knowledge-drawer-card">
          <button
            type="button"
            className="knowledge-drawer-toggle"
            aria-expanded={knowledgeExpanded}
            onClick={() => setKnowledgeExpanded((v) => !v)}
          >
            <span className="knowledge-drawer-left">
              <BookOpen size={15} aria-hidden="true" />
              <strong>行业避坑与现场术语小抄</strong>
              <span className="badge badge-neutral num-tabular">{knowledgeCount} 条速查</span>
              <span className="muted-copy">{knowledgeInfo.sceneLabel}</span>
            </span>
            <span className="knowledge-drawer-cta">
              <span>{knowledgeExpanded ? "收起小抄" : "展开查看"}</span>
              {knowledgeExpanded ? (
                <ChevronDown size={14} aria-hidden="true" />
              ) : (
                <ChevronRight size={14} aria-hidden="true" />
              )}
            </span>
          </button>

          {knowledgeExpanded && (
            <div className="knowledge-drawer-body">
              <SalesTechKnowledgePanel
                project={project}
                asrCorrections={tech?.asrCorrections ?? []}
                onJumpQuote={(q, hint) => void focusEvidenceQuote(q, hint)}
              />
            </div>
          )}
        </div>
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
              <span className="badge badge-owner num-tabular">
                第 {progress.stageIndex}/5 关 · {progress.stageLabel}
              </span>
            </div>

            <div className="project-detail-actions">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() =>
                  openAgentWithPrompt(
                    missingParams[0]
                      ? `请围绕「${project?.name ?? ""}」当前卡点「${missingParams[0].paramName}」，帮我整理向 ${missingParams[0].askWhom} 追问的简洁话术。`
                      : `请总结「${project?.name ?? ""}」当前最紧急的推进事项与风险提醒。`,
                  )
                }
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
                className={`vault-module-tab ${normalizedTab === "overview" ? "active" : ""}`}
                onClick={() => setProjectTab("overview")}
              >
                项目进度
              </button>
              <button
                type="button"
                className={`vault-module-tab ${normalizedTab === "drafts" ? "active" : ""}`}
                onClick={() => setProjectTab("drafts")}
              >
                发消息
                {draftCount > 0 && <span className="tab-count num-tabular">{draftCount}</span>}
              </button>
              <button
                type="button"
                className={`vault-module-tab ${normalizedTab === "boundary" ? "active" : ""}`}
                onClick={() => setProjectTab("boundary")}
              >
                能力边界
                {capCount > 0 && <span className="tab-count num-tabular">{capCount}</span>}
              </button>
              <button
                type="button"
                className={`vault-module-tab ${normalizedTab === "materials" ? "active" : ""}`}
                onClick={() => setProjectTab("materials")}
              >
                查原话
                {materialCount > 0 && (
                  <span className="tab-count num-tabular">{materialCount}</span>
                )}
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
          ) : normalizedTab === "materials" ? (
            <VerificationSplitView />
          ) : normalizedTab === "boundary" ? (
            renderBoundaryTab()
          ) : normalizedTab === "drafts" ? (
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
