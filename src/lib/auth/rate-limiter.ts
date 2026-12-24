import { NextResponse } from "next/server";
import { Ratelimit, type Duration } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { IRateLimiter, RateLimitResult } from "./types";

const DEFAULT_UPSTASH_TIMEOUT_MS = 2_500;
const MIN_UPSTASH_TIMEOUT_MS = 500;
const MAX_UPSTASH_TIMEOUT_MS = 10_000;
const DEFAULT_KEY_PREFIX = "crediguide:rl";
const MAX_RATE_LIMIT_KEY_LENGTH = 512;

const PLACEHOLDER_VALUES = new Set([
  "placeholder",
  "changeme",
  "replace_me",
  "test",
  "none",
  "null",
  "undefined",
  "your-redis-url",
  "your_redis_url",
  "your-redis-token",
  "your_redis_token",
  "your-upstash-url",
  "your-upstash-token",
]);

/**
 * Custom error thrown when rate-limiter environment configuration is missing
 * or invalid for the active runtime environment.
 */
export class RateLimiterConfigurationError extends Error {
  readonly code = "RATE_LIMITER_CONFIG_ERROR";

  constructor(message: string) {
    super(message);
    this.name = "RateLimiterConfigurationError";
  }
}

/**
 * Custom error thrown when a configured distributed rate-limiter backend
 * (Upstash Redis) fails, times out, or returns an invalid response.
 * Sensitive routes treat this strictly as fail-closed (HTTP 503).
 */
export class RateLimiterUnavailableError extends Error {
  readonly code = "RATE_LIMITER_UNAVAILABLE";

  constructor(message: string) {
    super(message);
    this.name = "RateLimiterUnavailableError";
  }
}

interface MemoryBucket {
  tokens: number;
  lastRefill: number;
  resetTime: number;
}

/**
 * @deprecated [DEVELOPMENT ONLY — SINGLE PROCESS ONLY]
 *
 * In-memory rate limiter for local development and offline automated testing.
 * Never used in production (`NODE_ENV === "production"`).
 */
export class DevelopmentMemoryRateLimiter implements IRateLimiter {
  readonly providerName = "DevelopmentMemoryRateLimiter";
  private buckets = new Map<string, MemoryBucket>();

  async consume(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
    const now = Date.now();
    let bucket = this.buckets.get(key);

    if (!bucket || now >= bucket.resetTime) {
      bucket = {
        tokens: limit - 1,
        lastRefill: now,
        resetTime: now + windowMs,
      };
      this.buckets.set(key, bucket);

      return {
        allowed: true,
        limit,
        remaining: limit - 1,
        resetTime: new Date(bucket.resetTime),
      };
    }

    if (bucket.tokens > 0) {
      bucket.tokens -= 1;
      return {
        allowed: true,
        limit,
        remaining: bucket.tokens,
        resetTime: new Date(bucket.resetTime),
      };
    }

    const retryAfterSeconds = Math.ceil((bucket.resetTime - now) / 1000);
    return {
      allowed: false,
      limit,
      remaining: 0,
      resetTime: new Date(bucket.resetTime),
      retryAfterSeconds: Math.max(retryAfterSeconds, 1),
    };
  }

  async reset(key: string): Promise<void> {
    this.buckets.delete(key);
  }

  clearAll(): void {
    this.buckets.clear();
  }
}

export interface UpstashLimitResponseLike {
  success: boolean;
  limit: number;
  remaining: number;
  reset: number;
  reason?: string;
}

export interface UpstashRatelimitLike {
  limit(identifier: string): Promise<UpstashLimitResponseLike>;
  resetUsedTokens(identifier: string): Promise<void>;
}

export interface UpstashRateLimiterOptions {
  url?: string;
  token?: string;
  timeoutMs?: number;
  prefix?: string;
  redisClient?: Redis;
  limiterFactory?: (params: {
    redis: Redis;
    limit: number;
    windowMs: number;
    prefix: string;
  }) => UpstashRatelimitLike;
}

