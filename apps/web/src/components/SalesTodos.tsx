import { type ActionRoadmapPayload, ActionSideSchema, actionDate } from "@cangting/shared";
import { useEffect, useState } from "react";
import { apiClient } from "../lib/api";
import { useWorkspaceStore } from "../store/useWorkspaceStore";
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
  deadline: "截止时间",
  details: "补充内容",
} as const;

function Editor({
  action,
  save,
  cancel,
  busy,
}: { action: Action; save: (change: Patch) => void; cancel: () => void; busy: boolean }) {
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        save({ ...Object.fromEntries(form), side: ActionSideSchema.parse(form.get("side")) });
      }}
    >
      {Object.entries(fields).map(([name, label]) => (
        <label key={name}>
          {label}
          <input
            name={name}
            required={name !== "details"}
            defaultValue={action[name as keyof typeof fields]}
          />
        </label>
      ))}
      <label>
        责任方
        <select name="side" defaultValue={action.side ?? "待确认"}>
          {ActionSideSchema.options.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      </label>
      <div className="todo-line">
        <button className="btn btn-sm btn-primary" disabled={busy} type="submit">
          保存
        </button>
        <button className="btn btn-sm btn-secondary" type="button" onClick={cancel}>
          取消
        </button>
      </div>
    </form>
  );
}

export function SalesTodos({ modelReady }: { modelReady: boolean }) {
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
      setError("保存失败，请检查输入并重试");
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
  const filtered =
    status === "已完成"
      ? scoped.filter((r) => r.action.completed)
      : status === "已逾期"
        ? overdue
        : status === "待确认"
          ? pending.filter((r) => !r.action.confirmed)
          : pending;
  const groups = new Map<string, Row[]>();
  for (const r of filtered.sort((a, b) =>
    (actionDate(a.action.deadline) ?? "9999").localeCompare(
      actionDate(b.action.deadline) ?? "9999",
    ),
  )) {
    const key =
      group === "按项目"
        ? r.projectId
        : group === "按责任方"
          ? (r.action.side ?? "待确认")
          : (actionDate(r.action.deadline) ?? "日期待确认");
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const names = new Map(
    items.map((r) => [r.projectId, [r.projectName, r.projectCode].filter(Boolean).join(" · ")]),
  );
  return (
    <div className="sales-todos">
      <div>
        <header className="todo-line">
          <h1>销售待办</h1>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={busy || loading}
            onClick={() => setReload((x) => x + 1)}
          >
            刷新
          </button>
        </header>
        <p>
          {pending.length} 项未完成 · {overdue.length} 项已逾期 ·{" "}
          {pending.filter((r) => !r.action.confirmed).length} 项待确认
        </p>
        {!modelReady && <p>未配置模型，暂时无法自动提取新待办。</p>}
        <div className="todo-line todo-filters">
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
          <select aria-label="状态" value={status} onChange={(e) => setStatus(e.target.value)}>
            {["未完成", "待确认", "已逾期", "已完成"].map((x) => (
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
          <p>正在读取待办…</p>
        ) : (
          !error &&
          !filtered.length && (
            <p>
              {items.length ? "当前筛选下没有待办" : "暂无待办。可在 Agent 中归档包含承诺的材料。"}
            </p>
          )
        )}
        {[...groups].map(([key, rows]) => (
          <section key={key}>
            <h2>
              {group === "按项目" ? names.get(key) : key} · {rows.length}
            </h2>
            {rows.map((row) => {
              const { projectId, action: a } = row;
              const id = `${projectId}:${a.id}`;
              return (
                <article key={id}>
                  <div className="todo-line">
                    <h3>{a.title}</h3>
                    <span className={overdue.includes(row) ? "late" : ""}>
                      {overdue.includes(row) ? "已逾期 · " : ""}
                      {a.deadline}
                      {!actionDate(a.deadline) && a.deadline !== "待确认" ? " · 日期待确认" : ""}
                    </span>
                  </div>
                  <p>
                    {a.side ?? "待确认"} · {a.owner} → {a.targetParty} ·{" "}
                    {a.completed ? "已完成" : a.confirmed ? "已确认" : "待确认"}
                  </p>
                  <div className="todo-line">
                    <button
                      type="button"
                      className="todo-link"
                      onClick={() => void useWorkspaceStore.getState().openProjectDetail(projectId)}
                    >
                      {names.get(projectId)}
                    </button>
                    {!a.completed && !a.confirmed && (
                      <button
                        type="button"
                        className="btn btn-sm btn-secondary"
                        disabled={busy || loading}
                        onClick={() => void update(row, { confirmed: true })}
                      >
                        确认
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-sm btn-secondary"
                      disabled={busy || loading}
                      onClick={() => setEditing(id)}
                    >
                      修改
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      disabled={busy || loading}
                      onClick={() => void update(row, { completed: !a.completed })}
                    >
                      {a.completed ? "重新打开" : "完成"}
                    </button>
                  </div>
                  {editing === id && (
                    <Editor
                      action={a}
                      save={(patch) => void update(row, patch)}
                      cancel={() => setEditing("")}
                      busy={busy}
                    />
                  )}
                  <details>
                    <summary>内容与依据 · {a.evidence.length} 条原话</summary>
                    <p>{a.details}</p>
                    {a.evidence.map((ev) => (
                      <blockquote key={JSON.stringify(ev)}>
                        “{ev.quote}”{" "}
                        <button
                          type="button"
                          className="todo-link"
                          onClick={async () => {
                            await useWorkspaceStore
                              .getState()
                              .openProjectDetail(projectId, "verify");
                            const store = useWorkspaceStore.getState();
                            if (store.project?.id === projectId)
                              await store.focusEvidenceQuote(ev, a.title);
                          }}
                        >
                          回原话 · {ev.materialTitle}
                        </button>
                      </blockquote>
                    ))}
                  </details>
                </article>
              );
            })}
          </section>
        ))}
      </div>
    </div>
  );
}
