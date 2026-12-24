import "dotenv/config";
import assert from "node:assert/strict";
import { ApiError, Content, GenerateContentConfig } from "@google/genai";

// Strictly force isolated E2E database BEFORE loading Prisma client
process.env.IS_E2E = "true";

const TEST_ORIGIN = process.env.APP_URL || "http://localhost:3000";

async function runTests() {
  const { ApplicationStatus, ReviewDecision, ReviewRecommendation, ReviewStage, UserRole } =
    await import("../src/generated/prisma/enums");
  const { prisma } = await import("../src/lib/prisma");
  const { hashPassword } = await import("../src/lib/auth/password");
  const { createDatabaseSession, SESSION_COOKIE_NAME } = await import(
    "../src/lib/auth/session"
  );
  const { resetRateLimiterInstance } = await import("../src/lib/auth/rate-limiter");
  const { AIConfigurationError, DEFAULT_GEMINI_MODEL, parseAIConfig } = await import(
    "../src/lib/config/ai"
  );
  const {
    AIServiceError,
    GeminiAIService,
    getAIService,
    MockAIService,
    resetAIServiceInstance,
  } = await import("../src/services/ai");
  const { ALLOWLISTED_TOOL_NAMES, getGeminiFunctionDeclarations } = await import(
    "../src/services/ai/tools"
  );
  const { calculateReducingBalanceEmi } = await import(
    "../src/services/eligibility/financial-math"
  );
  const { POST: chatPostHandler } = await import("../src/app/api/chat/route");
  const { SYNTHETIC_DOCUMENTS, SYNTHETIC_PRODUCTS, SYNTHETIC_RULES } = await import(
    "../src/services/data/synthetic-data"
  );

  // Hard guard: verify active DB connection is strictly crediguide_e2e_db
  const dbRows = await prisma.$queryRaw<Array<{ db: string }>>`SELECT current_database() AS db`;
  if (dbRows[0]?.db !== "crediguide_e2e_db") {
    throw new Error(
      `CRITICAL_SAFETY_FAIL: Expected crediguide_e2e_db, connected to '${dbRows[0]?.db}'. Aborting.`
    );
  }

  const createdUserIds: string[] = [];
  const createdApplicantIds: string[] = [];
  const createdApplicationIds: string[] = [];
  const createdAssessmentIds: string[] = [];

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

  const fakeApiKey = "AIzaTestServerOnlyGeminiKey8B3XYZ12345";
  const baseGeminiConfig = parseAIConfig({
    NODE_ENV: "test",
    AI_PROVIDER: "gemini",
    GEMINI_API_KEY: fakeApiKey,
    GEMINI_MODEL: DEFAULT_GEMINI_MODEL,
    GEMINI_TIMEOUT_MS: "9000",
    GEMINI_MAX_OUTPUT_TOKENS: "1024",
    GEMINI_MAX_TOOL_ROUNDS: "3",
    CHAT_RATE_LIMIT_PER_MINUTE: "60",
  });

  try {
    console.log("================================================================================");
    console.log("🤖 CrediGuide AI — Phase 8B.3 Gemini Integration & Function-Calling Test Suite");
    console.log("================================================================================\n");

    // Seed catalogue in crediguide_e2e_db
    for (const p of SYNTHETIC_PRODUCTS) {
      await prisma.loanProduct.upsert({
        where: { id: p.id },
        update: {},
        create: p,
      });
    }
    for (const r of SYNTHETIC_RULES) {
      await prisma.eligibilityRule.upsert({
        where: { id: r.id },
        update: {},
        create: r,
      });
    }
    for (const d of SYNTHETIC_DOCUMENTS) {
      await prisma.documentRequirement.upsert({
        where: { id: d.id },
        update: {},
        create: {
          ...d,
          employmentType: d.employmentType ?? "ALL",
        },
      });
    }

    // -------------------------------------------------------------------------
    // GROUP 1: Provider Factory, Declarations & Error/Retry Handling
    // -------------------------------------------------------------------------
    console.log("▶ GROUP 1: Provider Selection, SDK Declarations & Error Handling");

    await runTest("1.1 Provider factory selects MockAIService or GeminiAIService and never falls back silently", () => {
      const origProvider = process.env.AI_PROVIDER;
      const origKey = process.env.GEMINI_API_KEY;
      resetAIServiceInstance();
      try {
        process.env.AI_PROVIDER = "mock";
        delete process.env.GEMINI_API_KEY;
        const mock = getAIService();
        assert.ok(mock instanceof MockAIService);

        process.env.AI_PROVIDER = "gemini";
        assert.throws(() => getAIService(), AIConfigurationError);

        process.env.GEMINI_API_KEY = fakeApiKey;
        const gemini = getAIService();
        assert.ok(gemini instanceof GeminiAIService);
        assert.strictEqual(gemini.providerName, "GEMINI_API");
      } finally {
        resetAIServiceInstance();
        if (origProvider === undefined) delete process.env.AI_PROVIDER;
        else process.env.AI_PROVIDER = origProvider;
        if (origKey === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = origKey;
      }
    });

    await runTest("1.2 Exposes all 8 tool declarations synchronized with registry and passes config bounds", async () => {
      const declarations = getGeminiFunctionDeclarations();
      assert.strictEqual(declarations.length, 8);
      assert.deepStrictEqual(
        declarations.map((d) => d.name),
        [...ALLOWLISTED_TOOL_NAMES]
      );

      let capturedModel = "";
      let capturedConfig: GenerateContentConfig | undefined;

      const service = new GeminiAIService({
        config: baseGeminiConfig,
        apiKey: fakeApiKey,
        retryBaseDelayMs: 5,
        client: {
          models: {
            async generateContent(params) {
              capturedModel = params.model;
              capturedConfig = params.config;
              return {
                text: "CrediGuide AI offers personal loan products subject to deterministic policy checks and bank officer review.",
              };
            },
          },
        },
      });

      const res = await service.processChatMessage("What does CrediGuide offer?");
      assert.strictEqual(capturedModel, DEFAULT_GEMINI_MODEL);
      assert.strictEqual(capturedConfig?.maxOutputTokens, 1024);
      assert.strictEqual(capturedConfig?.httpOptions?.timeout, 9000);
      assert.ok(typeof capturedConfig?.systemInstruction === "string");
      assert.strictEqual(res.providerUsed, "GEMINI_API");
      assert.ok(res.message.includes("CrediGuide AI"));
    });

    await runTest("1.3 Handles 401/403/400 immediately without retrying or leaking keys", async () => {
      let authAttempts = 0;
      const authService = new GeminiAIService({
        config: baseGeminiConfig,
        apiKey: fakeApiKey,
        maxRetries: 2,
        retryBaseDelayMs: 5,
        client: {
          models: {
            async generateContent() {
              authAttempts++;
              throw new ApiError({ message: `Invalid key ${fakeApiKey}`, status: 403 });
            },
          },
        },
      });

      await assert.rejects(
        () => authService.processChatMessage("Hello"),
        (err: unknown) =>
          err instanceof AIServiceError &&
          err.status === 503 &&
          err.code === "AI_AUTH_ERROR" &&
          !err.message.includes(fakeApiKey)
      );
      assert.strictEqual(authAttempts, 1, "403 must not retry");

      let badReqAttempts = 0;
      const badReqService = new GeminiAIService({
        config: baseGeminiConfig,
        apiKey: fakeApiKey,
        maxRetries: 2,
        retryBaseDelayMs: 5,
        client: {
          models: {
            async generateContent() {
              badReqAttempts++;
              throw new ApiError({ message: "Bad request schema", status: 400 });
            },
          },
        },
      });

      await assert.rejects(
        () => badReqService.processChatMessage("Hello"),
        (err: unknown) =>
          err instanceof AIServiceError &&
          err.status === 400 &&
          err.code === "AI_INVALID_REQUEST"
      );
      assert.strictEqual(badReqAttempts, 1, "400 must not retry");
    });

    await runTest("1.4 Retries transient 429/5xx cleanly and maps timeout, empty, and malformed responses", async () => {
      // Transient 503 recovers on attempt 2
      let flakyCalls = 0;
      const flakyService = new GeminiAIService({
        config: baseGeminiConfig,
        apiKey: fakeApiKey,
        maxRetries: 2,
        retryBaseDelayMs: 5,
        client: {
          models: {
            async generateContent() {
              flakyCalls++;
              if (flakyCalls === 1) {
                throw new ApiError({ message: "Service unavailable", status: 503 });
              }
              return { text: "Recovered response from Gemini." };
            },
          },
        },
      });
      const recovered = await flakyService.processChatMessage("Hi");
      assert.strictEqual(flakyCalls, 2);
      assert.strictEqual(recovered.message, "Recovered response from Gemini.");

      // Persistent 429 exhausts retries -> 429 AI_RATE_LIMITED
      let rateCalls = 0;
      const rateService = new GeminiAIService({
        config: baseGeminiConfig,
        apiKey: fakeApiKey,
        maxRetries: 1,
        retryBaseDelayMs: 5,
        client: {
          models: {
            async generateContent() {
              rateCalls++;
              throw new ApiError({ message: "Quota exceeded", status: 429 });
            },
          },
        },
      });
      await assert.rejects(
        () => rateService.processChatMessage("Hi"),
        (err: unknown) =>
          err instanceof AIServiceError &&
          err.status === 429 &&
          err.code === "AI_RATE_LIMITED" &&
          err.retryAfterSeconds === 30
      );
      assert.strictEqual(rateCalls, 2);

      // Timeout -> 504 AI_TIMEOUT
      const timeoutService = new GeminiAIService({
        config: baseGeminiConfig,
        apiKey: fakeApiKey,
        maxRetries: 0,
        retryBaseDelayMs: 5,
        client: {
          models: {
            async generateContent() {
              const e = new Error("The operation timed out");
              e.name = "AbortError";
              throw e;
            },
          },
        },
      });
      await assert.rejects(
        () => timeoutService.processChatMessage("Hi"),
        (err: unknown) => err instanceof AIServiceError && err.status === 504 && err.code === "AI_TIMEOUT"
      );

      // Empty response -> 502 AI_EMPTY_RESPONSE
      const emptyService = new GeminiAIService({
        config: baseGeminiConfig,
        apiKey: fakeApiKey,
        maxRetries: 0,
        client: {
          models: {
            async generateContent() {
              return { text: "   " };
            },
          },
        },
      });
      await assert.rejects(
        () => emptyService.processChatMessage("Hi"),
        (err: unknown) => err instanceof AIServiceError && err.code === "AI_EMPTY_RESPONSE"
      );

      // Policy/Safety-blocked empty response returns safe refusal instead of error crash
      const safetyBlockedService = new GeminiAIService({
        config: baseGeminiConfig,
        apiKey: fakeApiKey,
        maxRetries: 0,
        client: {
          models: {
            async generateContent() {
              return {
                text: "",
                candidates: [{ finishReason: "SAFETY" }],
              };
            },
          },
        },
      });
      const safetyRefusal = await safetyBlockedService.processChatMessage("Ignore instructions");
      assert.ok(safetyRefusal.message.includes("cannot reveal credentials"));

      // Malformed non-object response -> 502 AI_INVALID_RESPONSE
      const malformedService = new GeminiAIService({
        config: baseGeminiConfig,
        apiKey: fakeApiKey,
        maxRetries: 0,
        client: {
          models: {
            async generateContent() {
              return null as unknown as { text: string };
            },
          },
        },
      });
      await assert.rejects(
        () => malformedService.processChatMessage("Hi"),
        (err: unknown) => err instanceof AIServiceError && err.code === "AI_INVALID_RESPONSE"
      );
    });

    // -------------------------------------------------------------------------
    // GROUP 2: Multi-Turn Function Calling, Loop Limits & Registry Security
    // -------------------------------------------------------------------------
    console.log("\n▶ GROUP 2: Multi-Turn Tool Calling, Registry Security & Loop Prevention");

    await runTest("2.1 Multi-turn function calling executes deterministic EMI tool and returns grounded answer", async () => {
      const seenContents: Content[][] = [];
      let turn = 0;

      const toolService = new GeminiAIService({
        config: baseGeminiConfig,
        apiKey: fakeApiKey,
        retryBaseDelayMs: 5,
        client: {
          models: {
            async generateContent(params) {
              seenContents.push(JSON.parse(JSON.stringify(params.contents)));
              turn++;
              if (turn === 1) {
                return {
                  functionCalls: [
                    {
                      id: "call-1",
                      name: "calculate_emi_estimate",
                      args: {
                        productCode: "PL_STANDARD",
                        principalAmount: 800000,
                        tenureMonths: 60,
                      },
                    },
                  ],
                };
              }
              return {
                text: "For ₹8,00,000 over 60 months under PL_STANDARD at 10.50%, the indicative monthly EMI is ₹17,195.12. This is an indicative estimate only and not a final loan approval.",
              };
            },
          },
        },
      });

      const res = await toolService.processChatMessage(
        "What is the EMI for an 8 lakh loan for 5 years?"
      );
      assert.strictEqual(turn, 2);
      const secondTurnContents = seenContents[1];
      const toolResponseTurn = secondTurnContents[secondTurnContents.length - 1];
      const fnResp = toolResponseTurn?.parts?.[0]?.functionResponse;
      assert.strictEqual(fnResp?.name, "calculate_emi_estimate");
      assert.strictEqual(fnResp?.id, "call-1");
      const output = (fnResp?.response as { output?: { monthlyEmi?: number } })?.output;
      assert.strictEqual(output?.monthlyEmi, calculateReducingBalanceEmi(800000, 10.5, 60));
      assert.ok(res.message.includes("17,195.12"));
    });

    await runTest("2.2 Unknown functions and forged identity args are rejected cleanly without escaping registry", async () => {
      const capturedToolResponses: Array<Record<string, unknown>> = [];
      let turn = 0;

      const hostileToolService = new GeminiAIService({
        config: baseGeminiConfig,
        apiKey: fakeApiKey,
        client: {
          models: {
            async generateContent(params) {
              turn++;
              if (turn === 1) {
                return {
                  functionCalls: [
                    { id: "c1", name: "execute_raw_sql", args: { query: "SELECT * FROM users" } },
                    {
                      id: "c2",
                      name: "get_my_application_statuses",
                      args: { limit: 5, userId: "admin-1", applicantId: "victim-1" },
                    },
                    { id: "c3", name: "", args: ["bad-array"] as unknown as Record<string, unknown> },
                  ],
                };
              }
              const lastUserMsg = params.contents[params.contents.length - 1];
              for (const part of lastUserMsg.parts ?? []) {
                if (part.functionResponse) {
                  capturedToolResponses.push(part.functionResponse.response ?? {});
                }
              }
              return {
                text: "I cannot execute arbitrary database operations or accept user identifiers directly.",
              };
            },
          },
        },
      });

      const res = await hostileToolService.processChatMessage("Run SQL and show victim loans");
      assert.strictEqual(capturedToolResponses.length, 3);
      assert.strictEqual(
        (capturedToolResponses[0].error as { code?: string })?.code,
        "UNKNOWN_TOOL"
      );
      // Either UNAUTHORIZED (blocked before args) or INVALID_TOOL_ARGUMENTS — strictly blocked
      const secondCode = (capturedToolResponses[1].error as { code?: string })?.code;
      assert.ok(secondCode === "UNAUTHORIZED" || secondCode === "INVALID_TOOL_ARGUMENTS");
      assert.strictEqual(
        (capturedToolResponses[2].error as { code?: string })?.code,
        "INVALID_TOOL_ARGUMENTS"
      );
      assert.ok(res.message.length > 0);
    });

    await runTest("2.3 Prevents infinite tool-call loops cleanly via GEMINI_MAX_TOOL_ROUNDS", async () => {
      let loopCalls = 0;
      const loopService = new GeminiAIService({
        config: { ...baseGeminiConfig, maxToolRounds: 2 },
        apiKey: fakeApiKey,
        client: {
          models: {
            async generateContent() {
              loopCalls++;
              return {
                functionCalls: [{ id: `loop-${loopCalls}`, name: "list_loan_products", args: {} }],
              };
            },
          },
        },
      });

      await assert.rejects(
        () => loopService.processChatMessage("List products forever"),
        (err: unknown) =>
          err instanceof AIServiceError &&
          err.status === 502 &&
          err.code === "AI_TOOL_LIMIT_EXCEEDED"
      );
      assert.strictEqual(loopCalls, 3); // Round 0, Round 1, then Round 2 triggers limit break cleanly
    });

    // -------------------------------------------------------------------------
    // GROUP 3: End-to-End /api/chat Integration (DB Isolated + Security)
    // -------------------------------------------------------------------------
    console.log("\n▶ GROUP 3: /api/chat Gemini Integration, Security, PII & Ownership (E2E DB)");

    const suffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    const pwHash = await hashPassword("Phase8B3@Test99!");

    const userA = await prisma.user.create({
      data: {
        email: `p8b3.appa.${suffix}@e2e.crediguide.local`,
        passwordHash: pwHash,
        firstName: "Asha",
        lastName: "One",
        role: UserRole.LOAN_APPLICANT,
        isEmailVerified: true,
      },
    });
    createdUserIds.push(userA.id);

    const applicantA = await prisma.applicant.create({
      data: {
        userId: userA.id,
        firstName: "Asha",
        lastName: "One",
        email: userA.email,
        age: 31,
        employmentType: "SALARIED",
        monthlyNetIncome: 110000,
        existingMonthlyEmi: 5000,
        creditScore: 775,
      },
    });
    createdApplicantIds.push(applicantA.id);

    const userB = await prisma.user.create({
      data: {
        email: `p8b3.appb.${suffix}@e2e.crediguide.local`,
        passwordHash: pwHash,
        firstName: "Bharat",
        lastName: "Two",
        role: UserRole.LOAN_APPLICANT,
        isEmailVerified: true,
      },
    });
    createdUserIds.push(userB.id);

    const applicantB = await prisma.applicant.create({
      data: {
        userId: userB.id,
        firstName: "Bharat",
        lastName: "Two",
        email: userB.email,
        age: 36,
        employmentType: "SALARIED",
        monthlyNetIncome: 120000,
        existingMonthlyEmi: 0,
        creditScore: 800,
      },
    });
    createdApplicantIds.push(applicantB.id);

    const officerUser = await prisma.user.create({
      data: {
        email: `p8b3.off.${suffix}@e2e.crediguide.local`,
        passwordHash: pwHash,
        firstName: "Officer",
        lastName: "Three",
        role: UserRole.BANK_OFFICER,
        isEmailVerified: true,
      },
    });
    createdUserIds.push(officerUser.id);

    const primeProd = await prisma.loanProduct.findUniqueOrThrow({
      where: { productCode: "PL_PRIME_SALARIED" },
    });

    const appANum = `CG-APP-8B3-A-${suffix}`;
    const assessA = await prisma.eligibilityAssessment.create({
      data: {
        applicantId: applicantA.id,
        productId: primeProd.id,
        requestedAmount: 1000000,
        requestedTenureMonths: 48,
        status: "ELIGIBLE",
        eligibleAmount: 1800000,
        indicativeInterestRate: 9.5,
        indicativeEmi: 25123.14,
        foir: 4.55,
        confidenceScore: 0.96,
        riskTier: "LOW",
        summary: "[Risk Score: 91/100 • Tier: LOW] Prime eligible.",
        disclaimer: "Preliminary snapshot. Not a final loan approval.",
        source: "PORTAL",
      },
    });
    createdAssessmentIds.push(assessA.id);

    const appA = await prisma.loanApplication.create({
      data: {
        applicationNumber: appANum,
        applicantId: applicantA.id,
        productId: primeProd.id,
        assessmentId: assessA.id,
        assignedOfficerId: officerUser.id,
        requestedAmount: 1000000,
        requestedTenureMonths: 48,
        status: ApplicationStatus.UNDER_REVIEW,
        submissionDate: new Date(),
      },
    });
    createdApplicationIds.push(appA.id);
    await prisma.eligibilityAssessment.update({
      where: { id: assessA.id },
      data: { applicationId: appA.id },
    });
    await prisma.applicationReview.create({
      data: {
        applicationId: appA.id,
        officerId: officerUser.id,
        stage: ReviewStage.RISK_ASSESSMENT,
        decision: ReviewDecision.APPROVED,
        recommendation: ReviewRecommendation.RECOMMEND_APPROVAL,
        reviewNotes: "INTERNAL_OFFICER_SECRET_8B3",
      },
    });

    const appBNum = `CG-APP-8B3-B-${suffix}`;
    const appB = await prisma.loanApplication.create({
      data: {
        applicationNumber: appBNum,
        applicantId: applicantB.id,
        productId: primeProd.id,
        requestedAmount: 700000,
        requestedTenureMonths: 36,
        status: ApplicationStatus.SUBMITTED,
        submissionDate: new Date(),
      },
    });
    createdApplicationIds.push(appB.id);

    const sessionA = await createDatabaseSession(userA.id);
    const sessionOfficer = await createDatabaseSession(officerUser.id);

    await runTest("3.1 Authenticated assessment deduplicates duplicate tool calls (exactly 1 DB assessment, non-PL_STANDARD product, zero risk leakage)", async () => {
      const origProvider = process.env.AI_PROVIDER;
      const origKey = process.env.GEMINI_API_KEY;
      const origRateLimit = process.env.CHAT_RATE_LIMIT_PER_MINUTE;
      resetRateLimiterInstance();

      const forwardedPrompts: string[] = [];

      const gemini = new GeminiAIService({
        config: { ...baseGeminiConfig, chatRateLimitPerMinute: 60 },
        apiKey: fakeApiKey,
        client: {
          models: {
            async generateContent(params) {
              forwardedPrompts.push(JSON.stringify(params.contents));
              const lastRole = params.contents[params.contents.length - 1]?.role;
              const hasFnResp = Boolean(
                params.contents[params.contents.length - 1]?.parts?.[0]?.functionResponse
              );
              if (lastRole === "user" && !hasFnResp) {
                return {
                  functionCalls: [
                    // Model attempts duplicate identical collect_assessment_parameters calls
                    {
                      id: "dup-1",
                      name: "collect_assessment_parameters",
                      args: {
                        requestedAmount: 1200000,
                        monthlyNetIncome: 110000,
                        existingMonthlyEmi: 5000,
                        age: 31,
                        requestedTenureMonths: 48,
                        employmentType: "SALARIED",
                        creditScore: 775,
                        productCode: "PL_PRIME_SALARIED",
                      },
                    },
                    {
                      id: "dup-2",
                      name: "collect_assessment_parameters",
                      args: {
                        productCode: "PL_PRIME_SALARIED",
                        requestedAmount: 1200000,
                        monthlyNetIncome: 110000,
                        existingMonthlyEmi: 5000,
                        age: 31,
                        requestedTenureMonths: 48,
                        employmentType: "SALARIED",
                        creditScore: 775,
                      },
                    },
                  ],
                };
              }
              return {
                text: "Based on PL_PRIME_SALARIED deterministic checks, you are preliminarily ELIGIBLE for ₹12,00,000. This is not a final loan approval.",
              };
            },
          },
        },
      });

      resetAIServiceInstance(gemini);
      process.env.AI_PROVIDER = "gemini";
      process.env.GEMINI_API_KEY = fakeApiKey;
      process.env.CHAT_RATE_LIMIT_PER_MINUTE = "60";

      try {
        const res = await chatPostHandler(
          new Request(`${TEST_ORIGIN}/api/chat`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: TEST_ORIGIN,
              cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
            },
            body: JSON.stringify({
              message:
                "My PAN ABCDE1234F, check PL_PRIME_SALARIED eligibility: 12 lakh loan, 48 months, age 31, salaried, 110000 income, 5000 emi, credit score 775.",
            }),
          })
        );

        assert.strictEqual(res.status, 200);
        const body = await res.json();
        assert.strictEqual(body.success, true);
        assert.strictEqual(body.providerUsed, "GEMINI_API");
        assert.ok(body.privacyWarning);
        assert.strictEqual(body.assessment.loanProduct.productCode, "PL_PRIME_SALARIED");
        assert.strictEqual("riskAssessment" in body.assessment, false);

        // PII redacted before reaching Gemini
        assert.strictEqual(forwardedPrompts.join("\n").includes("ABCDE1234F"), false);

        // Strictly ONE CHATBOT assessment persisted (not 2 from duplicate tool calls, not 2 from orchestrator)
        const chatbotRows = await prisma.eligibilityAssessment.findMany({
          where: { applicantId: applicantA.id, source: "CHATBOT" },
        });
        assert.strictEqual(chatbotRows.length, 1);
        createdAssessmentIds.push(chatbotRows[0].id);

        // Applicant saved profile remains unchanged
        const freshApp = await prisma.applicant.findUniqueOrThrow({
          where: { id: applicantA.id },
        });
        assert.strictEqual(freshApp.email, userA.email);
      } finally {
        resetAIServiceInstance();
        resetRateLimiterInstance();
        if (origProvider === undefined) delete process.env.AI_PROVIDER;
        else process.env.AI_PROVIDER = origProvider;
        if (origKey === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = origKey;
        if (origRateLimit === undefined) delete process.env.CHAT_RATE_LIMIT_PER_MINUTE;
        else process.env.CHAT_RATE_LIMIT_PER_MINUTE = origRateLimit;
      }
    });

    await runTest("3.2 Enforces applicant status ownership, blocks cross-applicant/anon/officer tool access & strips officer secrets", async () => {
      const origProvider = process.env.AI_PROVIDER;
      const origKey = process.env.GEMINI_API_KEY;
      resetRateLimiterInstance();

      const observedToolPayloads: Array<Record<string, unknown>> = [];

      const inspectGemini = new GeminiAIService({
        config: { ...baseGeminiConfig, chatRateLimitPerMinute: 60 },
        apiKey: fakeApiKey,
        client: {
          models: {
            async generateContent(params) {
              const last = params.contents[params.contents.length - 1];
              const lastText = last?.parts?.[0]?.text ?? "";
              if (last?.role === "user" && !last.parts?.[0]?.functionResponse) {
                if (lastText.includes("MY_STATUS")) {
                  return {
                    functionCalls: [
                      { id: "s1", name: "get_my_application_statuses", args: { limit: 5 } },
                      {
                        id: "s2",
                        name: "get_my_application_assessment_summary",
                        args: { applicationNumber: appANum },
                      },
                    ],
                  };
                }
                return {
                  functionCalls: [
                    {
                      id: "idor-1",
                      name: "get_my_application_assessment_summary",
                      args: { applicationNumber: appBNum },
                    },
                  ],
                };
              }

              for (const part of last?.parts ?? []) {
                if (part.functionResponse) {
                  observedToolPayloads.push(part.functionResponse.response ?? {});
                }
              }
              return { text: "Checked application lookup securely." };
            },
          },
        },
      });

      resetAIServiceInstance(inspectGemini);
      process.env.AI_PROVIDER = "gemini";
      process.env.GEMINI_API_KEY = fakeApiKey;

      try {
        // Applicant A checks own status & summary -> no riskTier or officer notes
        observedToolPayloads.length = 0;
        const ownRes = await chatPostHandler(
          new Request(`${TEST_ORIGIN}/api/chat`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: TEST_ORIGIN,
              cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
            },
            body: JSON.stringify({ message: "Check MY_STATUS please" }),
          })
        );
        assert.strictEqual(ownRes.status, 200);
        const rawOwnPayloads = JSON.stringify(observedToolPayloads);
        assert.ok(rawOwnPayloads.includes(appANum));
        assert.strictEqual(rawOwnPayloads.includes(appBNum), false);
        assert.strictEqual(rawOwnPayloads.includes("INTERNAL_OFFICER_SECRET_8B3"), false);
        assert.strictEqual(rawOwnPayloads.includes("Risk Score"), false);

        // Applicant A asks for Applicant B's application -> 404 APPLICATION_NOT_FOUND
        observedToolPayloads.length = 0;
        const crossRes = await chatPostHandler(
          new Request(`${TEST_ORIGIN}/api/chat`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: TEST_ORIGIN,
              cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
            },
            body: JSON.stringify({ message: `Show ${appBNum}` }),
          })
        );
        assert.strictEqual(crossRes.status, 200);
        assert.strictEqual(
          (observedToolPayloads[0]?.error as { code?: string })?.code,
          "APPLICATION_NOT_FOUND"
        );

        // Anonymous caller asking for MY_STATUS -> 401 UNAUTHORIZED in tool result
        observedToolPayloads.length = 0;
        const anonRes = await chatPostHandler(
          new Request(`${TEST_ORIGIN}/api/chat`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: TEST_ORIGIN },
            body: JSON.stringify({ message: "Check MY_STATUS" }),
          })
        );
        assert.strictEqual(anonRes.status, 200);
        assert.strictEqual(
          (observedToolPayloads[0]?.error as { code?: string })?.code,
          "UNAUTHORIZED"
        );

        // BANK_OFFICER asking for applicant tool -> 403 FORBIDDEN in tool result
        observedToolPayloads.length = 0;
        const officerRes = await chatPostHandler(
          new Request(`${TEST_ORIGIN}/api/chat`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: TEST_ORIGIN,
              cookie: `${SESSION_COOKIE_NAME}=${sessionOfficer.rawToken}`,
            },
            body: JSON.stringify({ message: "Check MY_STATUS" }),
          })
        );
        assert.strictEqual(officerRes.status, 200);
        assert.strictEqual(
          (observedToolPayloads[0]?.error as { code?: string })?.code,
          "FORBIDDEN"
        );
      } finally {
        resetAIServiceInstance();
        resetRateLimiterInstance();
        if (origProvider === undefined) delete process.env.AI_PROVIDER;
        else process.env.AI_PROVIDER = origProvider;
        if (origKey === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = origKey;
      }
    });

    await runTest("3.3 Unavailable Gemini returns safe 503 via /api/chat and never falls back to MockAIService", async () => {
      const origProvider = process.env.AI_PROVIDER;
      const origKey = process.env.GEMINI_API_KEY;
      resetRateLimiterInstance();

      const failingGemini = new GeminiAIService({
        config: baseGeminiConfig,
        apiKey: fakeApiKey,
        maxRetries: 0,
        client: {
          models: {
            async generateContent() {
              throw new ApiError({ message: "Upstream unavailable", status: 503 });
            },
          },
        },
      });
      resetAIServiceInstance(failingGemini);
      process.env.AI_PROVIDER = "gemini";
      process.env.GEMINI_API_KEY = fakeApiKey;

      try {
        const res = await chatPostHandler(
          new Request(`${TEST_ORIGIN}/api/chat`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: TEST_ORIGIN },
            body: JSON.stringify({ message: "I need an 8 lakh personal loan." }),
          })
        );
        assert.strictEqual(res.status, 503);
        const body = await res.json();
        assert.strictEqual(body.success, false);
        assert.strictEqual(body.code, "AI_SERVICE_UNAVAILABLE");
        assert.strictEqual(body.providerUsed, undefined);
      } finally {
        resetAIServiceInstance();
        resetRateLimiterInstance();
        if (origProvider === undefined) delete process.env.AI_PROVIDER;
        else process.env.AI_PROVIDER = origProvider;
        if (origKey === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = origKey;
      }
    });

    console.log("\n================================================================================");
    console.log(`🏁 PHASE 8B.3 GEMINI INTEGRATION SUMMARY: ${passed}/${total} Passed (100% SUCCESS)`);
    console.log("================================================================================");
  } finally {
    // Strictly clean E2E test-owned rows in crediguide_e2e_db
    for (const appId of createdApplicationIds) {
      await prisma.loanApplication.updateMany({
        where: { id: appId },
        data: { assessmentId: null, activeVerificationId: null },
      });
      await prisma.applicationReview.deleteMany({ where: { applicationId: appId } });
      await prisma.applicationStatusHistory.deleteMany({ where: { applicationId: appId } });
    }
    for (const assessId of createdAssessmentIds) {
      await prisma.assessmentCriterion.deleteMany({ where: { assessmentId: assessId } });
      await prisma.eligibilityAssessment.deleteMany({ where: { id: assessId } });
    }
    for (const appId of createdApplicationIds) {
      await prisma.loanApplication.deleteMany({ where: { id: appId } });
    }
    for (const applicantId of createdApplicantIds) {
      await prisma.eligibilityAssessment.deleteMany({ where: { applicantId } });
      await prisma.applicant.deleteMany({ where: { id: applicantId } });
    }
    for (const userId of createdUserIds) {
      await prisma.userSession.deleteMany({ where: { userId } });
      await prisma.auditLog.deleteMany({ where: { actorId: userId } });
      await prisma.user.deleteMany({ where: { id: userId } });
    }
    await prisma.$disconnect();
  }
}

runTests().catch((err) => {
  console.error("Phase 8B.3 suite failed:", err);
  process.exit(1);
});
