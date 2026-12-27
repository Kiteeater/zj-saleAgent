export function normalizeRawText(rawText: string): string {
  return rawText
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
}

export function buildCoordinateMap(rawText: string): {
  parseVersion: number;
  lineCount: number;
  charLength: number;
  lineOffsets: number[];
} {
  const lineOffsets: number[] = [0];
  for (let i = 0; i < rawText.length; i++) {
    if (rawText[i] === "\n") {
      lineOffsets.push(i + 1);
    }
  }
  return {
    parseVersion: 1,
    lineCount: lineOffsets.length,
    charLength: rawText.length,
    lineOffsets,
  };
}
