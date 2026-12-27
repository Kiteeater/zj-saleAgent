export function collectUploadedFiles(body: Record<string, unknown>): File[] {
  const files: File[] = [];
  for (const val of Object.values(body)) {
    if (val instanceof File) {
      files.push(val);
    } else if (Array.isArray(val)) {
      for (const item of val) {
        if (item instanceof File) {
          files.push(item);
        }
      }
    }
  }
  return files;
}
