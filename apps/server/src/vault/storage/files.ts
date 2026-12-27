import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function sha256Hex(input: string | Buffer): string {
  return crypto.createHash("sha256").update(input).digest("hex");
}

export function isReservedInternalVaultPath(relPath: string): boolean {
  const cleaned = relPath.trim().replace(/\\/g, "/").replace(/^\/+/, "");
  return (
    cleaned.startsWith("_staging/") ||
    cleaned === "_staging" ||
    cleaned.startsWith("_releases/") ||
    cleaned === "_releases" ||
    cleaned.startsWith("_backups/") ||
    cleaned === "_backups"
  );
}

export function assertSafeVaultRelativePath(relPath: string): string {
  if (relPath.includes("\0")) {
    throw new Error("非法路径：包含空字节");
  }
  const cleaned = relPath.trim().replace(/\\/g, "/").replace(/^\/+/, "");
  if (!cleaned) {
    throw new Error("Vault 文件路径不能为空");
  }
  if (isReservedInternalVaultPath(cleaned)) {
    throw new Error(`禁止直接访问内部未发布目录：${relPath}`);
  }
  const segments = cleaned.split("/");
  if (segments.some((seg) => !seg || seg === "." || seg === "..")) {
    throw new Error(`非法 Vault 文件路径：${relPath}`);
  }
  return segments.join("/");
}

export function assertNoSymlinkEscape(rootDir: string, targetPath: string): void {
  const lexicalRoot = path.resolve(rootDir);
  const resolvedRoot = fs.existsSync(lexicalRoot) ? fs.realpathSync(lexicalRoot) : lexicalRoot;
  const lexicalTarget = path.resolve(targetPath);

  const relativeToLexical = path.relative(lexicalRoot, lexicalTarget);
  if (relativeToLexical.startsWith("..") || path.isAbsolute(relativeToLexical)) {
    const relativeToReal = path.relative(resolvedRoot, lexicalTarget);
    if (relativeToReal.startsWith("..") || path.isAbsolute(relativeToReal)) {
      throw new Error(`路径越界：${targetPath}`);
    }
  }

  let existingAncestor = lexicalTarget;
  const tailSegments: string[] = [];
  while (!fs.existsSync(existingAncestor)) {
    tailSegments.unshift(path.basename(existingAncestor));
    const parent = path.dirname(existingAncestor);
    if (parent === existingAncestor) break;
    existingAncestor = parent;
  }
  const realAncestor = fs.existsSync(existingAncestor)
    ? fs.realpathSync(existingAncestor)
    : existingAncestor;
  const realTarget = path.resolve(realAncestor, ...tailSegments);
  if (realTarget !== resolvedRoot && !realTarget.startsWith(resolvedRoot + path.sep)) {
    throw new Error(`禁止符号链接逃逸：${targetPath}`);
  }
}

export function fsyncDirSync(dirPath: string): void {
  try {
    const fd = fs.openSync(dirPath, "r");
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  } catch {}
}

export function writeFileDurableSync(filePath: string, data: string | Buffer, mode?: number): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
  const fd = fs.openSync(tmpPath, "w", 0o644);
  try {
    if (typeof data === "string") {
      fs.writeFileSync(fd, data, "utf8");
    } else {
      fs.writeFileSync(fd, data);
    }
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  if (mode !== undefined) {
    fs.chmodSync(tmpPath, mode);
  }
  fs.renameSync(tmpPath, filePath);
  fsyncDirSync(dir);
}