export interface ResolvedUpstashConfig {
  url: string;
  token: string;
  timeoutMs: number;
  prefix: string;
}

function isPlaceholderCredential(value: string): boolean {
  const lower = value.trim().toLowerCase();
  if (PLACEHOLDER_VALUES.has(lower)) {
    return true;
  }
  return (
    lower.includes("your-redis-url") ||
    lower.includes("your_upstash") ||
    lower.includes("example.upstash")
  );
}

/**
 * Validates and resolves Upstash Redis configuration strictly.
 * Throws `RateLimiterConfigurationError` with zero secret exposure on invalid settings.
 */
export function resolveUpstashConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env
): ResolvedUpstashConfig {
  const isProduction = env.NODE_ENV === "production";
  const storeMode = env.RATE_LIMIT_STORE?.trim().toLowerCase();

  if (storeMode && storeMode !== "upstash" && storeMode !== "shared") {
    throw new RateLimiterConfigurationError(
      `CRITICAL SECURITY CONFIGURATION ERROR: Invalid RATE_LIMIT_STORE='${storeMode}' for distributed rate limiting.`
    );
  }

  const rawUrl = env.UPSTASH_REDIS_REST_URL?.trim() ?? "";
  const rawToken = env.UPSTASH_REDIS_REST_TOKEN?.trim() ?? "";

  if (!rawUrl || isPlaceholderCredential(rawUrl)) {
    throw new RateLimiterConfigurationError(
      "CRITICAL SECURITY CONFIGURATION ERROR: UPSTASH_REDIS_REST_URL is missing or uses a placeholder value."
    );
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    throw new RateLimiterConfigurationError(
      "CRITICAL SECURITY CONFIGURATION ERROR: UPSTASH_REDIS_REST_URL is not a valid URL."
    );
  }

  const isLocalHttp =
    !isProduction &&
    parsedUrl.protocol === "http:" &&
    (parsedUrl.hostname === "localhost" || parsedUrl.hostname === "127.0.0.1");

  if (parsedUrl.protocol !== "https:" && !isLocalHttp) {
    throw new RateLimiterConfigurationError(
      "CRITICAL SECURITY CONFIGURATION ERROR: UPSTASH_REDIS_REST_URL must use HTTPS in production."
    );
  }

  if (parsedUrl.username || parsedUrl.password || parsedUrl.search || parsedUrl.hash) {
    throw new RateLimiterConfigurationError(
      "CRITICAL SECURITY CONFIGURATION ERROR: UPSTASH_REDIS_REST_URL must not contain credentials, query strings, or fragments."
    );
  }

  if (!rawToken || rawToken.length < 10 || isPlaceholderCredential(rawToken)) {
    throw new RateLimiterConfigurationError(
      "CRITICAL SECURITY CONFIGURATION ERROR: UPSTASH_REDIS_REST_TOKEN is missing or invalid."
    );
  }

  let timeoutMs = DEFAULT_UPSTASH_TIMEOUT_MS;
  const rawTimeout = env.UPSTASH_REDIS_TIMEOUT_MS?.trim();
  if (rawTimeout !== undefined && rawTimeout !== "") {
    if (!/^\d+$/.test(rawTimeout)) {
      throw new RateLimiterConfigurationError(
        "CRITICAL SECURITY CONFIGURATION ERROR: UPSTASH_REDIS_TIMEOUT_MS must be an integer in milliseconds."
      );
    }
    const parsedTimeout = Number(rawTimeout);
    if (
      !Number.isSafeInteger(parsedTimeout) ||
      parsedTimeout < MIN_UPSTASH_TIMEOUT_MS ||
      parsedTimeout > MAX_UPSTASH_TIMEOUT_MS
    ) {
      throw new RateLimiterConfigurationError(
        `CRITICAL SECURITY CONFIGURATION ERROR: UPSTASH_REDIS_TIMEOUT_MS must be between ${MIN_UPSTASH_TIMEOUT_MS} and ${MAX_UPSTASH_TIMEOUT_MS} ms.`
      );
    }
    timeoutMs = parsedTimeout;
  }

  const rawPrefix = env.UPSTASH_REDIS_PREFIX?.trim();
  const prefix = rawPrefix && /^[a-zA-Z0-9:_-]{2,64}$/.test(rawPrefix) ? rawPrefix : DEFAULT_KEY_PREFIX;

  return {
    url: parsedUrl.origin,
    token: rawToken,
    timeoutMs,
    prefix,
  };
}

