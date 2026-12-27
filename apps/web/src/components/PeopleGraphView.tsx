import type { PersonRoleType } from "@cangting/shared";
import {
  AlertTriangle,
  CheckCheck,
  FolderKanban,
  LayoutGrid,
  Minus,
  Network,
  Plus,
  RotateCcw,
  Search,
  ShieldAlert,
} from "lucide-react";
import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import { useWorkspaceStore } from "../store/useWorkspaceStore";

interface NodePos {
  x: number;
  y: number;
}

const DEFAULT_POSITIONS: Record<string, NodePos> = {
  "proj:scene-c-yanhu": { x: 20, y: 52 },
  "proj:cross-ct-26110": { x: 82, y: 50 },
  "person-qiu-zhuren": { x: 24, y: 18 },
  "person-lv-shifu": { x: 22, y: 82 },
  "person-lin-ke": { x: 56, y: 20 },
  "person-he-xu": { x: 56, y: 80 },
};

const ROLE_LABELS: Record<PersonRoleType, string> = {
  owner_decision: "业主决策",
  owner_ops: "一线运行",
  channel_partner: "渠道代理",
  internal: "内部协同",
  sales: "沧汀销售",
};

function getInitialPos(id: string, fallbackIdx: number): NodePos {
  const preset = DEFAULT_POSITIONS[id];
  if (preset) return preset;
  const angle = (fallbackIdx * 1.1 + 0.6) % (Math.PI * 2);
  return {
    x: Math.min(88, Math.max(14, Math.round(50 + Math.cos(angle) * 34))),
    y: Math.min(84, Math.max(16, Math.round(50 + Math.sin(angle) * 32))),
  };
}

function getInitials(name: string): string {
  const cleaned = name.replace(/[（(][^）)]*[）)]/g, "").trim();
  if (/(主任|师傅|经理|总监|老师|工|总)$/.test(cleaned) && cleaned.length >= 2) {
    return cleaned.slice(0, 1);
  }
  return cleaned.slice(0, 2) || "人";
}

function roleBadgeClass(roleType: PersonRoleType): string {
  if (roleType === "owner_decision" || roleType === "owner_ops") return "badge-owner";
  if (roleType === "channel_partner") return "badge-channel";
  return "badge-internal";
}

