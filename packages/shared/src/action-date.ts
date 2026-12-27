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
      (actionTime(a.deadline) ?? Number.POSITIVE_INFINITY) > now)
  );
}
