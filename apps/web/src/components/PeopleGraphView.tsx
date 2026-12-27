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
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useWorkspaceStore } from "../store/useWorkspaceStore";
import { Select } from "./Dropdown";
import { AnimatedNumber, EASE_OUT, SPRING_PILL } from "./MotionPrimitives";

const DEFAULT_VIEWPORT = { width: 1140, height: 640 };

const CARD_W = 228;
const CARD_H = 82;
const BRIDGE_W = 240;
const BRIDGE_H = 86;
const GALAXY_HUB_W = 220;
const GALAXY_HUB_H = 46;
const SINGLE_HUB_W = 220;
const SINGLE_HUB_H = 92;

const MEMBER_STEP_Y = CARD_H + 46; // 128 — leaves 46px net vertical air for hierarchy pill
const MEMBER_STEP_X = CARD_W + 128; // 356 — leaves 128px net horizontal air between side-by-side cards
const VERTICAL_CLUSTER_W = 312;
const GRID2_CLUSTER_W = CARD_W * 2 + 128 + 64; // 648
const BRIDGE_CORRIDOR_W = BRIDGE_W + 220; // 460 — 110px clearance on each side of bridge card
const CLUSTER_GAP_COL = 68;
const CLUSTER_GAP_ROW = 36;
const BRIDGE_STEP_Y = BRIDGE_H + 40; // 126
const SINGLE_FACTION_W = 316;
const SINGLE_MEMBER_STEP_Y = 124;

const MIN_ZOOM = 0.6;
const MAX_ZOOM = 1.8;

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

type LayoutTier = "wide" | "medium" | "narrow";