export function PeopleGraphView() {
  const {
    peopleGraph,
    graphFilters,
    selectedPersonId,
    projectsList,
    setGraphFilters,
    selectPerson,
    markAllRead,
    openProjectDetail,
    jumpToVaultNote,
  } = useWorkspaceStore();

  const stageRef = useRef<HTMLDivElement | null>(null);
  const [viewMode, setViewMode] = useState<"graph" | "cards">("graph");
  const [nodePositions, setNodePositions] = useState<Record<string, NodePos>>(DEFAULT_POSITIONS);
  const [zoom, setZoom] = useState<number>(1);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const dragMovedRef = useRef(false);
  const [searchDraft, setSearchDraft] = useState(graphFilters.q);

  useEffect(() => {
    setSearchDraft(graphFilters.q);
  }, [graphFilters.q]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (searchDraft !== graphFilters.q) {
        void setGraphFilters({ q: searchDraft });
      }
    }, 220);
    return () => window.clearTimeout(timer);
  }, [searchDraft, graphFilters.q, setGraphFilters]);

  const people = peopleGraph?.people ?? [];
  const projectNodes = peopleGraph?.projectNodes ?? [];
  const edges = peopleGraph?.edges ?? [];
  const stats = peopleGraph?.stats ?? { totalPeople: 0, unreadCount: 0, redlineAlertCount: 0 };

  const resolvePos = (id: string, idx = 0): NodePos => nodePositions[id] ?? getInitialPos(id, idx);

  const focusNodeId = hoveredNodeId ?? selectedPersonId;
  const connectedNodeIds = new Set<string>();
  if (focusNodeId) {
    connectedNodeIds.add(focusNodeId);
    for (const edge of edges) {
      if (edge.source === focusNodeId) connectedNodeIds.add(edge.target);
      if (edge.target === focusNodeId) connectedNodeIds.add(edge.source);
    }
  }

  const handlePointerDown = (id: string, e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    dragMovedRef.current = false;
    setDraggingId(id);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (id: string, e: ReactPointerEvent<HTMLButtonElement>) => {
    if (draggingId !== id || !stageRef.current) return;
    const rect = stageRef.current.getBoundingClientRect();
    const xPct = ((e.clientX - rect.left) / rect.width) * 100;
    const yPct = ((e.clientY - rect.top) / rect.height) * 100;
    const clamped: NodePos = {
      x: Math.min(91, Math.max(9, xPct)),
      y: Math.min(86, Math.max(12, yPct)),
    };
    const prev = nodePositions[id] ?? getInitialPos(id, 0);
    if (Math.hypot(clamped.x - prev.x, clamped.y - prev.y) > 0.7) {
      dragMovedRef.current = true;
    }
    setNodePositions((curr) => ({ ...curr, [id]: clamped }));
  };

  const handlePointerUp = (id: string, isProject: boolean, projectId?: string) => {
    const moved = dragMovedRef.current;
    setDraggingId(null);
    if (!moved) {
      if (isProject && projectId) {
        const exists = projectsList.some((p) => p.id === projectId);
        if (exists) {
          void openProjectDetail(projectId, "overview");
        } else {
          void jumpToVaultNote(projectId, "structured");
        }
      } else {
        void selectPerson(id);
      }
    }
  };

  const anyFilterActive = Boolean(
    graphFilters.projectId ||
      graphFilters.roleType ||
      graphFilters.onlyUnread ||
      graphFilters.onlyAlert ||
      graphFilters.q,
  );

  return (
    <div className="people-view">
      <div className="people-main-col">
        <div className="people-toolbar">
          <div className="toolbar-row">
            <select
              className="select filter-select"
              aria-label="按项目筛选"
              value={graphFilters.projectId}
              onChange={(e) => void setGraphFilters({ projectId: e.target.value })}
            >
              <option value="">全部项目</option>
              {projectsList.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code} {p.name}
                </option>
              ))}
            </select>

            <button
              type="button"
              className={`chip ${!graphFilters.onlyUnread && !graphFilters.onlyAlert ? "active" : ""}`}
              onClick={() => void setGraphFilters({ onlyUnread: false, onlyAlert: false })}
            >
              全部 ({stats.totalPeople})
            </button>

            <button
              type="button"
              className={`chip chip-unread ${graphFilters.onlyUnread ? "active" : ""}`}
              aria-pressed={graphFilters.onlyUnread}
              onClick={() => void setGraphFilters({ onlyUnread: !graphFilters.onlyUnread })}
            >
              <span className="dot-indicator dot-blue" aria-hidden="true" />
              新动态 ({stats.unreadCount})
            </button>

            <button
              type="button"
              className={`chip chip-alert ${graphFilters.onlyAlert ? "active" : ""}`}
              aria-pressed={graphFilters.onlyAlert}
              onClick={() => void setGraphFilters({ onlyAlert: !graphFilters.onlyAlert })}
            >
              <span className="dot-indicator dot-red" aria-hidden="true" />
              红线 ({stats.redlineAlertCount})
            </button>
          </div>

          <div className="toolbar-row toolbar-row-end">
            <div className="search-input-wrap">
              <Search size={14} className="search-input-icon" aria-hidden="true" />
              <input
                type="search"
                className="input input--with-icon toolbar-search-input"
                aria-label="筛选人物"
                placeholder="筛选姓名或关注点…"
                value={searchDraft}
                onChange={(e) => setSearchDraft(e.target.value)}
              />
            </div>

            <fieldset className="seg-group fieldset-bare" aria-label="人物展示模式">
              <button
                type="button"
                className={`seg-tab ${viewMode === "graph" ? "seg-tab--active" : ""}`}
                aria-pressed={viewMode === "graph"}
                onClick={() => setViewMode("graph")}
              >
                <Network size={13} aria-hidden="true" />
                图谱
              </button>
              <button
                type="button"
                className={`seg-tab ${viewMode === "cards" ? "seg-tab--active" : ""}`}
                aria-pressed={viewMode === "cards"}
                onClick={() => setViewMode("cards")}
              >
                <LayoutGrid size={13} aria-hidden="true" />
                列表
              </button>
            </fieldset>

            {stats.unreadCount > 0 && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void markAllRead()}
              >
                <CheckCheck size={14} aria-hidden="true" />
                全部已读
              </button>
            )}
          </div>
        </div>

        {viewMode === "cards" ? (
          <div className="people-cards-scroll">
            <div className="people-directory-grid">
              {people.map((person) => {
                const selected = selectedPersonId === person.id;
                return (
                  <button
                    key={person.id}
                    type="button"
                    className={`directory-person-card ${selected ? "is-selected" : ""} ${
                      person.hasRedlineAlert ? "has-alert" : ""
                    }`}
                    onClick={() => void selectPerson(person.id)}
                  >
                    <div className="directory-card-top">
                      <span
                        className={`directory-avatar ${
                          person.hasUnreadUpdate ? "has-unread" : ""
                        } ${person.hasRedlineAlert ? "has-alert" : ""}`}
                      >
                        {getInitials(person.name)}
                        {person.hasUnreadUpdate && (
                          <span className="node-unread-dot-sm" aria-hidden="true" />
                        )}
                      </span>
                      <div className="directory-identity">
                        <div className="directory-name-row">
                          <strong>{person.name}</strong>
                          <span className={`badge ${roleBadgeClass(person.roleType)}`}>
                            {ROLE_LABELS[person.roleType]}
                          </span>
                        </div>
                        <span className="muted-copy">{person.org}</span>
                      </div>
                    </div>

                    <p className="directory-stance">{person.stance}</p>

                    <div className="directory-card-foot">
                      <div className="chip-wrap">
                        {person.linkedProjects.map((lp) => (
                          <span key={lp.projectId} className="badge badge-neutral num-tabular">
                            {lp.projectCode}
                          </span>
                        ))}
                      </div>
                      {person.hasRedlineAlert && (
                        <span className="micro-tag micro-tag-red">含口径红线</span>
                      )}
                    </div>
                  </button>
                );
              })}

              {people.length === 0 && (
                <div className="empty-state-panel">
                  <p className="muted-copy">当前筛选条件下没有匹配的人物。</p>
                  {anyFilterActive && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() =>
                        void setGraphFilters({
                          projectId: "",
                          roleType: "",
                          onlyUnread: false,
                          onlyAlert: false,
                          q: "",
                        })
                      }
                    >
                      清空筛选
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="graph-canvas-wrap">
            <div className="graph-controls" aria-label="图谱缩放控制">
              <button
                type="button"
                className="btn btn-ghost btn-sm btn-icon"
                aria-label="缩小图谱"
                title="缩小图谱"
                onClick={() => setZoom((z) => Math.max(0.8, Number((z - 0.1).toFixed(2))))}
              >
                <Minus size={14} aria-hidden="true" />
              </button>
              <span className="zoom-readout num-tabular">{Math.round(zoom * 100)}%</span>
              <button
                type="button"
                className="btn btn-ghost btn-sm btn-icon"
                aria-label="放大图谱"
                title="放大图谱"
                onClick={() => setZoom((z) => Math.min(1.25, Number((z + 0.1).toFixed(2))))}
              >
                <Plus size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                title="重置节点位置与缩放"
                onClick={() => {
                  setNodePositions(DEFAULT_POSITIONS);
                  setZoom(1);
                }}
              >
                <RotateCcw size={13} aria-hidden="true" />
                重置
              </button>
            </div>

            <div className="graph-viewport">
              <div ref={stageRef} className="graph-stage" style={{ transform: `scale(${zoom})` }}>
                <svg
                  className="graph-edges-svg"
                  viewBox="0 0 1000 620"
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  {edges.map((edge) => {
                    const s = resolvePos(edge.source);
                    const t = resolvePos(edge.target);
                    const x1 = s.x * 10;
                    const y1 = s.y * 6.2;
                    const x2 = t.x * 10;
                    const y2 = t.y * 6.2;
                    const mx = (x1 + x2) / 2;
                    const my = (y1 + y2) / 2 - (edge.isAlert ? 36 : 10);
                    const isConnected =
                      focusNodeId && (edge.source === focusNodeId || edge.target === focusNodeId);
                    const isDimmed = Boolean(hoveredNodeId && !isConnected);

                    return (
                      <path
                        key={edge.id}
                        d={`M ${x1} ${y1} Q ${mx} ${my} ${x2} ${y2}`}
                        className={[
                          edge.isAlert ? "graph-edge-alert" : "graph-edge",
                          isConnected && !edge.isAlert ? "is-highlighted" : "",
                          isDimmed ? "is-dimmed" : "",
                        ]
                          .filter(Boolean)
                          .join(" ")}
                      />
                    );
                  })}
                </svg>

                {edges.map((edge) => {
                  const isConnected =
                    focusNodeId && (edge.source === focusNodeId || edge.target === focusNodeId);
                  if (!edge.isAlert && !isConnected) return null;
                  const s = resolvePos(edge.source);
                  const t = resolvePos(edge.target);
                  const midX = (s.x + t.x) / 2;
                  const midY = (s.y + t.y) / 2 - (edge.isAlert ? 3.5 : 0.8);
                  return (
                    <span
                      key={`lbl-${edge.id}`}
                      className={`graph-edge-label ${edge.isAlert ? "is-alert" : ""}`}
                      style={{ left: `${midX}%`, top: `${midY}%` }}
                    >
                      {edge.isAlert && <AlertTriangle size={10} aria-hidden="true" />}
                      {edge.relation}
                    </span>
                  );
                })}

                {projectNodes.map((pn, idx) => {
                  const pos = resolvePos(pn.id, idx + 4);
                  return (
                    <button
                      key={pn.id}
                      type="button"
                      className={`graph-project-node ${pn.isCrossProject ? "is-cross" : ""}`}
                      style={{ left: `${pos.x}%`, top: `${pos.y}%` }}
                      onMouseEnter={() => setHoveredNodeId(pn.id)}
                      onMouseLeave={() => setHoveredNodeId(null)}
                      onPointerDown={(e) => handlePointerDown(pn.id, e)}
                      onPointerMove={(e) => handlePointerMove(pn.id, e)}
                      onPointerUp={() => handlePointerUp(pn.id, true, pn.projectId)}
                    >
                      <span className="project-node-top">
                        <FolderKanban size={13} aria-hidden="true" />
                        <span className="project-node-code num-tabular">{pn.code}</span>
                      </span>
                      <span className="project-node-name">{pn.name}</span>
                    </button>
                  );
                })}

                {people.map((person, idx) => {
                  const pos = resolvePos(person.id, idx);
                  const isSelected = selectedPersonId === person.id;
                  const isDimmed = Boolean(hoveredNodeId && !connectedNodeIds.has(person.id));

                  return (
                    <button
                      key={person.id}
                      type="button"
                      className={[
                        "graph-person-node",
                        isSelected ? "is-selected" : "",
                        person.hasUnreadUpdate ? "has-unread" : "",
                        person.hasRedlineAlert ? "has-alert" : "",
                        isDimmed ? "is-dimmed" : "",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                      style={{ left: `${pos.x}%`, top: `${pos.y}%` }}
                      aria-pressed={isSelected}
                      aria-label={`${person.name}（${ROLE_LABELS[person.roleType]}）${person.hasUnreadUpdate ? "，有新动态未读" : ""}${person.hasRedlineAlert ? "，涉口径红线告警" : ""}`}
                      onMouseEnter={() => setHoveredNodeId(person.id)}
                      onMouseLeave={() => setHoveredNodeId(null)}
                      onPointerDown={(e) => handlePointerDown(person.id, e)}
                      onPointerMove={(e) => handlePointerMove(person.id, e)}
                      onPointerUp={() => handlePointerUp(person.id, false)}
                    >
                      <span className="person-circle">
                        <span className="person-initials">{getInitials(person.name)}</span>
                        {person.hasUnreadUpdate && (
                          <span className="node-unread-dot" aria-hidden="true" />
                        )}
                        {person.hasRedlineAlert && (
                          <span className="node-alert-icon" aria-hidden="true">
                            <ShieldAlert size={11} />
                          </span>
                        )}
                      </span>

                      <span className="person-node-meta">
                        <span className="person-node-name">{person.name}</span>
                        <span className="person-node-role">{ROLE_LABELS[person.roleType]}</span>
                      </span>
                    </button>
                  );
                })}

                {people.length === 0 && (
                  <div className="graph-empty">
                    <p className="muted-copy">当前筛选条件下没有匹配的人物节点。</p>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() =>
                        void setGraphFilters({
                          projectId: "",
                          roleType: "",
                          onlyUnread: false,
                          onlyAlert: false,
                          q: "",
                        })
                      }
                    >
                      清空筛选条件
                    </button>
                  </div>
                )}
              </div>
            </div>

            <div className="graph-legend" aria-label="图谱图例">
              <div className="legend-group">
                <span className="legend-item">
                  <span className="dot-indicator dot-blue" aria-hidden="true" />
                  新动态待阅
                </span>
                <span className="legend-item">
                  <span className="dot-indicator dot-red" aria-hidden="true" />
                  口径红线告警
                </span>
                <span className="legend-item">
                  <span className="legend-dash" aria-hidden="true" />
                  跨项目或冲突隔离
                </span>
              </div>
              <span className="legend-hint">点击人物查看详情 · 点击项目直接进入</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