function validateTimeoutMs(timeoutMs: number | undefined): number {
  const effective = timeoutMs ?? DEFAULT_UPSTASH_TIMEOUT_MS;
  if (
    !Number.isSafeInteger(effective) ||
    effective < MIN_UPSTASH_TIMEOUT_MS ||
    effective > MAX_UPSTASH_TIMEOUT_MS
  ) {
    throw new RateLimiterConfigurationError(
      `Invalid Upstash rate limiter timeoutMs: must be an integer between ${MIN_UPSTASH_TIMEOUT_MS} and ${MAX_UPSTASH_TIMEOUT_MS}.`
    );
  }
  return effective;
}

async function withFailClosedTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new RateLimiterUnavailableError("Distributed rate limiter request timed out."));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

/**
 * Distributed sliding-window rate limiter backed by Upstash Redis REST API.
 *
 * SECURITY INVARIANTS:
 * - Reuses a single HTTP/REST `Redis` client and memoized `Ratelimit` instances per rule.
 * - Disables `@upstash/ratelimit`'s default fail-open timeout (`timeout: 0`) and ephemeral cache (`ephemeralCache: false`).
 * - Disables analytics (`analytics: false`) to minimize Free-tier Redis command consumption.
 * - Fails closed (`RateLimiterUnavailableError`) on Redis outages, invalid responses, or timeouts.
 */
export class UpstashRedisRateLimiter implements IRateLimiter {
  readonly providerName = "UpstashRedisRateLimiter";
  private readonly redis: Redis;
  private readonly timeoutMs: number;
  private readonly prefix: string;
  private readonly limiters = new Map<string, UpstashRatelimitLike>();
  private readonly limiterFactory?: UpstashRateLimiterOptions["limiterFactory"];

  constructor(options: UpstashRateLimiterOptions = {}) {
    this.timeoutMs = validateTimeoutMs(options.timeoutMs);
    this.prefix = options.prefix ?? DEFAULT_KEY_PREFIX;
    this.limiterFactory = options.limiterFactory;

    if (options.redisClient) {
      this.redis = options.redisClient;
      return;
    }

    if (options.limiterFactory && !options.url && !options.token) {
      // Mocked unit test mode where custom limiterFactory supplies the backend
      this.redis = {} as Redis;
      return;
    }

    const url = options.url?.trim() ?? "";
    const token = options.token?.trim() ?? "";
    if (!url || !token) {
      throw new RateLimiterConfigurationError(
        "UpstashRedisRateLimiter requires both URL and token unless a custom client or factory is injected."
      );
    }

    this.redis = new Redis({
      url,
      token,
      enableTelemetry: false,
      retry: {
        retries: 1,
        backoff: () => 75,
      },
      signal: () => AbortSignal.timeout(this.timeoutMs),
    });
  }

  private getOrCreateLimiter(limit: number, windowMs: number): UpstashRatelimitLike {
    const ruleKey = `${limit}:${windowMs}`;
    const existing = this.limiters.get(ruleKey);
    if (existing) {
      return existing;
    }

    const rulePrefix = `${this.prefix}:${limit}:${windowMs}`;
    const limiter = this.limiterFactory
      ? this.limiterFactory({
          redis: this.redis,
          limit,
          windowMs,
          prefix: rulePrefix,
        })
      : new Ratelimit({
          redis: this.redis,
          limiter: Ratelimit.slidingWindow(limit, `${windowMs} ms` as Duration),
          prefix: rulePrefix,
          ephemeralCache: false,
          analytics: false,
          timeout: 0, // Explicitly disable Upstash SDK fail-open timeout
        });

    this.limiters.set(ruleKey, limiter);
    return limiter;
  }

