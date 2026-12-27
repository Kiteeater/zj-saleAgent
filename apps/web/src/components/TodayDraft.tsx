import type { IsolatedDraftItem } from "@cangting/shared";
import { useState } from "react";
import { useDraftReview } from "../lib/useDraftReview";
export function TodayDraft({
  draft,
  projectId,
  onSave,
  projectName,
}: {
  onSave?: (content: string, token: string) => Promise<void>;
  draft: IsolatedDraftItem;
  projectId: string;
  projectName: string;
}) {
  const [content, setContent] = useState(draft.content);
  const [feedback, setFeedback] = useState("");
  const { checking, credential, copy, retry, checkResult } = useDraftReview(
    projectId,
    draft,
    content,
  );
  return (
    <div className="todo-editor-form">
      <label>
        {projectName} · 发给{draft.recipient}
        <textarea
          rows={6}
          value={content}
          onChange={(e) => {
            setFeedback("");
            setContent(e.target.value);
          }}
        />
      </label>
      <div className="todo-editor-actions todo-line">
        <button
          type="button"
          className="btn btn-primary btn-sm"
          disabled={!credential}
          onClick={async () => {
            try {
              if (await copy()) setFeedback("已复制，联系后再记录");
            } catch {
              setFeedback("复制失败，请重新审核");
              retry();
            }
          }}
        >
          {checking ? "审核中" : "复制正文"}
        </button>
        {onSave && (
          <button
            className="btn btn-ghost btn-sm"
            type="button"
            disabled={!credential || draft.content === content}
            onClick={async () => {
              if (!credential) return;
              try {
                await onSave(content, credential);
              } catch {
                setFeedback("保存失败，请重新核对依据");
                retry();
              }
            }}
          >
            保存修订
          </button>
        )}
        {!checking && !credential && (
          <>
            <span>
              {checkResult?.violations.join("、") || draft.invalidReason || "审核已过期或不可用"}
            </span>
            <button type="button" className="btn btn-sm" onClick={retry}>
              重新审核
            </button>
          </>
        )}
        <output>{feedback}</output>
      </div>
    </div>
  );
}
