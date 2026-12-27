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
import { useEffect, useId, useState } from "react";
import { useWorkspaceStore } from "../store/useWorkspaceStore";
import { Select } from "./Dropdown";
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
const directions = { 审批: "提交 → 审批", 汇报: "汇报 → 接收", 协作: "协作 ↔" };

export function DecisionProgress({ data }: { data?: DecisionChain["progress"] }) {
  const select = useWorkspaceStore((s) => s.selectPerson);
  const focus = useWorkspaceStore((s) => s.focusFactAnchor);
  const current = data?.nodes.find((n) => n.status === "已确认");
  const person = data?.contact;
  return (
    <section className="paper-section" aria-label="客户决策" style={{ overflowWrap: "anywhere" }}>
      <strong>客户决策 · {current ? current.anchor.quote : "暂无已确认的里程碑"}</strong>
      {data?.nodes.some((n) => n.status === "冲突待核") && <p>客户表态有冲突，先核对原话</p>}
      <p>卡点 · {data?.gaps.join("、") || data?.action?.reviewReason || "暂无明确阻碍"}</p>
      <p>
        下一步 · {data?.action?.title || "核实客户当前决定"}　{data?.reason}{" "}
        {person && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => select(person.id)}>
            {person.name} · {person.org}
          </button>
        )}
      </p>
      {!!data?.nodes.length && (
        <details>
          <summary>查看原话和计划（{data.nodes.length}）</summary>
          {data.nodes.map((n) => (
            <p key={n.eventId + n.anchor.materialId + n.anchor.startOffset}>
              {n.status} · {n.at || "时间待核"}　
              <button
                className="btn btn-ghost btn-sm"
                style={{ whiteSpace: "normal", height: "auto", textAlign: "left" }}
                type="button"
                onClick={() =>
                  focus(
                    {
                      id: n.eventId,
                      title: n.topic,
                      category: "confirmed_fact",
                      statement: n.anchor.quote,
                      severity: "normal",
                      relatedPeople: [],
                      anchors: [n.anchor],
                    },
                    n.anchor,
                  )
                }
              >
                {n.anchor.quote}
              </button>
            </p>
          ))}
        </details>
      )}
      <small className="muted-copy">下方阶段为估算，仅供参考</small>
    </section>
  );
}
export function DecisionChainView({ projectId }: { projectId: string }) {
  const [chain, setChain] = useState<DecisionChain>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);
  const [showEmptyKinds, setShowEmptyKinds] = useState(false);
  const [editing, setEditing] = useState<{ kind: Item["kind"]; item?: Item }>();
  const idPrefix = useId();
  const focus = useWorkspaceStore((s) => s.focusFactAnchor);
  const url = `/api/projects/${encodeURIComponent(projectId)}/decision-chain`;

  useEffect(() => {
    const controller = new AbortController();
    setError("");
    setChain(undefined);
    setEditing(undefined);
    setShowEmptyKinds(false);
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

  if (!chain) return <div className="muted-copy">{retry || "读取决策链…"}</div>;
  const { people, items, roles, relations, version } = chain;
  const label = (id: string) => {
    const p = people.find((p) => p.id === id);
    return p?.ambiguous ? `${p.name} · ${p.org}` : p?.name;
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
      void useWorkspaceStore.getState().loadVaultOverview(projectId);
      setEditing(undefined);
    } catch {
      setError("保存失败，请刷新核对");
    } finally {
      setSaving(false);
    }
  }

  const pending = items.filter((i) => /冲突|已变/.test(i.status)).length;
  const allKinds = [...roles, ...relations];
  const populatedKinds = allKinds.filter((k) => items.some((i) => i.kind === k));
  const emptyKinds = allKinds.filter((k) => !items.some((i) => i.kind === k));
  const visibleKinds = showEmptyKinds || populatedKinds.length === 0 ? allKinds : populatedKinds;

  return (
    <details className="decision-chain">
      <summary>
        <Network size={14} aria-hidden="true" />
        <span>决策链</span>
        <small>{pending ? `${pending} 项待复核` : `${items.length} 条关系`}</small>
      </summary>
      {!people.length ? (
        <p className="muted-copy">尚无项目成员。</p>
      ) : (
        <div className="dc-body">
          {visibleKinds.map((kind) => {
            const Icon = icons[kind];
            const rows = items.filter((i) => i.kind === kind);
            const direction =
              kind in directions ? directions[kind as keyof typeof directions] : null;
            const edit = editing?.kind === kind ? editing : null;
            const memberOptions = (id?: string | null) =>
              people
                .filter((p) => !id || p.id === id)
                .map((p) => ({
                  value: p.id,
                  label: label(p.id) ?? p.name,
                  description: p.label,
                }));

            return (
              <section key={kind}>
                <div className="dc-kind">
                  <Icon size={14} aria-hidden="true" />
                  <strong>{kind}</strong>
                  {!rows.length && <small>待补充</small>}
                  {(!direction || people.length > 1) && (
                    <button
                      disabled={saving}
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setEditing({ kind })}
                    >
                      + 补充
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
                            {disputed ? " · 有争议" : ""}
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
                                原话
                              </button>
                            </blockquote>
                          )}
                        </div>
                      ))}
                      <button
                        type="button"
                        disabled={saving}
                        className="btn btn-ghost btn-sm"
                        onClick={() => setEditing({ kind, item })}
                      >
                        纠错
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
                    <div className="dc-field">
                      <label htmlFor={`${idPrefix}-${kind}-person`}>
                        {direction?.split(" ")[0] || "成员"}
                      </label>
                      <Select
                        id={`${idPrefix}-${kind}-person`}
                        name="person"
                        ariaLabel={direction?.split(" ")[0] || "成员"}
                        size="sm"
                        required
                        placeholder="选择成员"
                        defaultValue={edit.item?.person || ""}
                        options={memberOptions(edit.item?.person)}
                      />
                    </div>
                    {direction && (
                      <div className="dc-field">
                        <label htmlFor={`${idPrefix}-${kind}-other`}>
                          {kind === "协作" ? "另一方" : direction.split(" ")[2]}
                        </label>
                        <Select
                          id={`${idPrefix}-${kind}-other`}
                          name="other"
                          ariaLabel={kind === "协作" ? "另一方" : direction.split(" ")[2]}
                          size="sm"
                          required
                          placeholder="选择成员"
                          defaultValue={edit.item?.other || ""}
                          options={memberOptions(edit.item?.other)}
                        />
                      </div>
                    )}
                    <div className="dc-field">
                      <label htmlFor={`${idPrefix}-${kind}-value`}>判断</label>
                      <Select
                        id={`${idPrefix}-${kind}-value`}
                        name="value"
                        ariaLabel="判断"
                        size="sm"
                        defaultValue={edit.item?.value || "成立"}
                        options={[
                          { value: "成立", label: "成立" },
                          { value: "不成立", label: "不成立" },
                          { value: "未知", label: "未知" },
                          ...(edit.item ? [{ value: "恢复推断", label: "恢复推断" }] : []),
                        ]}
                      />
                    </div>
                    <label>
                      依据
                      <input
                        className="input input-sm"
                        name="reason"
                        maxLength={300}
                        required
                        placeholder="核实来源或纠错原因"
                      />
                    </label>
                    <div>
                      <button type="submit" className="btn btn-primary btn-sm" disabled={saving}>
                        保存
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

          {emptyKinds.length > 0 && populatedKinds.length > 0 && (
            <button
              type="button"
              className="btn btn-ghost btn-sm dc-toggle-empty"
              onClick={() => setShowEmptyKinds((v) => !v)}
            >
              {showEmptyKinds ? "隐藏待补充角色" : `显示其余 ${emptyKinds.length} 类待补充角色`}
            </button>
          )}
        </div>
      )}
    </details>
  );
}
