import type { AnchoredEvidenceLocation } from "@cangting/shared";

export function sourceLine(content: string, anchor: AnchoredEvidenceLocation) {
  const start = anchor.startOffset;
  if (
    start == null ||
    !anchor.matched ||
    content.slice(start, start + anchor.quote.length) !== anchor.quote ||
    /[\n\r]/.test(anchor.quote)
  )
    return null;
  const begin = content.lastIndexOf("\n", start - 1) + 1;
  const end = content.indexOf("\n", start);
  const line = content.slice(begin, end < 0 ? undefined : end).trim();
  const match =
    /^(?:(\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?\s*)?(\d{1,2}[:：]\d{2}(?::\d{2})?)\s*)?([^\s:：()（）]{1,32})(?:[（(]([^（）()]+)[）)])?\s*[:：]\s*(.*)$/.exec(
      line,
    );
  if (!match) return null;
  const speaker = anchor.speaker
    ?.trim()
    .replace(/\s*[（(]([^（）()]+)[）)]$/, (suffix, label) => (label === match[4] ? "" : suffix));
  if (speaker && speaker !== match[3]) return null;
  return {
    name: match[3],
    label: match[4],
    time: match[2] ? (match[1] ?? "") + match[2] : null,
    body: match[5],
  };
}

export function directPromise(content: string, anchor: AnchoredEvidenceLocation) {
  const line = sourceLine(content, anchor);
  if (
    !line ||
    !/^(?:好的[，,。]\s*)?我(?:方|们)?(?:承诺|负责|会|将|保证)/.test(line.body) ||
    /转述|转发|取消|不能承诺|替他|假如|如果/.test(line.body)
  )
    return null;
  return line.name;
}
