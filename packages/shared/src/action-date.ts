export function actionDate(raw: string): string | null {
  const match =
    /^(\d{4})[-年/](\d{1,2})[-月/](\d{1,2})日?(?:\s*(?:上午|下午|晚上|中午)?\d{1,2}(?::[0-5]\d|点半?))?前?$/.exec(
      raw.trim(),
    );
  if (!match) return null;
  const [, y, m, d] = match;
  const iso = [y, m?.padStart(2, "0"), d?.padStart(2, "0")].join("-");
  const date = new Date(iso);
  return Number.isFinite(date.valueOf()) && date.toISOString().startsWith(iso) ? iso : null;
}

import type { ActionRoadmapPayload } from "./schemas.js";
export type SalesAction = ActionRoadmapPayload["actions"][number];
export function localDay(now: number) {
  return new Date(now + 8 * 3600000).toISOString().slice(0, 10);
}
export function actionTime(raw: string) {
  const day = actionDate(raw);
  if (!day) return null;
  const time = raw.trim().match(/(上午|下午|晚上|中午)?(\d{1,2})(?::([0-5]\d)|点(半)?)前?$/);
  const midnight = Date.parse(`${day}T00:00:00+08:00`);
  if (!time) return midnight + 86400000 - 1;
  let hour = Number(time[2]);
  if (hour > 23 || (time[1] && hour > 12)) return null;
  if (time[1]) hour = (hour % 12) + (time[1] === "上午" ? 0 : 12);
  return midnight + hour * 3600000 + Number(time[3] ?? (time[4] ? 30 : 0)) * 60000;
}
export function followState(a: SalesAction, now = Date.now()) {
  const f = a.follow;
  if (a.completed) return "已解决";
  if (f?.phase === "终止") return "已终止";
  if (a.reviewReason) return "条件变化，待复核";
  if (f?.phase === "等待中" && f.at !== undefined && now >= f.at) return "到期跟进";
  return f?.phase ?? "待处理";
}
export function resting(a: SalesAction, now = Date.now()) {
  const state = followState(a, now);
  return (
    a.completed ||
    state === "已终止" ||
    (state === "等待中" &&
      a.follow?.at !== undefined &&
      (!!a.follow.deliveredAt || (actionTime(a.deadline) ?? Number.POSITIVE_INFINITY) > now))
  );
}

export function priority(a: SalesAction, peers: SalesAction[], now: number) {
  const state = followState(a, now);
  const hard = a.follow?.deliveredAt ? null : actionTime(a.deadline);
  const due =
    a.follow?.at === undefined ? hard : Math.min(hard ?? Number.POSITIVE_INFINITY, a.follow.at);
  const waiting = state === "等待中";
  const deadlineToday = hard !== null && localDay(hard) === localDay(now);
  const overdue = hard !== null && hard < now && !a.completed && state !== "已终止";
  const reasons: { label: string; points: number }[] = [];
  const add = (label: string, points: number) => reasons.push({ label, points });
  if (a.confirmed && a.side === "我方" && !a.follow?.deliveredAt) add("我方承诺未履行", 30);
  if (state === "到期跟进" || deadlineToday)
    add(state === "到期跟进" ? "已到复查时间" : "今天到期", 25);
  if (
    a.evidence.some(
      (e) =>
        /(客户|业主|采购方).{0,18}(会议|决策|立项|定标|拍板|评审)/.test(e.quote) &&
        !/取消|暂缓|未定/.test(e.quote),
    )
  )
    add("影响客户决策", 20);
  if (
    peers.some(
      (p) =>
        p.id !== a.id &&
        !p.completed &&
        p.follow?.phase !== "终止" &&
        (p.dependsOn === a.id || p.dependsOn === a.title),
    ) ||
    a.evidence.some((e) => /否则[无法不能]|卡住|阻塞|缺.{1,10}无法/.test(e.quote))
  )
    add("可解除阻碍", 15);
  if (
    !a.confirmed ||
    a.reviewReason ||
    ["部分回复", "完整回复", "已联系"].includes(state) ||
    /^(林可|本人|我)$/.test(a.owner)
  )
    add("需要你处理", 10);
  const score = reasons.reduce((sum, r) => sum + r.points, 0);
  const next = a.reviewReason
    ? "复核条件"
    : state === "部分回复"
      ? "核对剩余事项"
      : state === "完整回复"
        ? "确认是否解决"
        : state === "到期跟进"
          ? "查看跟进稿"
          : waiting
            ? "同步等待进度"
            : !a.confirmed
              ? "核对承诺"
              : a.binding
                ? "查看清单"
                : "记录进展";
  const actionable =
    !a.completed &&
    state !== "已终止" &&
    a.category !== "cross_project" &&
    (!resting(a, now) || (deadlineToday && a.side === "我方")) &&
    (overdue || score > 0);
  return { score, reasons, overdue, due, state, next, actionable };
}
export function comparePriority(
  a: { action: SalesAction; rank: ReturnType<typeof priority> },
  b: { action: SalesAction; rank: ReturnType<typeof priority> },
) {
  return (
    Number(b.rank.overdue) - Number(a.rank.overdue) ||
    b.rank.score - a.rank.score ||
    (a.rank.due ?? Number.POSITIVE_INFINITY) - (b.rank.due ?? Number.POSITIVE_INFINITY) ||
    a.action.id.localeCompare(b.action.id)
  );
}
export function firstAction(actions: SalesAction[], now = Date.now()) {
  return actions
    .map((action) => ({ action, rank: priority(action, actions, now) }))
    .filter((i) => i.rank.actionable)
    .sort(comparePriority)[0]?.action;
}
