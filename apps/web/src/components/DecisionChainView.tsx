import type { DecisionChain } from "@cangting/server/src/vault/decision-chain";
import {
  ArrowUpRight,
  BadgeCheck,
  Banknote,
  Handshake,
  Network,
  Rocket,
  Send,
  ShoppingCart,
  Users,
  Wrench,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useWorkspaceStore } from "../store/useWorkspaceStore";
import "./decision-chain.css";

type Item = DecisionChain["items"][number];
const icons = {
  决策: BadgeCheck,
  预算: Banknote,
  采购: ShoppingCart,
  技术: Wrench,
  实际使用: Users,
  推动: Rocket,
  审批: Send,
  汇报: ArrowUpRight,
  协作: Handshake,
};
const directions = { 审批: "提交人 → 审批人", 汇报: "汇报人 → 接收人", 协作: "协作双方 ↔ 无方向" };

export function DecisionChainView({ projectId }: { projectId: string }) {
  const [chain, setChain] = useState<DecisionChain>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);
  const [editing, setEditing] = useState<{ kind: Item["kind"]; item?: Item }>();
  const focus = useWorkspaceStore((s) => s.focusFactAnchor);
  const url = `/api/projects/${encodeURIComponent(projectId)}/decision-chain`;
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    setChain(undefined);
    setEditing(undefined);
    fetch(url, { cache: reload ? "reload" : "default", signal: controller.signal })
      .then(async (r) => {
        if (!r.ok) throw new Error();
        const data = await r.json();
        if (!controller.signal.aborted) setChain(data);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("决策链加载失败");
      });
    return () => controller.abort();
  }, [url, reload]);
  const retry = error && (
    <div role="alert">
      {error}{" "}
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        onClick={() => setReload((n) => n + 1)}
      >
        刷新
      </button>
    </div>
  );
  if (!chain) return <div className="muted-copy">{retry || "正在读取决策链…"}</div>;
  const { people, items, roles, relations, version } = chain;
  const label = (id: string) => {
    const p = people.find((p) => p.id === id);
    return p?.ambiguous ? `${p.name} · ${p.org} · ${p.id}` : p?.name;
  };
  async function save(form: FormData) {
    setSaving(true);
    setError("");
    try {
      const r = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version, other: null, ...Object.fromEntries(form.entries()) }),
      });
      const data = await r.json();
      if (!r.ok) {
        setError(data.error || "保存失败");
        return;
      }
      setChain(data);
      setEditing(undefined);
    } catch {
      setError("保存结果未知，请刷新核对");
    } finally {
      setSaving(false);
    }
  }
  const pending = items.filter((i) => /冲突|已变/.test(i.status)).length;
  return (
    <details className="decision-chain" open>
      <summary>
        <Network size={16} aria-hidden /> 项目决策链{" "}
        <small>
          {pending
            ? `${pending} 项需复核`
            : `${roles.filter((k) => !items.some((i) => i.kind === k && i.value === "成立")).length} 类角色待明确`}
        </small>
      </summary>
      {!people.length ? (
        <p>尚无已归档的项目成员。</p>
      ) : (
        <>
          <p>仅按项目关系和归档原话做规则推断。展开查看依据，人工修订仅在本项目生效。</p>
          {people.some((p) => p.ambiguous) && (
            <p>同名成员已按编号区分，原话仅凭姓名无法归属，请人工核实。</p>
          )}
          {chain.invalid > 0 && <p>{chain.invalid} 处引用无法核对，已排除。</p>}
          {[...roles, ...relations].map((kind) => {
            const Icon = icons[kind];
            const rows = items.filter((i) => i.kind === kind);
            const direction =
              kind in directions ? directions[kind as keyof typeof directions] : null;
            const edit = editing?.kind === kind ? editing : null;
            const options = (id?: string | null) =>
              people
                .filter((p) => !id || p.id === id)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {label(p.id)} · {p.label}
                  </option>
                ));
            return (
              <section key={kind}>
                <div className="dc-kind">
                  <Icon size={15} aria-hidden />
                  <strong>{kind}</strong>
                  {direction && <small>{direction}</small>}
                  {!rows.length && <small>未知</small>}
                  {(!direction || people.length > 1) && (
                    <button
                      disabled={saving}
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setEditing({ kind })}
                    >
                      补充{direction ? "关系" : "人员"}
                    </button>
                  )}
                </div>
                {rows.map((item) => {
                  const title =
                    label(item.person) +
                    (item.other ? (kind === "协作" ? " ↔ " : " → ") + label(item.other) : "");
                  return (
                    <details key={JSON.stringify([item.person, item.other])}>
                      <summary>
                        {title}{" "}
                        <span data-alert={/冲突|已变/.test(item.status)}>
                          {item.value === "成立" ? "" : `${item.value} · `}
                          {item.status}
                        </span>
                      </summary>
                      {item.history.map((h, i) => (
                        <p key={JSON.stringify([h.at, h.source, h.value, h.reason])}>
                          {i === 0 ? "最新修订" : "历史修订"} · {new Date(h.at).toLocaleString()} ·{" "}
                          {h.value} · {h.reason}
                        </p>
                      ))}
                      {item.basis.map(({ reason, anchor, value, disputed }) => (
                        <div
                          key={JSON.stringify([
                            reason,
                            anchor?.materialId,
                            anchor?.startOffset,
                            anchor?.endOffset,
                          ])}
                        >
                          <p>
                            {reason} · {value}
                            {disputed ? " · 原事实有争议" : ""}
                          </p>
                          {anchor && (
                            <blockquote>
                              “{anchor.quote}”{" "}
                              <button
                                type="button"
                                className="anchor-jump-btn"
                                onClick={() =>
                                  void focus(
                                    {
                                      id: item.source,
                                      title: `${kind} · ${title}`,
                                      category: "confirmed_fact",
                                      statement: anchor.quote,
                                      severity: "normal",
                                      relatedPeople: [],
                                      anchors: [anchor],
                                    },
                                    anchor,
                                  )
                                }
                              >
                                查看原话 · {anchor.materialTitle}
                                {anchor.lineStart ? ` 第${anchor.lineStart}行` : ""}
                              </button>
                            </blockquote>
                          )}
                        </div>
                      ))}
                      {!item.basis.some((b) => b.anchor) && <p>暂无可核对的原话。</p>}
                      <button
                        type="button"
                        disabled={saving}
                        className="btn btn-ghost btn-sm"
                        onClick={() => setEditing({ kind, item })}
                      >
                        确认或纠错
                      </button>
                    </details>
                  );
                })}
                {edit && (
                  <form
                    key={JSON.stringify([edit.item?.person, edit.item?.other])}
                    onSubmit={(e) => {
                      e.preventDefault();
                      void save(new FormData(e.currentTarget));
                    }}
                  >
                    <input type="hidden" name="kind" value={kind} />
                    <label>
                      {direction?.split(" ")[0] || "角色人选"}
                      <select name="person" required defaultValue={edit.item?.person || ""}>
                        <option value="">选择成员</option>
                        {options(edit.item?.person)}
                      </select>
                    </label>
                    {direction && (
                      <label>
                        {kind === "协作" ? "另一方" : direction.split(" ")[2]}
                        <select name="other" required defaultValue={edit.item?.other || ""}>
                          <option value="">选择成员</option>
                          {options(edit.item?.other)}
                        </select>
                      </label>
                    )}
                    <label>
                      判断
                      <select name="value" defaultValue={edit.item?.value || "成立"}>
                        <option>成立</option>
                        <option>不成立</option>
                        <option>未知</option>
                        {edit.item && <option>恢复推断</option>}
                      </select>
                    </label>
                    <label>
                      修订依据
                      <input
                        name="reason"
                        maxLength={300}
                        required
                        placeholder="填写核实来源或纠错原因"
                      />
                    </label>
                    <div>
                      <button type="submit" className="btn btn-primary btn-sm" disabled={saving}>
                        保存判断
                      </button>{" "}
                      <button
                        type="button"
                        disabled={saving}
                        className="btn btn-ghost btn-sm"
                        onClick={() => {
                          setEditing(undefined);
                          setError("");
                        }}
                      >
                        取消
                      </button>
                    </div>
                    {retry}
                  </form>
                )}
              </section>
            );
          })}
        </>
      )}
    </details>
  );
}
