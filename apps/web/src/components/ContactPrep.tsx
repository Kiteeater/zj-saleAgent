import type { ContactPrep as Prep } from "@cangting/server/src/vault/contact-prep";
import type { PersonProfile } from "@cangting/shared";
import {
  ClipboardCheck,
  History,
  MessageCircle,
  ShieldAlert,
  SquareArrowOutUpRight,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useWorkspaceStore } from "../store/useWorkspaceStore";
import { Select } from "./Dropdown";
import { TodayDraft } from "./TodayDraft";
import "./contact-prep.css";

type Source = Prep["history"][number];

function Evidence({ source, projectId }: { source: Source; projectId: string }) {
  const { anchor, recordedAt } = source;
  async function jump() {
    const store = useWorkspaceStore.getState;
    if (store().project?.id !== projectId) await store().switchProject(projectId);
    if (store().project?.id === projectId) await store().focusChatCitation(anchor);
    else store().pushToast("error", "无法打开原项目");
  }
  return (
    <div className="prep-source">
      <div className="muted-copy">
        {anchor.materialTitle}
        {recordedAt ? ` · ${recordedAt}` : ""}
      </div>
      <q>{anchor.quote}</q>
      <button className="anchor-jump-btn" type="button" onClick={() => void jump()}>
        <SquareArrowOutUpRight size={12} aria-hidden="true" />
        原话{anchor.lineStart ? ` L${anchor.lineStart}` : ""}
      </button>
    </div>
  );
}

function Brief({ data }: { data: Prep }) {
  const { projectId, history, issues } = data;
  const risks = issues.filter((i) => i.risk);
  const questions = [...issues].sort((a, b) => Number(b.risk) - Number(a.risk));
  const last = history.find((s) => s.direct) ?? history[0];
  const others = history.filter((s) => s !== last);
  const evidence = (s: Source) => (
    <Evidence
      key={JSON.stringify([s.anchor.materialId, s.anchor.startOffset, s.anchor.endOffset])}
      source={s}
      projectId={projectId}
    />
  );

  return (
    <>
      <section>
        <h3 className="drawer-section-title">
          <History size={14} aria-hidden="true" />
          上次沟通
        </h3>
        {!last ? (
          <p className="muted-copy">暂无原话记录。</p>
        ) : (
          <>
            {evidence(last)}
            {others.length > 0 && (
              <details>
                <summary>更多历史 ({others.length})</summary>
                {others.map(evidence)}
              </details>
            )}
          </>
        )}
      </section>

      <section>
        <h3 className="drawer-section-title">
          <ClipboardCheck size={14} aria-hidden="true" />
          本次确认
        </h3>
        {questions.length ? (
          questions.slice(0, 3).map((i) => (
            <details key={i.id}>
              <summary>{i.title}</summary>
              <p>{i.statement}</p>
              {i.sources.map(evidence)}
            </details>
          ))
        ) : (
          <p className="muted-copy">核对最新进展并确认下一步。</p>
        )}
      </section>

      {(risks.length > 0 || data.alert) && (
        <section>
          <h3 className="drawer-section-title section-title-alert">
            <ShieldAlert size={14} aria-hidden="true" />
            风险提醒
          </h3>
          {risks.length ? (
            risks.map((i) => (
              <details key={i.id}>
                <summary>{i.title}</summary>
                <p>{i.statement}</p>
                {i.sources.map(evidence)}
              </details>
            ))
          ) : (
            <p className="muted-copy">注意该成员档案中的红线禁词。</p>
          )}
        </section>
      )}

      <section>
        <h3 className="drawer-section-title">
          <MessageCircle size={14} aria-hidden="true" />
          开场建议
        </h3>
        <p>
          {risks.length || data.alert
            ? "您好，方便先确认一下这次可以沟通的范围吗？"
            : "您好，方便一起核对一下接下来需要跟进的事项吗？"}
        </p>
      </section>
    </>
  );
}

