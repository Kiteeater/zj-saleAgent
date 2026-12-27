import type { AnchoredEvidenceLocation, ChatCitationItem } from "@cangting/shared";

export function anchorToCitation(
  anchor: AnchoredEvidenceLocation,
  factId?: string,
): ChatCitationItem {
  return {
    ...(factId ? { factId } : {}),
    materialId: anchor.materialId,
    materialTitle: anchor.materialTitle,
    quote: anchor.quote,
    speaker: anchor.speaker,
    timestamp: anchor.timestamp,
    startOffset: anchor.startOffset,
    endOffset: anchor.endOffset,
    lineStart: anchor.lineStart,
    paragraphIndex: anchor.paragraphIndex ?? null,
    sheetName: anchor.sheetName ?? null,
    cellRef: anchor.cellRef ?? null,
  };
}
