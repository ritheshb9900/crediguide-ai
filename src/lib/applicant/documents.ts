import crypto from "node:crypto";
import path from "node:path";
import { DocumentCategory } from "@/generated/prisma/enums";
export { isDocumentRequirementApplicable } from "@/lib/applicant/client-utils";

export const MAX_DOCUMENT_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_DOCUMENTS_PER_APPLICATION = 15;

export type AllowedDocumentMimeType =
  | "application/pdf"
  | "image/png"
  | "image/jpeg";

export type AllowedDocumentExtension = "pdf" | "png" | "jpg";

export interface DetectedDocumentType {
  mimeType: AllowedDocumentMimeType;
  extension: AllowedDocumentExtension;
}

export interface DocumentValidationSuccess {
  isValid: true;
  mimeType: AllowedDocumentMimeType;
  extension: AllowedDocumentExtension;
  sanitizedFileName: string;
  fileSizeBytes: number;
  fileHash: string;
}

export interface DocumentValidationFailure {
  isValid: false;
  code:
    | "EMPTY_FILE"
    | "FILE_TOO_LARGE"
    | "FORBIDDEN_FILE_TYPE"
    | "UNSUPPORTED_FILE_FORMAT"
    | "MIME_TYPE_MISMATCH"
    | "EXTENSION_MISMATCH";
  status: 400 | 413 | 415;
  message: string;
}

export type DocumentValidationResult =
  | DocumentValidationSuccess
  | DocumentValidationFailure;

const FORBIDDEN_EXTENSIONS = new Set([
  "svg",
  "svgz",
  "html",
  "htm",
  "xhtml",
  "xml",
  "js",
  "mjs",
  "cjs",
  "ts",
  "jsx",
  "tsx",
  "exe",
  "dll",
  "msi",
  "bat",
  "cmd",
  "ps1",
  "sh",
  "bash",
  "zsh",
  "elf",
  "bin",
  "com",
  "scr",
  "vbs",
  "php",
  "py",
  "rb",
  "pl",
  "jar",
  "war",
  "zip",
  "rar",
  "7z",
  "tar",
  "gz",
  "asp",
  "aspx",
  "jsp",
]);

const FORBIDDEN_MIME_TYPES = new Set([
  "image/svg+xml",
  "text/html",
  "application/xhtml+xml",
  "text/xml",
  "application/xml",
  "application/javascript",
  "text/javascript",
  "application/x-msdownload",
  "application/x-executable",
  "application/x-sh",
  "application/x-bat",
  "application/zip",
]);

/**
 * Inspects file magic bytes to detect PDF, PNG, or JPEG.
 * Explicitly returns null for SVG, HTML, executables, scripts, and unsupported formats.
 */
export function detectDocumentMagicBytes(
  buffer: Buffer
): DetectedDocumentType | null {
  if (!Buffer.isBuffer(buffer) || buffer.byteLength < 4) {
    return null;
  }

  // 1. PDF: "%PDF-" (25 50 44 46 2D)
  if (
    buffer.byteLength >= 5 &&
    buffer[0] === 0x25 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x44 &&
    buffer[3] === 0x46 &&
    buffer[4] === 0x2d
  ) {
    return { mimeType: "application/pdf", extension: "pdf" };
  }

  // 2. PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.byteLength >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { mimeType: "image/png", extension: "png" };
  }

  // 3. JPEG: FF D8 FF followed by valid JPEG marker (>= 0xC0)
  if (
    buffer.byteLength >= 4 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff &&
    buffer[3] >= 0xc0
  ) {
    return { mimeType: "image/jpeg", extension: "jpg" };
  }

  return null;
}

/**
 * Detects dangerous active/executable payloads by header signature (SVG, HTML, XML, PE/MZ, ELF, Mach-O, shebang, ZIP).
 */
export function isDangerousFileSignature(buffer: Buffer): boolean {
  if (!Buffer.isBuffer(buffer) || buffer.byteLength === 0) {
    return false;
  }

  // PE/DOS executable "MZ"
  if (buffer.byteLength >= 2 && buffer[0] === 0x4d && buffer[1] === 0x5a) {
    return true;
  }

  // ELF executable "\x7FELF"
  if (
    buffer.byteLength >= 4 &&
    buffer[0] === 0x7f &&
    buffer[1] === 0x45 &&
    buffer[2] === 0x4c &&
    buffer[3] === 0x46
  ) {
    return true;
  }

  // Shebang script "#!"
  if (buffer.byteLength >= 2 && buffer[0] === 0x23 && buffer[1] === 0x21) {
    return true;
  }

  // Mach-O binaries
  if (
    buffer.byteLength >= 4 &&
    ((buffer[0] === 0xfe && buffer[1] === 0xed && buffer[2] === 0xfa) ||
      (buffer[0] === 0xcf && buffer[1] === 0xfa && buffer[2] === 0xed) ||
      (buffer[0] === 0xca && buffer[1] === 0xfe && buffer[2] === 0xba && buffer[3] === 0xbe))
  ) {
    return true;
  }

  // ZIP / JAR / Office archive "PK\x03\x04"
  if (
    buffer.byteLength >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    buffer[2] === 0x03 &&
    buffer[3] === 0x04
  ) {
    return true;
  }

  // Textual active markup inspection (SVG, HTML, XML, scripts)
  const headText = buffer
    .subarray(0, Math.min(buffer.byteLength, 512))
    .toString("utf8")
    .trimStart()
    .toLowerCase();

  if (
    headText.startsWith("<svg") ||
    headText.startsWith("<!doctype html") ||
    headText.startsWith("<html") ||
    headText.startsWith("<script") ||
    headText.startsWith("<?xml") ||
    headText.includes("<svg") ||
    headText.includes("<script")
  ) {
    return true;
  }

  return false;
}

