import type { dailyBriefing } from "@cangting/server/src/daily-briefing";
import {
  AlarmClock,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  FileText,
  History,
  ListChecks,
  RefreshCw,
  Sunrise,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useWorkspaceStore } from "../store/useWorkspaceStore";
import "./DailyBriefing.css";

type Report = ReturnType<typeof dailyBriefing>;
let lastReport: { scope: string; data: Report } | undefined;
const groups = [
  ["urgent", "紧急与阻塞", AlarmClock],
  ["follow", "建议跟进", ListChecks],
  ["change", "昨日变化", History],
] as const;
const seenKey = "sales.dailyBriefing.seen";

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

function firstVisit() {
  try {
    return localStorage.getItem(seenKey) !== localWindow().day;
  } catch {
    return true;
  }
}

export function DailyBriefing() {
  const [open, setOpen] = useState(firstVisit);
  const [revision, refresh] = useState(0);
  const [data, setData] = useState<Report>();
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const busy = useWorkspaceStore((s) => s.isStreamingChat || s.submittingArchiveJob);
  const projects = useWorkspaceStore((s) => s.projectsList);
  const scope = JSON.stringify(projects.map((p) => p.id).sort());
  useEffect(() => {
    function onFocus() {
      if (firstVisit()) {
        setOpen(true);
        refresh((v) => v + 1);
      }
    }
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const range = localWindow();
    const allowed = new Set<string>(JSON.parse(scope));
    setLoading(true);
    setError(false);
    if (lastReport?.scope !== scope || lastReport.data.day !== range.day) lastReport = undefined;
    setData(lastReport?.data);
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
        try {
          localStorage.setItem(seenKey, range.day);
        } catch {}
      } catch {
        if (!controller.signal.aborted) setError(true);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [open, revision, scope]);

  async function jump(item: Report["items"][number], source = false) {
    const store = useWorkspaceStore.getState();
    await store.openProjectDetail(item.projectId);
    const current = useWorkspaceStore.getState();
    if (source && item.citation && current.project?.id === item.projectId)
      await current.focusChatCitation(item.citation);
  }

  return (
    <section className="daily-brief" aria-label="今日简报">
      <div className="daily-line">
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Sunrise size={15} />
          今日简报{open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </button>
        {open && (
          <>
            <span>
              {localWindow().day.slice(5)} · {projects.length} 个项目 · 本地汇总
            </span>
            <button type="button" disabled={loading} onClick={() => refresh((v) => v + 1)}>
              <RefreshCw size={12} />
              {loading ? "读取中" : "刷新"}
            </button>
          </>
        )}
      </div>
      {open && (
        <div className="daily-body">
          {error && (
            <output>
              {data ? "离线或刷新失败，显示本次会话上次结果" : "暂时无法读取，请重试"}
            </output>
          )}
          {data && !data.items.length && <p>暂无待跟进事项或昨日变化</p>}
          {data &&
            groups.map(([kind, label, Icon]) => {
              const items = data.items.filter(
                (item) => item.kind === kind && projects.some((p) => p.id === item.projectId),
              );
              if (!items.length) return null;
              return (
                <div key={kind} className={`daily-${kind}`}>
                  <strong>
                    <Icon size={14} />
                    {label} · {items.length}
                  </strong>
                  {items.map((item) => (
                    <details key={JSON.stringify([item.projectId, item.actionId, item.title])}>
                      <summary>
                        <span>
                          {item.project} · {item.title}
                        </span>{" "}
                        <small>{item.reason}</small>
                      </summary>
                      <p>{item.detail}</p>
                      {item.citation ? (
                        <blockquote>「{item.citation.quote}」</blockquote>
                      ) : (
                        kind !== "change" && <p>暂无可核实原句</p>
                      )}
                      <div className="daily-links">
                        <button type="button" disabled={busy} onClick={() => void jump(item)}>
                          <ArrowUpRight size={13} />
                          查看项目
                        </button>
                        {item.citation && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void jump(item, true)}
                          >
                            <FileText size={13} />
                            查看原话
                          </button>
                        )}
                      </div>
                    </details>
                  ))}
                </div>
              );
            })}
        </div>
      )}
    </section>
  );
}
