function lineNumberAtOffset(content: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < content.length; i++) {
    if (content[i] === "\n") line++;
  }
  return line;
}

function findNormalizedSpan(
  content: string,
  needle: string,
): { startOffset: number; endOffset: number } | null {
  const isKeep = (ch: string) => /[\u4e00-\u9fa5A-Za-z0-9]/.test(ch);
  let normContent = "";
  const origIndexMap: number[] = [];
  for (let i = 0; i < content.length; i++) {
    const ch = content[i] ?? "";
    if (isKeep(ch)) {
      normContent += ch.toLowerCase();
      origIndexMap.push(i);
    }
  }

  let normNeedle = "";
  for (let i = 0; i < needle.length; i++) {
    const ch = needle[i] ?? "";
    if (isKeep(ch)) {
      normNeedle += ch.toLowerCase();
    }
  }
  if (normNeedle.length < 2) return null;

  const idx = normContent.indexOf(normNeedle);
  if (idx === -1) return null;
  const startOffset = origIndexMap[idx] ?? 0;
  const endOrig = origIndexMap[idx + normNeedle.length - 1] ?? startOffset;
  return { startOffset, endOffset: endOrig + 1 };
}

export function locateQuoteInMaterial(
  content: string,
  quote: string,
): {
  matched: boolean;
  startOffset: number | null;
  endOffset: number | null;
  lineStart: number | null;
} {
  const trimmed = quote.trim();
  if (!trimmed || !content) {
    return { matched: false, startOffset: null, endOffset: null, lineStart: null };
  }

  // 1. Exact substring match
  const exactIdx = content.indexOf(trimmed);
  if (exactIdx !== -1) {
    return {
      matched: true,
      startOffset: exactIdx,
      endOffset: exactIdx + trimmed.length,
      lineStart: lineNumberAtOffset(content, exactIdx),
    };
  }

  // 2. Ellipsis or cross-turn dash-separated multi-segment match
  const hasMultiSegmentSep = /(?:……|\.{3,}|…+|——+|—+)/.test(trimmed);
  if (hasMultiSegmentSep) {
    const segments = trimmed
      .split(/(?:……|\.{3,}|…+|——+|—+)/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2);

    if (segments.length > 0) {
      let cursor = 0;
      const orderedHits: Array<{ start: number; end: number }> = [];
      let allInOrder = true;
      for (const seg of segments) {
        const found = content.indexOf(seg, cursor);
        if (found !== -1) {
          orderedHits.push({ start: found, end: found + seg.length });
          cursor = found + seg.length;
        } else {
          const normHit = findNormalizedSpan(content.slice(cursor), seg);
          if (normHit) {
            orderedHits.push({
              start: cursor + normHit.startOffset,
              end: cursor + normHit.endOffset,
            });
            cursor = cursor + normHit.endOffset;
          } else {
            allInOrder = false;
            break;
          }
        }
      }

      if (allInOrder && orderedHits.length >= 2) {
        const first = orderedHits[0];
        const last = orderedHits[orderedHits.length - 1];
        if (first && last && last.end - first.start <= 800) {
          return {
            matched: true,
            startOffset: first.start,
            endOffset: last.end,
            lineStart: lineNumberAtOffset(content, first.start),
          };
        }
      }

      // Fallback: pick the longest segment matching anywhere in the material
      const anyHits: Array<{ start: number; end: number; len: number }> = [];
      for (const seg of segments) {
        const idx = content.indexOf(seg);
        if (idx !== -1) {
          anyHits.push({ start: idx, end: idx + seg.length, len: seg.length });
        } else {
          const normHit = findNormalizedSpan(content, seg);
          if (normHit) {
            anyHits.push({
              start: normHit.startOffset,
              end: normHit.endOffset,
              len: normHit.endOffset - normHit.startOffset,
            });
          }
        }
      }
      if (anyHits.length > 0) {
        anyHits.sort((a, b) => b.len - a.len);
        const best = anyHits[0];
        if (best) {
          return {
            matched: true,
            startOffset: best.start,
            endOffset: best.end,
            lineStart: lineNumberAtOffset(content, best.start),
          };
        }
      }
    }
  }

  // 3. Normalized punctuation/whitespace-stripped fallback
  const normSpan = findNormalizedSpan(content, trimmed);
  if (normSpan) {
    return {
      matched: true,
      startOffset: normSpan.startOffset,
      endOffset: normSpan.endOffset,
      lineStart: lineNumberAtOffset(content, normSpan.startOffset),
    };
  }

  // 4. Multi-line/merged-chat sentence fallback (e.g. consecutive WeChat lines joined with "。")
  const sentences = trimmed
    .split(/[。？！?!\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 4);
  if (sentences.length >= 2) {
    const hits: Array<{ start: number; end: number; len: number }> = [];
    for (const seg of sentences) {
      const idx = content.indexOf(seg);
      if (idx !== -1) {
        hits.push({ start: idx, end: idx + seg.length, len: seg.length });
      } else {
        const span = findNormalizedSpan(content, seg);
        if (span) {
          hits.push({
            start: span.startOffset,
            end: span.endOffset,
            len: span.endOffset - span.startOffset,
          });
        }
      }
    }
    if (hits.length > 0) {
      const first = hits[0];
      const last = hits[hits.length - 1];
      if (
        hits.length >= 2 &&
        first &&
        last &&
        last.end > first.start &&
        last.end - first.start <= 250
      ) {
        return {
          matched: true,
          startOffset: first.start,
          endOffset: last.end,
          lineStart: lineNumberAtOffset(content, first.start),
        };
      }
      hits.sort((a, b) => b.len - a.len);
      const best = hits[0];
      if (best) {
        return {
          matched: true,
          startOffset: best.start,
          endOffset: best.end,
          lineStart: lineNumberAtOffset(content, best.start),
        };
      }
    }
  }

  return { matched: false, startOffset: null, endOffset: null, lineStart: null };
}
