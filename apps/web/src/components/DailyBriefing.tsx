import type { dailyBriefing } from "@cangting/server/src/daily-briefing";
import {
  AlarmClock,
  ArrowUpRight,
  ChevronRight,
  FileText,
  History,
  ListChecks,
  RefreshCw,
  Sunrise,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useWorkspaceStore } from "../store/useWorkspaceStore";
import { AttentionControls } from "./AttentionControls";
import { AnimatedCollapse, AnimatedNumber } from "./MotionPrimitives";
import "./DailyBriefing.css";

type Report = ReturnType<typeof dailyBriefing>;
let lastReport: { scope: string; data: Report } | undefined;
const groups = [
  ["urgent", "紧急", AlarmClock],
  ["follow", "跟进", ListChecks],
  ["change", "变化", History],
] as const;

const PREVIEW_LIMIT = 3;

function localWindow() {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth();
  const d = now.getDate();
  return {
    day: [y, String(m + 1).padStart(2, "0"), String(d).padStart(2, "0")].join("-"),
    today: String(+new Date(y, m, d)),
    yesterday: String(+new Date(y, m, d - 1)),
  };
}

function shortProj(name: string): string {
  if (name.includes("砚湖")) return "砚湖水库";
  if (name.includes("望桐")) return "望桐桥";
  if (name.includes("湾屿")) return "湾屿理工";
  return name.length > 8 ? `${name.slice(0, 8)}…` : name;
}