  async consume(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
    if (typeof key !== "string" || key.trim() === "" || key.length > MAX_RATE_LIMIT_KEY_LENGTH) {
      throw new RateLimiterConfigurationError("Rate limit key must be a non-empty bounded string.");
    }
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new RateLimiterConfigurationError("Rate limit threshold must be a positive integer.");
    }
    if (!Number.isSafeInteger(windowMs) || windowMs < 1_000) {
      throw new RateLimiterConfigurationError("Rate limit windowMs must be an integer >= 1000.");
    }

    const limiter = this.getOrCreateLimiter(limit, windowMs);

    try {
      const response = await withFailClosedTimeout(limiter.limit(key), this.timeoutMs);

      if (!response || typeof response !== "object") {
        throw new RateLimiterUnavailableError("Distributed rate limiter returned an empty response.");
      }

      if (response.reason === "timeout") {
        throw new RateLimiterUnavailableError("Distributed rate limiter reported timeout.");
      }

      if (
        typeof response.success !== "boolean" ||
        !Number.isFinite(response.limit) ||
        !Number.isFinite(response.remaining) ||
        !Number.isFinite(response.reset)
      ) {
        throw new RateLimiterUnavailableError("Distributed rate limiter returned malformed metadata.");
      }

      const resetTimestampMs = response.reset > 0 ? response.reset : Date.now() + windowMs;
      const resetTime = new Date(resetTimestampMs);
      const remaining = Math.max(0, Math.floor(response.remaining));

      if (!response.success) {
        const diffSeconds = Math.ceil((resetTimestampMs - Date.now()) / 1000);
        return {
          allowed: false,
          limit: response.limit,
          remaining: 0,
          resetTime,
          retryAfterSeconds: Math.max(diffSeconds, 1),
        };
      }

      return {
        allowed: true,
        limit: response.limit,
        remaining,
        resetTime,
      };
    } catch (err) {
      if (err instanceof RateLimiterConfigurationError || err instanceof RateLimiterUnavailableError) {
        throw err;
      }
      throw new RateLimiterUnavailableError("Distributed rate limiter backend is unavailable.");
    }
  }

  async reset(key: string): Promise<void> {
    if (typeof key !== "string" || key.trim() === "") {
      return;
    }
    const activeLimiters = Array.from(this.limiters.values());
    if (activeLimiters.length === 0) {
      return;
    }
    try {
      await withFailClosedTimeout(
        Promise.all(activeLimiters.map((limiter) => limiter.resetUsedTokens(key))),
        this.timeoutMs
      );
    } catch (err) {
      if (err instanceof RateLimiterUnavailableError) {
        throw err;
      }
      throw new RateLimiterUnavailableError("Failed to reset distributed rate-limit key.");
    }
  }
}

let cachedRateLimiter: IRateLimiter | null = null;

/**
 * Checks whether valid Upstash distributed store credentials are configured.
 */
export function isSharedStoreConfigured(): boolean {
  try {
    resolveUpstashConfigFromEnv(process.env);
    return true;
  } catch {
    return false;
  }
}

/**
 * Returns the active rate limiter singleton.
 *
 * SECURITY POLICY:
 * 1. Production (`NODE_ENV === "production"`):
 *    - Strictly validates Upstash credentials and uses `UpstashRedisRateLimiter`.
 *    - Throws `RateLimiterConfigurationError` if missing/invalid.
 *    - NEVER falls back to `DevelopmentMemoryRateLimiter`.
 * 2. Development / Test (`NODE_ENV !== "production"`):
 *    - Uses `DevelopmentMemoryRateLimiter` offline unless `RATE_LIMIT_STORE="upstash"`
 *      explicitly opts into live Upstash verification.
 */
