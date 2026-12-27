import { type ActionRoadmapPayload, ActionSideSchema, actionDate } from "@cangting/shared";
import { ArrowUpRight, Check, Pencil, RefreshCw } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useState } from "react";
import { apiClient } from "../lib/api";
import { cleanActionTitle } from "../lib/projectProgress";
import { useWorkspaceStore } from "../store/useWorkspaceStore";
import { FollowUp } from "./FollowUp";
import { AnimatedCollapse, SPRING_PILL } from "./MotionPrimitives";
import "./sales-todos.css";

type Action = ActionRoadmapPayload["actions"][number];
type Row = { projectId: string; projectName: string; projectCode: string; action: Action };
type Patch = Partial<
  Pick<
    Action,
    "title" | "owner" | "targetParty" | "side" | "details" | "deadline" | "confirmed" | "completed"
  >
>;
const fields = {
  title: "行动",
  owner: "承诺方",
  targetParty: "对接方",
  deadline: "截止",
  details: "备注",
} as const;

function shortProj(name: string, code: string): string {
  if (name.includes("砚湖")) return "砚湖水库";
  if (name.includes("望桐")) return "望桐桥";
  if (name.includes("湾屿")) return "湾屿理工";
  return name.length > 10 ? code || name.slice(0, 10) : name;
}

function Editor({
  action,
  save,
  cancel,
  busy,
}: { action: Action; save: (change: Patch) => void; cancel: () => void; busy: boolean }) {
  return (
    <form
      className="todo-editor-form"
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        save({ ...Object.fromEntries(form), side: ActionSideSchema.parse(form.get("side")) });
      }}
    >
      {Object.entries(fields).map(([name, label]) => (
        <label key={name}>
          <span>{label}</span>
          <input
            name={name}
            required={name !== "details"}
            defaultValue={action[name as keyof typeof fields]}
          />
        </label>
      ))}
      <label>
        <span>责任方</span>
        <select name="side" defaultValue={action.side ?? "待确认"}>
          {ActionSideSchema.options.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      </label>
      <div className="todo-line todo-editor-actions">
        <button className="btn btn-sm btn-primary" disabled={busy} type="submit">
          保存
        </button>
        <button className="btn btn-sm btn-ghost" type="button" onClick={cancel}>
          取消
        </button>
      </div>
    </form>
  );
}

