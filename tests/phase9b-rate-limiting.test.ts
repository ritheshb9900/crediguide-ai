import "dotenv/config";
import assert from "node:assert/strict";
import crypto from "node:crypto";

// Strictly target crediguide_e2e_db BEFORE importing Prisma client
process.env.IS_E2E = "true";

const TEST_ORIGIN = process.env.APP_URL || "http://localhost:3000";
const TEST_DOMAIN = "cg-test-domain.org";

interface MockSlidingState {
  timestamps: number[];
}

/**
 * Shared deterministic in-memory simulation of Upstash Redis sliding-window state
 * to verify distributed behavior across multiple independent UpstashRedisRateLimiter instances.
 */
function createSharedMockUpstashBackend(initialNowMs = 1_700_000_000_000) {
  let nowMs = initialNowMs;
  const buckets = new Map<string, MockSlidingState>();
  let factoryCalls = 0;

  const factory = (params: {
    limit: number;
    windowMs: number;
    prefix: string;
  }) => {
    factoryCalls++;
    return {
      async limit(identifier: string) {
        const key = `${params.prefix}:${identifier}`;
        const cutoff = nowMs - params.windowMs;
        let state = buckets.get(key);
        if (!state) {
          state = { timestamps: [] };
          buckets.set(key, state);
        }
        state.timestamps = state.timestamps.filter((t) => t > cutoff);

        if (state.timestamps.length >= params.limit) {
          const oldest = state.timestamps[0] ?? nowMs;
          const reset = oldest + params.windowMs;
          return {
            success: false,
            limit: params.limit,
            remaining: 0,
            reset,
          };
        }

        state.timestamps.push(nowMs);
        const oldest = state.timestamps[0] ?? nowMs;
        return {
          success: true,
          limit: params.limit,
          remaining: Math.max(0, params.limit - state.timestamps.length),
          reset: oldest + params.windowMs,
        };
      },
      async resetUsedTokens(identifier: string) {
        const key = `${params.prefix}:${identifier}`;
        buckets.delete(key);
      },
    };
  };

  return {
    factory,
    advanceMs(ms: number) {
      nowMs += ms;
    },
    getFactoryCallCount() {
      return factoryCalls;
    },
  };
}

