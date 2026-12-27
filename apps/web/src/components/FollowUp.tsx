import {
  type FollowCommand,
  type SalesAction,
  actionTime,
  followState,
  localDay,
} from "@cangting/shared";
import { useState } from "react";
import { apiClient, fetchPeopleGraph, fetchProjectDetail } from "../lib/api";
import { type MaterialDTO, useWorkspaceStore } from "../store/useWorkspaceStore";

function suggestedTime(note: string) {
  const m = note.match(/(本周|周|星期)([一二三四五六日])\s*(\d{1,2}:[0-5]\d)/);
  if (!m) return "";
  const now = Date.now();
  const delta =
    ("一二三四五六日".indexOf(m[2]) + 1 - (new Date(localDay(now)).getUTCDay() || 7) + 7) % 7;
  return `${localDay(now + delta * 86400000)}T${m[3].padStart(5, "0")}`;
}
export function FollowUp({
  projectId,
  action: a,
  entry = "",
  draftId,
}: { projectId: string; action: SalesAction; entry?: string; draftId?: string }) {
  const [busy, setBusy] = useState(false);
  const [materials, setMaterials] = useState<MaterialDTO[]>([]);
  const [kind, setKind] = useState<FollowCommand["kind"]>("已联系");
  const [error, setError] = useState("");
  const f = a.follow;
  const state = followState(a);
  const options: FollowCommand["kind"][] =
    a.completed || state === "已终止"
      ? []
      : a.reviewReason
        ? ["继续", ...(f ? ["等待中" as const] : []), "终止"]
        : [
            "已联系",
            ...(f
              ? f.phase === "完整回复"
                ? (["等待中"] as const)
                : (["等待中", "部分回复", "完整回复"] as const)
              : []),
            ...(f &&
            !f.deliveredAt &&
            a.targetParty === f.person &&
            /(发给|发出|发送|交付|提交|递交|交清单|发清单)/.test(a.title)
              ? ["确认已交付" as const]
              : []),
            ...(a.binding ? ["解除关联" as const] : []),
            ...(!f || f.phase === "完整回复" ? ["解决" as const] : []),
            "复核",
            "终止",
          ];
  if (
    a.history?.at(-1)?.version === a.actionVersion &&
    a.history?.length &&
    a.history.at(-1)?.command.kind !== "撤销"
  )
    options.push("撤销");
  if (draftId && !a.completed && state !== "已终止") options.unshift("关联草稿");
  const current = options.includes(kind) ? kind : options[0];
  const reply = current === "部分回复" || current === "完整回复";
  return (
    <details
      className="todo-evidence-details"
      style={{ overflowWrap: "anywhere", minWidth: 0 }}
      onToggle={(e) => {
        if (e.currentTarget.open)
          void fetchProjectDetail(projectId)
            .then((data) => setMaterials(data.materials as MaterialDTO[]))
            .catch(() => setError("无法读取原话，请重新展开"));
      }}
    >
      <summary>
        跟进 · {state}{" "}
        {f?.at && new Date(f.at).toLocaleString("zh-CN", { timeZone: "Asia/Taipei" })}
      </summary>
      {!a.completed && state !== "已终止" && (
        <button
          className="btn btn-ghost btn-sm"
          type="button"
          onClick={async () => {
            try {
              const { people } = await fetchPeopleGraph({ projectId });
              const match = people.filter(
                (p) =>
                  p.linkedProjects.some((l) => l.projectId === projectId && !l.isCrossProject) &&
                  (a.binding
                    ? p.id === a.binding.memberId
                    : [p.name, ...p.aliases].includes(f?.person || a.targetParty)),
              );
              if (match.length !== 1) {
                setError("请先核实本项目的联系人");
                return;
              }
              await useWorkspaceStore.getState().selectPerson(match[0].id, projectId);
            } catch {
              setError("无法读取项目成员");
            }
          }}
        >
          沟通准备
        </button>
      )}
      {a.reviewReason && <p>{a.reviewReason}</p>}
      {f && (
        <p>
          {f.person} · {f.note} {f.deliveredAt && " · 已交付"}
        </p>
      )}
      {state === "到期跟进" && f && (
        <p>
          项目里还没看到回复。跟进稿建议：{f.person}，{f.note}方便今天确认一下吗？
        </p>
      )}
      {a.history?.map((h) => (
        <p key={h.command.key}>
          {new Date(h.recordedAt).toLocaleString("zh-CN", { timeZone: "Asia/Taipei" })} ·{" "}
          {h.command.kind} {h.command.person} {h.command.channel} · {h.command.note}{" "}
          {h.command.at &&
            new Date(h.command.at).toLocaleString("zh-CN", { timeZone: "Asia/Taipei" })}
          {h.evidence && (
            <button
              type="button"
              className="todo-link"
              onClick={async () => {
                await useWorkspaceStore.getState().openProjectDetail(projectId, "materials");
                const s = useWorkspaceStore.getState();
                if (s.project?.id === projectId && h.evidence)
                  await s.focusEvidenceQuote(h.evidence, a.title);
              }}
            >
              原话「{h.evidence.quote}」
            </button>
          )}
        </p>
      ))}
      {current && (
        <form
          key={a.actionVersion ?? 0}
          style={{ display: "flex", flexWrap: "wrap", gap: 6 }}
          onSubmit={async (e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            const field = (k: string) => String(data.get(k) ?? "").trim() || undefined;
            const time = field("at");
            const at = time ? actionTime(time.replace("T", " ")) : undefined;
            if (time && !at) {
              setError("请核对复查时间");
              return;
            }
            const command = {
              kind: current,
              key: crypto.randomUUID(),
              person: field("person"),
              channel: field("channel"),
              note: field("note") ?? current,
              at: at ?? undefined,
              materialId: field("materialId"),
              quote: field("quote"),
              draftId: current === "关联草稿" ? draftId : undefined,
            };
            setBusy(true);
            setError("");
            const store = useWorkspaceStore.getState();
            try {
              const res = await apiClient.api.projects[":projectId"].actions[":actionId"].$patch({
                param: { projectId, actionId: a.id },
                json: { expectedVersion: a.actionVersion ?? 0, followUp: command },
              });
              if (!res.ok) {
                setError("请核对版本、原话和复查时间后再试");
                return;
              }
              store.pushToast("success", "已记录跟进");
            } catch {
              setError("未收到结果，请刷新核对");
            } finally {
              setBusy(false);
              window.dispatchEvent(new Event("attention-change"));
              const s = useWorkspaceStore.getState();
              if (s.project?.id === projectId)
                void Promise.all([s.loadProject(projectId), s.loadArchiveJobs(projectId)]);
              void s.loadProjectsList();
            }
          }}
        >
          <select
            aria-label="跟进操作"
            value={current}
            onChange={(e) => setKind(e.target.value as FollowCommand["kind"])}
          >
            {options.map((k) => (
              <option key={k} value={k}>
                {k === "等待中" ? "继续等待或改期" : k === "解决" ? "确认解决" : k}
              </option>
            ))}
          </select>
          {current === "已联系" && (
            <>
              <input
                name="person"
                aria-label="联系对象"
                required
                defaultValue={f?.person ?? a.targetParty}
              />
              <input
                name="channel"
                aria-label="渠道"
                required
                defaultValue={f?.channel ?? "微信"}
              />
            </>
          )}
          {(current === "已联系" || current === "等待中") && (
            <label>
              复查时间（台北）
              <input
                name="at"
                type="datetime-local"
                defaultValue={suggestedTime(entry)}
                required={current === "等待中"}
              />
            </label>
          )}
          {reply && (
            <>
              <select name="materialId" aria-label="回复材料" required style={{ maxWidth: "100%" }}>
                <option value="">选择回复材料</option>
                {materials.map((m) => (
                  <option value={m.id} key={m.id}>
                    {m.title} · {m.id}
                  </option>
                ))}
              </select>
              <input name="quote" required placeholder="粘贴回复原句" />
            </>
          )}
          <input
            key={current}
            name="note"
            required
            placeholder={current === "部分回复" ? "还缺什么" : "事项或理由"}
            defaultValue={entry || (current === "等待中" ? f?.note : "")}
          />
          <button disabled={busy} className="btn btn-sm" type="submit">
            确认记录
          </button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
