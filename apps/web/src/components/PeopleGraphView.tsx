import type {
  PeopleGraphEdge,
  PeopleGraphProjectNode,
  PersonProfile,
  PersonRoleType,
} from "@cangting/shared";
import {
  ArrowLeft,
  CheckCheck,
  LayoutGrid,
  Maximize2,
  Minus,
  Network,
  Plus,
  RotateCcw,
  Search,
  ShieldAlert,
  Sparkles,
  UserCheck,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import {
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useWorkspaceStore } from "../store/useWorkspaceStore";
import { Select } from "./Dropdown";
import { AnimatedNumber, EASE_OUT, SPRING_PILL } from "./MotionPrimitives";

const CANVAS_W = 1140;
const CANVAS_H = 660;
const CARD_W = 228;
const CARD_H = 82;
const HUB_W = 216;
const HUB_H = 92;

const ROLE_LABELS: Record<PersonRoleType, string> = {
  owner_decision: "业主决策",
  owner_ops: "一线实操",
  channel_partner: "渠道代理",
  internal: "内部协同",
  sales: "我方销售",
};

const ROLE_PRIORITY: Record<PersonRoleType, number> = {
  owner_decision: 0,
  channel_partner: 1,
  owner_ops: 2,
  internal: 3,
  sales: 4,
};

const CLUSTER_PALETTES = [
  { key: "owner", label: "主攻项目" },
  { key: "channel", label: "协同项目" },
  { key: "research", label: "科研直签" },
] as const;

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

function roleTone(roleType: PersonRoleType): "owner" | "channel" | "internal" {
  if (roleType === "owner_decision" || roleType === "owner_ops") return "owner";
  if (roleType === "channel_partner") return "channel";
  return "internal";
}

function visualLength(text: string): number {
  let len = 0;
  for (const ch of text) {
    len += /[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? 1 : 0.56;
  }
  return len;
}

function truncateText(text: string, maxVisualUnits: number): string {
  const clean = text.trim();
  if (visualLength(clean) <= maxVisualUnits) return clean;
  let acc = 0;
  let out = "";
  for (const ch of clean) {
    const w = /[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? 1 : 0.56;
    if (acc + w > maxVisualUnits - 0.8) break;
    out += ch;
    acc += w;
  }
  return `${out}…`;
}

function shortProjectName(name: string): string {
  if (name.includes("砚湖")) return "砚湖水库大坝检查";
  if (name.includes("望桐")) return "北洄河望桐桥巡查";
  if (name.includes("湾屿")) return "湾屿理工双机科研";
  return truncateText(name, 14);
}

function formatUpdateTime(ts: number): string {
  if (!ts) return "刚刚更新";
  const diffMs = Date.now() - ts;
  if (diffMs >= 0 && diffMs < 60_000) return "刚刚更新";
  if (diffMs >= 60_000 && diffMs < 3_600_000) {
    return `${Math.floor(diffMs / 60_000)} 分钟前更新`;
  }
  const d = new Date(ts);
  const now = new Date();
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  if (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  ) {
    return `今日 ${hh}:${mm} 更新`;
  }
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hh}:${mm} 更新`;
}

interface BoxPosition {
  x: number; // center x
  y: number; // center y
  w: number;
  h: number;
}

interface TerritoryHalo {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  title: string;
  subtitle: string;
  unreadCount?: number;
  tone: "owner" | "channel" | "alert" | "neutral" | "cluster-0" | "cluster-1" | "cluster-2";
  clickableProjectId?: string;
}

interface ComputedLayout {
  mode: "galaxy" | "clustered";
  halos: TerritoryHalo[];
  positions: Record<string, BoxPosition>;
  bridgePersonIds: Set<string>;
}

/**
 * Compute deterministic, collision-free layouts for BOTH graph modes:
 * - "galaxy" (Style C): All-projects constellation with project clusters & central bridge nodes
 * - "clustered" (Style A): Qichacha/B2B single-project faction territories with authority hierarchy
 */
function computeDualModeLayout(params: {
  isSingleProject: boolean;
  activeProjectId: string;
  people: PersonProfile[];
  projectNodes: PeopleGraphProjectNode[];
}): ComputedLayout {
  const { isSingleProject, activeProjectId, people, projectNodes } = params;
  const positions: Record<string, BoxPosition> = {};
  const halos: TerritoryHalo[] = [];
  const bridgePersonIds = new Set<string>();

  if (isSingleProject) {
    // =========================================================================
    // Style A: Qichacha / B2B Clustered Constellation (Single Project)
    // =========================================================================
    const activeProjNode =
      projectNodes.find((pn) => pn.projectId === activeProjectId && !pn.isCrossProject) ??
      projectNodes.find((pn) => !pn.isCrossProject) ??
      projectNodes[0];
    const crossProjNodes = projectNodes.filter(
      (pn) =>
        pn.id !== activeProjNode?.id && (pn.isCrossProject || pn.projectId !== activeProjectId),
    );

    const ownerDecisions = people.filter((p) => p.roleType === "owner_decision");
    const ownerOps = people.filter((p) => p.roleType === "owner_ops");
    const channelOrInternal = people.filter(
      (p) => p.roleType === "channel_partner" || p.roleType === "internal",
    );
    const salesPeople = people.filter((p) => p.roleType === "sales");

    const hasRightColumn = channelOrInternal.length > 0 || crossProjNodes.length > 0;
    const ownerZoneX = hasRightColumn ? 36 : 108;
    const ownerZoneW = hasRightColumn ? 316 : 380;
    const hubCenterX = hasRightColumn ? 565 : 770;
    const hubCenterY = salesPeople.length > 0 ? 350 : 325;

    // 1. Left Territory: Owner Faction (Stacked by authority: Decision top -> Ops bottom)
    if (ownerDecisions.length > 0 || ownerOps.length > 0) {
      const ownerUnreadCount = [...ownerDecisions, ...ownerOps].filter(
        (p) => p.hasUnreadUpdate,
      ).length;
      halos.push({
        id: "halo-owner",
        x: ownerZoneX,
        y: 66,
        w: ownerZoneW,
        h: 530,
        title: "业主方",
        subtitle: "",
        unreadCount: ownerUnreadCount,
        tone: "owner",
      });

      const ownerCx = ownerZoneX + ownerZoneW / 2;
      ownerDecisions.forEach((p, idx) => {
        const y =
          ownerDecisions.length === 1
            ? 200
            : 162 + idx * Math.min(106, 200 / Math.max(1, ownerDecisions.length - 1));
        positions[p.id] = { x: ownerCx, y, w: CARD_W, h: CARD_H };
      });
      ownerOps.forEach((p, idx) => {
        const y =
          ownerOps.length === 1
            ? 455
            : 405 + idx * Math.min(106, 170 / Math.max(1, ownerOps.length - 1));
        positions[p.id] = { x: ownerCx, y, w: CARD_W, h: CARD_H };
      });
    }

    // 2. Center: Active Project Hub (+ optional sales rep cleanly above hub)
    if (activeProjNode) {
      positions[activeProjNode.id] = {
        x: hubCenterX,
        y: hubCenterY,
        w: HUB_W,
        h: HUB_H,
      };
    }

    salesPeople.forEach((p, idx) => {
      positions[p.id] = {
        x: hubCenterX + (idx - (salesPeople.length - 1) / 2) * 230,
        y: 122,
        w: CARD_W,
        h: CARD_H,
      };
    });

    // 3. Right-Top Territory: Channel / Internal Partner Faction
    if (channelOrInternal.length > 0) {
      const rightX = 778;
      const rightW = 324;
      const rightH = crossProjNodes.length > 0 ? 275 : 530;
      const rightCx = rightX + rightW / 2;
      const hasChannel = channelOrInternal.some((p) => p.roleType === "channel_partner");
      const channelUnreadCount = channelOrInternal.filter((p) => p.hasUnreadUpdate).length;
      halos.push({
        id: "halo-channel",
        x: rightX,
        y: 66,
        w: rightW,
        h: rightH,
        title: hasChannel ? "渠道代理" : "内部协同",
        subtitle: "",
        unreadCount: channelUnreadCount,
        tone: "channel",
      });

      channelOrInternal.forEach((p, idx) => {
        const startY = crossProjNodes.length > 0 ? 210 : 240;
        const step = crossProjNodes.length > 0 ? 96 : 115;
        const offset = (idx - (channelOrInternal.length - 1) / 2) * step;
        positions[p.id] = { x: rightCx, y: startY + offset, w: CARD_W, h: CARD_H };
      });
    }

    // 4. Right-Bottom Territory: Cross-Project Isolation Zone
    if (crossProjNodes.length > 0) {
      const isoX = 778;
      const isoW = 324;
      const isoY = channelOrInternal.length > 0 ? 378 : 66;
      const isoH = channelOrInternal.length > 0 ? 218 : 300;
      halos.push({
        id: "halo-cross-isolation",
        x: isoX,
        y: isoY,
        w: isoW,
        h: isoH,
        title: "跨项目隔离",
        subtitle: "",
        tone: "alert",
      });

      crossProjNodes.forEach((pn, idx) => {
        positions[pn.id] = {
          x: isoX + isoW / 2,
          y: isoY + 128 + idx * 102,
          w: HUB_W + 18,
          h: 82,
        };
      });
    }

    return { mode: "clustered", halos, positions, bridgePersonIds };
  }

  // ===========================================================================
  // Style C: Multi-Project Galaxy Graph (All Projects)
  // ===========================================================================
  const uniqueProjects = projectNodes.filter(
    (pn, idx, arr) => arr.findIndex((x) => x.projectId === pn.projectId) === idx,
  );

  // Order known projects consistently: CT-26114 left, CT-26110 right, CT-26108 bottom
  const orderScore = (code: string) => {
    if (code === "CT-26114") return 0;
    if (code === "CT-26110") return 1;
    if (code === "CT-26108") return 2;
    return 10;
  };
  const orderedProjects = [...uniqueProjects].sort(
    (a, b) => orderScore(a.code) - orderScore(b.code) || a.code.localeCompare(b.code),
  );

  // Identify bridge people (linked to >= 2 distinct visible projects)
  const visibleProjIds = new Set(orderedProjects.map((p) => p.projectId));
  for (const person of people) {
    const linkedDistinct = new Set(
      person.linkedProjects
        .filter((lp) => visibleProjIds.has(lp.projectId))
        .map((lp) => lp.projectId),
    );
    if (linkedDistinct.size >= 2) {
      bridgePersonIds.add(person.id);
    }
  }

  const projectPeopleMap = new Map<string, PersonProfile[]>();
  for (const pn of orderedProjects) {
    projectPeopleMap.set(pn.projectId, []);
  }
  const unassignedPeople: PersonProfile[] = [];
  for (const person of people) {
    if (bridgePersonIds.has(person.id)) continue;
    const primaryLink =
      person.linkedProjects.find(
        (lp) => !lp.isCrossProject && projectPeopleMap.has(lp.projectId),
      ) ?? person.linkedProjects.find((lp) => projectPeopleMap.has(lp.projectId));
    if (primaryLink) {
      projectPeopleMap.get(primaryLink.projectId)?.push(person);
    } else {
      unassignedPeople.push(person);
    }
  }

  // Special balanced 3-cluster galaxy geometry (Left, Right, Bottom) with bridge hub center-top
  if (orderedProjects.length === 3) {
    const clusterSpecs = [
      { x: 24, y: 40, w: 350, h: 368, tone: "cluster-0" as const, layout: "vertical" as const },
      { x: 766, y: 40, w: 350, h: 368, tone: "cluster-1" as const, layout: "vertical" as const },
      { x: 195, y: 432, w: 750, h: 204, tone: "cluster-2" as const, layout: "horizontal" as const },
    ];

    orderedProjects.forEach((pn, idx) => {
      const spec = clusterSpecs[idx];
      if (!spec) return;
      const members = (projectPeopleMap.get(pn.projectId) ?? []).sort(
        (a, b) => (ROLE_PRIORITY[a.roleType] ?? 9) - (ROLE_PRIORITY[b.roleType] ?? 9),
      );
      const clusterUnreadCount = members.filter((m) => m.hasUnreadUpdate).length;

      halos.push({
        id: `galaxy-halo-${pn.projectId}`,
        x: spec.x,
        y: spec.y,
        w: spec.w,
        h: spec.h,
        title: `${pn.code} · ${shortProjectName(pn.name)}`,
        subtitle: "",
        unreadCount: clusterUnreadCount,
        tone: spec.tone,
        clickableProjectId: pn.projectId,
      });

      if (spec.layout === "vertical") {
        // Put project hub pill at top inside halo, members stacked with clean air for hierarchy pill
        const cx = spec.x + spec.w / 2;
        positions[pn.id] = { x: cx, y: spec.y + 74, w: 218, h: 46 };
        members.forEach((m, mIdx) => {
          const y = members.length === 1 ? spec.y + 225 : spec.y + 174 + mIdx * 124;
          positions[m.id] = { x: cx, y, w: CARD_W, h: CARD_H };
        });
      } else {
        // Bottom wide cluster: hub at top-center, members widely spaced so hierarchy pill sits cleanly between them
        const cx = spec.x + spec.w / 2;
        positions[pn.id] = { x: cx, y: spec.y + 66, w: 224, h: 46 };
        const count = Math.max(1, members.length);
        const span = Math.min(420, (count - 1) * 410);
        members.forEach((m, mIdx) => {
          const mx = count === 1 ? cx : cx - span / 2 + (mIdx * span) / (count - 1);
          positions[m.id] = { x: mx, y: spec.y + 148, w: CARD_W, h: CARD_H };
        });
      }
    });

    // Place bridge people cleanly in the central corridor between top clusters
    const bridges = people
      .filter((p) => bridgePersonIds.has(p.id))
      .sort((a, b) => (ROLE_PRIORITY[a.roleType] ?? 9) - (ROLE_PRIORITY[b.roleType] ?? 9));
    bridges.forEach((bp, idx) => {
      const y = bridges.length === 1 ? 215 : 155 + idx * 124;
      positions[bp.id] = { x: CANVAS_W / 2, y, w: CARD_W + 14, h: CARD_H + 6 };
    });
  } else {
    // General N-project balanced grid fallback (handles 1, 2, 4+ projects seamlessly)
    const count = Math.max(1, orderedProjects.length);
    const cols = count === 1 ? 1 : 2;
    const rows = Math.ceil(count / cols);
    const cellW = Math.floor((CANVAS_W - 72 - (cols - 1) * 40) / cols);
    const cellH = Math.floor((CANVAS_H - 92 - (rows - 1) * 28) / rows);

    orderedProjects.forEach((pn, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const x = 36 + col * (cellW + 40);
      const y = 48 + row * (cellH + 28);
      const members = (projectPeopleMap.get(pn.projectId) ?? []).sort(
        (a, b) => (ROLE_PRIORITY[a.roleType] ?? 9) - (ROLE_PRIORITY[b.roleType] ?? 9),
      );
      const clusterUnreadCount = members.filter((m) => m.hasUnreadUpdate).length;
      const tone = CLUSTER_PALETTES[idx % CLUSTER_PALETTES.length];
      halos.push({
        id: `galaxy-halo-${pn.projectId}`,
        x,
        y,
        w: cellW,
        h: cellH,
        title: `${pn.code} · ${shortProjectName(pn.name)}`,
        subtitle: "",
        unreadCount: clusterUnreadCount,
        tone: `cluster-${idx % 3}` as TerritoryHalo["tone"],
        clickableProjectId: pn.projectId,
      });
      void tone;

      const cx = x + cellW / 2;
      positions[pn.id] = { x: cx, y: y + 72, w: 208, h: 50 };
      members.forEach((m, mIdx) => {
        const subCols = Math.min(2, Math.max(1, members.length));
        const sc = mIdx % subCols;
        const sr = Math.floor(mIdx / subCols);
        const mx = subCols === 1 ? cx : cx + (sc === 0 ? -118 : 118);
        const my = y + 165 + sr * 98;
        positions[m.id] = { x: mx, y: my, w: CARD_W, h: CARD_H };
      });
    });

    const bridges = people.filter((p) => bridgePersonIds.has(p.id));
    bridges.forEach((bp, idx) => {
      positions[bp.id] = {
        x: CANVAS_W / 2,
        y: 260 + idx * 105,
        w: CARD_W + 14,
        h: CARD_H + 6,
      };
    });
  }

  // Fallback for any unassigned nodes
  unassignedPeople.forEach((p, idx) => {
    positions[p.id] = {
      x: 160 + (idx % 4) * 240,
      y: 320 + Math.floor(idx / 4) * 110,
      w: CARD_W,
      h: CARD_H,
    };
  });

  return { mode: "galaxy", halos, positions, bridgePersonIds };
}

/**
 * Compute edge attachment point on rectangle perimeter so arrows never disappear behind cards.
 */
function rectBorderPoint(from: BoxPosition, to: BoxPosition, pad = 6): { x: number; y: number } {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) {
    return { x: from.x, y: from.y };
  }
  const hw = from.w / 2 + pad;
  const hh = from.h / 2 + pad;
  const tx = Math.abs(dx) > 0.001 ? hw / Math.abs(dx) : Number.POSITIVE_INFINITY;
  const ty = Math.abs(dy) > 0.001 ? hh / Math.abs(dy) : Number.POSITIVE_INFINITY;
  const t = Math.min(tx, ty);
  return {
    x: from.x + dx * t,
    y: from.y + dy * t,
  };
}

function buildCurvedEdgeGeometry(
  sourceBox: BoxPosition,
  targetBox: BoxPosition,
  edge: PeopleGraphEdge,
): { d: string; labelX: number; labelY: number } {
  const start = rectBorderPoint(sourceBox, targetBox, 4);
  const end = rectBorderPoint(targetBox, sourceBox, 9);
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const dist = Math.hypot(dx, dy) || 1;
  const nx = -dy / dist;
  const ny = dx / dist;

  // Give conflict/cross-project edges a clear graceful arc so they never collide with straight lines
  let curveOffset = 0;
  if (edge.kind === "conflict") {
    curveOffset = -56;
  } else if (edge.kind === "cross_project") {
    curveOffset = 34;
  } else if (edge.kind === "channel") {
    curveOffset = -26;
  } else if (edge.kind === "hierarchy") {
    curveOffset = 0;
  } else {
    curveOffset = Math.min(22, dist * 0.08);
  }

  const cx = (start.x + end.x) / 2 + nx * curveOffset;
  const cy = (start.y + end.y) / 2 + ny * curveOffset;
  // Quadratic midpoint at t=0.5: 0.25*P0 + 0.5*C + 0.25*P1
  const labelX = 0.25 * start.x + 0.5 * cx + 0.25 * end.x;
  const labelY = 0.25 * start.y + 0.5 * cy + 0.25 * end.y;
  return {
    d: `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${end.x.toFixed(1)} ${end.y.toFixed(1)}`,
    labelX,
    labelY,
  };
}

export function PeopleGraphView() {
  const {
    peopleGraph,
    graphFilters,
    selectedPersonId,
    projectsList,
    setGraphFilters,
    selectPerson,
    markPersonRead,
    markAllRead,
    openProjectDetail,
  } = useWorkspaceStore();

  const [viewMode, setViewMode] = useState<"graph" | "cards">("graph");
  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [isPanning, setIsPanning] = useState(false);
  const panStartRef = useRef<{
    clientX: number;
    clientY: number;
    panX: number;
    panY: number;
  } | null>(null);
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

  // Reset pan/zoom smoothly whenever switching between All-Projects Galaxy and Single-Project Clustered
  const activeProjectId = graphFilters.projectId;
  const prevProjectIdRef = useRef(activeProjectId);
  useEffect(() => {
    if (prevProjectIdRef.current !== activeProjectId) {
      prevProjectIdRef.current = activeProjectId;
      setZoom(1);
      setPan({ x: 0, y: 0 });
      setHoveredNodeId(null);
    }
  }, [activeProjectId]);

  const people = peopleGraph?.people ?? [];
  const projectNodes = peopleGraph?.projectNodes ?? [];
  const rawEdges = peopleGraph?.edges ?? [];
  const stats = peopleGraph?.stats ?? { totalPeople: 0, unreadCount: 0, redlineAlertCount: 0 };

  const isSingleProject = Boolean(activeProjectId);

  const layout = useMemo(
    () =>
      computeDualModeLayout({
        isSingleProject,
        activeProjectId,
        people,
        projectNodes,
      }),
    [isSingleProject, activeProjectId, people, projectNodes],
  );

  // Filter edges so Galaxy mode stays crystal-clear (show bridge/cross/conflict/hierarchy/channel edges;
  // omit redundant intra-cluster project links for non-bridge members already visually enclosed inside cluster halo)
  const visibleEdges = useMemo(() => {
    return rawEdges.filter((edge) => {
      if (!layout.positions[edge.source] || !layout.positions[edge.target]) return false;
      if (isSingleProject) return true;
      if (edge.kind === "conflict" || edge.kind === "hierarchy" || edge.kind === "channel") {
        return true;
      }
      if (edge.kind === "cross_project" || edge.isAlert) return true;
      // In Galaxy mode, keep project links for bridge nodes & sales rep so bridges visually connect clusters
      return layout.bridgePersonIds.has(edge.source) || edge.source === "person-lin-ke";
    });
  }, [rawEdges, layout.positions, layout.bridgePersonIds, isSingleProject]);

  const focusNodeId = hoveredNodeId ?? selectedPersonId;
  const connectedNodeIds = useMemo(() => {
    const set = new Set<string>();
    if (!focusNodeId) return set;
    set.add(focusNodeId);
    for (const edge of visibleEdges) {
      if (edge.source === focusNodeId) set.add(edge.target);
      if (edge.target === focusNodeId) set.add(edge.source);
    }
    return set;
  }, [focusNodeId, visibleEdges]);

  const sortedCardsPeople = useMemo(() => {
    return [...people].sort((a, b) => {
      if (a.hasUnreadUpdate !== b.hasUnreadUpdate) return a.hasUnreadUpdate ? -1 : 1;
      if (a.hasRedlineAlert !== b.hasRedlineAlert) return a.hasRedlineAlert ? -1 : 1;
      return (ROLE_PRIORITY[a.roleType] ?? 9) - (ROLE_PRIORITY[b.roleType] ?? 9);
    });
  }, [people]);

  const unreadPeople = useMemo(
    () =>
      people
        .filter((p) => p.hasUnreadUpdate)
        .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)),
    [people],
  );

  const hoveredUnreadPerson = useMemo(() => {
    if (!hoveredNodeId || isPanning || hoveredNodeId === selectedPersonId) return null;
    const found = people.find((p) => p.id === hoveredNodeId);
    return found?.hasUnreadUpdate ? found : null;
  }, [hoveredNodeId, isPanning, people, selectedPersonId]);

  const handleCanvasPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    const target = e.target as Element;
    if (target.closest("[data-interactive-node='true']")) return;
    setIsPanning(true);
    panStartRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      panX: pan.x,
      panY: pan.y,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleCanvasPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (!isPanning || !panStartRef.current) return;
    const dx = e.clientX - panStartRef.current.clientX;
    const dy = e.clientY - panStartRef.current.clientY;
    setPan({
      x: Math.max(-360, Math.min(360, panStartRef.current.panX + dx)),
      y: Math.max(-240, Math.min(240, panStartRef.current.panY + dy)),
    });
  };

  const handleCanvasPointerUp = () => {
    setIsPanning(false);
    panStartRef.current = null;
  };

  const handleCanvasWheel = (e: ReactWheelEvent<SVGSVGElement>) => {
    if (!e.ctrlKey && !e.metaKey && Math.abs(e.deltaY) < 4) return;
    e.preventDefault();
    const delta = e.deltaY > 0 ? -0.08 : 0.08;
    setZoom((z) => Math.max(0.65, Math.min(1.6, Number((z + delta).toFixed(2)))));
  };

  const resetViewport = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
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
            {isSingleProject && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void setGraphFilters({ projectId: "" })}
              >
                <ArrowLeft size={13} aria-hidden="true" />
                全部
              </button>
            )}

            <Select
              ariaLabel="按项目筛选人物"
              size="sm"
              className="filter-select"
              value={graphFilters.projectId}
              onChange={(v) => void setGraphFilters({ projectId: v })}
              options={[
                { value: "", label: "全部项目" },
                ...projectsList.map((p) => ({
                  value: p.id,
                  label: `${p.code} · ${shortProjectName(p.name)}`,
                })),
              ]}
            />

            <button
              type="button"
              className={`chip ${
                !graphFilters.onlyUnread && !graphFilters.onlyAlert && !graphFilters.roleType
                  ? "active"
                  : ""
              }`}
              onClick={() =>
                void setGraphFilters({ roleType: "", onlyUnread: false, onlyAlert: false })
              }
            >
              全部 <AnimatedNumber value={stats.totalPeople} />
            </button>

            <button
              type="button"
              className={`chip chip-unread ${stats.unreadCount > 0 ? "has-count" : ""} ${
                graphFilters.onlyUnread ? "active" : ""
              }`}
              aria-pressed={graphFilters.onlyUnread}
              onClick={() => void setGraphFilters({ onlyUnread: !graphFilters.onlyUnread })}
            >
              <span
                className={`dot-indicator dot-blue ${stats.unreadCount > 0 ? "is-pulsing" : ""}`}
                aria-hidden="true"
              />
              新信息 <AnimatedNumber value={stats.unreadCount} />
            </button>

            <button
              type="button"
              className={`chip chip-alert ${graphFilters.onlyAlert ? "active" : ""}`}
              aria-pressed={graphFilters.onlyAlert}
              onClick={() => void setGraphFilters({ onlyAlert: !graphFilters.onlyAlert })}
            >
              <span className="dot-indicator dot-red" aria-hidden="true" />
              红线 <AnimatedNumber value={stats.redlineAlertCount} />
            </button>
          </div>

          <div className="toolbar-row toolbar-row-end">
            <div className="search-input-wrap">
              <Search size={14} className="search-input-icon" aria-hidden="true" />
              <input
                type="search"
                className="input input--with-icon toolbar-search-input"
                aria-label="筛选人物"
                placeholder="搜姓名或单位…"
                value={searchDraft}
                onChange={(e) => setSearchDraft(e.target.value)}
              />
            </div>

            <fieldset className="seg-group fieldset-bare" aria-label="人物展示模式">
              <button
                type="button"
                className={`seg-tab has-motion-pill ${viewMode === "graph" ? "seg-tab--active" : ""}`}
                aria-pressed={viewMode === "graph"}
                onClick={() => setViewMode("graph")}
              >
                {viewMode === "graph" && (
                  <motion.span
                    layoutId="people-view-pill"
                    className="seg-tab-pill"
                    transition={SPRING_PILL}
                    aria-hidden="true"
                  />
                )}
                <span className="seg-tab-content">
                  <Network size={13} aria-hidden="true" />
                  图谱
                </span>
              </button>
              <button
                type="button"
                className={`seg-tab has-motion-pill ${viewMode === "cards" ? "seg-tab--active" : ""}`}
                aria-pressed={viewMode === "cards"}
                onClick={() => setViewMode("cards")}
              >
                {viewMode === "cards" && (
                  <motion.span
                    layoutId="people-view-pill"
                    className="seg-tab-pill"
                    transition={SPRING_PILL}
                    aria-hidden="true"
                  />
                )}
                <span className="seg-tab-content">
                  <LayoutGrid size={13} aria-hidden="true" />
                  列表
                </span>
              </button>
            </fieldset>

            {stats.unreadCount > 0 && unreadPeople.length === 0 && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => void markAllRead()}
              >
                <CheckCheck size={14} aria-hidden="true" />
                全已读
              </button>
            )}
          </div>
        </div>

        {unreadPeople.length > 0 && (
          <section className="people-unread-bar" aria-label="人物新信息更新提醒">
            <div className="people-unread-bar-left">
              <span className="people-unread-bar-label">
                <span className="unread-pulse-dot" aria-hidden="true" />
                <strong>{unreadPeople.length} 位人物有新信息更新</strong>
              </span>
              <div className="people-unread-bar-chips">
                {unreadPeople.map((person) => {
                  const isActive = selectedPersonId === person.id;
                  return (
                    <button
                      key={person.id}
                      type="button"
                      className={`unread-jump-chip ${isActive ? "is-active" : ""}`}
                      title={person.unreadSummary ?? `${person.name} 有新信息更新，点击查看`}
                      onMouseEnter={() => setHoveredNodeId(person.id)}
                      onMouseLeave={() => setHoveredNodeId(null)}
                      onClick={() => void selectPerson(person.id)}
                    >
                      <span className="unread-jump-name">{person.name}</span>
                      {person.unreadSummary && (
                        <span className="unread-jump-snippet">
                          {truncateText(person.unreadSummary, 14)}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="people-unread-bar-actions">
              <button
                type="button"
                className="btn btn-ghost btn-sm people-unread-bar-btn"
                onClick={() => void setGraphFilters({ onlyUnread: !graphFilters.onlyUnread })}
              >
                {graphFilters.onlyUnread ? "显示全部" : "仅看更新"}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm people-unread-bar-btn"
                onClick={() => void markAllRead()}
              >
                <CheckCheck size={13} aria-hidden="true" />
                全部标为已读
              </button>
            </div>
          </section>
        )}

        {viewMode === "cards" ? (
          <motion.div
            className="people-cards-scroll"
            key="people-cards"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0, transition: { duration: 0.2, ease: EASE_OUT } }}
          >
            <div className="people-directory-grid">
              {sortedCardsPeople.map((person) => {
                const selected = selectedPersonId === person.id;
                return (
                  <article
                    key={person.id}
                    className={`directory-person-card ${selected ? "is-selected" : ""} ${
                      person.hasUnreadUpdate ? "has-unread" : ""
                    } ${person.hasRedlineAlert ? "has-alert" : ""}`}
                  >
                    <button
                      type="button"
                      className="directory-card-click"
                      onClick={() => void selectPerson(person.id)}
                    >
                      <div className="directory-card-top">
                        <span
                          className={`directory-avatar tone-${roleTone(person.roleType)} ${
                            person.hasUnreadUpdate ? "has-unread" : ""
                          } ${person.hasRedlineAlert ? "has-alert" : ""}`}
                        >
                          {getInitials(person.name)}
                          {person.hasUnreadUpdate && (
                            <span className="node-unread-dot-sm is-pulsing" aria-hidden="true" />
                          )}
                        </span>
                        <div className="directory-identity">
                          <div className="directory-name-row">
                            <strong>{person.name}</strong>
                            <span className={`badge ${roleBadgeClass(person.roleType)}`}>
                              {ROLE_LABELS[person.roleType]}
                            </span>
                            {person.hasUnreadUpdate && (
                              <span className="badge badge-unread-solid">
                                <span className="unread-pulse-dot-white" aria-hidden="true" />
                                新信息
                              </span>
                            )}
                          </div>
                          <span className="muted-copy">{person.org}</span>
                        </div>
                      </div>

                      {person.hasUnreadUpdate && (
                        <div className="directory-unread-note">
                          <div className="directory-unread-head">
                            <span className="directory-unread-title">
                              <Sparkles size={12} aria-hidden="true" />
                              新信息更新
                            </span>
                            <span className="directory-unread-time num-tabular">
                              {formatUpdateTime(person.updatedAt)}
                            </span>
                          </div>
                          <p className="directory-unread-summary">
                            {person.unreadSummary ?? "该人物档案刚同步了新材料，点击查阅详情。"}
                          </p>
                        </div>
                      )}

                      <div className="directory-card-foot">
                        <div className="chip-wrap">
                          {person.linkedProjects.map((lp) => (
                            <span key={lp.projectId} className="badge badge-neutral num-tabular">
                              {lp.projectCode}
                            </span>
                          ))}
                        </div>
                        {person.hasRedlineAlert && (
                          <span className="micro-tag micro-tag-red">
                            <ShieldAlert size={11} aria-hidden="true" />
                            {person.redlines.length > 0
                              ? `${person.redlines.length} 条红线`
                              : "含红线"}
                          </span>
                        )}
                      </div>
                    </button>

                    {person.hasUnreadUpdate && (
                      <div className="directory-card-quick">
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => void markPersonRead(person.id)}
                        >
                          <UserCheck size={13} aria-hidden="true" />
                          标为已读
                        </button>
                      </div>
                    )}
                  </article>
                );
              })}

              {sortedCardsPeople.length === 0 && (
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
          </motion.div>
        ) : (
          <div className="graph-canvas-wrap">
            {/* Floating zoom / fit controls */}
            <div className="graph-controls" aria-label="图谱缩放控制">
              <button
                type="button"
                className="btn btn-ghost btn-sm btn-icon"
                aria-label="缩小图谱"
                title="缩小"
                onClick={() => setZoom((z) => Math.max(0.65, Number((z - 0.12).toFixed(2))))}
              >
                <Minus size={14} aria-hidden="true" />
              </button>
              <span className="zoom-readout num-tabular">{Math.round(zoom * 100)}%</span>
              <button
                type="button"
                className="btn btn-ghost btn-sm btn-icon"
                aria-label="放大图谱"
                title="放大"
                onClick={() => setZoom((z) => Math.min(1.6, Number((z + 0.12).toFixed(2))))}
              >
                <Plus size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm btn-icon"
                aria-label="自适应居中"
                title="自适应居中"
                onClick={resetViewport}
              >
                <Maximize2 size={13} aria-hidden="true" />
              </button>
              {(zoom !== 1 || pan.x !== 0 || pan.y !== 0) && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  title="重置视图"
                  onClick={resetViewport}
                >
                  <RotateCcw size={12} aria-hidden="true" />
                  重置
                </button>
              )}
            </div>

            <div className={`graph-viewport ${isPanning ? "is-panning" : ""}`}>
              {people.length === 0 ? (
                <div className="graph-empty">
                  <p className="muted-copy">当前筛选条件下没有匹配的人物节点。</p>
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
                      清空筛选条件
                    </button>
                  )}
                </div>
              ) : (
                <svg
                  className="constellation-svg"
                  viewBox={`0 0 ${CANVAS_W} ${CANVAS_H}`}
                  preserveAspectRatio="xMidYMid meet"
                  role="img"
                  aria-label={isSingleProject ? "单项目人员关系图" : "多项目人员关系图"}
                  onPointerDown={handleCanvasPointerDown}
                  onPointerMove={handleCanvasPointerMove}
                  onPointerUp={handleCanvasPointerUp}
                  onPointerCancel={handleCanvasPointerUp}
                  onWheel={handleCanvasWheel}
                >
                  <defs>
                    <marker
                      id="arrow-default"
                      viewBox="0 0 10 10"
                      refX="8.5"
                      refY="5"
                      markerWidth="7"
                      markerHeight="7"
                      orient="auto-start-reverse"
                    >
                      <path d="M 1 1.5 L 9 5 L 1 8.5 z" className="svg-marker-default" />
                    </marker>
                    <marker
                      id="arrow-hierarchy"
                      viewBox="0 0 10 10"
                      refX="8.5"
                      refY="5"
                      markerWidth="7"
                      markerHeight="7"
                      orient="auto-start-reverse"
                    >
                      <path d="M 1 1.5 L 9 5 L 1 8.5 z" className="svg-marker-owner" />
                    </marker>
                    <marker
                      id="arrow-alert"
                      viewBox="0 0 10 10"
                      refX="8.5"
                      refY="5"
                      markerWidth="7"
                      markerHeight="7"
                      orient="auto-start-reverse"
                    >
                      <path d="M 1 1.5 L 9 5 L 1 8.5 z" className="svg-marker-alert" />
                    </marker>
                  </defs>

                  <g
                    transform={`translate(${CANVAS_W / 2 + pan.x}, ${CANVAS_H / 2 + pan.y}) scale(${zoom}) translate(${-CANVAS_W / 2}, ${-CANVAS_H / 2})`}
                  >
                    {/* 1. Territory / Project Cluster Halos */}
                    {layout.halos.map((halo) => {
                      const targetClusterId = halo.clickableProjectId;
                      return (
                        <g
                          key={halo.id}
                          role={targetClusterId ? "button" : undefined}
                          tabIndex={targetClusterId ? 0 : undefined}
                          aria-label={
                            targetClusterId ? `进入 ${halo.title} 单项目阵营视图` : undefined
                          }
                          className={`svg-halo svg-halo--${halo.tone} ${
                            targetClusterId ? "is-clickable" : ""
                          }`}
                          data-interactive-node={targetClusterId ? "true" : undefined}
                          onClick={
                            targetClusterId
                              ? () => void setGraphFilters({ projectId: targetClusterId })
                              : undefined
                          }
                          onKeyDown={
                            targetClusterId
                              ? (e) => {
                                  if (e.key === "Enter" || e.key === " ") {
                                    e.preventDefault();
                                    void setGraphFilters({ projectId: targetClusterId });
                                  }
                                }
                              : undefined
                          }
                        >
                          <rect
                            x={halo.x}
                            y={halo.y}
                            width={halo.w}
                            height={halo.h}
                            rx={18}
                            className="svg-halo-rect"
                          />
                          <text x={halo.x + 16} y={halo.y + 24} className="svg-halo-title">
                            {halo.title}
                          </text>
                          {halo.unreadCount && halo.unreadCount > 0 ? (
                            <g
                              className="svg-halo-unread-pill"
                              transform={`translate(${halo.x + halo.w - 14}, ${halo.y + 10})`}
                            >
                              <rect
                                x={-82}
                                y={0}
                                width={82}
                                height={20}
                                rx={10}
                                className="svg-halo-unread-bg"
                              />
                              <circle cx={-71} cy={10} r={3} className="svg-halo-unread-dot" />
                              <text x={-64} y={13.5} className="svg-halo-unread-text">
                                {halo.unreadCount} 位有更新
                              </text>
                            </g>
                          ) : (
                            <text
                              x={halo.x + halo.w - 16}
                              y={halo.y + 24}
                              textAnchor="end"
                              className="svg-halo-sub"
                            >
                              {halo.subtitle}
                            </text>
                          )}
                        </g>
                      );
                    })}

                    {/* 2. Curved Edges with Arrowheads */}
                    {visibleEdges.map((edge) => {
                      const sBox = layout.positions[edge.source];
                      const tBox = layout.positions[edge.target];
                      if (!sBox || !tBox) return null;
                      const geom = buildCurvedEdgeGeometry(sBox, tBox, edge);
                      const isConnected =
                        Boolean(focusNodeId) &&
                        (edge.source === focusNodeId || edge.target === focusNodeId);
                      const isDimmed = Boolean(hoveredNodeId && !isConnected);
                      const markerId = edge.isAlert
                        ? "url(#arrow-alert)"
                        : edge.kind === "hierarchy"
                          ? "url(#arrow-hierarchy)"
                          : "url(#arrow-default)";

                      return (
                        <g
                          key={edge.id}
                          className={[
                            "svg-edge-group",
                            edge.isAlert ? "is-alert" : "",
                            edge.kind ? `kind-${edge.kind}` : "",
                            isConnected ? "is-focused" : "",
                            isDimmed ? "is-dimmed" : "",
                          ]
                            .filter(Boolean)
                            .join(" ")}
                        >
                          <path
                            d={geom.d}
                            fill="none"
                            markerEnd={markerId}
                            className="svg-edge-path"
                          />
                        </g>
                      );
                    })}

                    {/* 3. Background-masked Edge Labels (always legible on key edges) */}
                    {visibleEdges.map((edge) => {
                      const sBox = layout.positions[edge.source];
                      const tBox = layout.positions[edge.target];
                      if (!sBox || !tBox) return null;
                      const isConnected =
                        Boolean(focusNodeId) &&
                        (edge.source === focusNodeId || edge.target === focusNodeId);
                      const alwaysShow =
                        edge.isAlert ||
                        edge.kind === "conflict" ||
                        edge.kind === "cross_project" ||
                        edge.kind === "hierarchy" ||
                        edge.kind === "channel" ||
                        isSingleProject;
                      if (!alwaysShow && !isConnected) return null;

                      const isDimmed = Boolean(hoveredNodeId && !isConnected);
                      const geom = buildCurvedEdgeGeometry(sBox, tBox, edge);
                      const labelText = truncateText(edge.relation, 14);
                      const pillW = Math.max(66, Math.round(visualLength(labelText) * 11.2 + 22));
                      const pillH = 22;

                      return (
                        <g
                          key={`lbl-${edge.id}`}
                          className={[
                            "svg-edge-pill",
                            edge.isAlert ? "is-alert" : "",
                            isConnected ? "is-focused" : "",
                            isDimmed ? "is-dimmed" : "",
                          ]
                            .filter(Boolean)
                            .join(" ")}
                          transform={`translate(${geom.labelX.toFixed(1)}, ${geom.labelY.toFixed(1)})`}
                        >
                          <rect
                            x={-pillW / 2}
                            y={-pillH / 2}
                            width={pillW}
                            height={pillH}
                            rx={11}
                            className="svg-edge-pill-bg"
                          />
                          <text x={0} y={4} textAnchor="middle" className="svg-edge-pill-text">
                            {labelText}
                          </text>
                        </g>
                      );
                    })}

                    {/* 4. Project Hub Nodes */}
                    {projectNodes.map((pn) => {
                      const box = layout.positions[pn.id];
                      if (!box) return null;
                      const isDimmed = Boolean(hoveredNodeId && !connectedNodeIds.has(pn.id));
                      const isCompactGalaxyHub = !isSingleProject;
                      const left = box.x - box.w / 2;
                      const top = box.y - box.h / 2;
                      const matchedProj = projectsList.find((p) => p.id === pn.projectId);
                      const subCopy = pn.isCrossProject
                        ? "串台项目 · 点击切换"
                        : matchedProj?.stats?.stageLabel
                          ? `${matchedProj.stats.stageLabel} · 待办 ${matchedProj.stats.pendingActionCount ?? 0}`
                          : "点击查看项目详情";

                      return (
                        <g
                          key={pn.id}
                          // biome-ignore lint/a11y/useSemanticElements: SVG <g> project hub cannot use HTML <button>
                          role="button"
                          tabIndex={0}
                          data-interactive-node="true"
                          data-project-id={pn.projectId}
                          aria-label={`项目 ${pn.code} ${pn.name}`}
                          className={[
                            "svg-hub-node",
                            pn.isCrossProject ? "is-cross" : "",
                            isCompactGalaxyHub ? "is-compact" : "",
                            isDimmed ? "is-dimmed" : "",
                          ]
                            .filter(Boolean)
                            .join(" ")}
                          transform={`translate(${left.toFixed(1)}, ${top.toFixed(1)})`}
                          onMouseEnter={() => setHoveredNodeId(pn.id)}
                          onMouseLeave={() => setHoveredNodeId(null)}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (!isSingleProject) {
                              void setGraphFilters({ projectId: pn.projectId });
                            } else if (pn.isCrossProject) {
                              void setGraphFilters({ projectId: pn.projectId });
                            } else {
                              void openProjectDetail(pn.projectId, "overview");
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              if (!isSingleProject || pn.isCrossProject) {
                                void setGraphFilters({ projectId: pn.projectId });
                              } else {
                                void openProjectDetail(pn.projectId, "overview");
                              }
                            }
                          }}
                        >
                          <g className="svg-hub-lift">
                            <rect
                              x={0}
                              y={0}
                              width={box.w}
                              height={box.h}
                              rx={12}
                              className="svg-hub-bg"
                            />
                            {isCompactGalaxyHub ? (
                              <>
                                <text x={14} y={22} className="svg-hub-code">
                                  {pn.code}
                                </text>
                                <text
                                  x={box.w - 14}
                                  y={22}
                                  textAnchor="end"
                                  className="svg-hub-cta"
                                >
                                  进入阵营 →
                                </text>
                                <text x={14} y={39} className="svg-hub-name-sm">
                                  {shortProjectName(pn.name)}
                                </text>
                              </>
                            ) : (
                              <>
                                <text x={14} y={24} className="svg-hub-code">
                                  {pn.code}
                                </text>
                                <text
                                  x={box.w - 14}
                                  y={24}
                                  textAnchor="end"
                                  className="svg-hub-cta"
                                >
                                  {pn.isCrossProject ? "切到此项目 →" : "进项目 →"}
                                </text>
                                <text x={14} y={48} className="svg-hub-name">
                                  {shortProjectName(pn.name)}
                                </text>
                                <text x={14} y={70} className="svg-hub-sub">
                                  {truncateText(subCopy, 18)}
                                </text>
                              </>
                            )}
                          </g>
                        </g>
                      );
                    })}

                    {/* 5. Stakeholder Card Nodes */}
                    {people.map((person) => {
                      const box = layout.positions[person.id];
                      if (!box) return null;
                      const isSelected = selectedPersonId === person.id;
                      const isBridge = layout.bridgePersonIds.has(person.id) && !isSingleProject;
                      const isDimmed = Boolean(hoveredNodeId && !connectedNodeIds.has(person.id));
                      const tone = roleTone(person.roleType);
                      const left = box.x - box.w / 2;
                      const top = box.y - box.h / 2;
                      const roleLabel = ROLE_LABELS[person.roleType];
                      const rolePillW = roleLabel.length * 10.5 + 14;
                      const unreadSnippet = person.unreadSummary
                        ? truncateText(person.unreadSummary, 11.4)
                        : "有新信息待查阅";
                      const subLine = truncateText(person.org || person.stance, 13.2);

                      return (
                        <g
                          key={person.id}
                          // biome-ignore lint/a11y/useSemanticElements: SVG <g> stakeholder card cannot use HTML <button>
                          role="button"
                          tabIndex={0}
                          data-interactive-node="true"
                          data-person-id={person.id}
                          aria-pressed={isSelected}
                          aria-label={`${person.name}（${roleLabel}，${person.org}）${
                            person.hasUnreadUpdate
                              ? `，有新信息更新：${person.unreadSummary ?? "请查阅详情"}`
                              : ""
                          }${person.hasRedlineAlert ? "，涉口径红线" : ""}`}
                          className={[
                            "svg-person-card",
                            `tone-${tone}`,
                            isSelected ? "is-selected" : "",
                            isBridge ? "is-bridge" : "",
                            person.hasRedlineAlert ? "has-alert" : "",
                            person.hasUnreadUpdate ? "has-unread" : "",
                            isDimmed ? "is-dimmed" : "",
                          ]
                            .filter(Boolean)
                            .join(" ")}
                          transform={`translate(${left.toFixed(1)}, ${top.toFixed(1)})`}
                          onMouseEnter={() => setHoveredNodeId(person.id)}
                          onMouseLeave={() => setHoveredNodeId(null)}
                          onClick={(e) => {
                            e.stopPropagation();
                            void selectPerson(person.id);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              void selectPerson(person.id);
                            }
                          }}
                        >
                          <g className="svg-card-lift">
                            {/* Soft cobalt outer halo for unread updates */}
                            {person.hasUnreadUpdate && (
                              <rect
                                x={-3.5}
                                y={-3.5}
                                width={box.w + 7}
                                height={box.h + 7}
                                rx={16}
                                className="svg-card-unread-halo"
                              />
                            )}

                            {/* Card Surface (full border, zero one-sided accent bar) */}
                            <rect
                              x={0}
                              y={0}
                              width={box.w}
                              height={box.h}
                              rx={13}
                              className="svg-card-bg"
                            />

                            {/* Initials Avatar Circle */}
                            <g className="svg-avatar-wrap">
                              <circle
                                cx={30}
                                cy={box.h / 2}
                                r={19}
                                className={`svg-avatar-circle tone-${tone}`}
                              />
                              <text
                                x={30}
                                y={box.h / 2 + 5}
                                textAnchor="middle"
                                className={`svg-avatar-text tone-${tone}`}
                              >
                                {getInitials(person.name)}
                              </text>
                            </g>

                            {/* Pulsing Unread Dot on Avatar */}
                            {person.hasUnreadUpdate && (
                              <g className="svg-unread-beacon">
                                <circle
                                  cx={44}
                                  cy={box.h / 2 - 14}
                                  r={8}
                                  className="svg-unread-ping"
                                />
                                <circle
                                  cx={44}
                                  cy={box.h / 2 - 14}
                                  r={5}
                                  className="svg-unread-dot"
                                />
                              </g>
                            )}

                            {/* Name + Role Pill */}
                            <text x={58} y={27} className="svg-card-name">
                              {truncateText(person.name, 6)}
                            </text>
                            <rect
                              x={box.w - rolePillW - 10}
                              y={13}
                              width={rolePillW}
                              height={19}
                              rx={9.5}
                              className={`svg-role-pill tone-${tone}`}
                            />
                            <text
                              x={box.w - rolePillW / 2 - 10}
                              y={26}
                              textAnchor="middle"
                              className={`svg-role-text tone-${tone}`}
                            >
                              {roleLabel}
                            </text>

                            {/* Subtitle: Highlighted Update Strip vs Normal Org */}
                            {person.hasUnreadUpdate ? (
                              <g className="svg-unread-strip">
                                <rect
                                  x={55}
                                  y={34}
                                  width={box.w - 65}
                                  height={20}
                                  rx={5}
                                  className="svg-unread-strip-bg"
                                />
                                <circle cx={63} cy={44} r={2.8} className="svg-unread-strip-dot" />
                                <text x={70} y={47.5} className="svg-unread-strip-text">
                                  {unreadSnippet}
                                </text>
                              </g>
                            ) : (
                              <text x={58} y={48} className="svg-card-sub">
                                {subLine}
                              </text>
                            )}

                            {/* Status Footer Line */}
                            <text
                              x={58}
                              y={69}
                              className={`svg-card-foot ${
                                person.hasRedlineAlert
                                  ? "is-alert"
                                  : isBridge
                                    ? "is-bridge"
                                    : "is-muted"
                              }`}
                            >
                              {isBridge
                                ? `跨 ${person.linkedProjects.length} 项目关键桥梁`
                                : person.hasRedlineAlert
                                  ? `含口径红线${person.mustNotMention.length > 0 ? ` · ${person.mustNotMention.length} 禁词` : ""}`
                                  : truncateText(person.stance, 12.8)}
                            </text>

                            {/* Prominent Floating "新信息" Pill Badge on Card Top-Right Edge */}
                            {person.hasUnreadUpdate && (
                              <g
                                className="svg-unread-badge"
                                transform={`translate(${box.w - 64}, -12)`}
                              >
                                <rect
                                  x={0}
                                  y={0}
                                  width={56}
                                  height={19}
                                  rx={9.5}
                                  className="svg-unread-badge-bg"
                                />
                                <circle cx={11} cy={9.5} r={2.8} className="svg-unread-badge-dot" />
                                <text x={18} y={13} className="svg-unread-badge-text">
                                  新信息
                                </text>
                              </g>
                            )}
                          </g>
                        </g>
                      );
                    })}
                  </g>
                </svg>
              )}

              <AnimatePresence>
                {hoveredUnreadPerson && (
                  <motion.output
                    key={hoveredUnreadPerson.id}
                    className="graph-unread-preview"
                    aria-live="polite"
                    initial={{ opacity: 0, y: 6, scale: 0.98 }}
                    animate={{
                      opacity: 1,
                      y: 0,
                      scale: 1,
                      transition: { duration: 0.16, ease: EASE_OUT },
                    }}
                    exit={{
                      opacity: 0,
                      y: 4,
                      scale: 0.98,
                      transition: { duration: 0.12, ease: EASE_OUT },
                    }}
                  >
                    <div className="graph-unread-preview-head">
                      <span className="badge badge-unread-solid">
                        <span className="unread-pulse-dot-white" aria-hidden="true" />
                        新信息更新
                      </span>
                      <strong className="graph-unread-preview-name">
                        {hoveredUnreadPerson.name}
                      </strong>
                      <span className="graph-unread-preview-time num-tabular">
                        {formatUpdateTime(hoveredUnreadPerson.updatedAt)}
                      </span>
                    </div>
                    <p className="graph-unread-preview-body">
                      {hoveredUnreadPerson.unreadSummary ??
                        "该人物档案刚同步了新材料，点击查看详情。"}
                    </p>
                    <span className="graph-unread-preview-hint">
                      点击节点查看完整档案并标为已读
                    </span>
                  </motion.output>
                )}
              </AnimatePresence>
            </div>

            <div className="graph-legend" aria-label="图谱图例">
              <div className="legend-group">
                <span className="legend-item">
                  <span className="legend-unread-pill" aria-hidden="true">
                    新信息
                  </span>
                  有新信息更新
                </span>
                <span className="legend-item">
                  <span className="dot-indicator dot-red" aria-hidden="true" />
                  红线
                </span>
                <span className="legend-item">
                  <span className="legend-dash" aria-hidden="true" />
                  冲突 / 隔离
                </span>
              </div>
              <span className="legend-hint">悬停预览完整更新 · 点击节点查看档案</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
