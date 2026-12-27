import { sha256Hex } from "../storage/files.js";

export function computeInputFingerprint(parts: {
  textHash: string | null;
  uploadHashes: Array<{ fileName: string; hash: string }>;
  supplementNote: string | null;
}): string {
  const sortedUploads = [...parts.uploadHashes].sort((a, b) =>
    `${a.fileName}:${a.hash}`.localeCompare(`${b.fileName}:${b.hash}`),
  );
  return sha256Hex(
    JSON.stringify({
      textHash: parts.textHash,
      uploads: sortedUploads,
      supplementHash: parts.supplementNote ? sha256Hex(parts.supplementNote) : null,
    }),
  );
}
