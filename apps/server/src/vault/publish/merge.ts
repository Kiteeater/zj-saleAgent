import type { AnchoredEvidenceLocation, FactSourceRecord } from "@cangting/shared";

export function mergeAnchors(
  existing: AnchoredEvidenceLocation[],
  incoming: AnchoredEvidenceLocation[],
): AnchoredEvidenceLocation[] {
  const out = [...existing];
  for (const inc of incoming) {
    const dup = out.some(
      (e) =>
        e.materialId === inc.materialId &&
        e.quote.trim() === inc.quote.trim() &&
        (e.startOffset ?? -1) === (inc.startOffset ?? -1),
    );
    if (!dup) out.push(inc);
  }
  return out;
}

export function mergeFactSources(
  existing: FactSourceRecord[],
  incoming: FactSourceRecord[],
): FactSourceRecord[] {
  const out = [...existing];
  for (const inc of incoming) {
    const dup = out.some((s) => s.kind === inc.kind && s.sourceId === inc.sourceId);
    if (!dup) out.push(inc);
  }
  return out;
}