export function DailyBriefing({ changesOnly = false }: { changesOnly?: boolean } = {}) {
  const [open, setOpen] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [revision, refresh] = useState(0);
  const [data, setData] = useState<Report | undefined>(() => lastReport?.data);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const jobs = useWorkspaceStore((s) => s.archiveJobs);
  useEffect(() => {
    if (jobs.length) refresh((n) => n + 1);
    const reload = () => refresh((n) => n + 1);
    window.addEventListener("attention-change", reload);
    window.addEventListener("focus", reload);
    const wakes = jobs.flatMap((j) =>
      j.attention?.deferred && j.attention.wakeAt ? [j.attention.wakeAt] : [],
    );
    const timer = wakes.length
      ? window.setTimeout(
          () => {
            reload();
            const s = useWorkspaceStore.getState();
            if (s.project) void s.loadArchiveJobs(s.project.id);
          },
          Math.max(500, Math.min(...wakes) - Date.now()),
        )
      : undefined;
    return () => {
      window.removeEventListener("attention-change", reload);
      window.removeEventListener("focus", reload);
      window.clearTimeout(timer);
    };
  }, [jobs]);
  const busy = useWorkspaceStore((s) => s.isStreamingChat || s.submittingArchiveJob);
  const projects = useWorkspaceStore((s) => s.projectsList);
  const scope = JSON.stringify(projects.map((p) => p.id).sort());

  useEffect(() => {
    if (projects.length === 0) return;
    const controller = new AbortController();
    const range = localWindow();
    const allowed = new Set<string>(JSON.parse(scope));
    setLoading(true);
    setError(false);
    if (lastReport?.scope !== scope || lastReport.data.day !== range.day) lastReport = undefined;
    if (lastReport?.data) setData(lastReport.data);
    async function load() {
      try {
        const res = await fetch(`/api/daily-briefing?${new URLSearchParams({ ...range, scope })}`, {
          signal: controller.signal,
          cache: revision ? "reload" : "no-store",
        });
        if (!res.ok) throw new Error();
        const report: Report = await res.json();
        if (controller.signal.aborted) return;
        lastReport = {
          scope,
          data: { ...report, items: report.items.filter((item) => allowed.has(item.projectId)) },
        };
        setData(lastReport.data);
      } catch {
        if (!controller.signal.aborted) setError(true);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [revision, scope, projects.length]);

  async function jump(item: Report["items"][number], source = false) {
    const store = useWorkspaceStore.getState();
    await store.openProjectDetail(item.projectId);
    const current = useWorkspaceStore.getState();
    if (source && item.citation && current.project?.id === item.projectId) {
      await current.focusChatCitation(item.citation);
    }
  }

  const scopedItems = (data?.items ?? []).filter(
    (item) => (!changesOnly || !item.actionId) && projects.some((p) => p.id === item.projectId),
  );
  const urgentCount = scopedItems.filter((i) => i.kind === "urgent").length;
  const followCount = scopedItems.filter((i) => i.kind === "follow").length;
  const changeCount = scopedItems.filter((i) => i.kind === "change").length;

  return (
    <section className={`daily-brief ${open ? "is-open" : ""}`} aria-label="今日简报">
      <div className="daily-line">
        <button
          type="button"
          className="daily-toggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <Sunrise size={14} aria-hidden="true" />
          <span className="daily-toggle-title">今日简报</span>
          {!open && data && (
            <span className="daily-pills num-tabular">
              {urgentCount > 0 && (
                <span className="badge badge-danger">
                  紧急 <AnimatedNumber value={urgentCount} />
                </span>
              )}
              {followCount > 0 && (
                <span className="badge badge-warn">
                  跟进 <AnimatedNumber value={followCount} />
                </span>
              )}
              {changeCount > 0 && (
                <span className="badge badge-neutral">
                  变化 <AnimatedNumber value={changeCount} />
                </span>
              )}
              {scopedItems.length === 0 && <span className="daily-clean-tag">暂无异常</span>}
            </span>
          )}
          <ChevronRight
            size={13}
            className={`chevron-rotatable ${open ? "is-open" : ""}`}
            aria-hidden="true"
          />
        </button>

        {open && (
          <button
            type="button"
            className="daily-refresh"
            disabled={loading}
            onClick={() => refresh((v) => v + 1)}
          >
            <RefreshCw size={12} className={loading ? "spin" : undefined} aria-hidden="true" />
            {loading ? "更新中" : "刷新"}
          </button>
        )}
      </div>

      <AnimatedCollapse open={open}>
        <div className="daily-body">
          {error && <output>{data ? "刷新失败，暂显示上次结果" : "读取失败，请重试"}</output>}
          {data && !scopedItems.length && <p className="muted-copy">暂无待跟进事项或昨日变化。</p>}
          {data &&
            groups.map(([kind, label, Icon]) => {
              const items = scopedItems.filter((item) => item.kind === kind);
              if (!items.length) return null;
              const showAll = Boolean(expandedGroups[kind]);
              const visible = showAll ? items : items.slice(0, PREVIEW_LIMIT);

              return (
                <div key={kind} className={`daily-group daily-${kind}`}>
                  <div className="daily-group-head">
                    <Icon size={13} aria-hidden="true" />
                    <span>{label}</span>
                    <span className="num-tabular">{items.length}</span>
                  </div>
                  {visible.map((item) => (
                    <details
                      key={JSON.stringify([item.projectId, item.actionId, item.title])}
                      className="daily-row"
                    >
                      <summary>
                        <span className="daily-row-proj">{shortProj(item.project)}</span>
                        <span className="daily-row-title">{item.title}</span>
                        <small className="daily-row-reason">{item.reason}</small>
                      </summary>
                      <div className="daily-row-detail">
                        {item.attention && <AttentionControls item={item.attention} />}
                        {!item.attention && item.detail && <p>{item.detail}</p>}
                        {item.citation && <blockquote>「{item.citation.quote}」</blockquote>}
                        <div className="daily-links">
                          <button type="button" disabled={busy} onClick={() => void jump(item)}>
                            <ArrowUpRight size={12} aria-hidden="true" />
                            进项目
                          </button>
                          {item.citation && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void jump(item, true)}
                            >
                              <FileText size={12} aria-hidden="true" />
                              看原话
                            </button>
                          )}
                        </div>
                      </div>
                    </details>
                  ))}
                  {items.length > PREVIEW_LIMIT && (
                    <button
                      type="button"
                      className="daily-more-btn"
                      onClick={() =>
                        setExpandedGroups((prev) => ({ ...prev, [kind]: !prev[kind] }))
                      }
                    >
                      {showAll ? "收起" : `展开其余 ${items.length - PREVIEW_LIMIT} 项`}
                    </button>
                  )}
                </div>
              );
            })}
        </div>
      </AnimatedCollapse>
    </section>
  );
}