/**
 * Normalizes declared MIME type from browser/client.
 */
function normalizeDeclaredMimeType(rawMime?: string | null): string | null {
  if (!rawMime || typeof rawMime !== "string") {
    return null;
  }
  const base = rawMime.split(";")[0].trim().toLowerCase();
  if (!base) return null;
  if (base === "image/jpg" || base === "image/pjpeg") {
    return "image/jpeg";
  }
  return base;
}

/**
 * Sanitizes an uploaded filename to prevent path traversal, control characters,
 * null bytes, and header-injection issues while preserving a readable display name.
 */
export function sanitizeDocumentFileName(
  rawFileName: string | undefined | null,
  canonicalExtension: AllowedDocumentExtension
): string {
  const rawBase = (rawFileName || "")
    .replace(/\0/g, "")
    .split(/[\\/]/)
    .pop() || "";

  const ext = path.extname(rawBase);
  const stem = ext ? rawBase.slice(0, -ext.length) : rawBase;

  const cleanedStem = stem
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/[^a-zA-Z0-9._ -]+/g, "_")
    .replace(/\.{2,}/g, ".")
    .replace(/^[._\s-]+|[._\s-]+$/g, "")
    .slice(0, 140);

  const safeStem = cleanedStem || "document";
  return `${safeStem}.${canonicalExtension}`;
}

/**
 * Computes deterministic SHA-256 checksum hex digest for uploaded file bytes.
 */
export function computeFileSha256(buffer: Buffer): string {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

/**
 * Validates uploaded document bytes, size, filename, declared MIME type, and magic bytes.
 * Never trusts filename or browser-provided MIME type alone.
 */
export function validateDocumentFile(params: {
  buffer: Buffer;
  originalFileName?: string | null;
  declaredMimeType?: string | null;
}): DocumentValidationResult {
  const { buffer, originalFileName, declaredMimeType } = params;

  if (!Buffer.isBuffer(buffer) || buffer.byteLength === 0) {
    return {
      isValid: false,
      code: "EMPTY_FILE",
      status: 400,
      message: "Uploaded file is empty. Please select a valid PDF, PNG, or JPEG document.",
    };
  }

  if (buffer.byteLength > MAX_DOCUMENT_SIZE_BYTES) {
    return {
      isValid: false,
      code: "FILE_TOO_LARGE",
      status: 413,
      message: "File size exceeds the maximum limit of 5 MB.",
    };
  }

  const normalizedMime = normalizeDeclaredMimeType(declaredMimeType);
  if (normalizedMime && FORBIDDEN_MIME_TYPES.has(normalizedMime)) {
    return {
      isValid: false,
      code: "FORBIDDEN_FILE_TYPE",
      status: 415,
      message: "Unsupported or unsafe file type. Only PDF, PNG, and JPEG files are permitted.",
    };
  }

  const rawBaseName = (originalFileName || "").split(/[\\/]/).pop() || "";
  const rawExt = path.extname(rawBaseName).replace(/^\./, "").toLowerCase();
  if (rawExt && FORBIDDEN_EXTENSIONS.has(rawExt)) {
    return {
      isValid: false,
      code: "FORBIDDEN_FILE_TYPE",
      status: 415,
      message: `File extension '.${rawExt}' is not permitted. Only PDF, PNG, and JPEG files are allowed.`,
    };
  }

  if (isDangerousFileSignature(buffer)) {
    return {
      isValid: false,
      code: "FORBIDDEN_FILE_TYPE",
      status: 415,
      message: "Rejected unsafe or executable file content. Only valid PDF, PNG, and JPEG documents are allowed.",
    };
  }

  const detected = detectDocumentMagicBytes(buffer);
  if (!detected) {
    return {
      isValid: false,
      code: "UNSUPPORTED_FILE_FORMAT",
      status: 415,
      message: "Unrecognized file signature. File content must be a valid PDF, PNG, or JPEG.",
    };
  }

  // If browser provided a specific MIME type (other than generic octet-stream), ensure it matches magic bytes
  if (
    normalizedMime &&
    normalizedMime !== "application/octet-stream" &&
    normalizedMime !== detected.mimeType
  ) {
    return {
      isValid: false,
      code: "MIME_TYPE_MISMATCH",
      status: 415,
      message: `Declared file type (${normalizedMime}) does not match the actual file content (${detected.mimeType}).`,
    };
  }

  // If a file extension was supplied, ensure it matches the detected format
  if (rawExt) {
    const normalizedExt = rawExt === "jpeg" ? "jpg" : rawExt;
    if (normalizedExt !== detected.extension) {
      return {
        isValid: false,
        code: "EXTENSION_MISMATCH",
        status: 400,
        message: `File extension '.${rawExt}' does not match detected file format (${detected.mimeType}).`,
      };
    }
  }

  return {
    isValid: true,
    mimeType: detected.mimeType,
    extension: detected.extension,
    sanitizedFileName: sanitizeDocumentFileName(originalFileName, detected.extension),
    fileSizeBytes: buffer.byteLength,
    fileHash: computeFileSha256(buffer),
  };
}

/**
 * Maps a `DocumentRequirement.documentType` string to the strict Prisma `DocumentCategory` enum.
 */
export function mapDocumentTypeToCategory(documentType: string): DocumentCategory {
  const normalized = documentType.trim().toUpperCase();
  if (normalized in DocumentCategory) {
    return DocumentCategory[normalized as keyof typeof DocumentCategory];
  }
  return DocumentCategory.OTHER;
}

/**
 * Builds a safe `Content-Disposition` header value for authenticated downloads.
 */
export function buildSafeContentDisposition(fileName: string): string {
  const asciiFallback = fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(fileName).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}