function resolveLayoutTier(viewportWidth: number): LayoutTier {
  if (viewportWidth >= 940) return "wide";
  if (viewportWidth >= 560) return "medium";
  return "narrow";
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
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

interface RectBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface Bounds {
  x: number;
  y: number;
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

interface ClusterMetrics {
  w: number;
  h: number;
  hubOffsetY: number;
  memberOffsets: Array<{ person: PersonProfile; dx: number; dy: number }>;
}

interface EdgeGeometry {
  d: string;
  p0: { x: number; y: number };
  ctrl: { x: number; y: number };
  p1: { x: number; y: number };
  nx: number;
  ny: number;
}

interface ResolvedPill {
  edgeId: string;
  x: number;
  y: number;
  w: number;
  h: number;
  labelText: string;
}

function layoutProjectCluster(
  members: PersonProfile[],
  preferredStyle: "vertical" | "grid2",
): ClusterMetrics {
  const style = preferredStyle === "grid2" && members.length <= 1 ? "vertical" : preferredStyle;
  const hubOffsetY = 66;

  if (members.length === 0) {
    return { w: VERTICAL_CLUSTER_W, h: 114, hubOffsetY, memberOffsets: [] };
  }

  if (style === "vertical") {
    const memberOffsets = members.map((person, idx) => ({
      person,
      dx: 0,
      dy: 154 + idx * MEMBER_STEP_Y,
    }));
    const lastDy = memberOffsets[memberOffsets.length - 1]?.dy ?? 154;
    return {
      w: VERTICAL_CLUSTER_W,
      h: lastDy + CARD_H / 2 + 26,
      hubOffsetY,
      memberOffsets,
    };
  }

  const rows = Math.ceil(members.length / 2);
  const memberOffsets = members.map((person, idx) => {
    const row = Math.floor(idx / 2);
    const isLastOdd = idx === members.length - 1 && members.length % 2 === 1;
    const col = idx % 2;
    return {
      person,
      dx: isLastOdd ? 0 : col === 0 ? -MEMBER_STEP_X / 2 : MEMBER_STEP_X / 2,
      dy: 160 + row * 126,
    };
  });
  return {
    w: GRID2_CLUSTER_W,
    h: 160 + (rows - 1) * 126 + CARD_H / 2 + 28,
    hubOffsetY,
    memberOffsets,
  };
}

function placeClusterAt(
  pn: PeopleGraphProjectNode,
  metrics: ClusterMetrics,
  x: number,
  y: number,
  tone: TerritoryHalo["tone"],
  halos: TerritoryHalo[],
  positions: Record<string, BoxPosition>,
): void {
  const unreadCount = metrics.memberOffsets.filter((m) => m.person.hasUnreadUpdate).length;
  halos.push({
    id: `galaxy-halo-${pn.projectId}`,
    x,
    y,
    w: metrics.w,
    h: metrics.h,
    title: `${pn.code} · ${shortProjectName(pn.name)}`,
    subtitle: "",
    unreadCount,
    tone,
    clickableProjectId: pn.projectId,
  });

  const cx = x + metrics.w / 2;
  positions[pn.id] = { x: cx, y: y + metrics.hubOffsetY, w: GALAXY_HUB_W, h: GALAXY_HUB_H };
  for (const m of metrics.memberOffsets) {
    positions[m.person.id] = { x: cx + m.dx, y: y + m.dy, w: CARD_W, h: CARD_H };
  }
}

function computeSingleFactionHeight(itemCount: number): number {
  if (itemCount <= 0) return 0;
  return 56 + (itemCount - 1) * SINGLE_MEMBER_STEP_Y + CARD_H + 26;
}

function placeOwnerFaction(params: {
  x: number;
  y: number;
  decisions: PersonProfile[];
  ops: PersonProfile[];
  halos: TerritoryHalo[];
  positions: Record<string, BoxPosition>;
}): number {
  const { x, y, decisions, ops, halos, positions } = params;
  const all = [...decisions, ...ops];
  if (all.length === 0) return 0;
  const h = computeSingleFactionHeight(all.length);
  const unreadCount = all.filter((p) => p.hasUnreadUpdate).length;
  halos.push({
    id: "halo-owner",
    x,
    y,
    w: SINGLE_FACTION_W,
    h,
    title: "业主方",
    subtitle: "",
    unreadCount,
    tone: "owner",
  });
  const cx = x + SINGLE_FACTION_W / 2;
  let idx = 0;
  for (const p of decisions) {
    positions[p.id] = {
      x: cx,
      y: y + 56 + CARD_H / 2 + idx * SINGLE_MEMBER_STEP_Y,
      w: CARD_W,
      h: CARD_H,
    };
    idx += 1;
  }
  for (const p of ops) {
    positions[p.id] = {
      x: cx,
      y: y + 56 + CARD_H / 2 + idx * SINGLE_MEMBER_STEP_Y,
      w: CARD_W,
      h: CARD_H,
    };
    idx += 1;
  }
  return h;
}

function placeRightFactions(params: {
  x: number;
  y: number;
  channelOrInternal: PersonProfile[];
  crossProjNodes: PeopleGraphProjectNode[];
  halos: TerritoryHalo[];
  positions: Record<string, BoxPosition>;
}): number {
  const { x, y, channelOrInternal, crossProjNodes, halos, positions } = params;
  const cx = x + SINGLE_FACTION_W / 2;
  let cursorY = y;

  if (channelOrInternal.length > 0) {
    const h = computeSingleFactionHeight(channelOrInternal.length);
    const hasChannel = channelOrInternal.some((p) => p.roleType === "channel_partner");
    const unreadCount = channelOrInternal.filter((p) => p.hasUnreadUpdate).length;
    halos.push({
      id: "halo-channel",
      x,
      y: cursorY,
      w: SINGLE_FACTION_W,
      h,
      title: hasChannel ? "渠道代理" : "内部协同",
      subtitle: "",
      unreadCount,
      tone: "channel",
    });
    channelOrInternal.forEach((p, idx) => {
      positions[p.id] = {
        x: cx,
        y: cursorY + 56 + CARD_H / 2 + idx * SINGLE_MEMBER_STEP_Y,
        w: CARD_W,
        h: CARD_H,
      };
    });
    cursorY += h + (crossProjNodes.length > 0 ? 28 : 0);
  }

  if (crossProjNodes.length > 0) {
    const crossStepY = 104;
    const crossH = 56 + (crossProjNodes.length - 1) * crossStepY + 82 + 24;
    halos.push({
      id: "halo-cross-isolation",
      x,
      y: cursorY,
      w: SINGLE_FACTION_W,
      h: crossH,
      title: "跨项目隔离",
      subtitle: "",
      tone: "alert",
    });
    crossProjNodes.forEach((pn, idx) => {
      positions[pn.id] = {
        x: cx,
        y: cursorY + 56 + 41 + idx * crossStepY,
        w: SINGLE_HUB_W + 8,
        h: 82,
      };
    });
    cursorY += crossH;
  }

  return cursorY - y;
}

/**
 * Compute container-aware, collision-free deterministic layouts for both modes:
 * - "galaxy": All-projects constellation (handles 1, 2, 3, 4, 5+ projects cleanly)
 * - "clustered": Single-project faction territories with authority hierarchy
 */
function computeDualModeLayout(params: {
  isSingleProject: boolean;
  activeProjectId: string;
  people: PersonProfile[];
  projectNodes: PeopleGraphProjectNode[];
  tier: LayoutTier;
}): ComputedLayout {
  const { isSingleProject, activeProjectId, people, projectNodes, tier } = params;
  const positions: Record<string, BoxPosition> = {};
  const halos: TerritoryHalo[] = [];
  const bridgePersonIds = new Set<string>();

  if (isSingleProject) {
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

    const hasOwner = ownerDecisions.length > 0 || ownerOps.length > 0;
    const hasRight = channelOrInternal.length > 0 || crossProjNodes.length > 0;

    if (tier === "narrow") {
      let cursorY = 0;
      const cx = SINGLE_FACTION_W / 2;
      if (hasOwner) {
        cursorY +=
          placeOwnerFaction({
            x: 0,
            y: cursorY,
            decisions: ownerDecisions,
            ops: ownerOps,
            halos,
            positions,
          }) + 68;
      }
      salesPeople.forEach((p, idx) => {
        positions[p.id] = {
          x: cx,
          y: cursorY + CARD_H / 2 + idx * (CARD_H + 36),
          w: CARD_W,
          h: CARD_H,
        };
      });
      if (salesPeople.length > 0) {
        cursorY += salesPeople.length * CARD_H + (salesPeople.length - 1) * 36 + 46;
      }
      if (activeProjNode) {
        positions[activeProjNode.id] = {
          x: cx,
          y: cursorY + SINGLE_HUB_H / 2,
          w: SINGLE_HUB_W,
          h: SINGLE_HUB_H,
        };
        cursorY += SINGLE_HUB_H + (hasRight ? 68 : 0);
      }
      if (hasRight) {
        placeRightFactions({
          x: 0,
          y: cursorY,
          channelOrInternal,
          crossProjNodes,
          halos,
          positions,
        });
      }
      return { mode: "clustered", halos, positions, bridgePersonIds };
    }

    if (tier === "medium") {
      const corridorW = hasOwner && hasRight ? 108 : 0;
      const totalW =
        (hasOwner ? SINGLE_FACTION_W : 0) + corridorW + (hasRight ? SINGLE_FACTION_W : 0) ||
        SINGLE_HUB_W;
      const centerX = totalW / 2;
      let cursorY = 0;

      if (salesPeople.length > 0) {
        const salesStepX = CARD_W + 28;
        salesPeople.forEach((p, idx) => {
          positions[p.id] = {
            x: centerX + (idx - (salesPeople.length - 1) / 2) * salesStepX,
            y: CARD_H / 2,
            w: CARD_W,
            h: CARD_H,
          };
        });
        cursorY += CARD_H + 46;
      }

      if (activeProjNode) {
        positions[activeProjNode.id] = {
          x: centerX,
          y: cursorY + SINGLE_HUB_H / 2,
          w: SINGLE_HUB_W,
          h: SINGLE_HUB_H,
        };
        cursorY += SINGLE_HUB_H + (hasOwner || hasRight ? 56 : 0);
      }

      if (hasOwner) {
        placeOwnerFaction({
          x: hasRight ? 0 : (totalW - SINGLE_FACTION_W) / 2,
          y: cursorY,
          decisions: ownerDecisions,
          ops: ownerOps,
          halos,
          positions,
        });
      }
      if (hasRight) {
        const rightX = hasOwner ? SINGLE_FACTION_W + corridorW : (totalW - SINGLE_FACTION_W) / 2;
        placeRightFactions({
          x: rightX,
          y: cursorY,
          channelOrInternal,
          crossProjNodes,
          halos,
          positions,
        });
      }
      return { mode: "clustered", halos, positions, bridgePersonIds };
    }

    // Wide single-project layout: Owner | Hub (+ sales) | Right
    const sideCorridor = 136;
    const ownerH = hasOwner
      ? computeSingleFactionHeight(ownerDecisions.length + ownerOps.length)
      : 0;
    const rightChannelH =
      channelOrInternal.length > 0 ? computeSingleFactionHeight(channelOrInternal.length) : 0;
    const rightCrossH =
      crossProjNodes.length > 0 ? 56 + (crossProjNodes.length - 1) * 104 + 82 + 24 : 0;
    const rightH = rightChannelH + (rightChannelH > 0 && rightCrossH > 0 ? 28 : 0) + rightCrossH;
    const centerBlockH = SINGLE_HUB_H + (salesPeople.length > 0 ? 136 : 0);
    const maxColH = Math.max(ownerH, rightH, centerBlockH);

    let cursorX = 0;
    if (hasOwner) {
      placeOwnerFaction({
        x: cursorX,
        y: (maxColH - ownerH) / 2,
        decisions: ownerDecisions,
        ops: ownerOps,
        halos,
        positions,
      });
      cursorX += SINGLE_FACTION_W + sideCorridor;
    }

    const hubCx = cursorX + SINGLE_HUB_W / 2;
    const hubCenterY = salesPeople.length > 0 ? maxColH / 2 + 68 : maxColH / 2;
    if (activeProjNode) {
      positions[activeProjNode.id] = {
        x: hubCx,
        y: hubCenterY,
        w: SINGLE_HUB_W,
        h: SINGLE_HUB_H,
      };
    }
    if (salesPeople.length > 0) {
      const salesStepX = CARD_W + 24;
      salesPeople.forEach((p, idx) => {
        positions[p.id] = {
          x: hubCx + (idx - (salesPeople.length - 1) / 2) * salesStepX,
          y: hubCenterY - 136,
          w: CARD_W,
          h: CARD_H,
        };
      });
    }
    cursorX += SINGLE_HUB_W + (hasRight ? sideCorridor : 0);

    if (hasRight) {
      placeRightFactions({
        x: cursorX,
        y: (maxColH - rightH) / 2,
        channelOrInternal,
        crossProjNodes,
        halos,
        positions,
      });
    }

    return { mode: "clustered", halos, positions, bridgePersonIds };
  }

  // ===========================================================================
  // Multi-Project Galaxy Graph (All Projects, handles 1..N projects cleanly)
  // ===========================================================================
  const uniqueProjects = projectNodes.filter(
    (pn, idx, arr) => arr.findIndex((x) => x.projectId === pn.projectId) === idx,
  );
  const orderScore = (code: string) => {
    if (code === "CT-26114") return 0;
    if (code === "CT-26110") return 1;
    if (code === "CT-26108") return 2;
    return 10;
  };
  const orderedProjects = [...uniqueProjects].sort(
    (a, b) => orderScore(a.code) - orderScore(b.code) || a.code.localeCompare(b.code),
  );

  // Only split bridge people when >= 2 distinct projects are visible
  if (orderedProjects.length >= 2) {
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

  const getSortedMembers = (projectId: string) =>
    [...(projectPeopleMap.get(projectId) ?? [])].sort(
      (a, b) => (ROLE_PRIORITY[a.roleType] ?? 9) - (ROLE_PRIORITY[b.roleType] ?? 9),
    );

  const bridges = people
    .filter((p) => bridgePersonIds.has(p.id))
    .sort((a, b) => (ROLE_PRIORITY[a.roleType] ?? 9) - (ROLE_PRIORITY[b.roleType] ?? 9));

  let maxBottomY = 0;

  if (orderedProjects.length === 1) {
    const pn = orderedProjects[0];
    if (pn) {
      const members = getSortedMembers(pn.projectId);
      const style = tier !== "narrow" && members.length >= 2 ? "grid2" : "vertical";
      const metrics = layoutProjectCluster(members, style);
      placeClusterAt(pn, metrics, 0, 0, "cluster-0", halos, positions);
      maxBottomY = metrics.h;
    }
  } else if (tier === "wide") {
    const hasBridges = bridges.length > 0;
    const corridorW = hasBridges ? BRIDGE_CORRIDOR_W : CLUSTER_GAP_COL;

    if (orderedProjects.length === 3) {
      const p0 = orderedProjects[0];
      const p1 = orderedProjects[1];
      const p2 = orderedProjects[2];
      const m0 = layoutProjectCluster(
        getSortedMembers(p0.projectId),
        getSortedMembers(p0.projectId).length <= 3 ? "vertical" : "grid2",
      );
      const m1 = layoutProjectCluster(
        getSortedMembers(p1.projectId),
        getSortedMembers(p1.projectId).length <= 3 ? "vertical" : "grid2",
      );
      const m2 = layoutProjectCluster(getSortedMembers(p2.projectId), "grid2");

      const totalTopW = m0.w + corridorW + m1.w;
      const totalW = Math.max(totalTopW, m2.w);
      const topStartX = (totalW - totalTopW) / 2;

      placeClusterAt(p0, m0, topStartX, 0, "cluster-0", halos, positions);
      placeClusterAt(p1, m1, topStartX + m0.w + corridorW, 0, "cluster-1", halos, positions);

      let bridgeMaxBottom = 0;
      if (hasBridges) {
        const corridorCx = topStartX + m0.w + corridorW / 2;
        const haloMidMap = new Map(halos.map((h) => [h.clickableProjectId, h.y + h.h / 2]));
        const bridgeItems = bridges.map((bp) => {
          const linkedMids = bp.linkedProjects
            .map((lp) => haloMidMap.get(lp.projectId))
            .filter((v): v is number => v !== undefined);
          const targetY =
            linkedMids.length > 0
              ? Math.max(
                  BRIDGE_H / 2 + 12,
                  linkedMids.reduce((acc, v) => acc + v, 0) / linkedMids.length,
                )
              : Math.max(m0.h, m1.h) / 2;
          return { person: bp, y: targetY };
        });
        bridgeItems.sort((a, b) => a.y - b.y);
        for (let i = 1; i < bridgeItems.length; i++) {
          if (bridgeItems[i].y < bridgeItems[i - 1].y + BRIDGE_STEP_Y) {
            bridgeItems[i].y = bridgeItems[i - 1].y + BRIDGE_STEP_Y;
          }
        }
        for (const item of bridgeItems) {
          positions[item.person.id] = {
            x: corridorCx,
            y: item.y,
            w: BRIDGE_W,
            h: BRIDGE_H,
          };
          bridgeMaxBottom = Math.max(bridgeMaxBottom, item.y + BRIDGE_H / 2);
        }
      }

      const row1Y = Math.max(m0.h, m1.h, bridgeMaxBottom) + 38;
      placeClusterAt(p2, m2, (totalW - m2.w) / 2, row1Y, "cluster-2", halos, positions);
      maxBottomY = row1Y + m2.h;
    } else {
      // 2, 4, 5+ projects: 2-column grid with dedicated central bridge corridor when bridges exist
      const clusterMetrics = orderedProjects.map((pn) => {
        const members = getSortedMembers(pn.projectId);
        return {
          pn,
          metrics: layoutProjectCluster(members, members.length <= 3 ? "vertical" : "grid2"),
        };
      });

      let leftColW = 0;
      let rightColW = 0;
      clusterMetrics.forEach((cm, idx) => {
        if (idx % 2 === 0) leftColW = Math.max(leftColW, cm.metrics.w);
        else rightColW = Math.max(rightColW, cm.metrics.w);
      });
      const totalW = leftColW + corridorW + rightColW;
      const corridorCx = leftColW + corridorW / 2;

      let cursorY = 0;
      const rowCount = Math.ceil(clusterMetrics.length / 2);
      for (let r = 0; r < rowCount; r++) {
        const leftItem = clusterMetrics[r * 2];
        const rightItem = clusterMetrics[r * 2 + 1];
        if (!leftItem) continue;

        if (!rightItem && !hasBridges) {
          placeClusterAt(
            leftItem.pn,
            leftItem.metrics,
            (totalW - leftItem.metrics.w) / 2,
            cursorY,
            `cluster-${(r * 2) % 3}` as TerritoryHalo["tone"],
            halos,
            positions,
          );
          cursorY += leftItem.metrics.h + CLUSTER_GAP_ROW;
        } else {
          placeClusterAt(
            leftItem.pn,
            leftItem.metrics,
            (leftColW - leftItem.metrics.w) / 2,
            cursorY,
            `cluster-${(r * 2) % 3}` as TerritoryHalo["tone"],
            halos,
            positions,
          );
          if (rightItem) {
            placeClusterAt(
              rightItem.pn,
              rightItem.metrics,
              leftColW + corridorW + (rightColW - rightItem.metrics.w) / 2,
              cursorY,
              `cluster-${(r * 2 + 1) % 3}` as TerritoryHalo["tone"],
              halos,
              positions,
            );
          }
          const rowH = Math.max(leftItem.metrics.h, rightItem?.metrics.h ?? 0);
          cursorY += rowH + CLUSTER_GAP_ROW;
        }
      }
      maxBottomY = Math.max(0, cursorY - CLUSTER_GAP_ROW);

      if (hasBridges) {
        const haloMidMap = new Map(halos.map((h) => [h.clickableProjectId, h.y + h.h / 2]));
        const bridgeItems = bridges.map((bp) => {
          const linkedMids = bp.linkedProjects
            .map((lp) => haloMidMap.get(lp.projectId))
            .filter((v): v is number => v !== undefined);
          const targetY =
            linkedMids.length > 0
              ? Math.max(
                  BRIDGE_H / 2 + 12,
                  linkedMids.reduce((acc, v) => acc + v, 0) / linkedMids.length,
                )
              : maxBottomY / 2;
          return { person: bp, y: targetY };
        });
        bridgeItems.sort((a, b) => a.y - b.y);
        for (let i = 1; i < bridgeItems.length; i++) {
          if (bridgeItems[i].y < bridgeItems[i - 1].y + BRIDGE_STEP_Y) {
            bridgeItems[i].y = bridgeItems[i - 1].y + BRIDGE_STEP_Y;
          }
        }
        for (const item of bridgeItems) {
          positions[item.person.id] = {
            x: corridorCx,
            y: item.y,
            w: BRIDGE_W,
            h: BRIDGE_H,
          };
          maxBottomY = Math.max(maxBottomY, item.y + BRIDGE_H / 2);
        }
      }
    }
  } else if (tier === "medium") {
    const totalW = VERTICAL_CLUSTER_W * 2 + CLUSTER_GAP_COL;
    let cursorY = 0;

    if (bridges.length > 0) {
      const cols = Math.min(2, bridges.length);
      const stepX = BRIDGE_W + 48;
      const stepY = BRIDGE_H + 34;
      const rows = Math.ceil(bridges.length / cols);
      bridges.forEach((bp, idx) => {
        const row = Math.floor(idx / cols);
        const rowItems = Math.min(cols, bridges.length - row * cols);
        const col = idx % cols;
        positions[bp.id] = {
          x: totalW / 2 + (col - (rowItems - 1) / 2) * stepX,
          y: cursorY + BRIDGE_H / 2 + row * stepY,
          w: BRIDGE_W,
          h: BRIDGE_H,
        };
      });
      cursorY += rows * BRIDGE_H + (rows - 1) * 34 + 88;
    }

    const rowCount = Math.ceil(orderedProjects.length / 2);
    for (let r = 0; r < rowCount; r++) {
      const leftPn = orderedProjects[r * 2];
      const rightPn = orderedProjects[r * 2 + 1];
      if (!leftPn) continue;
      const leftMetrics = layoutProjectCluster(getSortedMembers(leftPn.projectId), "vertical");
      if (!rightPn) {
        placeClusterAt(
          leftPn,
          leftMetrics,
          (totalW - leftMetrics.w) / 2,
          cursorY,
          `cluster-${(r * 2) % 3}` as TerritoryHalo["tone"],
          halos,
          positions,
        );
        cursorY += leftMetrics.h + CLUSTER_GAP_ROW;
      } else {
        const rightMetrics = layoutProjectCluster(getSortedMembers(rightPn.projectId), "vertical");
        placeClusterAt(
          leftPn,
          leftMetrics,
          0,
          cursorY,
          `cluster-${(r * 2) % 3}` as TerritoryHalo["tone"],
          halos,
          positions,
        );
        placeClusterAt(
          rightPn,
          rightMetrics,
          VERTICAL_CLUSTER_W + CLUSTER_GAP_COL,
          cursorY,
          `cluster-${(r * 2 + 1) % 3}` as TerritoryHalo["tone"],
          halos,
          positions,
        );
        cursorY += Math.max(leftMetrics.h, rightMetrics.h) + CLUSTER_GAP_ROW;
      }
    }
    maxBottomY = Math.max(0, cursorY - CLUSTER_GAP_ROW);
  } else {
    // Narrow single-column flow: Cluster 0 -> Bridges -> Cluster 1 -> Cluster 2...
    const cx = VERTICAL_CLUSTER_W / 2;
    let cursorY = 0;

    orderedProjects.forEach((pn, idx) => {
      const metrics = layoutProjectCluster(getSortedMembers(pn.projectId), "vertical");
      placeClusterAt(
        pn,
        metrics,
        0,
        cursorY,
        `cluster-${idx % 3}` as TerritoryHalo["tone"],
        halos,
        positions,
      );
      cursorY += metrics.h;

      if (idx === 0 && bridges.length > 0) {
        cursorY += 68;
        bridges.forEach((bp, bIdx) => {
          positions[bp.id] = {
            x: cx,
            y: cursorY + BRIDGE_H / 2 + bIdx * BRIDGE_STEP_Y,
            w: BRIDGE_W,
            h: BRIDGE_H,
          };
        });
        cursorY += bridges.length * BRIDGE_H + (bridges.length - 1) * 40 + 68;
      } else if (idx < orderedProjects.length - 1) {
        cursorY += 32;
      }
    });
    maxBottomY = cursorY;
  }

  // Place unassigned people cleanly below all clusters
  if (unassignedPeople.length > 0) {
    const startY = maxBottomY > 0 ? maxBottomY + 36 : 0;
    const cols = tier === "narrow" ? 1 : tier === "medium" ? 2 : 3;
    const stepX = CARD_W + 32;
    const stepY = CARD_H + 28;
    const refCenterX =
      halos.length > 0
        ? (Math.min(...halos.map((h) => h.x)) + Math.max(...halos.map((h) => h.x + h.w))) / 2
        : CARD_W / 2;
    unassignedPeople.forEach((p, idx) => {
      const row = Math.floor(idx / cols);
      const rowItems = Math.min(cols, unassignedPeople.length - row * cols);
      const col = idx % cols;
      positions[p.id] = {
        x: refCenterX + (col - (rowItems - 1) / 2) * stepX,
        y: startY + CARD_H / 2 + row * stepY,
        w: CARD_W,
        h: CARD_H,
      };
    });
  }

  return { mode: "galaxy", halos, positions, bridgePersonIds };
}

function rectBorderPoint(
  from: BoxPosition,
  towards: { x: number; y: number },
  pad = 6,
): { x: number; y: number } {
  const dx = towards.x - from.x;
  const dy = towards.y - from.y;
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

function rectOverlaps(a: RectBox, b: RectBox, margin = 0): boolean {
  return !(
    a.right + margin <= b.left ||
    a.left >= b.right + margin ||
    a.bottom + margin <= b.top ||
    a.top >= b.bottom + margin
  );
}

function rectOverlapArea(a: RectBox, b: RectBox, margin = 0): number {
  const ox = Math.min(a.right + margin, b.right) - Math.max(a.left, b.left - margin);
  const oy = Math.min(a.bottom + margin, b.bottom) - Math.max(a.top, b.top - margin);
  return ox > 0 && oy > 0 ? ox * oy : 0;
}

function boxToRect(box: BoxPosition, pad = 0): RectBox {
  return {
    left: box.x - box.w / 2 - pad,
    top: box.y - box.h / 2 - pad,
    right: box.x + box.w / 2 + pad,
    bottom: box.y + box.h / 2 + pad,
  };
}

function pointOnQuad(
  p0: { x: number; y: number },
  ctrl: { x: number; y: number },
  p1: { x: number; y: number },
  t: number,
): { x: number; y: number } {
  const mt = 1 - t;
  return {
    x: mt * mt * p0.x + 2 * mt * t * ctrl.x + t * t * p1.x,
    y: mt * mt * p0.y + 2 * mt * t * ctrl.y + t * t * p1.y,
  };
}

function buildCurvedEdgeGeometry(
  sourceBox: BoxPosition,
  targetBox: BoxPosition,
  edge: PeopleGraphEdge,
  allPositions: Record<string, BoxPosition>,
  tier: LayoutTier,
): EdgeGeometry {
  const dxC = targetBox.x - sourceBox.x;
  const dyC = targetBox.y - sourceBox.y;
  const centerDist = Math.hypot(dxC, dyC) || 1;
  const nx = -dyC / centerDist;
  const ny = dxC / centerDist;

  // Check if straight segment between source & target passes through another node card/hub
  let curveOffset = 0;
  const isVerticalJump = Math.abs(dxC) < 48 && Math.abs(dyC) > CARD_H + 120;
  const blockedObstacle = isVerticalJump
    ? Object.entries(allPositions).some(([id, other]) => {
        if (id === edge.source || id === edge.target) return false;
        const minY = Math.min(sourceBox.y, targetBox.y) + 20;
        const maxY = Math.max(sourceBox.y, targetBox.y) - 20;
        const inY = other.y > minY && other.y < maxY;
        const overlapsX = Math.abs(other.x - (sourceBox.x + targetBox.x) / 2) < other.w / 2 + 24;
        return inY && overlapsX;
      })
    : false;

  if (tier === "narrow" && isVerticalJump && blockedObstacle) {
    // Route cleanly around the side corridor in single-column mobile layout
    curveOffset = edge.kind === "conflict" ? -144 : edge.kind === "channel" ? 144 : 138;
  } else {
    const maxArc = Math.min(50, centerDist * 0.22);
    if (edge.kind === "conflict") {
      curveOffset = -maxArc;
    } else if (edge.kind === "cross_project") {
      curveOffset = Math.min(34, maxArc);
    } else if (edge.kind === "channel") {
      curveOffset = -Math.min(26, maxArc * 0.8);
    } else if (edge.kind === "hierarchy") {
      curveOffset = 0;
    } else {
      curveOffset = Math.min(22, maxArc * 0.55);
    }
  }

  const c0 = {
    x: (sourceBox.x + targetBox.x) / 2 + nx * curveOffset,
    y: (sourceBox.y + targetBox.y) / 2 + ny * curveOffset,
  };
  const p0 = rectBorderPoint(sourceBox, c0, 4);
  const p1 = rectBorderPoint(targetBox, c0, 9);

  // Use the final control point relative to border anchors so arrowhead stays tangent
  const ctrl =
    curveOffset === 0
      ? { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 }
      : {
          x: (p0.x + p1.x) / 2 + nx * curveOffset,
          y: (p0.y + p1.y) / 2 + ny * curveOffset,
        };

  return {
    d: `M ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} Q ${ctrl.x.toFixed(1)} ${ctrl.y.toFixed(1)} ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`,
    p0,
    ctrl,
    p1,
    nx,
    ny,
  };
}

function resolveEdgePills(params: {
  visibleEdges: PeopleGraphEdge[];
  geomById: Record<string, EdgeGeometry>;
  positions: Record<string, BoxPosition>;
  halos: TerritoryHalo[];
  isSingleProject: boolean;
  focusNodeId: string | null;
}): ResolvedPill[] {
  const { visibleEdges, geomById, positions, halos, isSingleProject, focusNodeId } = params;
  const obstacleRects: RectBox[] = [
    ...Object.values(positions).map((b) => boxToRect(b, 6)),
    // Avoid overlapping halo title text and top-right unread pill badges
    ...halos.map((h) => ({
      left: h.x + 8,
      top: h.y + 4,
      right: h.x + h.w - 8,
      bottom: h.y + 38,
    })),
  ];
  const placed: ResolvedPill[] = [];
  const placedRects: RectBox[] = [];

  const candidateTs = [0.5, 0.36, 0.64, 0.28, 0.72, 0.22, 0.78];
  const candidateOffsets = [0, 24, -24, 46, -46];

  for (const edge of visibleEdges) {
    const geom = geomById[edge.id];
    if (!geom) continue;
    const isConnected =
      Boolean(focusNodeId) && (edge.source === focusNodeId || edge.target === focusNodeId);
    const alwaysShow =
      edge.isAlert ||
      edge.kind === "conflict" ||
      edge.kind === "cross_project" ||
      edge.kind === "hierarchy" ||
      edge.kind === "channel" ||
      isSingleProject;
    if (!alwaysShow && !isConnected) continue;

    const labelText = truncateText(edge.relation, 14);
    const w = Math.max(66, Math.round(visualLength(labelText) * 11.2 + 22));
    const h = 22;

    let best: { x: number; y: number; rect: RectBox; score: number } | null = null;
    for (const off of candidateOffsets) {
      for (const t of candidateTs) {
        const pt = pointOnQuad(geom.p0, geom.ctrl, geom.p1, t);
        const cx = pt.x + geom.nx * off;
        const cy = pt.y + geom.ny * off;
        const rect: RectBox = {
          left: cx - w / 2,
          top: cy - h / 2,
          right: cx + w / 2,
          bottom: cy + h / 2,
        };
        const hitsObstacle = obstacleRects.some((nr) => rectOverlaps(rect, nr, 2));
        const hitsPill = placedRects.some((pr) => rectOverlaps(rect, pr, 4));
        if (!hitsObstacle && !hitsPill) {
          best = { x: cx, y: cy, rect, score: 0 };
          break;
        }
        let overlap = 0;
        for (const nr of obstacleRects) overlap += rectOverlapArea(rect, nr, 2);
        for (const pr of placedRects) overlap += rectOverlapArea(rect, pr, 4);
        if (!best || overlap < best.score) {
          best = { x: cx, y: cy, rect, score: overlap };
        }
      }
      if (best && best.score === 0) break;
    }

    if (best) {
      placed.push({ edgeId: edge.id, x: best.x, y: best.y, w, h, labelText });
      placedRects.push(best.rect);
    }
  }

  return placed;
}

function computeGraphBounds(
  halos: TerritoryHalo[],
  positions: Record<string, BoxPosition>,
  geomById: Record<string, EdgeGeometry>,
  pills: ResolvedPill[],
): Bounds {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  const include = (l: number, t: number, r: number, b: number) => {
    minX = Math.min(minX, l);
    minY = Math.min(minY, t);
    maxX = Math.max(maxX, r);
    maxY = Math.max(maxY, b);
  };

  for (const h of halos) {
    include(h.x, h.y, h.x + h.w, h.y + h.h);
  }
  for (const b of Object.values(positions)) {
    // Extra top clearance for floating unread pill badge (-14px)
    include(b.x - b.w / 2 - 4, b.y - b.h / 2 - 14, b.x + b.w / 2 + 4, b.y + b.h / 2 + 4);
  }
  for (const g of Object.values(geomById)) {
    // Include quadratic curve extrema approximately via midpoint at t=0.5
    const mid = pointOnQuad(g.p0, g.ctrl, g.p1, 0.5);
    include(mid.x - 10, mid.y - 10, mid.x + 10, mid.y + 10);
  }
  for (const p of pills) {
    include(p.x - p.w / 2, p.y - p.h / 2, p.x + p.w / 2, p.y + p.h / 2);
  }

  if (!Number.isFinite(minX)) {
    return { x: 0, y: 0, w: DEFAULT_VIEWPORT.width, h: DEFAULT_VIEWPORT.height };
  }

  const padX = 28;
  const padTop = 24;
  const padBottom = 52; // extra room so bottom-right zoom controls never overlap bottom clusters
  return {
    x: minX - padX,
    y: minY - padTop,
    w: maxX - minX + padX * 2,
    h: maxY - minY + padTop + padBottom,
  };
}

function clampPanValues(
  pan: { x: number; y: number },
  bounds: Bounds,
  baseCx: number,
  baseCy: number,
  viewW: number,
  viewH: number,
): { x: number; y: number } {
  const maxExcessX = Math.max(0, (bounds.w - viewW) / 2);
  const maxExcessY = Math.max(0, (bounds.h - viewH) / 2);
  const slackX = maxExcessX > 0 ? 48 : Math.min(180, Math.max(60, viewW * 0.2));
  const slackY = maxExcessY > 0 ? 48 : Math.min(140, Math.max(48, viewH * 0.2));

  const minCx = bounds.x + Math.min(viewW / 2, bounds.w / 2) - slackX;
  const maxCx = bounds.x + bounds.w - Math.min(viewW / 2, bounds.w / 2) + slackX;
  const minCy = bounds.y + Math.min(viewH / 2, bounds.h / 2) - slackY;
  const maxCy = bounds.y + bounds.h - Math.min(viewH / 2, bounds.h / 2) + slackY;

  return {
    x: clamp(baseCx + pan.x, minCx, maxCx) - baseCx,
    y: clamp(baseCy + pan.y, minCy, maxCy) - baseCy,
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
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>(
    DEFAULT_VIEWPORT,
  );
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const panStartRef = useRef<{
    pointerId: number;
    clientX: number;
    clientY: number;
    panX: number;
    panY: number;
  } | null>(null);
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef<{ startDist: number; startZoom: number } | null>(null);
  const didDragRef = useRef(false);
  const dragClearTimerRef = useRef<number | null>(null);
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

  useEffect(() => {
    return () => {
      if (dragClearTimerRef.current !== null) {
        window.clearTimeout(dragClearTimerRef.current);
      }
    };
  }, []);

  // Measure real canvas container size via ResizeObserver (re-binds when switching back from cards)
  useEffect(() => {
    if (viewMode !== "graph") return;
    const el = viewportRef.current;
    if (!el) return;

    const updateSize = (w: number, h: number) => {
      if (w <= 0 || h <= 0) return;
      setViewportSize((prev) =>
        Math.abs(prev.width - w) < 1 && Math.abs(prev.height - h) < 1
          ? prev
          : { width: w, height: h },
      );
    };

    const rect = el.getBoundingClientRect();
    updateSize(rect.width, rect.height);

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      updateSize(entry.contentRect.width, entry.contentRect.height);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [viewMode]);

  const tier = resolveLayoutTier(viewportSize.width);
  const activeProjectId = graphFilters.projectId;
  const prevViewKeyRef = useRef(`${activeProjectId}:${tier}`);
  useEffect(() => {
    const nextKey = `${activeProjectId}:${tier}`;
    if (prevViewKeyRef.current !== nextKey) {
      prevViewKeyRef.current = nextKey;
      setZoom(1);
      setPan({ x: 0, y: 0 });
      setHoveredNodeId(null);
    }
  }, [activeProjectId, tier]);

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
        tier,
      }),
    [isSingleProject, activeProjectId, people, projectNodes, tier],
  );

  const visibleEdges = useMemo(() => {
    return rawEdges.filter((edge) => {
      if (!layout.positions[edge.source] || !layout.positions[edge.target]) return false;
      if (isSingleProject) return true;
      if (edge.kind === "conflict" || edge.kind === "hierarchy" || edge.kind === "channel") {
        return true;
      }
      if (edge.kind === "cross_project" || edge.isAlert) return true;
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

  const edgeGeomById = useMemo(() => {
    const map: Record<string, EdgeGeometry> = {};
    for (const edge of visibleEdges) {
      const sBox = layout.positions[edge.source];
      const tBox = layout.positions[edge.target];
      if (!sBox || !tBox) continue;
      map[edge.id] = buildCurvedEdgeGeometry(sBox, tBox, edge, layout.positions, tier);
    }
    return map;
  }, [visibleEdges, layout.positions, tier]);

  const resolvedPills = useMemo(
    () =>
      resolveEdgePills({
        visibleEdges,
        geomById: edgeGeomById,
        positions: layout.positions,
        halos: layout.halos,
        isSingleProject,
        focusNodeId,
      }),
    [visibleEdges, edgeGeomById, layout.positions, layout.halos, isSingleProject, focusNodeId],
  );

  const bounds = useMemo(
    () => computeGraphBounds(layout.halos, layout.positions, edgeGeomById, resolvedPills),
    [layout.halos, layout.positions, edgeGeomById, resolvedPills],
  );

  const vw = Math.max(1, viewportSize.width);
  const vh = Math.max(1, viewportSize.height);
  const fitScale =
    tier === "narrow"
      ? clamp(vw / bounds.w, 0.74, 1.06)
      : tier === "medium"
        ? clamp(Math.min(vw / bounds.w, vh / bounds.h), 0.7, 1.08)
        : clamp(Math.min(vw / bounds.w, vh / bounds.h), 0.68, 1.12);

  const effectiveScale = fitScale * zoom;
  const viewW = vw / effectiveScale;
  const viewH = vh / effectiveScale;
  const baseCx = bounds.x + bounds.w / 2;
  const baseCy = bounds.h > viewH ? bounds.y + viewH / 2 : bounds.y + bounds.h / 2;

  const clampedPan = useMemo(
    () => clampPanValues(pan, bounds, baseCx, baseCy, viewW, viewH),
    [pan, bounds, baseCx, baseCy, viewW, viewH],
  );

  const camCx = baseCx + clampedPan.x;
  const camCy = baseCy + clampedPan.y;
  const viewBox = `${(camCx - viewW / 2).toFixed(1)} ${(camCy - viewH / 2).toFixed(1)} ${viewW.toFixed(1)} ${viewH.toFixed(1)}`;

  // Keep camera metrics in a ref so native non-passive wheel listener stays bound once
  const cameraRef = useRef({
    effectiveScale,
    bounds,
    baseCx,
    baseCy,
    viewW,
    viewH,
    zoom,
  });
  cameraRef.current = {
    effectiveScale,
    bounds,
    baseCx,
    baseCy,
    viewW,
    viewH,
    zoom,
  };

  useEffect(() => {
    if (viewMode !== "graph") return;
    const el = viewportRef.current;
    if (!el) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const cam = cameraRef.current;
      if (e.ctrlKey || e.metaKey) {
        const factor = e.deltaY > 0 ? 0.92 : 1.08;
        setZoom((z) => clamp(Number((z * factor).toFixed(3)), MIN_ZOOM, MAX_ZOOM));
      } else {
        setPan((prev) =>
          clampPanValues(
            {
              x: prev.x + e.deltaX / cam.effectiveScale,
              y: prev.y + e.deltaY / cam.effectiveScale,
            },
            cam.bounds,
            cam.baseCx,
            cam.baseCy,
            cam.viewW,
            cam.viewH,
          ),
        );
      }
    };

    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [viewMode]);

  const sortedCardsPeople = useMemo(() => {
    return [...people].sort((a, b) => {
      if (a.hasUnreadUpdate !== b.hasUnreadUpdate) return a.hasUnreadUpdate ? -1 : 1;
      if (a.hasRedlineAlert !== b.hasRedlineAlert) return a.hasRedlineAlert ? -1 : 1;
      return (ROLE_PRIORITY[a.roleType] ?? 9) - (ROLE_PRIORITY[b.roleType] ?? 9);
    });
  }, [people]);

  // Render normal edges first, alert/focused edges on top
  const orderedEdges = useMemo(() => {
    return [...visibleEdges].sort((a, b) => {
      const score = (edge: PeopleGraphEdge) => {
        const focused =
          Boolean(focusNodeId) && (edge.source === focusNodeId || edge.target === focusNodeId);
        if (focused) return 3;
        if (edge.isAlert || edge.kind === "conflict") return 2;
        if (edge.kind === "cross_project") return 1;
        return 0;
      };
      return score(a) - score(b);
    });
  }, [visibleEdges, focusNodeId]);

  // Render bridge/selected/hovered cards last so they are never occluded
  const orderedPeopleNodes = useMemo(() => {
    return [...people].sort((a, b) => {
      const rank = (p: PersonProfile) => {
        if (p.id === hoveredNodeId) return 3;
        if (p.id === selectedPersonId) return 2;
        if (layout.bridgePersonIds.has(p.id)) return 1;
        return 0;
      };
      return rank(a) - rank(b);
    });
  }, [people, hoveredNodeId, selectedPersonId, layout.bridgePersonIds]);

  const edgeById = useMemo(() => {
    const map: Record<string, PeopleGraphEdge> = {};
    for (const edge of visibleEdges) map[edge.id] = edge;
    return map;
  }, [visibleEdges]);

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

  const clearDragFlagSoon = useCallback(() => {
    if (dragClearTimerRef.current !== null) {
      window.clearTimeout(dragClearTimerRef.current);
    }
    dragClearTimerRef.current = window.setTimeout(() => {
      didDragRef.current = false;
      dragClearTimerRef.current = null;
    }, 60);
  }, []);

  const handleCanvasPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (dragClearTimerRef.current !== null) {
      window.clearTimeout(dragClearTimerRef.current);
      dragClearTimerRef.current = null;
    }
    didDragRef.current = false;
    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointersRef.current.size === 2) {
      const [a, b] = [...activePointersRef.current.values()];
      pinchRef.current = {
        startDist: Math.hypot(b.x - a.x, b.y - a.y) || 1,
        startZoom: cameraRef.current.zoom,
      };
      panStartRef.current = null;
      didDragRef.current = true;
      setIsPanning(true);
      return;
    }

    panStartRef.current = {
      pointerId: e.pointerId,
      clientX: e.clientX,
      clientY: e.clientY,
      panX: clampedPan.x,
      panY: clampedPan.y,
    };
  };

  const handleCanvasPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (!activePointersRef.current.has(e.pointerId)) return;
    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointersRef.current.size === 2 && pinchRef.current) {
      const [a, b] = [...activePointersRef.current.values()];
      const dist = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const nextZoom = clamp(
        Number((pinchRef.current.startZoom * (dist / pinchRef.current.startDist)).toFixed(3)),
        MIN_ZOOM,
        MAX_ZOOM,
      );
      setZoom(nextZoom);
      return;
    }

    const start = panStartRef.current;
    if (!start || start.pointerId !== e.pointerId) return;
    const dx = e.clientX - start.clientX;
    const dy = e.clientY - start.clientY;
    if (!didDragRef.current && Math.hypot(dx, dy) > 6) {
      didDragRef.current = true;
      setIsPanning(true);
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if pointer capture is unavailable
      }
    }
    if (!didDragRef.current) return;

    const cam = cameraRef.current;
    setPan(
      clampPanValues(
        {
          x: start.panX - dx / cam.effectiveScale,
          y: start.panY - dy / cam.effectiveScale,
        },
        cam.bounds,
        cam.baseCx,
        cam.baseCy,
        cam.viewW,
        cam.viewH,
      ),
    );
  };

  const handleCanvasPointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    activePointersRef.current.delete(e.pointerId);
    if (activePointersRef.current.size < 2) {
      pinchRef.current = null;
    }
    if (panStartRef.current?.pointerId === e.pointerId) {
      panStartRef.current = null;
    }
    if (activePointersRef.current.size === 0) {
      setIsPanning(false);
      if (didDragRef.current) clearDragFlagSoon();
    }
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

  const hasAdjustedView = zoom !== 1 || Math.abs(clampedPan.x) > 1 || Math.abs(clampedPan.y) > 1;

  return (
    <div className="people-view">
      <div className="people-main-col">
        <div className="people-toolbar">
          <div className="toolbar-row toolbar-row-filters">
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
            <div ref={viewportRef} className={`graph-viewport ${isPanning ? "is-panning" : ""}`}>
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
                  viewBox={viewBox}
                  preserveAspectRatio="xMidYMid meet"
                  role="img"
                  aria-label={isSingleProject ? "单项目人员关系图" : "多项目人员关系图"}
                  onPointerDown={handleCanvasPointerDown}
                  onPointerMove={handleCanvasPointerMove}
                  onPointerUp={handleCanvasPointerUp}
                  onPointerCancel={handleCanvasPointerUp}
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

                  <g>
                    {/* 1. Territory / Project Cluster Halos */}
                    {layout.halos.map((halo) => {
                      const targetClusterId = halo.clickableProjectId;
                      const maxTitleUnits = Math.max(
                        10,
                        Math.floor((halo.w - (halo.unreadCount ? 120 : 32)) / 12.6),
                      );
                      const haloTitle = truncateText(halo.title, maxTitleUnits);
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
                              ? (e) => {
                                  if (e.detail !== 0 && didDragRef.current) return;
                                  void setGraphFilters({ projectId: targetClusterId });
                                }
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
                            {haloTitle}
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
                            halo.subtitle && (
                              <text
                                x={halo.x + halo.w - 16}
                                y={halo.y + 24}
                                textAnchor="end"
                                className="svg-halo-sub"
                              >
                                {halo.subtitle}
                              </text>
                            )
                          )}
                        </g>
                      );
                    })}

                    {/* 2. Curved Edges with Arrowheads (normal first, alert/focused on top) */}
                    {orderedEdges.map((edge) => {
                      const geom = edgeGeomById[edge.id];
                      if (!geom) return null;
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

                    {/* 3. Collision-resolved Background-masked Edge Pills */}
                    {resolvedPills.map((pill) => {
                      const edge = edgeById[pill.edgeId];
                      if (!edge) return null;
                      const isConnected =
                        Boolean(focusNodeId) &&
                        (edge.source === focusNodeId || edge.target === focusNodeId);
                      const isDimmed = Boolean(hoveredNodeId && !isConnected);

                      return (
                        <g
                          key={`lbl-${pill.edgeId}`}
                          className={[
                            "svg-edge-pill",
                            edge.isAlert ? "is-alert" : "",
                            isConnected ? "is-focused" : "",
                            isDimmed ? "is-dimmed" : "",
                          ]
                            .filter(Boolean)
                            .join(" ")}
                          transform={`translate(${pill.x.toFixed(1)}, ${pill.y.toFixed(1)})`}
                        >
                          <rect
                            x={-pill.w / 2}
                            y={-pill.h / 2}
                            width={pill.w}
                            height={pill.h}
                            rx={11}
                            className="svg-edge-pill-bg"
                          />
                          <text x={0} y={4} textAnchor="middle" className="svg-edge-pill-text">
                            {pill.labelText}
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
                            if (e.detail !== 0 && didDragRef.current) return;
                            if (!isSingleProject || pn.isCrossProject) {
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

                    {/* 5. Stakeholder Card Nodes (bridge/selected/hovered rendered on top) */}
                    {orderedPeopleNodes.map((person) => {
                      const box = layout.positions[person.id];
                      if (!box) return null;
                      const isSelected = selectedPersonId === person.id;
                      const isBridge = layout.bridgePersonIds.has(person.id) && !isSingleProject;
                      const isDimmed = Boolean(hoveredNodeId && !connectedNodeIds.has(person.id));
                      const tone = roleTone(person.roleType);
                      const left = box.x - box.w / 2;
                      const top = box.y - box.h / 2;
                      const initials = getInitials(person.name);
                      const isTwoChars = initials.length >= 2;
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
                            if (e.detail !== 0 && didDragRef.current) return;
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

                            <rect
                              x={0}
                              y={0}
                              width={box.w}
                              height={box.h}
                              rx={13}
                              className="svg-card-bg"
                            />

                            <g className="svg-avatar-wrap">
                              <circle
                                cx={30}
                                cy={box.h / 2}
                                r={19}
                                className={`svg-avatar-circle tone-${tone}`}
                              />
                              <text
                                x={30}
                                y={box.h / 2 + (isTwoChars ? 4.5 : 5)}
                                textAnchor="middle"
                                className={`svg-avatar-text tone-${tone} ${isTwoChars ? "is-two-chars" : ""}`}
                              >
                                {initials}
                              </text>
                            </g>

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

              {/* Bottom-right floating zoom / fit controls (avoids top-right cluster title) */}
              <div className="graph-controls" aria-label="图谱缩放控制">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm btn-icon"
                  aria-label="缩小图谱"
                  title="缩小"
                  onClick={() =>
                    setZoom((z) => clamp(Number((z - 0.14).toFixed(2)), MIN_ZOOM, MAX_ZOOM))
                  }
                >
                  <Minus size={14} aria-hidden="true" />
                </button>
                <span className="zoom-readout num-tabular">
                  {Math.round(effectiveScale * 100)}%
                </span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm btn-icon"
                  aria-label="放大图谱"
                  title="放大"
                  onClick={() =>
                    setZoom((z) => clamp(Number((z + 0.14).toFixed(2)), MIN_ZOOM, MAX_ZOOM))
                  }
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
                {hasAdjustedView && (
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
              <span className="legend-hint">拖拽或滚轮浏览 · 双指或 Ctrl+滚轮缩放</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
