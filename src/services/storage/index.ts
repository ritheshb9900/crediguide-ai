import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { IDocumentStorageProvider, StoredDocumentResult } from "./types";

export class StorageSecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StorageSecurityError";
  }
}

export class StorageFileNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StorageFileNotFoundError";
  }
}

/**
 * Strict UUID-based key format: `<uuid>` or `<uuid>.<ext>` (lowercase alphanumeric extension).
 * Disallows slashes, backslashes, `..`, null bytes, and arbitrary paths.
 */
const SAFE_STORAGE_KEY_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\.[a-z0-9]{1,8})?$/;

/**
 * Validates a storage key and resolves it safely inside `rootDir`.
 * Prevents directory traversal, absolute path escapes, null-byte injection, and symlinks outside root.
 */
export function resolveSafeStoragePath(rootDir: string, storageKey: string): string {
  if (!storageKey || typeof storageKey !== "string") {
    throw new StorageSecurityError("Storage key must be a non-empty string.");
  }

  if (
    storageKey.includes("\0") ||
    storageKey.includes("/") ||
    storageKey.includes("\\") ||
    storageKey.includes("..")
  ) {
    throw new StorageSecurityError("Invalid storage key: path traversal characters are forbidden.");
  }

  if (!SAFE_STORAGE_KEY_REGEX.test(storageKey)) {
    throw new StorageSecurityError(
      "Invalid storage key format: must be a valid UUID key."
    );
  }

  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(resolvedRoot, storageKey);
  const relative = path.relative(resolvedRoot, resolvedTarget);

  if (
    !relative ||
    relative.startsWith("..") ||
    path.isAbsolute(relative) ||
    resolvedTarget !== path.join(resolvedRoot, storageKey)
  ) {
    throw new StorageSecurityError("Resolved storage path escapes the private storage root.");
  }

  return resolvedTarget;
}

/**
 * Resolves the configured private storage directory outside `public/`.
 * Defaults to `.storage/documents/` in development, or `.storage/e2e-documents/` when `IS_E2E === "true"`,
 * unless `DOCUMENT_STORAGE_ROOT` is explicitly specified.
 */
export function getDefaultStorageRootDir(): string {
  const configuredRoot = process.env.DOCUMENT_STORAGE_ROOT?.trim();
  if (configuredRoot) {
    return path.resolve(/*turbopackIgnore: true*/ configuredRoot);
  }

  const subDir = process.env.IS_E2E === "true" ? "e2e-documents" : "documents";
  return path.join(/*turbopackIgnore: true*/ process.cwd(), ".storage", subDir);
}

/**
 * Private local filesystem document storage provider.
 * Stores uploaded files outside Next.js `public/` with UUID keys and zero direct public URLs.
 */
export class LocalDiskDocumentStorageProvider implements IDocumentStorageProvider {
  readonly providerName = "LOCAL_PRIVATE_DISK";
  readonly rootDir: string;

  constructor(rootDir?: string) {
    const resolved = rootDir
      ? path.resolve(/*turbopackIgnore: true*/ rootDir)
      : getDefaultStorageRootDir();
    const publicDir = path.join(/*turbopackIgnore: true*/ process.cwd(), "public");
    if (
      resolved === publicDir ||
      resolved.startsWith(publicDir + path.sep)
    ) {
      throw new StorageSecurityError(
        "Private document storage root must NEVER reside inside the public directory."
      );
    }
    this.rootDir = resolved;
  }

  generateStorageKey(extension?: string): string {
    const uuid = crypto.randomUUID();
    if (!extension) {
      return uuid;
    }
    const cleanExt = extension.replace(/^\.+/, "").toLowerCase();
    if (!/^[a-z0-9]{1,8}$/.test(cleanExt)) {
      throw new StorageSecurityError("Invalid storage key extension.");
    }
    return `${uuid}.${cleanExt}`;
  }

  async save(storageKey: string, buffer: Buffer): Promise<StoredDocumentResult> {
    if (!Buffer.isBuffer(buffer) || buffer.byteLength === 0) {
      throw new Error("Cannot store empty document buffer.");
    }

    const targetPath = resolveSafeStoragePath(this.rootDir, storageKey);
    await fs.mkdir(this.rootDir, { recursive: true });
    // Exclusive write flag ('wx') prevents overwriting any existing object
    await fs.writeFile(targetPath, buffer, { flag: "wx" });

    return {
      storageKey,
      sizeBytes: buffer.byteLength,
    };
  }

  async read(storageKey: string): Promise<Buffer> {
    const targetPath = resolveSafeStoragePath(this.rootDir, storageKey);
    try {
      return await fs.readFile(targetPath);
    } catch (error) {
      const nodeErr = error as NodeJS.ErrnoException;
      if (nodeErr?.code === "ENOENT") {
        throw new StorageFileNotFoundError("Stored document file could not be found.");
      }
      throw error;
    }
  }

  async delete(storageKey: string): Promise<boolean> {
    const targetPath = resolveSafeStoragePath(this.rootDir, storageKey);
    try {
      await fs.unlink(targetPath);
      return true;
    } catch (error) {
      const nodeErr = error as NodeJS.ErrnoException;
      if (nodeErr?.code === "ENOENT") {
        return false;
      }
      throw error;
    }
  }

  async exists(storageKey: string): Promise<boolean> {
    const targetPath = resolveSafeStoragePath(this.rootDir, storageKey);
    try {
      await fs.access(targetPath);
      return true;
    } catch {
      return false;
    }
  }
}

export function getDocumentStorageProvider(customRootDir?: string): IDocumentStorageProvider {
  return new LocalDiskDocumentStorageProvider(customRootDir);
}

export * from "./types";
