import { loadEnvConfig } from "@next/env";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";

async function runLiveSmoke() {
  console.log("================================================================================");
  console.log("🌐 CrediGuide AI — Phase 9B Optional Live Upstash Redis Smoke Check");
  console.log("================================================================================");

  // Load Next.js environment files (.env.local, .env) silently without printing secret values
  const envResult = loadEnvConfig(process.cwd(), true, {
    info: () => {},
    error: console.error,
  });
  const loadedNames = envResult.loadedEnvFiles.map((f) => path.basename(f.path));
  console.log(`ℹ️  Environment files loaded: ${loadedNames.length > 0 ? loadedNames.join(", ") : "none"}`);

  const rawUrl = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const rawToken = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();

  if (!rawUrl || !rawToken) {
    console.log(
      "⏭️  [SKIP] Live Upstash smoke skipped: UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN are not configured."
    );
    return;
  }

  const { UpstashRedisRateLimiter, resolveUpstashConfigFromEnv } = await import(
    "../src/lib/auth/rate-limiter"
  );

  const config = resolveUpstashConfigFromEnv(process.env);
  const smokeTestId = crypto.randomUUID().slice(0, 12);
  const smokePrefix = `crediguide:smoke:${smokeTestId}`;
  const smokeKey = "threshold-check";

  const limiter = new UpstashRedisRateLimiter({
    url: config.url,
    token: config.token,
    timeoutMs: 3_000,
    prefix: smokePrefix,
  });

  try {
    const r1 = await limiter.consume(smokeKey, 2, 15_000);
    assert.strictEqual(r1.allowed, true);
    assert.strictEqual(r1.remaining, 1);

    const r2 = await limiter.consume(smokeKey, 2, 15_000);
    assert.strictEqual(r2.allowed, true);
    assert.strictEqual(r2.remaining, 0);

    const r3 = await limiter.consume(smokeKey, 2, 15_000);
    assert.strictEqual(r3.allowed, false);
    assert.strictEqual(r3.remaining, 0);
    assert.ok((r3.retryAfterSeconds ?? 0) >= 1);

    await limiter.reset(smokeKey);

    const r4 = await limiter.consume(smokeKey, 2, 15_000);
    assert.strictEqual(r4.allowed, true);
    assert.strictEqual(r4.remaining, 1);

    await limiter.reset(smokeKey);
    console.log(
      `  ✅ [PASS] Live Upstash Redis connection, allow (2/2), block (3rd -> retryAfter=${r3.retryAfterSeconds}s), and reset verified under isolated namespace ${smokePrefix}.`
    );
  } finally {
    await limiter.reset(smokeKey).catch(() => {});
  }
}

runLiveSmoke().catch((err) => {
  const safeErrorType = err instanceof Error ? err.name : "UnknownError";
  const safeErrorCode =
    typeof err === "object" && err !== null && "code" in err
      ? String((err as { code?: unknown }).code)
      : "NO_CODE";
  console.error(`❌ Phase 9B Live Upstash Smoke Failed (${safeErrorType}: ${safeErrorCode})`);
  process.exit(1);
});
