import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { PublishManifestFile } from "@cangting/shared";
import {
  assertNoSymlinkEscape,
  fsyncDirSync,
  sha256Hex,
  writeFileDurableSync,
} from "../storage/files.js";

export function verifyDirAgainstManifest(
  dirPath: string,
  manifest: PublishManifestFile[],
): boolean {
  if (!fs.existsSync(dirPath)) return false;
  const manifestDiskPath = path.join(dirPath, "manifest.json");
  if (!fs.existsSync(manifestDiskPath)) return false;
  for (const entry of manifest) {
    const filePath = path.resolve(dirPath, entry.relFilePath);
    assertNoSymlinkEscape(dirPath, filePath);
    if (!fs.existsSync(filePath)) return false;
    const bytes = fs.readFileSync(filePath);
    if (bytes.byteLength !== entry.byteSize) return false;
    if (sha256Hex(bytes) !== entry.sha256) return false;
  }
  return true;
}

export function copyDirToBackup(
  releaseDir: string,
  backupDir: string,
  manifest: PublishManifestFile[],
): void {
  const tmpBackup = `${backupDir}.tmp-${crypto.randomUUID().slice(0, 8)}`;
  fs.mkdirSync(tmpBackup, { recursive: true });
  for (const entry of manifest) {
    const src = path.resolve(releaseDir, entry.relFilePath);
    const dst = path.resolve(tmpBackup, entry.relFilePath);
    writeFileDurableSync(dst, fs.readFileSync(src));
  }
  const srcManifest = path.join(releaseDir, "manifest.json");
  if (fs.existsSync(srcManifest)) {
    writeFileDurableSync(path.join(tmpBackup, "manifest.json"), fs.readFileSync(srcManifest));
  }
  fs.rmSync(backupDir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(backupDir), { recursive: true });
  fs.renameSync(tmpBackup, backupDir);
  fsyncDirSync(path.dirname(backupDir));
}

export function makeTreeWritable(dirPath: string): void {
  if (!fs.existsSync(dirPath)) return;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      makeTreeWritable(full);
    } else {
      try {
        fs.chmodSync(full, 0o644);
      } catch {}
    }
  }
}
