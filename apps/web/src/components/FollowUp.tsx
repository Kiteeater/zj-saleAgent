import {
  type FollowCommand,
  type PersonProfile,
  type SalesAction,
  actionTime,
  followState,
  localDay,
} from "@cangting/shared";
import { ChevronRight } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { apiClient, fetchPeopleGraph, fetchProjectDetail } from "../lib/api";
import { type MaterialDTO, useWorkspaceStore } from "../store/useWorkspaceStore";
import { Combobox, PERSON_ROLE_LABELS, Select, type SelectOption } from "./Dropdown";

const EMPTY_PEOPLE: PersonProfile[] = [];

const CHANNEL_OPTIONS: SelectOption[] = [
  { value: "微信", label: "微信" },
  { value: "电话", label: "电话" },
  { value: "当面", label: "当面" },
  { value: "微信群", label: "微信群" },
  { value: "邮件", label: "邮件" },
];

const OPTIONAL_NOTE_KINDS = new Set<FollowCommand["kind"]>([
  "解决",
  "确认已交付",
  "撤销",
  "继续",
  "关联草稿",
  "解除关联",
]);

const KIND_META: Partial<
  Record<FollowCommand["kind"], { label: string; description?: string; tone?: "danger" }>
> = {
  已联系: { label: "已联系", description: "记录刚联系的人、渠道和约定" },
  等待中: { label: "继续等待或改期", description: "调整下次复查时间" },
  部分回复: { label: "部分回复", description: "对方回了一部分，附原话" },
  完整回复: { label: "完整回复", description: "对方已答全，附原话" },
  确认已交付: { label: "确认已交付", description: "标明清单或材料已发出" },
  关联草稿: { label: "关联草稿", description: "把当前草稿绑到这条待办" },
  解除关联: { label: "解除关联", description: "取消已绑定的草稿" },
  解决: { label: "确认解决", description: "这件事已办妥完结" },
  复核: { label: "复核", description: "先暂停推进，留待重新核对" },
  继续: { label: "继续", description: "结束复核，恢复跟进" },
  终止: { label: "终止", description: "不再推进这项待办", tone: "danger" },
  撤销: { label: "撤销", description: "退回上一步记录" },
};

