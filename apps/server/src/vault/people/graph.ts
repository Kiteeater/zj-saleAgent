import type {
  PeopleGraphEdge,
  PeopleGraphProjectNode,
  PersonProfile,
  PersonRoleType,
} from "@cangting/shared";
import { asc } from "drizzle-orm";
import { db } from "../../db/index.js";
import { peopleProfiles } from "../../db/schema.js";

export function scopePerson(p: PersonProfile, scope?: ReadonlySet<string>) {
  const linkedProjects = p.linkedProjects.filter((l) => !scope || scope.has(l.projectId));
  return linkedProjects.length === p.linkedProjects.length
    ? p
    : {
        ...p,
        linkedProjects,
        stance: "",
        coreConcerns: [],
        redlines: [],
        mustNotMention: [],
        unreadSummary: null,
      };
}
export function getPeopleGraph(filters?: {
  scope?: ReadonlySet<string>;
  projectId?: string;
  roleType?: PersonRoleType;
  onlyUnread?: boolean;
  onlyAlert?: boolean;
  excludeSales?: boolean;
  q?: string;
}): {
  people: PersonProfile[];
  projectNodes: PeopleGraphProjectNode[];
  edges: PeopleGraphEdge[];
  stats: { totalPeople: number; unreadCount: number; redlineAlertCount: number };
} {
  const allRows = db.select().from(peopleProfiles).orderBy(asc(peopleProfiles.id)).all();
  const scopeRows = allRows
    .map((p) => scopePerson(p, filters?.scope))
    .filter((p) => p.linkedProjects.length)
    .filter((p) => {
      if (filters?.excludeSales && p.roleType === "sales") return false;
      if (
        filters?.projectId &&
        !p.linkedProjects.some(
          (lp) => lp.projectId === filters.projectId || lp.projectCode === filters.projectId,
        )
      ) {
        return false;
      }
      return true;
    });

  const stats = {
    totalPeople: scopeRows.length,
    unreadCount: scopeRows.filter((p) => p.hasUnreadUpdate).length,
    redlineAlertCount: scopeRows.filter((p) => p.hasRedlineAlert).length,
  };

  const qLower = filters?.q?.trim().toLowerCase() ?? "";
  const filtered = scopeRows.filter((p) => {
    if (filters?.roleType && p.roleType !== filters.roleType) {
      return false;
    }
    if (filters?.onlyUnread && !p.hasUnreadUpdate) {
      return false;
    }
    if (filters?.onlyAlert && !p.hasRedlineAlert) {
      return false;
    }
    if (qLower) {
      const hay =
        `${p.name} ${p.aliases.join(" ")} ${p.org} ${p.stance} ${p.coreConcerns.join(" ")} ${p.redlines.join(" ")}`.toLowerCase();
      if (!hay.includes(qLower)) return false;
    }
    return true;
  });

  const projectNodeMap = new Map<string, PeopleGraphProjectNode>();
  const edges: PeopleGraphEdge[] = [];
  const edgeIds = new Set<string>();
  const pushEdge = (edge: PeopleGraphEdge) => {
    if (edgeIds.has(edge.id)) return;
    edgeIds.add(edge.id);
    edges.push(edge);
  };

  for (const person of filtered) {
    for (const lp of person.linkedProjects) {
      const isPrimaryMatch =
        !filters?.projectId ||
        lp.projectId === filters.projectId ||
        lp.projectCode === filters.projectId;
      // In single-project mode, include cross-project link for channel partners (e.g. 贺旭 -> 望桐桥)
      const isRelevantCrossLink =
        Boolean(filters?.projectId) &&
        !isPrimaryMatch &&
        (lp.isCrossProject || person.roleType === "channel_partner");
      if (!isPrimaryMatch && !isRelevantCrossLink) {
        continue;
      }

      const nodeId = `proj:${lp.projectId}`;
      const treatAsCross = Boolean(filters?.projectId ? !isPrimaryMatch : lp.isCrossProject);
      if (!projectNodeMap.has(nodeId)) {
        projectNodeMap.set(nodeId, {
          id: nodeId,
          projectId: lp.projectId,
          code: lp.projectCode,
          name: lp.projectName,
          isCrossProject: treatAsCross,
        });
      }
      pushEdge({
        id: `edge:${person.id}->${nodeId}`,
        source: person.id,
        target: nodeId,
        relation: treatAsCross ? `串台隔离 · ${lp.projectCode}` : lp.relationLabel,
        isAlert: treatAsCross,
        kind: treatAsCross ? "cross_project" : "project",
      });
    }
  }

  const ids = new Set(filtered.map((p) => p.id));

  // Intra-org hierarchy edges: owner_decision -> owner_ops sharing a direct project
  const decisions = filtered.filter((p) => p.roleType === "owner_decision");
  const opsList = filtered.filter((p) => p.roleType === "owner_ops");
  for (const dec of decisions) {
    for (const ops of opsList) {
      const sharedProj = dec.linkedProjects.some(
        (dp) =>
          !dp.isCrossProject &&
          ops.linkedProjects.some((op) => !op.isCrossProject && op.projectId === dp.projectId),
      );
      if (sharedProj) {
        pushEdge({
          id: `edge:hierarchy:${dec.id}->${ops.id}`,
          source: dec.id,
          target: ops.id,
          relation: "内部协同",
          isAlert: false,
          kind: "hierarchy",
        });
      }
    }
  }

  // Known cross-stakeholder conflict & channel coordination edges
  if (ids.has("person-he-xu") && ids.has("person-qiu-zhuren")) {
    pushEdge({
      id: "edge:he-xu-conflict-qiu-zhuren",
      source: "person-he-xu",
      target: "person-qiu-zhuren",
      relation: "16万口径隔离冲突",
      isAlert: true,
      kind: "conflict",
    });
  }
  if (ids.has("person-he-xu") && ids.has("person-yuan-gong")) {
    pushEdge({
      id: "edge:he-xu-channel-yuan-gong",
      source: "person-he-xu",
      target: "person-yuan-gong",
      relation: "代理样表转达",
      isAlert: false,
      kind: "channel",
    });
  }

  // Sales rep edges when sales rep is present in filtered set
  if (ids.has("person-lin-ke")) {
    for (const p of filtered) {
      if (p.id === "person-lin-ke") continue;
      pushEdge({
        id: `edge:person-lin-ke<->${p.id}`,
        source: "person-lin-ke",
        target: p.id,
        relation: p.roleType === "channel_partner" ? "渠道协同" : "现场对接",
        isAlert: false,
        kind: p.roleType === "channel_partner" ? "channel" : "project",
      });
    }
  }

  return {
    people: filtered,
    projectNodes: [...projectNodeMap.values()],
    edges,
    stats,
  };
}
