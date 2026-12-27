import type { PersonProfile, PersonRoleType } from "@cangting/shared";
import {
  AlertTriangle,
  CheckCheck,
  FileCode2,
  FolderKanban,
  MapPin,
  MessageSquareText,
  Minus,
  Plus,
  RotateCcw,
  Search,
  Send,
  ShieldAlert,
  UserCheck,
  X,
} from "lucide-react";
import {
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { patchVaultNote } from "../lib/api";
import { useWorkspaceStore } from "../store/useWorkspaceStore";
import { WikilinkText } from "./WikilinkText";

interface NodePos {
  x: number;
  y: number;
}

const PRESET_POSITIONS: Record<string, NodePos> = {
  "proj:scene-c-yanhu": { x: 34, y: 54 },
  "proj:cross-ct-26110": { x: 78, y: 48 },
  "person-qiu-zhuren": { x: 18, y: 20 },
  "person-lv-shifu": { x: 18, y: 80 },
  "person-lin-ke": { x: 54, y: 20 },
  "person-he-xu": { x: 54, y: 80 },
};

const ROLE_LABELS: Record<PersonRoleType, string> = {
  owner_decision: "业主决策",
  owner_ops: "一线运行",
  channel_partner: "渠道代理",
  internal: "内部协同",
  sales: "沧汀销售",
};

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
    projects,
    project,
    peopleGraph,
    graphFilters,
    selectedPersonId,
    selectedPersonDetail,
    loadingPersonDetail,
    setGraphFilters,
    selectPerson,
    markPersonRead,
    markAllRead,
    jumpToVaultNote,
    focusEvidenceQuote,
    setActiveNav,
    pushToast,
  } = useWorkspaceStore();

  const stageRef = useRef<HTMLDivElement | null>(null);
  const [customPositions, setCustomPositions] = useState<Record<string, NodePos>>({});
  const [zoom, setZoom] = useState<number>(1);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const dragMovedRef = useRef(false);
  const [searchDraft, setSearchDraft] = useState(graphFilters.q);
  const [drawerTab, setDrawerTab] = useState<"overview" | "markdown">("overview");
  const [memoInput, setMemoInput] = useState("");
  const [memoStatus, setMemoStatus] = useState<string | null>(null);
  const [savingMemo, setSavingMemo] = useState(false);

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

  useEffect(() => {
    if (selectedPersonId === undefined) return;
    setDrawerTab("overview");
    setMemoInput("");
    setMemoStatus(null);
  }, [selectedPersonId]);

  const people = peopleGraph?.people ?? [];
  const projectNodes = peopleGraph?.projectNodes ?? [];
  const edges = peopleGraph?.edges ?? [];
  const stats = peopleGraph?.stats ?? { totalPeople: 0, unreadCount: 0, redlineAlertCount: 0 };

  const filterProjects = useMemo(() => {
    const map = new Map<string, { id: string; label: string }>();
    for (const p of projects) {
      map.set(p.id, { id: p.id, label: p.code ? `${p.code} ${p.name}` : p.name });
    }
    for (const pn of projectNodes) {
      if (!map.has(pn.projectId)) {
        map.set(pn.projectId, {
          id: pn.projectId,
          label: pn.code ? `${pn.code} ${pn.name}` : pn.name,
        });
      }
    }
    return Array.from(map.values());
  }, [projects, projectNodes]);

  const computedPositions = useMemo(() => {
    const map: Record<string, NodePos> = {};
    projectNodes.forEach((pn, idx) => {
      if (PRESET_POSITIONS[pn.id]) {
        map[pn.id] = PRESET_POSITIONS[pn.id];
      } else {
        const count = Math.max(1, projectNodes.length);
        const x = count === 1 ? 36 : Math.round(24 + (idx / (count - 1)) * 52);
        const y = count === 1 ? 50 : idx % 2 === 0 ? 44 : 58;
        map[pn.id] = { x, y };
      }
    });
    people.forEach((person, idx) => {
      if (PRESET_POSITIONS[person.id]) {
        map[person.id] = PRESET_POSITIONS[person.id];
      } else {
        const count = Math.max(1, people.length);
        if (count === 1) {
          map[person.id] = { x: 66, y: 50 };
        } else {
          const angle = (idx / count) * Math.PI * 2 - Math.PI / 3;
          map[person.id] = {
            x: Math.min(86, Math.max(14, Math.round(52 + Math.cos(angle) * 30))),
            y: Math.min(82, Math.max(18, Math.round(50 + Math.sin(angle) * 30))),
          };
        }
      }
    });
    return map;
  }, [projectNodes, people]);

  const resolvePos = (id: string): NodePos =>
    customPositions[id] ?? computedPositions[id] ?? { x: 50, y: 50 };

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
    const prev = resolvePos(id);
    if (Math.hypot(clamped.x - prev.x, clamped.y - prev.y) > 0.7) {
      dragMovedRef.current = true;
    }
    setCustomPositions((curr) => ({ ...curr, [id]: clamped }));
  };

  const handlePointerUp = (id: string, isProject: boolean, projectId?: string) => {
    const moved = dragMovedRef.current;
    setDraggingId(null);
    if (!moved) {
      if (isProject && projectId) {
        void jumpToVaultNote(projectId, "structured");
      } else {
        void selectPerson(id);
      }
    }
  };

  const handleAppendMemo = async () => {
    const person = selectedPersonDetail?.person;
    const targetProjectId = project?.id ?? person?.linkedProjects[0]?.projectId;
    if (!person || !targetProjectId || !memoInput.trim()) return;
    setSavingMemo(true);
    setMemoStatus(null);
    try {
      const stamp = new Date().toLocaleString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      });
      const res = await patchVaultNote({
        projectId: targetProjectId,
        path: person.notePath,
        operation: "append_section",
        heading: "手动补充批注",
        newText: `- [${stamp}] ${memoInput.trim()}`,
        reason: `用户为人物「${person.name}」补充备注`,
      });
      if (res.policyBlocked) {
        setMemoStatus(`红线拦截：${res.violations.join("；")}`);
        pushToast("error", `红线拦截：${res.violations.join("；")}`);
      } else {
        setMemoInput("");
        setMemoStatus("已追加写入 Vault 人物档案");
        pushToast("success", `已为「${person.name}」追加一条批注`);
        await selectPerson(person.id);
      }
    } catch (err) {
      setMemoStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingMemo(false);
    }
  };

  const selectedPerson: PersonProfile | null = selectedPersonDetail?.person ?? null;
  const recentMentions = selectedPersonDetail?.recentMentions ?? [];
  const hasActiveFilters = Boolean(
    graphFilters.projectId ||
      graphFilters.roleType ||
      graphFilters.onlyUnread ||
      graphFilters.onlyAlert ||
      graphFilters.q.trim(),
  );

  return (
    <div className="people-view">
      <div className="people-main-col">
        <div className="people-toolbar">
          <div className="toolbar-row">
            <fieldset className="filter-pill-group fieldset-bare" aria-label="按项目筛选">
              <button
                type="button"
                className={`chip ${graphFilters.projectId === "" ? "active" : ""}`}
                onClick={() => void setGraphFilters({ projectId: "" })}
              >
                全部项目
              </button>
              {filterProjects.map((fp) => (
                <button
                  key={fp.id}
                  type="button"
                  className={`chip ${graphFilters.projectId === fp.id ? "active" : ""}`}
                  onClick={() => void setGraphFilters({ projectId: fp.id })}
                >
                  {fp.label}
                </button>
              ))}
            </fieldset>

            <select
              className="select filter-select"
              aria-label="按角色筛选"
              value={graphFilters.roleType}
              onChange={(e) =>
                void setGraphFilters({ roleType: e.target.value as PersonRoleType | "" })
              }
            >
              <option value="">全部角色</option>
              <option value="owner_decision">业主决策</option>
              <option value="owner_ops">一线运行</option>
              <option value="channel_partner">渠道代理</option>
              <option value="internal">内部协同</option>
              <option value="sales">沧汀销售</option>
            </select>

            <button
              type="button"
              className={`chip chip-unread ${graphFilters.onlyUnread ? "active" : ""}`}
              aria-pressed={graphFilters.onlyUnread}
              onClick={() => void setGraphFilters({ onlyUnread: !graphFilters.onlyUnread })}
            >
              <span className="dot-indicator dot-blue" aria-hidden="true" />
              新动态
              <span className="num-tabular">({stats.unreadCount})</span>
            </button>

            <button
              type="button"
              className={`chip chip-alert ${graphFilters.onlyAlert ? "active" : ""}`}
              aria-pressed={graphFilters.onlyAlert}
              onClick={() => void setGraphFilters({ onlyAlert: !graphFilters.onlyAlert })}
            >
              <span className="dot-indicator dot-red" aria-hidden="true" />
              红线告警
              <span className="num-tabular">({stats.redlineAlertCount})</span>
            </button>
          </div>

          <div className="toolbar-row toolbar-row-end">
            <div className="search-input-wrap">
              <Search size={14} className="search-input-icon" aria-hidden="true" />
              <input
                type="search"
                className="input input--with-icon toolbar-search-input"
                aria-label="筛选人物、代号或关注点"
                placeholder="筛选人物 / 代号 / 关注点…"
                value={searchDraft}
                onChange={(e) => setSearchDraft(e.target.value)}
              />
            </div>

            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={stats.unreadCount === 0}
              onClick={() => void markAllRead()}
            >
              <CheckCheck size={14} aria-hidden="true" />
              全部已读
            </button>
          </div>
        </div>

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
                setCustomPositions({});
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
                const s = resolvePos(edge.source);
                const t = resolvePos(edge.target);
                const midX = (s.x + t.x) / 2;
                const midY = (s.y + t.y) / 2 - (edge.isAlert ? 3 : 0.8);
                const isConnected =
                  hoveredNodeId && (edge.source === hoveredNodeId || edge.target === hoveredNodeId);
                const isDimmed = Boolean(hoveredNodeId && !isConnected);
                return (
                  <span
                    key={`lbl-${edge.id}`}
                    className={`graph-edge-label ${edge.isAlert ? "is-alert" : ""} ${
                      isDimmed ? "is-dimmed" : ""
                    }`}
                    style={{ left: `${midX}%`, top: `${midY}%` }}
                  >
                    {edge.isAlert && <AlertTriangle size={10} aria-hidden="true" />}
                    {edge.relation}
                  </span>
                );
              })}

              {projectNodes.map((pn) => {
                const pos = resolvePos(pn.id);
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
                      {pn.code && <span className="project-node-code num-tabular">{pn.code}</span>}
                      {pn.isCrossProject && (
                        <span className="micro-tag micro-tag-warn">跨项目隔离</span>
                      )}
                    </span>
                    <span className="project-node-name">{pn.name}</span>
                  </button>
                );
              })}

              {people.map((person) => {
                const pos = resolvePos(person.id);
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

                    <span className="person-node-flags">
                      {person.hasUnreadUpdate && (
                        <span className="micro-tag micro-tag-blue">新动态</span>
                      )}
                      {person.hasRedlineAlert && (
                        <span className="micro-tag micro-tag-red">红线</span>
                      )}
                    </span>
                  </button>
                );
              })}

              {people.length === 0 && (
                <div className="graph-empty">
                  <p className="muted-copy">
                    {hasActiveFilters
                      ? "当前筛选条件下没有匹配的人物节点。"
                      : "当前工作区尚无人物档案，在聊天室粘贴包含现场人员的原话后将自动建档并点亮蓝点。"}
                  </p>
                  {hasActiveFilters ? (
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
                  ) : (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => setActiveNav("chat")}
                    >
                      <MessageSquareText size={14} aria-hidden="true" />
                      去聊天室导入原话
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="graph-legend" aria-label="图谱图例">
            <div className="legend-group">
              <span className="legend-item">
                <span className="dot-indicator dot-blue" aria-hidden="true" />
                新动态待查阅（蓝圈 / 右上角蓝点）
              </span>
              <span className="legend-item">
                <span className="dot-indicator dot-red" aria-hidden="true" />
                口径红线 / 冲突告警（红圈）
              </span>
              <span className="legend-item">
                <span className="legend-dash" aria-hidden="true" />
                风险隔离 / 跨项目连线
              </span>
            </div>
            <span className="legend-hint">拖动圆圈调整布局 · 悬停高亮关系 · 点击查看档案</span>
          </div>
        </div>
      </div>

      {selectedPersonId && (
        <aside className="person-drawer" aria-label="人物知识卡片">
          <div className="drawer-header">
            <div className="drawer-header-text">
              <span className="drawer-path num-tabular">
                {selectedPerson?.notePath ?? "people/"}
              </span>
              <h2 className="drawer-title">
                {selectedPerson?.name ?? "加载中…"}
                {selectedPerson && (
                  <span className={`badge ${roleBadgeClass(selectedPerson.roleType)}`}>
                    {ROLE_LABELS[selectedPerson.roleType]}
                  </span>
                )}
              </h2>
            </div>

            <button
              type="button"
              className="btn btn-ghost btn-sm btn-icon"
              aria-label="关闭人物卡片"
              title="关闭人物卡片"
              onClick={() => void selectPerson(null)}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>

          <div className="drawer-tabs-bar">
            <div className="seg-group" role="tablist" aria-label="人物卡片视图">
              <button
                type="button"
                role="tab"
                aria-selected={drawerTab === "overview"}
                className={`seg-tab ${drawerTab === "overview" ? "seg-tab--active" : ""}`}
                onClick={() => setDrawerTab("overview")}
              >
                档案概览
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={drawerTab === "markdown"}
                className={`seg-tab ${drawerTab === "markdown" ? "seg-tab--active" : ""}`}
                onClick={() => setDrawerTab("markdown")}
              >
                <FileCode2 size={13} aria-hidden="true" />
                Markdown 源码
              </button>
            </div>
            {selectedPerson?.hasUnreadUpdate && (
              <span className="micro-tag micro-tag-blue">待阅新动态</span>
            )}
          </div>

          <div className="drawer-body">
            {loadingPersonDetail && !selectedPerson ? (
              <p className="muted-copy">正在读取人物档案…</p>
            ) : selectedPerson ? (
              drawerTab === "markdown" ? (
                <div className="md-preview-box">
                  {selectedPersonDetail?.note ? (
                    <WikilinkText text={selectedPersonDetail.note.content} multiline />
                  ) : (
                    <p className="muted-copy">暂无 Markdown 源码。</p>
                  )}
                </div>
              ) : (
                <>
                  <div className="person-submeta">
                    <span>{selectedPerson.org}</span>
                    {selectedPerson.aliases.length > 0 && (
                      <span className="muted-copy">
                        别名 / 代号：{selectedPerson.aliases.join("、")}
                      </span>
                    )}
                  </div>

                  {selectedPerson.hasUnreadUpdate && (
                    <div className="unread-callout">
                      <div className="unread-callout-text">
                        <strong>
                          <span className="dot-indicator dot-blue" aria-hidden="true" />
                          有新同步动态待查阅
                        </strong>
                        <p>{selectedPerson.unreadSummary ?? "后台刚导入涉及该人物的新材料。"}</p>
                      </div>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => void markPersonRead(selectedPerson.id)}
                      >
                        <UserCheck size={14} aria-hidden="true" />
                        已知悉 · 消除蓝点
                      </button>
                    </div>
                  )}

                  {recentMentions.length > 0 && (
                    <section className="drawer-section">
                      <h3 className="drawer-section-title">最近原话提及与溯源</h3>
                      <div className="stack-list">
                        {recentMentions.map((mention, idx) => (
                          <div key={`${mention.materialId}-${idx}`} className="recent-mention-item">
                            <div className="recent-mention-meta">
                              <span className="num-tabular">{mention.timestamp || "原话"}</span>
                              <span>{mention.materialTitle}</span>
                            </div>
                            <p className="recent-mention-quote">{mention.quote}</p>
                            <button
                              type="button"
                              className="anchor-jump-btn"
                              onClick={() =>
                                void focusEvidenceQuote(
                                  {
                                    materialId: mention.materialId,
                                    materialTitle: mention.materialTitle,
                                    quote: mention.quote,
                                    speaker: mention.speaker,
                                    timestamp: mention.timestamp,
                                  },
                                  mention.projectId,
                                )
                              }
                            >
                              <MapPin size={12} aria-hidden="true" />
                              <span>跳转到原文高亮</span>
                            </button>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}

                  <section className="drawer-section">
                    <h3 className="drawer-section-title">立场与核心诉求</h3>
                    <p className="body-copy">{selectedPerson.stance}</p>
                    {selectedPerson.coreConcerns.length > 0 && (
                      <ul className="compact-list">
                        {selectedPerson.coreConcerns.map((concern) => (
                          <li key={concern}>{concern}</li>
                        ))}
                      </ul>
                    )}
                  </section>

                  {(selectedPerson.redlines.length > 0 ||
                    selectedPerson.mustNotMention.length > 0) && (
                    <section className="drawer-section">
                      <h3 className="drawer-section-title section-title-alert">
                        <ShieldAlert size={14} aria-hidden="true" />
                        口径红线与禁词清单
                      </h3>
                      {selectedPerson.redlines.length > 0 && (
                        <ul className="compact-list alert-list">
                          {selectedPerson.redlines.map((rule) => (
                            <li key={rule}>{rule}</li>
                          ))}
                        </ul>
                      )}
                      {selectedPerson.mustNotMention.length > 0 && (
                        <div className="chip-wrap">
                          {selectedPerson.mustNotMention.map((term) => (
                            <span key={term} className="badge badge-danger">
                              禁用：{term}
                            </span>
                          ))}
                        </div>
                      )}
                    </section>
                  )}

                  <section className="drawer-section">
                    <h3 className="drawer-section-title">关联项目双向链接</h3>
                    <div className="linked-projects-list">
                      {selectedPerson.linkedProjects.map((lp) => (
                        <button
                          key={lp.projectId}
                          type="button"
                          className={`linked-project-row ${lp.isCrossProject ? "is-cross" : ""}`}
                          onClick={() => void jumpToVaultNote(lp.projectId, "structured")}
                        >
                          <div className="linked-project-main">
                            {lp.projectCode && (
                              <span className="project-code num-tabular">[[{lp.projectCode}]]</span>
                            )}
                            <span className="linked-project-name">{lp.projectName}</span>
                          </div>
                          <span className="linked-project-rel">
                            {lp.relationLabel}
                            {lp.isCrossProject ? " · 已隔离" : ""}
                          </span>
                        </button>
                      ))}
                    </div>
                  </section>

                  {selectedPersonDetail?.relatedDrafts &&
                    selectedPersonDetail.relatedDrafts.length > 0 && (
                      <section className="drawer-section">
                        <div className="section-head-inline">
                          <h3 className="drawer-section-title">针对该人物的隔离草稿</h3>
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            onClick={() => void jumpToVaultNote("progress", "structured")}
                          >
                            编辑草稿
                          </button>
                        </div>
                        {selectedPersonDetail.relatedDrafts.map((draft) => (
                          <div key={draft.id} className="mini-draft-card">
                            <div className="mini-draft-head">
                              <strong>{draft.title}</strong>
                              <span
                                className={`badge ${draft.policyCheck.passed ? "badge-ok" : "badge-danger"}`}
                              >
                                {draft.policyCheck.passed ? "合规通过" : "存在违规"}
                              </span>
                            </div>
                            <p className="mini-draft-preview">{draft.content}</p>
                          </div>
                        ))}
                      </section>
                    )}
                </>
              )
            ) : (
              <p className="muted-copy">未找到该人物档案。</p>
            )}
          </div>

          {selectedPerson && (
            <div className="drawer-footer">
              <div className="memo-form">
                <input
                  type="text"
                  className="input"
                  aria-label="追加人物备忘"
                  placeholder="快速补充一条拜访印象或口径提醒…"
                  value={memoInput}
                  onChange={(e) => setMemoInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleAppendMemo();
                  }}
                />
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={savingMemo || !memoInput.trim()}
                  onClick={() => void handleAppendMemo()}
                >
                  <Send size={13} aria-hidden="true" />
                  追加
                </button>
              </div>
              {memoStatus && <p className="status-feedback">{memoStatus}</p>}
            </div>
          )}
        </aside>
      )}
    </div>
  );
}