export function getRateLimiter(): IRateLimiter {
  if (cachedRateLimiter) {
    return cachedRateLimiter;
  }

  const isProduction = process.env.NODE_ENV === "production";
  const storeMode = process.env.RATE_LIMIT_STORE?.trim().toLowerCase();

  if (isProduction) {
    const config = resolveUpstashConfigFromEnv(process.env);
    cachedRateLimiter = new UpstashRedisRateLimiter({
      url: config.url,
      token: config.token,
      timeoutMs: config.timeoutMs,
      prefix: config.prefix,
    });
    return cachedRateLimiter;
  }

  if (storeMode === "upstash") {
    const config = resolveUpstashConfigFromEnv(process.env);
    cachedRateLimiter = new UpstashRedisRateLimiter({
      url: config.url,
      token: config.token,
      timeoutMs: config.timeoutMs,
      prefix: config.prefix,
    });
    return cachedRateLimiter;
  }

  cachedRateLimiter = new DevelopmentMemoryRateLimiter();
  return cachedRateLimiter;
}

/**
 * Resets the cached rate limiter instance (useful for test isolation or mock injection).
 */
export function resetRateLimiterInstance(instance?: IRateLimiter): void {
  cachedRateLimiter = instance ?? null;
}

export interface RateLimitBucketPolicy {
  key: string;
  limit: number;
  windowMs: number;
  message: string;
}

export interface EnforceRateLimitOptions {
  endpointLabel: string;
  buckets: RateLimitBucketPolicy[];
  responseFormat?: "auth" | "chat";
  serviceUnavailableMessage?: string;
}

/**
 * Shared fail-closed route rate-limit enforcer.
 * Returns `null` when all buckets allow the request, or a sanitized `NextResponse` (429 or 503)
 * with `Retry-After` headers when throttled or when Redis/config fails closed.
 */
export async function enforceRouteRateLimit(
  options: EnforceRateLimitOptions
): Promise<NextResponse | null> {
  const format = options.responseFormat ?? "auth";

  try {
    const rateLimiter = getRateLimiter();

    for (const bucket of options.buckets) {
      const result = await rateLimiter.consume(bucket.key, bucket.limit, bucket.windowMs);
      if (!result.allowed) {
        const retryAfterSeconds = Math.max(result.retryAfterSeconds ?? 60, 1);
        const body =
          format === "chat"
            ? {
                success: false,
                code: "RATE_LIMIT_EXCEEDED",
                error: bucket.message,
                retryAfterSeconds,
              }
            : {
                success: false,
                error: "RATE_LIMIT_EXCEEDED",
                message: bucket.message,
                retryAfterSeconds,
              };

        return NextResponse.json(body, {
          status: 429,
          headers: {
            "Retry-After": String(retryAfterSeconds),
          },
        });
      }
    }

    return null;
  } catch (err) {
    const isConfigErr = err instanceof RateLimiterConfigurationError;
    const isUnavailableErr = err instanceof RateLimiterUnavailableError;
    const reason = isConfigErr
      ? "configuration error"
      : isUnavailableErr
        ? "backend unavailable"
        : "unexpected backend failure";

    console.error(
      `SECURITY FAIL-CLOSED [${options.endpointLabel}]: Rate limiter ${reason}.`
    );

    const unavailableMessage =
      options.serviceUnavailableMessage ??
      (format === "chat"
        ? "Chat service security rate-limiting infrastructure is temporarily unavailable."
        : "Authentication service security infrastructure is temporarily unavailable.");

    const body =
      format === "chat"
        ? {
            success: false,
            code: "SERVICE_UNAVAILABLE",
            error: unavailableMessage,
          }
        : {
            success: false,
            error: "SERVICE_UNAVAILABLE",
            message: unavailableMessage,
          };

    return NextResponse.json(body, {
      status: 503,
      headers: {
        "Retry-After": "30",
      },
    });
  }
}
