export const MANUAL_ANNOTATION_MARKER = "## 手动补充批注";

export function extractWikilinks(markdown: string): string[] {
  const links = new Set<string>();
  const regex = /\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g;
  for (const match of markdown.matchAll(regex)) {
    const target = match[1]?.trim();
    if (target) {
      links.add(target);
    }
  }
  return [...links];
}

export function preserveManualAnnotation(
  existingContent: string | undefined,
  nextContent: string,
): string {
  if (!existingContent) return nextContent;
  const idx = existingContent.indexOf(MANUAL_ANNOTATION_MARKER);
  if (idx === -1) return nextContent;
  const manualBlock = existingContent.slice(idx).trim();
  if (!manualBlock) return nextContent;
  if (nextContent.includes(MANUAL_ANNOTATION_MARKER)) return nextContent;
  return `${nextContent.trim()}\n\n${manualBlock}\n`;
}