function ProjectPrep({ personId, projectId }: { personId: string; projectId: string }) {
  const [data, setData] = useState<Prep | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (error) return;
    const ctrl = new AbortController();
    async function load() {
      try {
        const response = await fetch(
          `/api/people/${encodeURIComponent(personId)}/contact-prep?${new URLSearchParams({ projectId })}`,
          { signal: ctrl.signal, cache: "no-store" },
        );
        if (!response.ok)
          throw new Error(response.status === 404 ? "暂无此项目记录。" : "读取失败。");
        const result: Prep = await response.json();
        if (result.personId !== personId || result.projectId !== projectId)
          throw new Error("项目不匹配。");
        if (!ctrl.signal.aborted) setData(result);
      } catch (err) {
        if (!ctrl.signal.aborted)
          setError(
            err instanceof Error && !(err instanceof TypeError) ? err.message : "无法连接服务。",
          );
      }
    }
    void load();
    return () => ctrl.abort();
  }, [personId, projectId, error]);

  if (error)
    return (
      <p role="alert">
        {error}{" "}
        <button type="button" className="btn btn-sm btn-ghost" onClick={() => setError("")}>
          重试
        </button>
      </p>
    );
  return data ? (
    <>
      <section>
        <h3 className="drawer-section-title">{data.draft?.title ?? "准备沟通"}</h3>
        <p>目标 · {data.goal}</p>
        {data.actions.map((a) => (
          <p key={a.id}>
            {a.title} · {a.deadline}
          </p>
        ))}
        <p>禁谈 · {data.forbidden.join("、")}</p>
        {!!data.gaps.length && <p>待核实 · {data.gaps.join("、")}</p>}
        {data.draft && (
          <TodayDraft
            key={data.draft.id}
            projectId={projectId}
            projectName="建议稿"
            draft={data.draft}
            onSave={async (content, credential) => {
              const d = data.draft;
              if (!d) return;
              const res = await fetch(`/api/people/${encodeURIComponent(personId)}/contact-prep`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  projectId,
                  draftId: d.id,
                  recipient: d.recipient,
                  title: d.title,
                  audienceType: d.audienceType,
                  content,
                  credential,
                }),
              });
              if (!res.ok) throw new Error();
              setData(await res.json());
            }}
          />
        )}
        {!!data.versions.length && (
          <details>
            <summary>修订记录（{data.versions.length}）</summary>
            {data.versions.map((v) => (
              <p key={v.id}>
                第 {v.id} 版 · {v.content}
              </p>
            ))}
          </details>
        )}
        {!!data.basis.length && (
          <details>
            <summary>内部依据</summary>
            {data.basis.map((a) => (
              <Evidence
                key={JSON.stringify(a)}
                projectId={projectId}
                source={{ anchor: a, recordedAt: "", time: "", direct: false, order: null }}
              />
            ))}
          </details>
        )}
      </section>
      <Brief data={data} />
    </>
  ) : (
    <output className="muted-copy">加载中…</output>
  );
}

export function ContactPrep({ person }: { person: PersonProfile }) {
  const active = useWorkspaceStore((s) => s.prepProject ?? s.project?.id);
  const projects = person.linkedProjects.filter((p) => !p.isCrossProject);
  const [selection, select] = useState(active);
  const project =
    projects.find((p) => p.projectId === selection) ?? (projects.length === 1 ? projects[0] : null);

  if (!projects.length) return <p className="muted-copy">暂无关联项目。</p>;

  return (
    <div className="contact-prep">
      {projects.length > 1 && (
        <Select
          ariaLabel="选择项目"
          size="md"
          className="contact-prep-select"
          placeholder="选择项目"
          value={project?.projectId ?? ""}
          onChange={(v) => select(v)}
          options={projects.map((p) => ({
            value: p.projectId,
            label: `${p.projectCode} · ${p.projectName}`,
            description: p.relationLabel || undefined,
          }))}
        />
      )}
      {project && (
        <ProjectPrep key={project.projectId} projectId={project.projectId} personId={person.id} />
      )}
    </div>
  );
}
