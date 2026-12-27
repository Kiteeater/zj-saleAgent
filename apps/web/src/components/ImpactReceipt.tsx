import { type ArchiveJobItem, ImpactAnswerSchema } from "@cangting/shared";
import { AlertCircle, ArrowRight, FileText } from "lucide-react";
import { useState } from "react";
import { fetchArchiveJobDetail } from "../lib/api";
import { useWorkspaceStore } from "../store/useWorkspaceStore";
import { AttentionControls } from "./AttentionControls";

export function ImpactReceipt({ job }: { job: ArchiveJobItem }) {
  const {
    conversation: legacyConversation,
    activeConversationId,
    focusChatCitation,
    decideBusiness,
    pushToast,
    loadArchiveJobs,
    projectSwitchSeq,
  } = useWorkspaceStore();
  const conversation = activeConversationId ?? legacyConversation;
  const [busy, setBusy] = useState(false);
  if (job.conversationId !== conversation) return null;
  const answer = ImpactAnswerSchema.safeParse(job.answer);
  if (
    !answer.success ||
    answer.data.turnId !== job.id ||
    answer.data.conversationId !== conversation
  )
    return <p>{job.answer?.fallbackText}</p>;
  const events = job.businessEvents ?? [];
  const evidence = events.flatMap((e) =>
    [...(e.before?.evidence ?? []), ...e.after.evidence].map((anchor, i) => ({
      anchor,
      id: e.evidenceIds[i],
    })),
  );
  return (
    <article className="archive-job-card" data-job-id={job.id} style={{ overflowWrap: "anywhere" }}>
      {job.attention && ["decision", "todo", "brief"].includes(job.attention.level) && (
        <AttentionControls item={job.attention} />
      )}
      {answer.data.parts.map((part) => {
        switch (part.type) {
          case "change":
            return (
              <strong key={`change${part.claimIds.join()}`}>
                <ArrowRight size={14} /> {part.text}
              </strong>
            );
          case "risk":
            return (
              <span key={`risk${part.claimIds.join()}`}>
                <AlertCircle size={14} /> {part.text}
              </span>
            );
          case "evidence":
            return (
              <details key={part.claimIds.join()}>
                <summary>
                  <FileText size={14} /> 查看原话（{part.evidenceIds.length}）
                </summary>
                {part.evidenceIds.map((id) => {
                  const e = evidence.find((item) => item.id === id)?.anchor;
                  return (
                    e?.matched && (
                      <blockquote key={id}>
                        {e.materialTitle} · {e.speaker}「{e.quote}」{" "}
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => void focusChatCitation(e)}
                        >
                          回到原句
                        </button>
                      </blockquote>
                    )
                  );
                })}
              </details>
            );
          case "confirmation": {
            const event = events.find(
              (e) =>
                e.id === part.itemId &&
                e.kind === "budget_limit_proposed" &&
                e.base === part.baseRevision,
            );
            if (!event) return null;
            return (
              <div key={event.id} className="archive-confirm-actions">
                {part.actions.map((action) => (
                  <button
                    className="btn btn-sm"
                    type="button"
                    disabled={busy}
                    key={action}
                    onClick={async () => {
                      const reason =
                        action === "reject"
                          ? window.prompt("保留原值的原因")
                          : action === "undo"
                            ? "撤销预算裁决"
                            : "确认上限并重算方案";
                      if (!reason?.trim()) return;
                      setBusy(true);
                      try {
                        const { job: latest } = await fetchArchiveJobDetail(job.projectId, job.id);
                        if (projectSwitchSeq !== useWorkspaceStore.getState().projectSwitchSeq)
                          return;
                        if (
                          !latest.answer?.parts.some(
                            (p) =>
                              p.type === "confirmation" &&
                              p.itemId === event.id &&
                              p.baseRevision === event.base &&
                              p.actions.includes(action),
                          )
                        ) {
                          pushToast("warn", "内容已变化，请重新核对");
                          await loadArchiveJobs(job.projectId, projectSwitchSeq);
                          return;
                        }
                        await decideBusiness(job.id, {
                          action,
                          eventId: event.id,
                          base: event.base,
                          key: crypto.randomUUID(),
                          reason,
                        });
                      } catch {
                        pushToast("warn", "无法核对最新版本，未提交");
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    {{ accept: "采用上限", reject: "保留原值", undo: "撤销裁决" }[action]}
                  </button>
                ))}
              </div>
            );
          }
        }
      })}
      <details>
        <summary>处理详情</summary>
        {job.stageDetail} · {job.attachments?.map((a) => a.fileName).join("、")} · {job.id}
      </details>
    </article>
  );
}
