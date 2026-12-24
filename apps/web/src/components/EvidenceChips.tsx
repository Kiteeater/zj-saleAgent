import type { EvidenceQuote } from "@cangting/shared";
import { FileSearch } from "lucide-react";
import { useWorkspaceStore } from "../store/useWorkspaceStore";

export function EvidenceChips({ evidence }: { evidence: EvidenceQuote[] }) {
  const focusEvidence = useWorkspaceStore((s) => s.focusEvidence);

  if (!evidence?.length) return null;

  return (
    <div className="evidence-row">
      {evidence.map((ev, idx) => (
        <button
          key={`${ev.materialId}-${idx}`}
          type="button"
          className="evidence-chip"
          onClick={() => focusEvidence(ev)}
          title={`点击在左侧定位原文：「${ev.quote}」`}
        >
          <FileSearch size={12} />
          <span>
            {ev.speaker ? `${ev.speaker}` : ev.materialTitle}
            {ev.timestamp ? ` · ${ev.timestamp}` : ""}
          </span>
          <span className="evidence-quote-preview">「{ev.quote}」</span>
        </button>
      ))}
    </div>
  );
}