export function SalesTodos({ modelReady: _modelReady }: { modelReady: boolean }) {
  const [items, setItems] = useState<Row[]>([]);
  const [project, setProject] = useState("");
  const [side, setSide] = useState("");
  const [status, setStatus] = useState("未完成");
  const [group, setGroup] = useState("按项目");
  const [editing, setEditing] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loadedKey, setLoadedKey] = useState("");
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const refresh = () => setReload((x) => x + 1);
    window.addEventListener("attention-change", refresh);
    return () => window.removeEventListener("attention-change", refresh);
  }, []);
  const jobs = useWorkspaceStore((s) => s.archiveJobs);
  const jobKey = jobs.map((j) => j.publishedRevisionId).join();
  const requestKey = `${reload}:${jobKey}`;
  const loading = loadedKey !== requestKey;

  useEffect(() => {
    const controller = new AbortController();
    apiClient.api.actions
      .$get({}, { init: { signal: controller.signal } })
      .then(async (res) => {
        if (!res.ok) throw new Error();
        const data = await res.json();
        if (!controller.signal.aborted) {
          setItems(data.items);
          setError("");
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("读取失败，请刷新重试");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadedKey(requestKey);
      });
    return () => controller.abort();
  }, [requestKey]);

  async function update(row: Row, patch: Patch) {
    setBusy(true);
    try {
      const res = await apiClient.api.projects[":projectId"].actions[":actionId"].$patch({
        param: { projectId: row.projectId, actionId: row.action.id },
        json: { ...patch, expectedVersion: row.action.actionVersion ?? 0 },
      });
      if (!res.ok) throw new Error();
      const { actions } = await res.json();
      useWorkspaceStore.setState((s) =>
        s.project?.id === row.projectId
          ? {
              cards: s.cards.map((c) =>
                c.cardType === "action_roadmap" ? { ...c, payload: { actions } } : c,
              ),
            }
          : {},
      );
      setItems((rows) =>
        rows.map((r) =>
          r.projectId === row.projectId
            ? { ...r, action: actions.find((a) => a.id === r.action.id) ?? r.action }
            : r,
        ),
      );
      setEditing("");
      setError("");
    } catch {
      setError("保存失败，请重试");
    } finally {
      setBusy(false);
    }
  }

  const today = new Date().toLocaleDateString("sv-SE");
  const scoped = items.filter(
    (r) => (!project || r.projectId === project) && (!side || (r.action.side ?? "待确认") === side),
  );
  const pending = scoped.filter((r) => !r.action.completed);
  const overdue = pending.filter((r) => (actionDate(r.action.deadline) ?? "9999") < today);
  const unconfirmedCount = pending.filter((r) => !r.action.confirmed).length;

  const filtered =
    status === "已完成"
      ? scoped.filter((r) => r.action.completed)
      : status === "已逾期"
        ? overdue
        : status === "待确认"
          ? pending.filter((r) => !r.action.confirmed)
          : pending;

  const groups = new Map<string, Row[]>();
  for (const r of [...filtered].sort((a, b) =>
    (actionDate(a.action.deadline) ?? "9999").localeCompare(
      actionDate(b.action.deadline) ?? "9999",
    ),
  )) {
    const key =
      group === "按项目"
        ? r.projectId
        : group === "按责任方"
          ? (r.action.side ?? "待确认")
          : (actionDate(r.action.deadline) ?? "日期待定");
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const names = new Map(items.map((r) => [r.projectId, shortProj(r.projectName, r.projectCode)]));

  return (
    <div className="sales-todos">
      <div className="sales-todos-shell">
        <header className="todo-header">
          <div className="todo-header-left">
            <h1>待办</h1>
            <div className="todo-kpis num-tabular">
              <span>待办 {pending.length}</span>
              {overdue.length > 0 && <span className="late">逾期 {overdue.length}</span>}
              {unconfirmedCount > 0 && <span>待确认 {unconfirmedCount}</span>}
            </div>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm btn-icon"
            title="刷新"
            aria-label="刷新待办"
            disabled={busy || loading}
            onClick={() => setReload((x) => x + 1)}
          >
            <RefreshCw size={14} aria-hidden="true" />
          </button>
        </header>

        <div className="todo-line todo-filters">
          <div className="seg-group" role="tablist" aria-label="状态筛选">
            {["未完成", "已逾期", "待确认", "已完成"].map((x) => (
              <button
                key={x}
                type="button"
                role="tab"
                aria-selected={status === x}
                className={`seg-tab has-motion-pill ${status === x ? "seg-tab--active" : ""}`}
                onClick={() => setStatus(x)}
              >
                {status === x && (
                  <motion.span
                    layoutId="todos-status-pill"
                    className="seg-tab-pill"
                    transition={SPRING_PILL}
                    aria-hidden="true"
                  />
                )}
                <span className="seg-tab-content">{x}</span>
              </button>
            ))}
          </div>

          <select aria-label="项目" value={project} onChange={(e) => setProject(e.target.value)}>
            <option value="">全部项目</option>
            {[...names].map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>

          <select aria-label="责任方" value={side} onChange={(e) => setSide(e.target.value)}>
            <option value="">全部责任方</option>
            {ActionSideSchema.options.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>

          <select aria-label="分组" value={group} onChange={(e) => setGroup(e.target.value)}>
            {["按项目", "按责任方", "按日期"].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </div>

        {error && <p role="alert">{error}</p>}
        {loading ? (
          <p className="muted-copy">加载中…</p>
        ) : (
          !error &&
          !filtered.length && (
            <p className="muted-copy">{items.length ? "当前筛选下暂无待办。" : "暂无待办。"}</p>
          )
        )}

        {[...groups].map(([key, rows]) => (
          <section key={key} className="todo-group">
            <h2 className="todo-group-title">
              <span>{group === "按项目" ? names.get(key) : key}</span>
              <span className="num-tabular">{rows.length}</span>
            </h2>

            <div className="todo-list-card">
              {rows.map((row) => {
                const { projectId, action: a } = row;
                const id = `${projectId}:${a.id}`;
                const isOverdue = overdue.includes(row);

                return (
                  <article key={id} className={`todo-row ${a.completed ? "is-done" : ""}`}>
                    <div className="todo-row-main">
                      <input
                        type="checkbox"
                        className="compact-row-check"
                        checked={a.completed}
                        disabled={busy || loading || !!a.follow || !!a.reviewReason}
                        aria-label={`完成：${a.title}`}
                        onChange={() => void update(row, { completed: !a.completed })}
                      />
                      <div className="todo-row-content">
                        <div className="todo-row-top">
                          <h3 className="todo-row-title">{cleanActionTitle(a.title)}</h3>
                          <span
                            className={`badge shrink-0 ${
                              isOverdue ? "badge-danger" : "badge-neutral"
                            }`}
                          >
                            {isOverdue ? `逾期 · ${a.deadline}` : a.deadline}
                          </span>
                        </div>
                        <div className="todo-row-meta">
                          {group !== "按项目" && (
                            <button
                              type="button"
                              className="todo-link"
                              onClick={() =>
                                void useWorkspaceStore.getState().openProjectDetail(projectId)
                              }
                            >
                              {names.get(projectId)}
                            </button>
                          )}
                          <span>
                            {a.side ?? "待确认"} · {a.owner} → {a.targetParty}
                          </span>
                          {!a.completed && !a.confirmed && (
                            <button
                              type="button"
                              className="todo-inline-btn"
                              disabled={busy || loading}
                              onClick={() => void update(row, { confirmed: true })}
                            >
                              <Check size={11} aria-hidden="true" />
                              确认
                            </button>
                          )}
                          <button
                            type="button"
                            className="todo-inline-btn"
                            disabled={busy || loading}
                            onClick={() => setEditing(editing === id ? "" : id)}
                          >
                            <Pencil size={11} aria-hidden="true" />
                            编辑
                          </button>
                          {group === "按项目" && (
                            <button
                              type="button"
                              className="todo-inline-btn"
                              onClick={() =>
                                void useWorkspaceStore.getState().openProjectDetail(projectId)
                              }
                            >
                              进项目
                              <ArrowUpRight size={11} aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>

                    <FollowUp projectId={projectId} action={a} />
                    <AnimatedCollapse open={editing === id}>
                      <Editor
                        action={a}
                        save={(patch) => void update(row, patch)}
                        cancel={() => setEditing("")}
                        busy={busy}
                      />
                    </AnimatedCollapse>

                    {(a.details || a.evidence.length > 0) && (
                      <details className="todo-evidence-details">
                        <summary>
                          原话{a.evidence.length > 0 ? ` (${a.evidence.length})` : "与备注"}
                        </summary>
                        {a.details && <p>{a.details}</p>}
                        {a.evidence.map((ev) => (
                          <blockquote key={JSON.stringify(ev)}>
                            “{ev.quote}”{" "}
                            <button
                              type="button"
                              className="todo-link"
                              onClick={async () => {
                                await useWorkspaceStore
                                  .getState()
                                  .openProjectDetail(projectId, "materials");
                                const store = useWorkspaceStore.getState();
                                if (store.project?.id === projectId)
                                  await store.focusEvidenceQuote(ev, a.title);
                              }}
                            >
                              定位 · {ev.materialTitle}
                            </button>
                          </blockquote>
                        ))}
                      </details>
                    )}
                  </article>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
