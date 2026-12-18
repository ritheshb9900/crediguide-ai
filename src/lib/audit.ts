import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { extractClientIp } from "@/lib/auth/session";
import { SessionContext } from "@/lib/auth/types";

const SENSITIVE_KEY_PATTERN =
  /password|token|secret|apikey|api_key|authorization|cookie|sessionid|buffer|rawcontent|filebytes|storagekey|privatekey/i;

const MAX_USER_AGENT_LENGTH = 500;
const MAX_DETAIL_DEPTH = 4;

export interface RequestAuditMetadata {
  ipAddress: string | null;
  userAgent: string | null;
}

export interface AuditLogInput {
  actorId?: string | null;
  actorEmail?: string | null;
  actorRole?: string | null;
  action: string;
  entityType: string;
  entityId: string;
  ipAddress?: string | null;
  userAgent?: string | null;
  details?: Record<string, unknown> | null;
}

/**
 * Extracts sanitized IP address and User-Agent metadata from an incoming Request.
 * Uses the fail-closed `extractClientIp` helper so untrusted proxy headers cannot spoof IPs.
 */
export function extractRequestAuditMetadata(request?: Request): RequestAuditMetadata {
  if (!request) {
    return { ipAddress: null, userAgent: null };
  }

  const ipAddress = extractClientIp(request);
  const rawUa = request.headers.get("user-agent")?.trim() || "";
  const userAgent = rawUa
    ? rawUa.slice(0, MAX_USER_AGENT_LENGTH)
    : null;

  return { ipAddress, userAgent };
}

/**
 * Recursively strips any sensitive keys (passwords, tokens, API keys, raw file buffers, etc.)
 * before persisting structured JSON details into `audit_logs`.
 */
export function sanitizeAuditDetails(
  value: unknown,
  depth = 0
): Prisma.InputJsonValue | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }

  if (depth > MAX_DETAIL_DEPTH) {
    return "[TRUNCATED]";
  }

  if (typeof value === "string") {
    return value.length > 1000 ? `${value.slice(0, 1000)}...` : value;
  }

  if (typeof value === "number") {
    return Number.isFinite(value) ? value : String(value);
  }

  if (typeof value === "boolean") {
    return value;
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return "[REDACTED_BINARY]";
  }

  if (Array.isArray(value)) {
    const sanitizedItems: Prisma.InputJsonValue[] = [];
    for (const item of value.slice(0, 50)) {
      const cleaned = sanitizeAuditDetails(item, depth + 1);
      if (cleaned !== undefined) {
        sanitizedItems.push(cleaned);
      }
    }
    return sanitizedItems;
  }

  if (typeof value === "object") {
    const out: Record<string, Prisma.InputJsonValue> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        continue;
      }
      const cleaned = sanitizeAuditDetails(v, depth + 1);
      if (cleaned !== undefined) {
        out[k] = cleaned;
      }
    }
    return out;
  }

  return String(value);
}

/**
 * Persists an authoritative, sanitized `AuditLog` entry.
 * Accepts an optional `Prisma.TransactionClient` so audit logs roll back atomically
 * when a transactional operation fails.
 */
export async function recordAuditLog(
  input: AuditLogInput,
  tx?: Prisma.TransactionClient
) {
  const client = tx ?? prisma;
  const sanitizedDetails = input.details
    ? sanitizeAuditDetails(input.details)
    : undefined;

  return client.auditLog.create({
    data: {
      actorId: input.actorId ?? null,
      actorEmail: input.actorEmail ?? null,
      actorRole: input.actorRole ?? null,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      ipAddress: input.ipAddress ?? null,
      userAgent: input.userAgent ?? null,
      details: sanitizedDetails,
    },
  });
}

/**
 * Convenience helper to record an audit log directly from an authenticated `SessionContext` and `Request`.
 */
export async function recordSessionAuditLog(
  context: SessionContext,
  request: Request | undefined,
  params: {
    action: string;
    entityType: string;
    entityId: string;
    details?: Record<string, unknown>;
  },
  tx?: Prisma.TransactionClient
) {
  const meta = extractRequestAuditMetadata(request);
  return recordAuditLog(
    {
      actorId: context.user.id,
      actorEmail: context.user.email,
      actorRole: context.user.role,
      action: params.action,
      entityType: params.entityType,
      entityId: params.entityId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      details: params.details,
    },
    tx
  );
}
