import type { Attention } from "@cangting/shared";
import { useState } from "react";
import { updateAttention } from "../lib/api";
import { useWorkspaceStore } from "../store/useWorkspaceStore";

export function AttentionControls({ item }: { item: Attention }) {
  const [busy, setBusy] = useState(false);
  async function update(wakeAt: number | null) {
    setBusy(true);
    const store = useWorkspaceStore.getState();
    try {
      await updateAttention(item, wakeAt);
    } catch {
      store.pushToast("warn", "状态未更新，请核对最新变化和期限");
    } finally {
      window.dispatchEvent(new Event("attention-change"));
      if (useWorkspaceStore.getState().project?.id === item.projectId)
        await store.loadArchiveJobs(item.projectId);
      setBusy(false);
    }
  }
  return (
    <div className="daily-links">
      <span>
        {item.reason}{" "}
        {item.deferred && item.wakeAt
          ? `${new Date(item.wakeAt).toLocaleString()} 再提醒`
          : item.unread
            ? " · 未读"
            : " · 已读"}
      </span>
      {(item.unread || item.deferred) && (
        <button type="button" disabled={busy} onClick={() => void update(null)}>
          {item.deferred ? "现在处理" : "标为已读"}
        </button>
      )}
      {!item.urgent && !item.deferred && (
        <button type="button" disabled={busy} onClick={() => void update(Date.now() + 3600000)}>
          一小时后提醒
        </button>
      )}
    </div>
  );
}