function notePlaceholder(kind: FollowCommand["kind"]): string {
  switch (kind) {
    case "部分回复":
      return "还缺什么没回复";
    case "完整回复":
      return "补一句回复结论";
    case "已联系":
      return "沟通事项或约定";
    case "等待中":
      return "在等对方什么";
    case "复核":
      return "需要重新核对的原因";
    case "终止":
      return "终止原因";
    default:
      return "补充备注（选填）";
  }
}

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
  const [fetchedMaterials, setFetchedMaterials] = useState<MaterialDTO[] | null>(null);
  const [materialsLoading, setMaterialsLoading] = useState(false);
  const [materialsLoadError, setMaterialsLoadError] = useState(false);
  const [fetchedPeople, setFetchedPeople] = useState<PersonProfile[] | null>(null);
  const [kind, setKind] = useState<FollowCommand["kind"]>("已联系");
  const [error, setError] = useState("");

  const cachedMaterials = useWorkspaceStore((s) =>
    s.project?.id === projectId
      ? s.materials
      : s.vaultOverview?.project.id === projectId
        ? s.vaultOverview.materials
        : null,
  );
  const cachedVaultPeople = useWorkspaceStore((s) =>
    s.project?.id === projectId ? (s.vaultOverview?.people ?? null) : null,
  );
  const cachedGraphPeople = useWorkspaceStore((s) => s.peopleGraph?.people ?? EMPTY_PEOPLE);

  const materials = useMemo(
    () =>
      cachedMaterials && cachedMaterials.length > 0
        ? cachedMaterials
        : (fetchedMaterials ?? cachedMaterials ?? []),
    [cachedMaterials, fetchedMaterials],
  );

  const projectPeople = useMemo(() => {
    const source =
      cachedVaultPeople && cachedVaultPeople.length > 0
        ? cachedVaultPeople
        : fetchedPeople && fetchedPeople.length > 0
          ? fetchedPeople
          : cachedGraphPeople;
    return source.filter((p) =>
      p.linkedProjects.some((l) => l.projectId === projectId && !l.isCrossProject),
    );
  }, [cachedVaultPeople, fetchedPeople, cachedGraphPeople, projectId]);

  const loadMaterials = useCallback(async () => {
    setMaterialsLoading(true);
    setMaterialsLoadError(false);
    try {
      const data = await fetchProjectDetail(projectId);
      setFetchedMaterials(data.materials as MaterialDTO[]);
    } catch {
      setMaterialsLoadError(true);
    } finally {
      setMaterialsLoading(false);
    }
  }, [projectId]);

  const loadPeople = useCallback(async () => {
    try {
      const { people } = await fetchPeopleGraph({ projectId });
      setFetchedPeople(people);
    } catch {
      // ignore background suggestion error; manual input stays available
    }
  }, [projectId]);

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
  const noteRequired = current ? !OPTIONAL_NOTE_KINDS.has(current) : false;

  const kindOptions = useMemo<SelectOption[]>(
    () =>
      options.map((k) => {
        const meta = KIND_META[k];
        return {
          value: k,
          label: meta?.label ?? k,
          description: meta?.description,
          tone: meta?.tone,
        };
      }),
    [options],
  );

  const personOptions = useMemo<SelectOption[]>(() => {
    const list: SelectOption[] = [];
    const seen = new Set<string>();
    const push = (opt: SelectOption) => {
      if (!opt.value || seen.has(opt.value)) return;
      seen.add(opt.value);
      list.push(opt);
    };
    if (a.targetParty && a.targetParty !== "待确认") {
      push({
        value: a.targetParty,
        label: a.targetParty,
        description: "当前待办对接方",
      });
    }
    if (f?.person && f.person !== "待确认") {
      push({
        value: f.person,
        label: f.person,
        description: "上次联系对象",
      });
    }
    for (const p of projectPeople) {
      const link = p.linkedProjects.find((l) => l.projectId === projectId && !l.isCrossProject);
      const roleDesc = link?.relationLabel || PERSON_ROLE_LABELS[p.roleType];
      push({
        value: p.name,
        label: p.name,
        description: [roleDesc, p.org].filter(Boolean).join(" · "),
      });
    }
    return list;
  }, [a.targetParty, f?.person, projectPeople, projectId]);

  const materialOptions = useMemo<SelectOption[]>(
    () =>
      materials.map((m) => ({
        value: m.id,
        label: m.title,
        description: [m.sourceAuthor, m.recordedAt].filter(Boolean).join(" · ") || undefined,
      })),
    [materials],
  );

  return (
    <details
      className="todo-evidence-details followup-details"
      onToggle={(e) => {
        if (!e.currentTarget.open) return;
        setError("");
        if (!cachedMaterials || cachedMaterials.length === 0) {
          void loadMaterials();
        }
        if (projectPeople.length === 0) {
          void loadPeople();
        }
      }}
    >
      <summary className="followup-summary">
        <ChevronRight size={13} className="followup-summary-caret" aria-hidden="true" />
        <span>跟进 · {state}</span>
        {f?.at && (
          <span className="followup-summary-time num-tabular">
            · {new Date(f.at).toLocaleString("zh-CN", { timeZone: "Asia/Taipei" })}
          </span>
        )}
      </summary>

      <div className="followup-body">
        {!a.completed && state !== "已终止" && (
          <div className="followup-toolbar">
            <span className="followup-toolbar-title">记录本次沟通</span>
            <button
              className="btn btn-secondary btn-sm"
              type="button"
              onClick={async () => {
                try {
                  const { people } = await fetchPeopleGraph({ projectId });
                  setFetchedPeople(people);
                  const rawTarget = (f?.person || a.targetParty || "").trim();
                  const baseTarget = rawTarget.split(/[（(]/)[0].trim();
                  const match = people.filter(
                    (p) =>
                      p.linkedProjects.some(
                        (l) => l.projectId === projectId && !l.isCrossProject,
                      ) &&
                      (a.binding
                        ? p.id === a.binding.memberId
                        : [p.name, ...p.aliases].some(
                            (name) => name === rawTarget || (baseTarget && name === baseTarget),
                          )),
                  );
                  if (match.length !== 1) {
                    setError("请先核实本项目的联系人");
                    return;
                  }
                  setError("");
                  await useWorkspaceStore.getState().selectPerson(match[0].id, projectId);
                } catch {
                  setError("无法读取项目成员");
                }
              }}
            >
              沟通准备
            </button>
          </div>
        )}

        {a.reviewReason && <p className="followup-meta-note is-warn">{a.reviewReason}</p>}
        {f && (
          <p className="followup-meta-note">
            {f.person} · {f.note}
            {f.deliveredAt ? " · 已交付" : ""}
          </p>
        )}
        {state === "到期跟进" && f && (
          <p className="followup-meta-note is-warn">
            项目里还没看到回复。跟进稿建议：{f.person}，{f.note}方便今天确认一下吗？
          </p>
        )}

        {current && (
          <form
            key={a.actionVersion ?? 0}
            className="followup-form"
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
              const defaultNote =
                current === "解决" ? "确认解决" : current === "等待中" ? "继续等待或改期" : current;
              const command = {
                kind: current,
                key: crypto.randomUUID(),
                person: field("person"),
                channel: field("channel"),
                note: field("note") ?? defaultNote,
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
            <div className="followup-form-row">
              <Select
                ariaLabel="跟进操作"
                size="sm"
                className="followup-kind-select"
                menuMinWidth={210}
                value={current}
                options={kindOptions}
                onChange={(v) => {
                  setKind(v as FollowCommand["kind"]);
                  setError("");
                  if ((v === "部分回复" || v === "完整回复") && materials.length === 0) {
                    void loadMaterials();
                  }
                }}
              />
              {current === "已联系" && (
                <>
                  <Combobox
                    name="person"
                    ariaLabel="联系对象"
                    size="sm"
                    className="followup-person-combo"
                    required
                    defaultValue={f?.person ?? (a.targetParty === "待确认" ? "" : a.targetParty)}
                    placeholder="选择或输入联系人"
                    options={personOptions}
                  />
                  <Combobox
                    name="channel"
                    ariaLabel="渠道"
                    size="sm"
                    className="followup-channel-combo"
                    required
                    defaultValue={f?.channel ?? "微信"}
                    placeholder="选择或输入渠道"
                    options={CHANNEL_OPTIONS}
                  />
                </>
              )}
              {(current === "已联系" || current === "等待中") && (
                <label className="followup-inline-field">
                  <span className="followup-field-label">复查时间（台北）</span>
                  <input
                    className="input input-sm followup-time-input"
                    name="at"
                    type="datetime-local"
                    defaultValue={suggestedTime(entry)}
                    required={current === "等待中"}
                  />
                </label>
              )}
            </div>

            {reply && (
              <div className="followup-form-row">
                <Select
                  name="materialId"
                  ariaLabel="回复材料"
                  size="sm"
                  className="followup-material-select"
                  required
                  placeholder={materialsLoading ? "正在加载材料…" : "选择回复材料"}
                  options={materialOptions}
                  menuMinWidth={260}
                />
                <input
                  className="input input-sm followup-quote-input"
                  name="quote"
                  aria-label="回复原句"
                  required
                  placeholder="粘贴回复原句"
                />
              </div>
            )}

            {reply && materials.length === 0 && materialsLoadError && (
              <div className="followup-hint-row">
                <span className="text-danger">回复材料读取失败</span>
                <button type="button" className="todo-link" onClick={() => void loadMaterials()}>
                  重试
                </button>
              </div>
            )}

            <div className="followup-form-row">
              <input
                className="input input-sm followup-note-input"
                key={current}
                name="note"
                aria-label={noteRequired ? "事项或理由" : "补充备注"}
                required={noteRequired}
                placeholder={notePlaceholder(current)}
                defaultValue={entry || (current === "等待中" ? f?.note : "")}
              />
              <button disabled={busy} className="btn btn-primary btn-sm" type="submit">
                {busy ? "保存中…" : "确认记录"}
              </button>
            </div>
          </form>
        )}

        {error && (
          <p className="followup-alert" role="alert">
            {error}
          </p>
        )}

        {!!a.history?.length && (
          <div className="followup-history">
            {a.history.map((h) => (
              <p className="followup-history-row" key={h.command.key}>
                <span className="num-tabular">
                  {new Date(h.recordedAt).toLocaleString("zh-CN", { timeZone: "Asia/Taipei" })}
                </span>{" "}
                · {h.command.kind}
                {h.command.person ? ` ${h.command.person}` : ""}
                {h.command.channel ? ` ${h.command.channel}` : ""} · {h.command.note}
                {h.command.at
                  ? ` · 复查 ${new Date(h.command.at).toLocaleString("zh-CN", { timeZone: "Asia/Taipei" })}`
                  : ""}
                {h.evidence && (
                  <>
                    {" "}
                    <button
                      type="button"
                      className="todo-link"
                      onClick={async () => {
                        await useWorkspaceStore
                          .getState()
                          .openProjectDetail(projectId, "materials");
                        const s = useWorkspaceStore.getState();
                        if (s.project?.id === projectId && h.evidence)
                          await s.focusEvidenceQuote(h.evidence, a.title);
                      }}
                    >
                      原话「{h.evidence.quote}」
                    </button>
                  </>
                )}
              </p>
            ))}
          </div>
        )}
      </div>
    </details>
  );
}