async function runTests() {
  const { prisma } = await import("../src/lib/prisma");
  const { UserRole } = await import("../src/generated/prisma/enums");
  const { hashPassword } = await import("../src/lib/auth/password");
  const { createDatabaseSession, SESSION_COOKIE_NAME } = await import("../src/lib/auth/session");
  const {
    DevelopmentMemoryRateLimiter,
    RateLimiterConfigurationError,
    RateLimiterUnavailableError,
    UpstashRedisRateLimiter,
    getRateLimiter,
    isSharedStoreConfigured,
    resetRateLimiterInstance,
    resolveUpstashConfigFromEnv,
  } = await import("../src/lib/auth/rate-limiter");
  const { POST: loginHandler } = await import("../src/app/api/auth/login/route");
  const { POST: registerHandler } = await import("../src/app/api/auth/register/route");
  const { POST: resetPasswordHandler } = await import("../src/app/api/auth/reset-password/route");
  const { POST: verifyEmailHandler } = await import("../src/app/api/auth/verify-email/route");
  const { POST: forgotPasswordHandler } = await import("../src/app/api/auth/forgot-password/route");
  const { POST: resendVerificationHandler } = await import(
    "../src/app/api/auth/resend-verification/route"
  );
  const { POST: eligibilityHandler } = await import("../src/app/api/eligibility/route");
  const { POST: chatHandler } = await import("../src/app/api/chat/route");
  const { SYNTHETIC_PRODUCTS, SYNTHETIC_RULES, SYNTHETIC_DOCUMENTS } = await import(
    "../src/services/data/synthetic-data"
  );

  // Hard guard: verify active DB is strictly crediguide_e2e_db
  const dbRows = await prisma.$queryRaw<Array<{ db: string }>>`SELECT current_database() AS db`;
  if (dbRows[0]?.db !== "crediguide_e2e_db") {
    throw new Error(
      `CRITICAL_SAFETY_FAIL: Expected crediguide_e2e_db, connected to '${dbRows[0]?.db}'.`
    );
  }

  for (const p of SYNTHETIC_PRODUCTS) {
    await prisma.loanProduct.upsert({ where: { id: p.id }, update: {}, create: p });
  }
  for (const r of SYNTHETIC_RULES) {
    await prisma.eligibilityRule.upsert({ where: { id: r.id }, update: {}, create: r });
  }
  for (const d of SYNTHETIC_DOCUMENTS) {
    await prisma.documentRequirement.upsert({
      where: { id: d.id },
      update: {},
      create: { ...d, employmentType: d.employmentType ?? "ALL" },
    });
  }

  const createdEmails: string[] = [];
  let passed = 0;
  let total = 0;

  async function runTest(name: string, fn: () => Promise<void> | void) {
    total++;
    try {
      await fn();
      passed++;
      console.log(`  ✅ [PASS] ${name}`);
    } catch (err) {
      console.error(`  ❌ [FAIL] ${name}`);
      throw err;
    }
  }

  async function cleanupCreatedUsers() {
    for (const email of createdEmails) {
      const user = await prisma.user.findUnique({ where: { email }, select: { id: true } });
      if (user) {
        await prisma.userSession.deleteMany({ where: { userId: user.id } });
        await prisma.emailVerificationToken.deleteMany({ where: { userId: user.id } });
        await prisma.passwordResetToken.deleteMany({ where: { userId: user.id } });
        await prisma.applicant.deleteMany({ where: { userId: user.id } });
        await prisma.user.deleteMany({ where: { id: user.id } });
      }
      await prisma.applicant.deleteMany({ where: { email } });
    }
  }

  const envSnapshot = { ...process.env };

  function restoreEnv() {
    const envObj = process.env as Record<string, string | undefined>;
    for (const key of Object.keys(envObj)) {
      if (!(key in envSnapshot)) {
        delete envObj[key];
      }
    }
    for (const [k, v] of Object.entries(envSnapshot)) {
      envObj[k] = v;
    }
    process.env.IS_E2E = "true";
    resetRateLimiterInstance();
  }

  try {
    console.log("================================================================================");
    console.log("🛡️  CrediGuide AI — Phase 9B Distributed Rate Limiting & Security Verification");
    console.log("================================================================================\n");

    // -------------------------------------------------------------------------
    // GROUP 1: Upstash Configuration Validation, Offline Dev Mode & Singleton Behavior
    // -------------------------------------------------------------------------
    console.log("▶ GROUP 1: Upstash Configuration Validation, Offline Mode & Client Reuse");

    await runTest("1.1 Development/test mode uses DevelopmentMemoryRateLimiter offline without Redis credentials", () => {
      restoreEnv();
      (process.env as Record<string, string | undefined>).NODE_ENV = "test";
      delete process.env.UPSTASH_REDIS_REST_URL;
      delete process.env.UPSTASH_REDIS_REST_TOKEN;
      delete process.env.RATE_LIMIT_STORE;
      resetRateLimiterInstance();

      const limiter = getRateLimiter();
      assert.ok(limiter instanceof DevelopmentMemoryRateLimiter);
      assert.strictEqual(isSharedStoreConfigured(), false);
    });

    await runTest("1.2 Production mode fails closed on missing, placeholder, HTTP, or malformed Upstash config without leaking secrets", () => {
      restoreEnv();
      const envObj = process.env as Record<string, string | undefined>;
      envObj.NODE_ENV = "production";

      // Missing URL & token
      delete envObj.UPSTASH_REDIS_REST_URL;
      delete envObj.UPSTASH_REDIS_REST_TOKEN;
      assert.throws(() => resolveUpstashConfigFromEnv(process.env), RateLimiterConfigurationError);
      assert.throws(() => getRateLimiter(), RateLimiterConfigurationError);

      // Placeholder token
      envObj.UPSTASH_REDIS_REST_URL = "https://safe-test-redis.upstash.io";
      envObj.UPSTASH_REDIS_REST_TOKEN = "your-redis-token";
      assert.throws(() => resolveUpstashConfigFromEnv(process.env), RateLimiterConfigurationError);

      // Non-HTTPS URL in production
      envObj.UPSTASH_REDIS_REST_URL = "http://insecure-redis.upstash.io";
      envObj.UPSTASH_REDIS_REST_TOKEN = "SECRET_TOKEN_SHOULD_NEVER_LEAK_IN_ERRORS_12345";
      assert.throws(
        () => resolveUpstashConfigFromEnv(process.env),
        (err: unknown) => {
          assert.ok(err instanceof RateLimiterConfigurationError);
          assert.strictEqual(err.message.includes("SECRET_TOKEN_SHOULD_NEVER_LEAK"), false);
          return true;
        }
      );

      // Explicit RATE_LIMIT_STORE=memory forbidden in production
      envObj.UPSTASH_REDIS_REST_URL = "https://safe-test-redis.upstash.io";
      envObj.UPSTASH_REDIS_REST_TOKEN = "valid_mock_token_1234567890";
      envObj.RATE_LIMIT_STORE = "memory";
      assert.throws(() => getRateLimiter(), RateLimiterConfigurationError);

      // Invalid timeout rejected
      delete envObj.RATE_LIMIT_STORE;
      envObj.UPSTASH_REDIS_TIMEOUT_MS = "100";
      assert.throws(() => getRateLimiter(), RateLimiterConfigurationError);

      // Valid production Upstash env instantiates UpstashRedisRateLimiter
      envObj.UPSTASH_REDIS_TIMEOUT_MS = "2000";
      const prodLimiter = getRateLimiter();
      assert.ok(prodLimiter instanceof UpstashRedisRateLimiter);
      assert.strictEqual(isSharedStoreConfigured(), true);
    });

    await runTest("1.3 Reuses memoized Ratelimit instances per rule and enforces threshold, expiry, reset, and cross-instance consistency", async () => {
      const backend = createSharedMockUpstashBackend(1_700_000_000_000);
      const instanceA = new UpstashRedisRateLimiter({
        prefix: "cg:test",
        timeoutMs: 1000,
        limiterFactory: backend.factory,
      });
      const instanceB = new UpstashRedisRateLimiter({
        prefix: "cg:test",
        timeoutMs: 1000,
        limiterFactory: backend.factory,
      });

      const r1 = await instanceA.consume("auth:login:ip:203.0.113.10", 3, 60_000);
      const r2 = await instanceB.consume("auth:login:ip:203.0.113.10", 3, 60_000);
      const r3 = await instanceA.consume("auth:login:ip:203.0.113.10", 3, 60_000);
      const r4 = await instanceB.consume("auth:login:ip:203.0.113.10", 3, 60_000);

      assert.strictEqual(r1.allowed, true);
      assert.strictEqual(r1.remaining, 2);
      assert.strictEqual(r2.allowed, true);
      assert.strictEqual(r2.remaining, 1);
      assert.strictEqual(r3.allowed, true);
      assert.strictEqual(r3.remaining, 0);
      assert.strictEqual(r4.allowed, false);
      assert.strictEqual(r4.remaining, 0);
      assert.ok((r4.retryAfterSeconds ?? 0) >= 1);

      // 2 instances, 1 rule => only 2 Ratelimit objects constructed across 4 requests
      assert.strictEqual(backend.getFactoryCallCount(), 2);

      // Requests resume after sliding window expires
      backend.advanceMs(60_001);
      const afterExpiry = await instanceA.consume("auth:login:ip:203.0.113.10", 3, 60_000);
      assert.strictEqual(afterExpiry.allowed, true);
      assert.strictEqual(afterExpiry.remaining, 2);

      // Explicit reset clears remaining quota
      await instanceA.reset("auth:login:ip:203.0.113.10");
      const afterReset = await instanceB.consume("auth:login:ip:203.0.113.10", 3, 60_000);
      assert.strictEqual(afterReset.allowed, true);
      assert.strictEqual(afterReset.remaining, 2);
    });

    await runTest("1.4 Enforces strict concurrency boundary without exceeding limit under parallel calls", async () => {
      const backend = createSharedMockUpstashBackend();
      const limiter = new UpstashRedisRateLimiter({
        prefix: "cg:conc",
        timeoutMs: 1000,
        limiterFactory: backend.factory,
      });

      const results = await Promise.all(
        Array.from({ length: 10 }, () => limiter.consume("eligibility:ip:198.51.100.2", 4, 60_000))
      );

      const allowedCount = results.filter((r) => r.allowed).length;
      const deniedCount = results.filter((r) => !r.allowed).length;
      assert.strictEqual(allowedCount, 4);
      assert.strictEqual(deniedCount, 6);
    });

    // -------------------------------------------------------------------------
    // GROUP 2: Fail-Closed Redis Outages, Timeouts & SDK Fail-Open Defeat
    // -------------------------------------------------------------------------
    console.log("\n▶ GROUP 2: Fail-Closed Behavior on Redis Outages & Timeouts");

    await runTest("2.1 Throws RateLimiterUnavailableError on connection errors, hangs/timeouts, and SDK timeout flag", async () => {
      // Connection failure
      const failingLimiter = new UpstashRedisRateLimiter({
        timeoutMs: 600,
        limiterFactory: () => ({
          async limit() {
            throw new Error("ECONNREFUSED upstash.io");
          },
          async resetUsedTokens() {},
        }),
      });
      await assert.rejects(
        () => failingLimiter.consume("auth:login:ip:127.0.0.1", 5, 60_000),
        RateLimiterUnavailableError
      );

      // Slow / hanging backend exceeding timeoutMs
      const hangingLimiter = new UpstashRedisRateLimiter({
        timeoutMs: 500,
        limiterFactory: () => ({
          async limit() {
            return new Promise(() => {
              // Intentionally never resolves
            });
          },
          async resetUsedTokens() {},
        }),
      });
      await assert.rejects(
        () => hangingLimiter.consume("auth:login:ip:127.0.0.1", 5, 60_000),
        RateLimiterUnavailableError
      );

      // SDK returning fail-open reason: "timeout" MUST still throw RateLimiterUnavailableError
      const sdkTimeoutLimiter = new UpstashRedisRateLimiter({
        timeoutMs: 500,
        limiterFactory: () => ({
          async limit() {
            return {
              success: true,
              limit: 0,
              remaining: 0,
              reset: 0,
              reason: "timeout",
            };
          },
          async resetUsedTokens() {},
        }),
      });
      await assert.rejects(
        () => sdkTimeoutLimiter.consume("auth:login:ip:127.0.0.1", 5, 60_000),
        RateLimiterUnavailableError
      );
    });

    await runTest("2.2 All sensitive API routes fail closed (503 + Retry-After) when Redis is unavailable or times out", async () => {
      restoreEnv();
      const envObj = process.env as Record<string, string | undefined>;
      envObj.NODE_ENV = "production";
      envObj.APP_URL = TEST_ORIGIN;
      envObj.AI_PROVIDER = "gemini";
      envObj.GEMINI_API_KEY = "AIzaTestServerOnlyKeyExample123456";

      const unavailableLimiter = new UpstashRedisRateLimiter({
        timeoutMs: 500,
        limiterFactory: () => ({
          async limit() {
            throw new Error("Redis connection refused");
          },
          async resetUsedTokens() {},
        }),
      });
      resetRateLimiterInstance(unavailableLimiter);

      const postJson = (path: string, body: unknown) =>
        new Request(`${TEST_ORIGIN}${path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", origin: TEST_ORIGIN },
          body: JSON.stringify(body),
        });

      const loginRes = await loginHandler(
        postJson("/api/auth/login", { email: "nobody@cg-test-domain.org", password: "Password@123!" })
      );
      assert.strictEqual(loginRes.status, 503);
      assert.strictEqual(loginRes.headers.get("retry-after"), "30");
      assert.strictEqual((await loginRes.json()).error, "SERVICE_UNAVAILABLE");

      const registerRes = await registerHandler(
        postJson("/api/auth/register", {
          firstName: "A",
          lastName: "B",
          email: "nobody@cg-test-domain.org",
          password: "Password@123!",
        })
      );
      assert.strictEqual(registerRes.status, 503);
      assert.strictEqual(registerRes.headers.get("retry-after"), "30");
      assert.strictEqual((await registerRes.json()).error, "SERVICE_UNAVAILABLE");

      const forgotRes = await forgotPasswordHandler(
        postJson("/api/auth/forgot-password", { email: "nobody@cg-test-domain.org" })
      );
      assert.strictEqual(forgotRes.status, 503);
      assert.strictEqual((await forgotRes.json()).error, "SERVICE_UNAVAILABLE");

      const resendRes = await resendVerificationHandler(
        postJson("/api/auth/resend-verification", { email: "nobody@cg-test-domain.org" })
      );
      assert.strictEqual(resendRes.status, 503);
      assert.strictEqual((await resendRes.json()).error, "SERVICE_UNAVAILABLE");

      const resetRes = await resetPasswordHandler(
        postJson("/api/auth/reset-password", { token: "tok123", password: "Password@123!" })
      );
      assert.strictEqual(resetRes.status, 503);
      assert.strictEqual(resetRes.headers.get("retry-after"), "30");
      assert.strictEqual((await resetRes.json()).error, "SERVICE_UNAVAILABLE");

      const verifyRes = await verifyEmailHandler(
        postJson("/api/auth/verify-email", { token: "tok123" })
      );
      assert.strictEqual(verifyRes.status, 503);
      assert.strictEqual(verifyRes.headers.get("retry-after"), "30");
      assert.strictEqual((await verifyRes.json()).error, "SERVICE_UNAVAILABLE");

      const eligibilityRes = await eligibilityHandler(
        postJson("/api/eligibility", {
          monthlyNetIncome: 75000,
          existingMonthlyEmi: 5000,
          requestedAmount: 500000,
          requestedTenureMonths: 36,
          employmentType: "SALARIED",
          age: 30,
        })
      );
      assert.strictEqual(eligibilityRes.status, 503);
      assert.strictEqual(eligibilityRes.headers.get("retry-after"), "30");
      assert.strictEqual((await eligibilityRes.json()).error, "SERVICE_UNAVAILABLE");

      const chatRes = await chatHandler(postJson("/api/chat", { message: "Hello" }));
      assert.strictEqual(chatRes.status, 503);
      assert.strictEqual(chatRes.headers.get("retry-after"), "30");
      assert.strictEqual((await chatRes.json()).code, "SERVICE_UNAVAILABLE");
    });

    // -------------------------------------------------------------------------
    // GROUP 3: Login Client-IP Extraction Hardening (Spoof vs Trusted Proxy)
    // -------------------------------------------------------------------------
    console.log("\n▶ GROUP 3: Login Client-IP Extraction & Anti-Spoofing Verification");

    await runTest("3.1 Spoofed X-Forwarded-For / X-Real-IP headers cannot bypass login limit or poison session IP when TRUST_PROXY is disabled", async () => {
      restoreEnv();
      const envObj = process.env as Record<string, string | undefined>;
      envObj.NODE_ENV = "test";
      delete envObj.TRUST_PROXY;

      const backend = createSharedMockUpstashBackend();
      resetRateLimiterInstance(
        new UpstashRedisRateLimiter({
          prefix: "cg:spoof",
          timeoutMs: 1000,
          limiterFactory: backend.factory,
        })
      );

      const email = `p9b.spoof.${crypto.randomUUID().slice(0, 8)}@${TEST_DOMAIN}`;
      const password = "StrongPassword@9B!";
      createdEmails.push(email);
      const pwHash = await hashPassword(password);

      const user = await prisma.user.create({
        data: {
          email,
          passwordHash: pwHash,
          firstName: "Spoof",
          lastName: "Check",
          role: UserRole.LOAN_APPLICANT,
          isActive: true,
          isEmailVerified: true,
        },
      });
      await prisma.applicant.create({
        data: {
          userId: user.id,
          email,
          firstName: "Spoof",
          lastName: "Check",
          employmentType: "SALARIED",
          monthlyNetIncome: 75000,
        },
      });

      // Valid login with forged x-forwarded-for must persist trusted fallback 127.0.0.1 in DB session
      const validLogin = await loginHandler(
        new Request(`${TEST_ORIGIN}/api/auth/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            origin: TEST_ORIGIN,
            "x-forwarded-for": "198.51.100.77",
            "x-real-ip": "203.0.113.88",
          },
          body: JSON.stringify({ email, password }),
        })
      );
      assert.strictEqual(validLogin.status, 200);
      const sessions = await prisma.userSession.findMany({ where: { userId: user.id } });
      assert.strictEqual(sessions.length, 1);
      assert.strictEqual(sessions[0].ipAddress, "127.0.0.1");

      // Rotating 9 more forged x-forwarded-for headers still hits same 127.0.0.1 bucket (limit=10)
      for (let i = 2; i <= 10; i++) {
        const res = await loginHandler(
          new Request(`${TEST_ORIGIN}/api/auth/login`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              origin: TEST_ORIGIN,
              "x-forwarded-for": `198.51.100.${i}`,
            },
            body: JSON.stringify({ email: `nonexistent.${i}@${TEST_DOMAIN}`, password }),
          })
        );
        assert.strictEqual(res.status, 401);
      }

      const blockedRes = await loginHandler(
        new Request(`${TEST_ORIGIN}/api/auth/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            origin: TEST_ORIGIN,
            "x-forwarded-for": "203.0.113.250",
          },
          body: JSON.stringify({ email: `nonexistent.11@${TEST_DOMAIN}`, password }),
        })
      );
      assert.strictEqual(blockedRes.status, 429);
      assert.ok(Number(blockedRes.headers.get("retry-after")) >= 1);
    });

    await runTest("3.2 TRUST_PROXY=true + TRUSTED_PROXY_HOPS=1 uses right-most verified hop and rejects forged chains to fallback IP", async () => {
      restoreEnv();
      const envObj = process.env as Record<string, string | undefined>;
      envObj.NODE_ENV = "test";
      envObj.TRUST_PROXY = "true";
      envObj.TRUSTED_PROXY_HOPS = "1";

      const backend = createSharedMockUpstashBackend();
      resetRateLimiterInstance(
        new UpstashRedisRateLimiter({
          prefix: "cg:proxy",
          timeoutMs: 1000,
          limiterFactory: backend.factory,
        })
      );

      const email = `p9b.proxy.${crypto.randomUUID().slice(0, 8)}@${TEST_DOMAIN}`;
      const password = "StrongPassword@9B!";
      createdEmails.push(email);
      const pwHash = await hashPassword(password);

      const user = await prisma.user.create({
        data: {
          email,
          passwordHash: pwHash,
          firstName: "Proxy",
          lastName: "Check",
          role: UserRole.LOAN_APPLICANT,
          isActive: true,
          isEmailVerified: true,
        },
      });

      // Right-most hop is 203.0.113.55 even when client prepends 10.9.9.9
      const res = await loginHandler(
        new Request(`${TEST_ORIGIN}/api/auth/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            origin: TEST_ORIGIN,
            "x-forwarded-for": "10.9.9.9, 203.0.113.55",
          },
          body: JSON.stringify({ email, password }),
        })
      );
      assert.strictEqual(res.status, 200);
      const sessions = await prisma.userSession.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: "desc" },
      });
      assert.strictEqual(sessions[0].ipAddress, "203.0.113.55");

      // Missing/invalid chain collapses safely to 127.0.0.1
      const badChainRes = await loginHandler(
        new Request(`${TEST_ORIGIN}/api/auth/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            origin: TEST_ORIGIN,
            "x-forwarded-for": "invalid-ip, 203.0.113.55",
          },
          body: JSON.stringify({ email, password }),
        })
      );
      assert.strictEqual(badChainRes.status, 200);
      const sessionsAfter = await prisma.userSession.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: "desc" },
      });
      assert.strictEqual(sessionsAfter[0].ipAddress, "127.0.0.1");
    });

    // -------------------------------------------------------------------------
    // GROUP 4: Endpoint-Level Distributed Limits, Namespaces & Regression
    // -------------------------------------------------------------------------
    console.log("\n▶ GROUP 4: Endpoint Rate Limits, Independent Namespaces & Regressions");

    await runTest("4.1 Enforces distributed limits across Register (10), Reset (10), Verify (15), Eligibility (30), and preserves independent namespaces", async () => {
      restoreEnv();
      const envObj = process.env as Record<string, string | undefined>;
      envObj.NODE_ENV = "test";
      envObj.TRUST_PROXY = "true";
      envObj.TRUSTED_PROXY_HOPS = "1";

      const backend = createSharedMockUpstashBackend();
      resetRateLimiterInstance(
        new UpstashRedisRateLimiter({
          prefix: "cg:routes",
          timeoutMs: 1000,
          limiterFactory: backend.factory,
        })
      );

      const clientIp = "198.51.100.44";

      // 1) Exhaust /api/auth/register IP limit (10)
      for (let i = 1; i <= 10; i++) {
        const res = await registerHandler(
          new Request(`${TEST_ORIGIN}/api/auth/register`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              origin: TEST_ORIGIN,
              "x-forwarded-for": clientIp,
            },
            // Fails validation quickly after rate-limit check so DB stays empty
            body: JSON.stringify({ email: "not-an-email" }),
          })
        );
        assert.strictEqual(res.status, 400);
      }
      const regBlocked = await registerHandler(
        new Request(`${TEST_ORIGIN}/api/auth/register`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            origin: TEST_ORIGIN,
            "x-forwarded-for": clientIp,
          },
          body: JSON.stringify({ email: "not-an-email" }),
        })
      );
      assert.strictEqual(regBlocked.status, 429);
      assert.ok(Number(regBlocked.headers.get("retry-after")) >= 1);

      // 2) Same IP MUST NOT be blocked on /api/auth/reset-password (independent namespace; limit=10)
      for (let i = 1; i <= 10; i++) {
        const res = await resetPasswordHandler(
          new Request(`${TEST_ORIGIN}/api/auth/reset-password`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              origin: TEST_ORIGIN,
              "x-forwarded-for": clientIp,
            },
            body: JSON.stringify({ token: "" }),
          })
        );
        assert.strictEqual(res.status, 400);
      }
      const resetBlocked = await resetPasswordHandler(
        new Request(`${TEST_ORIGIN}/api/auth/reset-password`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            origin: TEST_ORIGIN,
            "x-forwarded-for": clientIp,
          },
          body: JSON.stringify({ token: "" }),
        })
      );
      assert.strictEqual(resetBlocked.status, 429);
      assert.ok(Number(resetBlocked.headers.get("retry-after")) >= 1);

      // 3) Same IP MUST NOT be blocked on /api/auth/verify-email (independent namespace; limit=15)
      for (let i = 1; i <= 15; i++) {
        const res = await verifyEmailHandler(
          new Request(`${TEST_ORIGIN}/api/auth/verify-email`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              origin: TEST_ORIGIN,
              "x-forwarded-for": clientIp,
            },
            body: JSON.stringify({ token: "" }),
          })
        );
        assert.strictEqual(res.status, 400);
      }
      const verifyBlocked = await verifyEmailHandler(
        new Request(`${TEST_ORIGIN}/api/auth/verify-email`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            origin: TEST_ORIGIN,
            "x-forwarded-for": clientIp,
          },
          body: JSON.stringify({ token: "" }),
        })
      );
      assert.strictEqual(verifyBlocked.status, 429);
      assert.ok(Number(verifyBlocked.headers.get("retry-after")) >= 1);

      // 4) Same IP works normally on /api/eligibility (independent namespace; limit=30/min)
      for (let i = 1; i <= 30; i++) {
        const res = await eligibilityHandler(
          new Request(`${TEST_ORIGIN}/api/eligibility`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              origin: TEST_ORIGIN,
              "x-forwarded-for": clientIp,
            },
            body: JSON.stringify({}),
          })
        );
        assert.strictEqual(res.status, 400);
      }
      const eligBlocked = await eligibilityHandler(
        new Request(`${TEST_ORIGIN}/api/eligibility`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            origin: TEST_ORIGIN,
            "x-forwarded-for": clientIp,
          },
          body: JSON.stringify({}),
        })
      );
      assert.strictEqual(eligBlocked.status, 429);
      assert.ok(Number(eligBlocked.headers.get("retry-after")) >= 1);
    });

    await runTest("4.2 Authenticated /api/eligibility and /api/chat use isolated user buckets independent of IP exhaustion", async () => {
      restoreEnv();
      const envObj = process.env as Record<string, string | undefined>;
      envObj.NODE_ENV = "test";
      envObj.TRUST_PROXY = "true";
      envObj.TRUSTED_PROXY_HOPS = "1";
      envObj.AI_PROVIDER = "mock";
      envObj.CHAT_RATE_LIMIT_PER_MINUTE = "2";

      const backend = createSharedMockUpstashBackend();
      resetRateLimiterInstance(
        new UpstashRedisRateLimiter({
          prefix: "cg:userbucket",
          timeoutMs: 1000,
          limiterFactory: backend.factory,
        })
      );

      const email = `p9b.user.${crypto.randomUUID().slice(0, 8)}@${TEST_DOMAIN}`;
      createdEmails.push(email);
      const pwHash = await hashPassword("StrongPassword@9B!");
      const user = await prisma.user.create({
        data: {
          email,
          passwordHash: pwHash,
          firstName: "Bucket",
          lastName: "User",
          role: UserRole.LOAN_APPLICANT,
          isActive: true,
          isEmailVerified: true,
        },
      });
      await prisma.applicant.create({
        data: {
          userId: user.id,
          email,
          firstName: "Bucket",
          lastName: "User",
          employmentType: "SALARIED",
          monthlyNetIncome: 75000,
        },
      });

      const { rawToken } = await createDatabaseSession(user.id, { ipAddress: "127.0.0.1" });

      // Anonymous IP hits chat limit (2)
      for (let i = 1; i <= 2; i++) {
        const res = await chatHandler(
          new Request(`${TEST_ORIGIN}/api/chat`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              origin: TEST_ORIGIN,
              "x-forwarded-for": "198.51.100.77",
            },
            body: JSON.stringify({ message: "What personal loans do you offer?" }),
          })
        );
        assert.strictEqual(res.status, 200);
      }
      const anonBlocked = await chatHandler(
        new Request(`${TEST_ORIGIN}/api/chat`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            origin: TEST_ORIGIN,
            "x-forwarded-for": "198.51.100.77",
          },
          body: JSON.stringify({ message: "Hi again" }),
        })
      );
      assert.strictEqual(anonBlocked.status, 429);

      // Authenticated user on exact same IP uses chat:user:<id> bucket -> allowed cleanly
      const authedChatRes = await chatHandler(
        new Request(`${TEST_ORIGIN}/api/chat`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            origin: TEST_ORIGIN,
            "x-forwarded-for": "198.51.100.77",
            cookie: `${SESSION_COOKIE_NAME}=${rawToken}`,
          },
          body: JSON.stringify({ message: "Tell me about eligibility" }),
        })
      );
      assert.strictEqual(authedChatRes.status, 200);

      // Authenticated user on /api/eligibility uses eligibility:user:<id> bucket cleanly
      const authedEligRes = await eligibilityHandler(
        new Request(`${TEST_ORIGIN}/api/eligibility`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            origin: TEST_ORIGIN,
            "x-forwarded-for": "198.51.100.77",
            cookie: `${SESSION_COOKIE_NAME}=${rawToken}`,
          },
          body: JSON.stringify({}),
        })
      );
      // Fails schema validation (400), NOT 429
      assert.strictEqual(authedEligRes.status, 400);
    });

    console.log("\n================================================================================");
    console.log(`🏁 PHASE 9B RATE LIMITING SUMMARY: ${passed}/${total} Passed (100% SUCCESS)`);
    console.log("================================================================================");
  } finally {
    restoreEnv();
    await cleanupCreatedUsers();
    await prisma.$disconnect();
  }
}

runTests().catch((err) => {
  console.error("❌ Phase 9B Test Suite Failed:", err);
  process.exit(1);
});
