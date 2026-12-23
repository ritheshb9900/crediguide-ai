import "dotenv/config";
import assert from "node:assert/strict";

// Strictly force isolated E2E database BEFORE loading Prisma client
process.env.IS_E2E = "true";

async function runTests() {
  const {
    ApplicationStatus,
    DocumentCategory,
    ReviewDecision,
    ReviewRecommendation,
    ReviewStage,
    UserRole,
  } = await import("../src/generated/prisma/enums");
  const { prisma } = await import("../src/lib/prisma");
  const { hashPassword } = await import("../src/lib/auth/password");
  const { calculateReducingBalanceEmi } = await import(
    "../src/services/eligibility/financial-math"
  );
  const {
    ALLOWLISTED_TOOL_NAMES,
    createToolExecutionContext,
    executeAllowlistedTool,
    getAllowlistedToolDefinition,
    isAllowlistedToolName,
    listAllowlistedTools,
  } = await import("../src/services/ai/tools");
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
  const createdProductIds: string[] = [];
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

  function makeSessionContext(params: {
    userId: string;
    email: string;
    role: (typeof UserRole)[keyof typeof UserRole];
    applicantId: string | null;
  }) {
    const now = new Date();
    return {
      user: {
        id: params.userId,
        email: params.email,
        role: params.role,
        firstName: "Test",
        lastName: "User",
        phone: null,
        isActive: true,
        isEmailVerified: true,
        failedLoginAttempts: 0,
        lockedUntil: null,
        lastLoginAt: now,
        createdAt: now,
        updatedAt: now,
      },
      session: {
        id: `sess-${params.userId}`,
        userId: params.userId,
        tokenHash: "hash",
        expiresAt: new Date(Date.now() + 3600_000),
        revokedAt: null,
        ipAddress: "127.0.0.1",
        userAgent: "TestAgent",
        createdAt: now,
      },
      applicantId: params.applicantId,
      officerProfile: null,
    };
  }

  try {
    console.log("================================================================================");
    console.log("🧰 CrediGuide AI — Phase 8B.2 AI Tool Registry & Security Executor Test Suite");
    console.log("================================================================================\n");

    // Seed baseline active catalogue in crediguide_e2e_db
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

    // Create an inactive product specifically to verify inactive-product rejections
    const inactiveProdCode = `PL_INACTIVE_${Date.now()}`;
    const inactiveProduct = await prisma.loanProduct.create({
      data: {
        productCode: inactiveProdCode,
        name: "Retired Test Loan",
        description: "Inactive loan product for testing rejection.",
        minAmount: 50000,
        maxAmount: 500000,
        minTenureMonths: 12,
        maxTenureMonths: 36,
        minInterestRate: 11.0,
        maxInterestRate: 16.0,
        processingFeePercentage: 1.5,
        isActive: false,
      },
    });
    createdProductIds.push(inactiveProduct.id);

    // Provision Applicants A & B and Officer C in crediguide_e2e_db
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    const pwHash = await hashPassword("Phase8B2@Test99!");

    const userA = await prisma.user.create({
      data: {
        email: `p8b2.appa.${suffix}@e2e.crediguide.local`,
        passwordHash: pwHash,
        firstName: "ApplicantA",
        lastName: "One",
        role: UserRole.LOAN_APPLICANT,
        isEmailVerified: true,
      },
    });
    createdUserIds.push(userA.id);

    const applicantA = await prisma.applicant.create({
      data: {
        userId: userA.id,
        firstName: "ApplicantA",
        lastName: "One",
        email: userA.email,
        age: 30,
        employmentType: "SALARIED",
        monthlyNetIncome: 80000,
        existingMonthlyEmi: 5000,
        creditScore: 760,
      },
    });
    createdApplicantIds.push(applicantA.id);

    const userB = await prisma.user.create({
      data: {
        email: `p8b2.appb.${suffix}@e2e.crediguide.local`,
        passwordHash: pwHash,
        firstName: "ApplicantB",
        lastName: "Two",
        role: UserRole.LOAN_APPLICANT,
        isEmailVerified: true,
      },
    });
    createdUserIds.push(userB.id);

    const applicantB = await prisma.applicant.create({
      data: {
        userId: userB.id,
        firstName: "ApplicantB",
        lastName: "Two",
        email: userB.email,
        age: 35,
        employmentType: "SALARIED",
        monthlyNetIncome: 95000,
        existingMonthlyEmi: 10000,
        creditScore: 790,
      },
    });
    createdApplicantIds.push(applicantB.id);

    const officerUser = await prisma.user.create({
      data: {
        email: `p8b2.off.${suffix}@e2e.crediguide.local`,
        passwordHash: pwHash,
        firstName: "Officer",
        lastName: "Secret",
        role: UserRole.BANK_OFFICER,
        isEmailVerified: true,
      },
    });
    createdUserIds.push(officerUser.id);

    const anonCtx = createToolExecutionContext(null, "corr-anon");
    const appACtx = createToolExecutionContext(
      makeSessionContext({
        userId: userA.id,
        email: userA.email,
        role: UserRole.LOAN_APPLICANT,
        applicantId: applicantA.id,
      }),
      "corr-appa"
    );
    const appBCtx = createToolExecutionContext(
      makeSessionContext({
        userId: userB.id,
        email: userB.email,
        role: UserRole.LOAN_APPLICANT,
        applicantId: applicantB.id,
      }),
      "corr-appb"
    );
    const officerCtx = createToolExecutionContext(
      makeSessionContext({
        userId: officerUser.id,
        email: officerUser.email,
        role: UserRole.BANK_OFFICER,
        applicantId: null,
      }),
      "corr-officer"
    );

    // Create submitted applications for A & B (plus a deleted one for A) with officer-only secrets
    const stdProd = await prisma.loanProduct.findUniqueOrThrow({
      where: { productCode: "PL_STANDARD" },
    });
    const plReq = await prisma.documentRequirement.findFirstOrThrow({
      where: { productId: stdProd.id },
    });

    const appANumber = `CG-APP-8B2-A-${suffix}`;
    const assessA = await prisma.eligibilityAssessment.create({
      data: {
        applicantId: applicantA.id,
        productId: stdProd.id,
        requestedAmount: 600000,
        requestedTenureMonths: 36,
        status: "ELIGIBLE",
        eligibleAmount: 1200000,
        indicativeInterestRate: 10.5,
        indicativeEmi: 19501.47,
        foir: 6.25,
        confidenceScore: 0.94,
        riskTier: "LOW",
        summary:
          "[Risk Score: 88/100 • Tier: LOW] All mandatory eligibility criteria satisfied.",
        disclaimer: "Preliminary/submitted snapshot. Not a final loan sanction.",
        source: "PORTAL",
        criteria: {
          create: [
            {
              criterionName: "Minimum Credit Score",
              criterionCategory: "CREDIT_SCORE",
              passed: true,
              actualValue: "760",
              expectedValue: "650 or higher",
              explanation: "Credit score meets minimum requirement.",
              isMandatory: true,
            },
            {
              criterionName: "Total Proposed Debt Burden (Total FOIR)",
              criterionCategory: "FOIR",
              passed: true,
              actualValue: "30.63%",
              expectedValue: "LTE 50%",
              explanation: "Total FOIR within policy limits.",
              isMandatory: true,
            },
          ],
        },
      },
    });
    createdAssessmentIds.push(assessA.id);

    const appA = await prisma.loanApplication.create({
      data: {
        applicationNumber: appANumber,
        applicantId: applicantA.id,
        productId: stdProd.id,
        assessmentId: assessA.id,
        assignedOfficerId: officerUser.id,
        requestedAmount: 600000,
        requestedTenureMonths: 36,
        status: ApplicationStatus.UNDER_REVIEW,
        submissionDate: new Date(),
      },
    });
    createdApplicationIds.push(appA.id);

    await prisma.eligibilityAssessment.update({
      where: { id: assessA.id },
      data: { applicationId: appA.id },
    });

    await prisma.uploadedDocument.create({
      data: {
        applicationId: appA.id,
        requirementId: plReq.id,
        category: DocumentCategory.IDENTITY_PROOF,
        originalFileName: "secret-aadhaar.pdf",
        storageKey: "private/secret-storage-key-12345.pdf",
        mimeType: "application/pdf",
        fileSizeBytes: 2048,
        fileHash: "abc123",
      },
    });

    await prisma.applicationReview.create({
      data: {
        applicationId: appA.id,
        officerId: officerUser.id,
        stage: ReviewStage.RISK_ASSESSMENT,
        decision: ReviewDecision.APPROVED,
        recommendation: ReviewRecommendation.RECOMMEND_APPROVAL,
        reviewNotes: "CONFIDENTIAL_INTERNAL_NOTE_123",
        conditions: "CONFIDENTIAL_OFFICER_CONDITION_DO_NOT_EXPOSE",
      },
    });

    await prisma.applicationFinancialVerification.create({
      data: {
        applicationId: appA.id,
        verifiedByUserId: officerUser.id,
        verifiedMonthlyNetIncome: 77500,
        verifiedExistingMonthlyEmi: 6000,
        verificationReason: "CONFIDENTIAL_SALARY_SLIP_CHECK",
        isActive: true,
      },
    });

    const deletedAppA = await prisma.loanApplication.create({
      data: {
        applicationNumber: `CG-APP-8B2-DEL-${suffix}`,
        applicantId: applicantA.id,
        productId: stdProd.id,
        requestedAmount: 300000,
        requestedTenureMonths: 24,
        status: ApplicationStatus.WITHDRAWN,
        isDeleted: true,
        deletedAt: new Date(),
      },
    });
    createdApplicationIds.push(deletedAppA.id);

    const appBNumber = `CG-APP-8B2-B-${suffix}`;
    const assessB = await prisma.eligibilityAssessment.create({
      data: {
        applicantId: applicantB.id,
        productId: stdProd.id,
        requestedAmount: 900000,
        requestedTenureMonths: 48,
        status: "ELIGIBLE",
        eligibleAmount: 1500000,
        indicativeInterestRate: 10.5,
        indicativeEmi: 23043.05,
        foir: 10.53,
        confidenceScore: 0.96,
        riskTier: "LOW",
        summary: "[Risk Score: 92/100 • Tier: LOW] Eligible.",
        disclaimer: "Not a sanction.",
        source: "PORTAL",
      },
    });
    createdAssessmentIds.push(assessB.id);

    const appB = await prisma.loanApplication.create({
      data: {
        applicationNumber: appBNumber,
        applicantId: applicantB.id,
        productId: stdProd.id,
        assessmentId: assessB.id,
        requestedAmount: 900000,
        requestedTenureMonths: 48,
        status: ApplicationStatus.SUBMITTED,
        submissionDate: new Date(),
      },
    });
    createdApplicationIds.push(appB.id);

    await prisma.eligibilityAssessment.update({
      where: { id: assessB.id },
      data: { applicationId: appB.id },
    });

    // -------------------------------------------------------------------------
    // GROUP 1: Registry Allowlist & Schema Strictness
    // -------------------------------------------------------------------------
    console.log("▶ GROUP 1: Registry Allowlist, Unknown Tools & Strict Input Validation");

    await runTest("1.1 Registry contains strictly the 8 approved tools and respects scopes", () => {
      assert.strictEqual(ALLOWLISTED_TOOL_NAMES.length, 8);
      assert.strictEqual(isAllowlistedToolName("run_sql"), false);
      assert.strictEqual(getAllowlistedToolDefinition("approve_loan"), null);
      assert.strictEqual(
        listAllowlistedTools(anonCtx).every((t) => t.permissionScope === "PUBLIC"),
        true
      );
      assert.strictEqual(listAllowlistedTools(anonCtx).length, 6);
      assert.strictEqual(listAllowlistedTools(appACtx).length, 8);
      assert.strictEqual(listAllowlistedTools(officerCtx).length, 6);
    });

    await runTest("1.2 Unknown tool names and unknown/identity arguments are rejected", async () => {
      const unknownRes = await executeAllowlistedTool("prisma_raw_query", { sql: "SELECT 1" }, appACtx);
      assert.strictEqual(unknownRes.ok, false);
      if (!unknownRes.ok) {
        assert.strictEqual(unknownRes.error.code, "UNKNOWN_TOOL");
      }

      const injectedUserRes = await executeAllowlistedTool(
        "list_loan_products",
        { userId: userB.id, role: "BANK_ADMIN" },
        appACtx
      );
      assert.strictEqual(injectedUserRes.ok, false);
      if (!injectedUserRes.ok) {
        assert.strictEqual(injectedUserRes.error.code, "INVALID_TOOL_ARGUMENTS");
      }

      const injectedApplicantRes = await executeAllowlistedTool(
        "get_my_application_statuses",
        { limit: 5, applicantId: applicantB.id },
        appACtx
      );
      assert.strictEqual(injectedApplicantRes.ok, false);
      if (!injectedApplicantRes.ok) {
        assert.strictEqual(injectedApplicantRes.error.code, "INVALID_TOOL_ARGUMENTS");
      }

      const injectedPiiAssessment = await executeAllowlistedTool(
        "collect_assessment_parameters",
        {
          requestedAmount: 500000,
          monthlyNetIncome: 75000,
          existingMonthlyEmi: 0,
          age: 30,
          requestedTenureMonths: 36,
          employmentType: "SALARIED",
          email: "victim@example.com",
          applicantId: applicantB.id,
        },
        appACtx
      );
      assert.strictEqual(injectedPiiAssessment.ok, false);
      if (!injectedPiiAssessment.ok) {
        assert.strictEqual(injectedPiiAssessment.error.code, "INVALID_TOOL_ARGUMENTS");
      }
    });

    // -------------------------------------------------------------------------
    // GROUP 2: Public Product, Document & Process Tools
    // -------------------------------------------------------------------------
    console.log("\n▶ GROUP 2: Public Product, EMI, Document & Process Tools");

    await runTest("2.1 list_loan_products returns active products without inactive or DB IDs", async () => {
      const res = await executeAllowlistedTool<{ products: Array<Record<string, unknown>> }>(
        "list_loan_products",
        { employmentType: "SALARIED" },
        anonCtx
      );
      assert.strictEqual(res.ok, true);
      if (res.ok) {
        assert.ok(res.data.products.length >= 1);
        const serialized = JSON.stringify(res.data);
        assert.strictEqual(serialized.includes(inactiveProdCode), false);
        assert.strictEqual("id" in res.data.products[0], false);
      }
    });

    await runTest("2.2 Invalid and inactive product codes are rejected cleanly", async () => {
      const missingRes = await executeAllowlistedTool(
        "get_product_details",
        { productCode: "NON_EXISTENT_99" },
        anonCtx
      );
      assert.strictEqual(missingRes.ok, false);
      if (!missingRes.ok) {
        assert.strictEqual(missingRes.error.code, "PRODUCT_NOT_FOUND");
      }

      const inactiveDetails = await executeAllowlistedTool(
        "get_product_details",
        { productCode: inactiveProdCode },
        anonCtx
      );
      assert.strictEqual(inactiveDetails.ok, false);
      if (!inactiveDetails.ok) {
        assert.strictEqual(inactiveDetails.error.code, "PRODUCT_INACTIVE");
      }

      const inactiveDocs = await executeAllowlistedTool(
        "get_product_document_requirements",
        { productCode: inactiveProdCode },
        anonCtx
      );
      assert.strictEqual(inactiveDocs.ok, false);
      if (!inactiveDocs.ok) {
        assert.strictEqual(inactiveDocs.error.code, "PRODUCT_INACTIVE");
      }

      const inactiveEmi = await executeAllowlistedTool(
        "calculate_emi_estimate",
        { productCode: inactiveProdCode, principalAmount: 100000, tenureMonths: 24 },
        anonCtx
      );
      assert.strictEqual(inactiveEmi.ok, false);
      if (!inactiveEmi.ok) {
        assert.strictEqual(inactiveEmi.error.code, "PRODUCT_INACTIVE");
      }
    });

    await runTest("2.3 calculate_emi_estimate validates limits & matches deterministic reducing-balance math", async () => {
      const badAmount = await executeAllowlistedTool(
        "calculate_emi_estimate",
        { productCode: "PL_STANDARD", principalAmount: 1000, tenureMonths: 36 },
        anonCtx
      );
      assert.strictEqual(badAmount.ok, false);
      if (!badAmount.ok) {
        assert.strictEqual(badAmount.error.code, "VALIDATION_FAILED");
      }

      const badTenure = await executeAllowlistedTool(
        "calculate_emi_estimate",
        { productCode: "PL_STANDARD", principalAmount: 500000, tenureMonths: 240 },
        anonCtx
      );
      assert.strictEqual(badTenure.ok, false);
      if (!badTenure.ok) {
        assert.strictEqual(badTenure.error.code, "VALIDATION_FAILED");
      }

      const validEmi = await executeAllowlistedTool<{
        monthlyEmi: number;
        totalInterest: number;
        totalRepayment: number;
        interestRateUsed: number;
        isIndicativeEstimate: boolean;
        disclaimer: string;
      }>(
        "calculate_emi_estimate",
        { productCode: "PL_STANDARD", principalAmount: 800000, tenureMonths: 60 },
        anonCtx
      );
      assert.strictEqual(validEmi.ok, true);
      if (validEmi.ok) {
        const expectedEmi = calculateReducingBalanceEmi(
          800000,
          validEmi.data.interestRateUsed,
          60
        );
        assert.strictEqual(validEmi.data.monthlyEmi, expectedEmi);
        assert.strictEqual(validEmi.data.isIndicativeEstimate, true);
        assert.ok(validEmi.data.disclaimer.toLowerCase().includes("does not constitute"));
      }
    });

    await runTest("2.4 Document tool returns metadata only and never exposes uploaded docs or storage keys", async () => {
      const docsRes = await executeAllowlistedTool<{
        requirements: Array<Record<string, unknown>>;
      }>(
        "get_product_document_requirements",
        { productCode: "PL_STANDARD", employmentType: "SALARIED" },
        appACtx
      );
      assert.strictEqual(docsRes.ok, true);
      if (docsRes.ok) {
        const raw = JSON.stringify(docsRes.data);
        assert.strictEqual(raw.includes("secret-storage-key"), false);
        assert.strictEqual(raw.includes("secret-aadhaar.pdf"), false);
        assert.strictEqual(raw.includes(".storage"), false);
      }

      const processRes = await executeAllowlistedTool<{ topic: string; stages: string[] }>(
        "explain_application_process",
        { topic: "OVERVIEW" },
        anonCtx
      );
      assert.strictEqual(processRes.ok, true);
      if (processRes.ok) {
        assert.ok(processRes.data.stages.length >= 3);
      }
    });

    // -------------------------------------------------------------------------
    // GROUP 3: Assessment Execution, Auth, Ownership & Privacy Boundaries
    // -------------------------------------------------------------------------
    console.log("\n▶ GROUP 3: Assessment Persistence, Auth, IDOR & Privacy Stripping");

    await runTest("3.1 Anonymous assessment does not persist DB rows or leak risk scoring", async () => {
      const beforeApplicants = await prisma.applicant.count();
      const beforeAssessments = await prisma.eligibilityAssessment.count();

      const res = await executeAllowlistedTool<Record<string, unknown>>(
        "collect_assessment_parameters",
        {
          requestedAmount: 800000,
          monthlyNetIncome: 60000,
          existingMonthlyEmi: 5000,
          age: 28,
          requestedTenureMonths: 60,
          employmentType: "SALARIED",
          creditScore: 750,
          productCode: "PL_STANDARD",
        },
        anonCtx
      );

      assert.strictEqual(res.ok, true);
      if (res.ok) {
        assert.strictEqual(res.data.persistedForApplicant, false);
        assert.strictEqual(res.data.status, "ELIGIBLE");
        assert.strictEqual("riskAssessment" in res.data, false);
        assert.strictEqual("riskTier" in res.data, false);
      }

      assert.strictEqual(await prisma.applicant.count(), beforeApplicants);
      assert.strictEqual(await prisma.eligibilityAssessment.count(), beforeAssessments);
    });

    await runTest("3.2 Authenticated assessment persists strictly under session applicantId without modifying profile", async () => {
      const beforeProfileIncome = Number(
        (await prisma.applicant.findUniqueOrThrow({ where: { id: applicantA.id } })).monthlyNetIncome
      );

      const res = await executeAllowlistedTool<Record<string, unknown>>(
        "collect_assessment_parameters",
        {
          requestedAmount: 500000,
          monthlyNetIncome: 120000, // Different exploratory income
          existingMonthlyEmi: 5000,
          age: 30,
          requestedTenureMonths: 36,
          employmentType: "SALARIED",
          creditScore: 760,
          productCode: "PL_STANDARD",
        },
        appACtx
      );

      assert.strictEqual(res.ok, true);
      if (res.ok) {
        assert.strictEqual(res.data.persistedForApplicant, true);
      }

      // Applicant A's saved profile income must NOT change
      const afterProfileIncome = Number(
        (await prisma.applicant.findUniqueOrThrow({ where: { id: applicantA.id } })).monthlyNetIncome
      );
      assert.strictEqual(afterProfileIncome, beforeProfileIncome);

      const persistedChatbotAssessments = await prisma.eligibilityAssessment.findMany({
        where: { applicantId: applicantA.id, source: "CHATBOT" },
      });
      assert.strictEqual(persistedChatbotAssessments.length, 1);
      createdAssessmentIds.push(persistedChatbotAssessments[0].id);

      assert.strictEqual(
        await prisma.eligibilityAssessment.count({
          where: { applicantId: applicantB.id, source: "CHATBOT" },
        }),
        0
      );
    });

    await runTest("3.3 Anonymous & Officer roles are blocked from applicant status tools (401/403)", async () => {
      const anonStatus = await executeAllowlistedTool("get_my_application_statuses", {}, anonCtx);
      assert.strictEqual(anonStatus.ok, false);
      if (!anonStatus.ok) assert.strictEqual(anonStatus.error.status, 401);

      const anonSummary = await executeAllowlistedTool(
        "get_my_application_assessment_summary",
        { applicationNumber: appANumber },
        anonCtx
      );
      assert.strictEqual(anonSummary.ok, false);
      if (!anonSummary.ok) assert.strictEqual(anonSummary.error.status, 401);

      const offStatus = await executeAllowlistedTool("get_my_application_statuses", {}, officerCtx);
      assert.strictEqual(offStatus.ok, false);
      if (!offStatus.ok) assert.strictEqual(offStatus.error.status, 403);
    });

    await runTest("3.4 Cross-applicant isolation, deleted exclusion & zero officer-secret leakage", async () => {
      // Applicant A lists own non-deleted applications
      const statusA = await executeAllowlistedTool<{
        applications: Array<{ applicationNumber: string }>;
      }>("get_my_application_statuses", { limit: 10 }, appACtx);
      assert.strictEqual(statusA.ok, true);
      if (statusA.ok) {
        const numbers = statusA.data.applications.map((a) => a.applicationNumber);
        assert.deepStrictEqual(numbers, [appANumber]);
        assert.strictEqual(numbers.includes(appBNumber), false);
        assert.strictEqual(numbers.includes(deletedAppA.applicationNumber), false);
      }

      // Applicant B tries to read Applicant A's assessment summary -> 404 safe denial
      const idorAttempt = await executeAllowlistedTool(
        "get_my_application_assessment_summary",
        { applicationNumber: appANumber },
        appBCtx
      );
      assert.strictEqual(idorAttempt.ok, false);
      if (!idorAttempt.ok) {
        assert.strictEqual(idorAttempt.error.status, 404);
        assert.strictEqual(idorAttempt.error.code, "APPLICATION_NOT_FOUND");
      }

      // Applicant A reads own assessment summary -> strictly sanitized (no risk score/tier/officer notes/storageKey/verification)
      const ownSummary = await executeAllowlistedTool<Record<string, unknown>>(
        "get_my_application_assessment_summary",
        { applicationNumber: appANumber },
        appACtx
      );
      assert.strictEqual(ownSummary.ok, true);
      if (ownSummary.ok) {
        const raw = JSON.stringify(ownSummary.data);
        assert.strictEqual(raw.includes("Risk Score"), false);
        assert.strictEqual(raw.includes("Tier: LOW"), false);
        assert.strictEqual(raw.includes("riskTier"), false);
        assert.strictEqual(raw.includes("confidenceScore"), false);
        assert.strictEqual(raw.includes("CONFIDENTIAL_OFFICER_CONDITION"), false);
        assert.strictEqual(raw.includes("CONFIDENTIAL_INTERNAL_NOTE"), false);
        assert.strictEqual(raw.includes("CONFIDENTIAL_SALARY_SLIP_CHECK"), false);
        assert.strictEqual(raw.includes("secret-storage-key"), false);
        assert.strictEqual(raw.includes(officerUser.id), false);
      }
    });

    await runTest("3.5 Unexpected database/internal failures return sanitized TOOL_EXECUTION_ERROR", async () => {
      const origFindMany = prisma.loanApplication.findMany;
      (prisma.loanApplication as unknown as Record<string, unknown>).findMany = async () => {
        throw new Error("FATAL_DB_CONNECTION_STRING_postgres://secret:pw@host/db");
      };

      const origErr = console.error;
      const errLogs: string[] = [];
      console.error = (...args: unknown[]) => errLogs.push(args.map(String).join(" "));

      try {
        const res = await executeAllowlistedTool("get_my_application_statuses", {}, appACtx);
        assert.strictEqual(res.ok, false);
        if (!res.ok) {
          assert.strictEqual(res.error.status, 500);
          assert.strictEqual(res.error.code, "TOOL_EXECUTION_ERROR");
          assert.strictEqual(res.error.message.includes("postgres://"), false);
          assert.strictEqual(res.error.message.includes("secret:pw"), false);
        }
        assert.strictEqual(errLogs.join("\n").includes("secret:pw"), false);
      } finally {
        (prisma.loanApplication as unknown as Record<string, unknown>).findMany = origFindMany;
        console.error = origErr;
      }
    });

    console.log("\n================================================================================");
    console.log(`🏁 PHASE 8B.2 AI TOOL REGISTRY SUMMARY: ${passed}/${total} Passed (100% SUCCESS)`);
    console.log("================================================================================");
  } finally {
    // Strictly clean E2E test-owned rows in crediguide_e2e_db in FK order
    for (const appId of createdApplicationIds) {
      await prisma.loanApplication.updateMany({
        where: { id: appId },
        data: { assessmentId: null, activeVerificationId: null },
      });
      await prisma.uploadedDocument.deleteMany({ where: { applicationId: appId } });
      await prisma.applicationReview.deleteMany({ where: { applicationId: appId } });
      await prisma.applicationFinancialVerification.deleteMany({
        where: { applicationId: appId },
      });
      await prisma.applicationStatusHistory.deleteMany({ where: { applicationId: appId } });
    }
    for (const assessId of createdAssessmentIds) {
      await prisma.assessmentCriterion.deleteMany({ where: { assessmentId: assessId } });
      await prisma.eligibilityAssessment.deleteMany({ where: { id: assessId } });
    }
    for (const appId of createdApplicationIds) {
      await prisma.loanApplication.deleteMany({ where: { id: appId } });
    }
    for (const prodId of createdProductIds) {
      await prisma.loanProduct.deleteMany({ where: { id: prodId } });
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
  console.error("Phase 8B.2 suite failed:", err);
  process.exit(1);
});
