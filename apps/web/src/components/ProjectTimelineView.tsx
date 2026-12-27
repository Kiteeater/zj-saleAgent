import type { ActionRoadmapPayload, IsolatedDraftItem } from "@cangting/shared";
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  MessageSquareText,
  Sparkles,
} from "lucide-react";
import { useMemo, useState } from "react";
import {
  PIPELINE_STAGES,
  type ProjectTimelineEvent,
  buildProjectTimelineEvents,
} from "../lib/projectProgress";
import { useWorkspaceStore } from "../store/useWorkspaceStore";
import { FollowUp } from "./FollowUp";

type TimelineFilter = "all" | "actions" | "materials" | "snapshots";

const FILTER_LABELS: Record<TimelineFilter, string> = {
  all: "全部",
  actions: "待办与节点",
  materials: "沟通记录",
  snapshots: "档案更新",
};

function matchDraft(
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
export function ProjectTimelineView({
  stageIndex,
  readinessPct,
  unlockHint,
}: {
  stageIndex: number;
  readinessPct: number;
  unlockHint: string;
}) {
  const {
    project,
    vaultOverview,
    getTruthCard,
    getRoadmapCard,
    getDraftsCard,
    toggleActionItem,
    openDraftForRecipient,
    setProjectTab,
    setSelectedKnowledgeDocId,
    setSelectedMaterialId,
    focusChatCitation,
    selectPerson,
    focusEvidenceQuote,
    openAgentFloat,
    setActiveNav,
  } = useWorkspaceStore();

  const [filter, setFilter] = useState<TimelineFilter>("all");
  const [expandedSnapIds, setExpandedSnapIds] = useState<Set<string>>(() => new Set());

  const truth = getTruthCard()?.payload;
  const actions = getRoadmapCard()?.payload.actions ?? [];
  const drafts = getDraftsCard()?.payload.drafts ?? [];
  const materials = vaultOverview?.materials ?? [];
  const snapshots = vaultOverview?.snapshots ?? [];

  const nodes =
    vaultOverview?.decisionProgress?.projectId === project?.id
      ? vaultOverview?.decisionProgress?.nodes
      : undefined;
  const allEvents = useMemo(
    () =>
      buildProjectTimelineEvents({
        nodes,
        materials,
        actions,
        timelineOverview: truth?.timelineOverview,
        snapshots,
      }),
    [materials, actions, truth?.timelineOverview, snapshots, nodes],
  );

  const counts = useMemo(
    () => ({
      all: allEvents.length,
      actions: allEvents.filter((e) => e.kind === "action" || e.kind === "milestone").length,
      materials: allEvents.filter((e) => e.kind === "material").length,
      snapshots: allEvents.filter((e) => e.kind === "snapshot").length,
    }),
    [allEvents],
  );

  const filteredEvents = useMemo(() => {
    if (filter === "all") return allEvents;
    if (filter === "actions") {
      return allEvents.filter((e) => e.kind === "action" || e.kind === "milestone");
    }
    if (filter === "materials") return allEvents.filter((e) => e.kind === "material");
    return allEvents.filter((e) => e.kind === "snapshot");
  }, [allEvents, filter]);

  const toggleSnap = (id: string) => {
    setExpandedSnapIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const openMaterialDoc = (materialId: string) => {
    setSelectedMaterialId(materialId);
    setSelectedKnowledgeDocId(`material:${materialId}`);
    setProjectTab("knowledge");
  };

  const renderEventKindTag = (ev: ProjectTimelineEvent) => {
    if (ev.kind === "material") {
      return <span className="tl-kind-tag is-material">沟通记录</span>;
    }
    if (ev.kind === "snapshot") {
      return <span className="tl-kind-tag is-snapshot">档案更新</span>;
    }
    if (ev.kind === "milestone") {
      return <span className="tl-kind-tag is-milestone">{ev.decision?.status ?? "待核实"}</span>;
    }
    if (ev.completed) {
      return <span className="tl-kind-tag is-done">已完成</span>;
    }
    if (ev.status === "urgent") {
      return <span className="tl-kind-tag is-urgent">最急待办</span>;
    }
    return <span className="tl-kind-tag is-action">待办</span>;
  };

  return (
    <div className="doc-paper tl-paper">
      {/* Compact 5-stage progress header */}
      <section className="tl-stage-header" aria-label="当前推进阶段">
        <div className="tl-stage-top">
          <ol className="pipeline-stepper-compact">
            {PIPELINE_STAGES.map((stage) => {
              const isDone = stage.index < stageIndex;
              const isActive = stage.index === stageIndex;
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
          <span className="tl-readiness-badge num-tabular">预计就绪 {readinessPct}%</span>
        </div>
        {unlockHint && <p className="tl-unlock-hint">{unlockHint}</p>}
      </section>

      {/* Filter pills */}
      <div className="tl-filter-bar" role="tablist" aria-label="筛选时间轴事件">
        {(Object.keys(FILTER_LABELS) as TimelineFilter[]).map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={filter === key}
            className={`chip chip-compact ${filter === key ? "active" : ""}`}
            onClick={() => setFilter(key)}
          >
            <span>{FILTER_LABELS[key]}</span>
            <span className="tl-filter-count num-tabular">{counts[key]}</span>
          </button>
        ))}
      </div>

      {/* Vertical Time + Event Axis */}
      {filteredEvents.length === 0 ? (
        <div className="empty-state-panel">
          <p className="empty-state-title">当前还没有时间轴事件</p>
          <p className="muted-copy">
            到左侧「Agent · 信息录入」导入记录后，这里会按时间串起每次沟通与待办节点。
          </p>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => setActiveNav("chat")}
          >
            <Sparkles size={13} aria-hidden="true" />
            去录入信息
          </button>
        </div>
      ) : (
        <ol className="project-timeline-axis" aria-label="项目时间与事件轴">
          {filteredEvents.map((ev) => {
            const actionObj = ev.actionId ? actions.find((a) => a.id === ev.actionId) : undefined;
            const matchedDraft = actionObj ? matchDraft(actionObj, drafts) : null;
            const snapOpen = expandedSnapIds.has(ev.id);

            return (
              <li key={ev.id} className={`tl-axis-item is-${ev.status}`}>
                <div className="tl-time-col num-tabular">{ev.timeLabel}</div>

                <div className="tl-rail-col" aria-hidden="true">
                  <span className={`tl-node-dot is-${ev.status}`} />
                  <span className="tl-axis-line" />
                </div>

                <div className="tl-event-col">
                  <div className="tl-event-top">
                    {ev.kind === "action" && ev.actionId && (
                      <input
                        type="checkbox"
                        className="compact-row-check"
                        disabled={!!actionObj?.follow || !!actionObj?.reviewReason}
                        checked={Boolean(ev.completed)}
                        aria-label={`完成待办：${ev.title}`}
                        onChange={(e) =>
                          void toggleActionItem(ev.actionId as string, e.target.checked)
                        }
                      />
                    )}
                    {renderEventKindTag(ev)}
                    <span className={`tl-event-title ${ev.completed ? "is-done" : ""}`}>
                      {ev.title}
                    </span>
                  </div>

                  {actionObj && project && <FollowUp projectId={project.id} action={actionObj} />}
                  {ev.subtitle && <p className="tl-event-meta">{ev.subtitle}</p>}
                  {ev.detail && <p className="tl-event-detail">{ev.detail}</p>}

                  {/* Contextual links */}
                  <div className="tl-event-actions">
                    {ev.decision && (
                      <>
                        <button
                          type="button"
                          className="anchor-jump-btn"
                          onClick={() => ev.decision && focusChatCitation(ev.decision.anchor)}
                        >
                          原话
                        </button>
                        {ev.decision.memberId && (
                          <button
                            type="button"
                            className="anchor-jump-btn"
                            onClick={() =>
                              ev.decision?.memberId &&
                              selectPerson(ev.decision.memberId, project?.id)
                            }
                          >
                            沟通准备
                          </button>
                        )}
                      </>
                    )}
                    {ev.kind === "material" && ev.materialId && (
                      <button
                        type="button"
                        className="anchor-jump-btn"
                        onClick={() => openMaterialDoc(ev.materialId as string)}
                      >
                        <MessageSquareText size={12} aria-hidden="true" />
                        <span>查看源文件</span>
                        <ArrowRight size={11} aria-hidden="true" />
                      </button>
                    )}

                    {ev.kind === "action" && (
                      <>
                        {matchedDraft && (
                          <button
                            type="button"
                            className="anchor-jump-btn"
                            onClick={() => openDraftForRecipient(matchedDraft.id)}
                          >
                            <span>去发草稿</span>
                            <ArrowRight size={11} aria-hidden="true" />
                          </button>
                        )}
                        {ev.evidenceQuote &&
                          (() => {
                            const quote = ev.evidenceQuote;
                            return (
                              <button
                                type="button"
                                className="anchor-jump-btn"
                                onClick={() => void focusEvidenceQuote(quote, ev.title)}
                              >
                                <span>原话</span>
                                <ArrowUpRight size={11} aria-hidden="true" />
                              </button>
                            );
                          })()}
                        <button
                          type="button"
                          className="anchor-jump-btn"
                          onClick={() =>
                            openAgentFloat({
                              prompt: `帮我推进「${ev.title}」（节点：${ev.timeLabel}），直接给一份话术和注意事项。`,
                              autoSend: true,
                            })
                          }
                        >
                          <Sparkles size={11} aria-hidden="true" />
                          <span>问 Agent</span>
                        </button>
                      </>
                    )}

                    {ev.kind === "snapshot" && ev.diffItems && ev.diffItems.length > 0 && (
                      <button
                        type="button"
                        className="anchor-jump-btn"
                        aria-expanded={snapOpen}
                        onClick={() => toggleSnap(ev.id)}
                      >
                        {snapOpen ? (
                          <ChevronDown size={12} aria-hidden="true" />
                        ) : (
                          <ChevronRight size={12} aria-hidden="true" />
                        )}
                        <span>{snapOpen ? "收起变更" : `变更详情 (${ev.diffItems.length})`}</span>
                      </button>
                    )}
                  </div>

                  {ev.kind === "snapshot" && snapOpen && ev.diffItems && (
                    <ul className="tl-diff-list">
                      {ev.diffItems.map((d, idx) => (
                        <li key={`${ev.id}-d-${idx}`}>
                          <strong>{d.cardTitle}</strong>：{d.summary}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
