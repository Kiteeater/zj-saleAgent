import type { ContactPrep as Prep } from "@cangting/server/src/vault/contact-prep";
import type { PersonProfile } from "@cangting/shared";
import {
  CalendarClock,
  ClipboardCheck,
  History,
  MessageCircle,
  ShieldAlert,
  SquareArrowOutUpRight,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useWorkspaceStore } from "../store/useWorkspaceStore";
import "./contact-prep.css";

type Source = Prep["history"][number];
const statuses = { verified: "档案事实", inferred: "推断", pending: "待核实", disputed: "有争议" };

function Evidence({ source, projectId }: { source: Source; projectId: string }) {
  const { anchor, recordedAt, time } = source;
  async function jump() {
    const store = useWorkspaceStore.getState;
    if (store().project?.id !== projectId) await store().switchProject(projectId);
    if (store().project?.id === projectId) await store().focusChatCitation(anchor);
    else store().pushToast("error", "无法打开原项目");
  }
  return (
    <div className="prep-source">
      <div className="muted-copy">
        {anchor.materialTitle} · {recordedAt || "日期未知"}{" "}
        {time && !recordedAt.includes(time) && time}
      </div>
      <q>{anchor.quote}</q>
      <button className="anchor-jump-btn" type="button" onClick={() => void jump()}>
        <SquareArrowOutUpRight size={12} aria-hidden="true" />
        查看原话{anchor.lineStart && ` · 第 ${anchor.lineStart} 行`}
      </button>
    </div>
  );
}

function question(issue: Prep["issues"][number]) {
  if (issue.status === "disputed" || issue.category === "conflict_ruling")
    return "哪一版有效？由谁核实？";
  if (issue.category === "capability_boundary") return "哪些能力仍需技术评估？";
  if (issue.category === "redline_rule") return "哪些内容可以对外沟通？";
  if (issue.action) return "是否已约定？谁跟进、何时反馈？";
  if (issue.category === "missing_param") return "还缺哪些参数？谁能提供？";
  return "目前是否仍适用？以哪份记录为准？";
}

function Brief({ data }: { data: Prep }) {
  const { projectId, history, issues } = data;
  const actions = issues.filter((i) => i.action);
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
  const issue = (i: Prep["issues"][number]) => (
    <details key={i.id}>
      <summary>
        {statuses[i.status ?? "pending"]} · {i.title}
      </summary>
      <p>{i.statement}</p>
      {i.sources.map(evidence)}
    </details>
  );
  return (
    <>
      <section>
        <h3 className="drawer-section-title">
          <History size={15} aria-hidden="true" />
          上次沟通
        </h3>
        {!last ? (
          <p>暂无可核实的原话。请先归档相关材料。</p>
        ) : (
          <>
            <p>
              {last.direct ? "署名原话" : "仅有相关提及，无法确认本人发言"} ·{" "}
              {history.some(
                (s) =>
                  s.order === null ||
                  (s.order === last.order && s.anchor.materialId !== last.anchor.materialId),
              )
                ? "时间不全，无法确定先后"
                : "按材料或原话日期排列"}
            </p>
            {evidence(last)}
            {others.length > 0 && (
              <details>
                <summary>相关历史 · {others.length} 条</summary>
                {others.map(evidence)}
              </details>
            )}
          </>
        )}
      </section>
      <section>
        <h3 className="drawer-section-title">
          <CalendarClock size={15} aria-hidden="true" />
          未决承诺
        </h3>
        {actions.length ? (
          <>
            <p>仅有行动记录，需核实承诺人和完成情况。</p>
            {actions.map(issue)}
          </>
        ) : (
          <p>暂无证据可确认未决承诺。</p>
        )}
      </section>
      <section>
        <h3 className="drawer-section-title">
          <ClipboardCheck size={15} aria-hidden="true" />
          本次建议确认
        </h3>
        {questions.length ? (
          questions.slice(0, 3).map((i) => (
            <details key={i.id}>
              <summary>
                {statuses[i.status ?? "pending"]} · {i.title} · {question(i)}
              </summary>
              {i.sources.map(evidence)}
            </details>
          ))
        ) : (
          <p>
            {last ? "先核对原话是否仍适用，再确认下一步。" : "先确认对方负责的事项与沟通范围。"}
          </p>
        )}
      </section>
      <section>
        <h3
          className={`drawer-section-title ${risks.length || data.alert ? "section-title-alert" : ""}`}
        >
          <ShieldAlert size={15} aria-hidden="true" />
          风险
        </h3>
        {risks.length ? (
          risks.map(issue)
        ) : (
          <p>
            {data.alert ? "成员档案有红线提醒，具体依据待核实。" : "暂无可核实的风险条目。"}
            请先核实披露范围。
          </p>
        )}
      </section>
      <section>
        <h3 className="drawer-section-title">
          <MessageCircle size={15} aria-hidden="true" />
          可选开场 · 建议
        </h3>
        <p>
          {risks.length || data.alert
            ? "您好，方便先确认一下这次可以沟通的范围吗？"
            : actions.length
              ? "您好，方便一起核对一下需要跟进的事项吗？"
              : "您好，您现在方便聊聊最想先确认的问题吗？"}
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
          throw new Error(
            response.status === 404 ? "暂无此项目的成员记录。" : "读取失败，请稍后重试。",
          );
        const result: Prep = await response.json();
        if (result.personId !== personId || result.projectId !== projectId)
          throw new Error("人物或项目不匹配。");
        if (!ctrl.signal.aborted) setData(result);
      } catch (err) {
        if (!ctrl.signal.aborted)
          setError(
            err instanceof Error && !(err instanceof TypeError)
              ? err.message
              : "无法连接本地服务。",
          );
      }
    }
    void load();
    return () => ctrl.abort();
  }, [personId, projectId, error]);
  if (error)
    return (
      <p role="alert">
        {error}
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          onClick={() => {
            setError("");
          }}
        >
          重试
        </button>
      </p>
    );
  return data ? <Brief data={data} /> : <output>正在核对原话…</output>;
}

export function ContactPrep({ person }: { person: PersonProfile }) {
  const active = useWorkspaceStore((s) => s.project?.id);
  const projects = person.linkedProjects.filter((p) => !p.isCrossProject);
  const [selection, select] = useState(active);
  const project =
    projects.find((p) => p.projectId === selection) ?? (projects.length === 1 ? projects[0] : null);
  if (!projects.length) return <p className="muted-copy">暂无可用的关联项目。</p>;
  return (
    <div className="contact-prep">
      <select
        className="input"
        aria-label="准备沟通的项目"
        value={project?.projectId ?? ""}
        onChange={(e) => select(e.target.value)}
      >
        {!project && <option value="">请选择项目</option>}
        {projects.map((p) => (
          <option key={p.projectId} value={p.projectId}>
            {p.projectCode} · {p.projectName}
          </option>
        ))}
      </select>
      <p className="muted-copy">本地规则整理 · 未调用模型 · 不会发送</p>
      {project && (
        <ProjectPrep key={project.projectId} projectId={project.projectId} personId={person.id} />
      )}
    </div>
  );
}
