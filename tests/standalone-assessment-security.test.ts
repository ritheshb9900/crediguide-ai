import "dotenv/config";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

// Strictly force E2E isolated database BEFORE loading Prisma client
process.env.IS_E2E = "true";

const TEST_ORIGIN = process.env.APP_URL || "http://localhost:3000";
const TEST_STORAGE_ROOT = path.resolve(process.cwd(), ".storage", "e2e-documents");

async function runTests() {
  const { Prisma } = await import("../src/generated/prisma/client");
  const { ApplicationStatus, UserRole } = await import("../src/generated/prisma/enums");
  const { prisma } = await import("../src/lib/prisma");
  const { hashPassword } = await import("../src/lib/auth/password");
  const { createDatabaseSession, SESSION_COOKIE_NAME } = await import("../src/lib/auth/session");
  const { PrismaLoanDataProvider } = await import("../src/services/data/prisma-adapter");
  const { SyntheticLoanDataProvider } = await import("../src/services/data/synthetic-adapter");
  const { assessLoanEligibility, EligibilityServiceError } = await import(
    "../src/services/eligibility"
  );
  const { POST: eligibilityPostHandler } = await import(
    "../src/app/api/eligibility/route"
  );
  const { POST: chatPostHandler } = await import("../src/app/api/chat/route");
  const {
    createDraftApplication,
    previewApplicationEligibility,
    submitLoanApplication,
    uploadApplicationDocument,
  } = await import("../src/lib/applicant/applications-server");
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

  const originalStorageEnv = process.env.DOCUMENT_STORAGE_ROOT;
  process.env.DOCUMENT_STORAGE_ROOT = TEST_STORAGE_ROOT;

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
      console.error(err);
      process.exitCode = 1;
    }
  }

  try {
    // Ensure baseline catalog exists idempotently in crediguide_e2e_db
    for (const p of SYNTHETIC_PRODUCTS) {
      await prisma.loanProduct.upsert({
        where: { id: p.id },
        update: {},
        create: {
          id: p.id,
          productCode: p.productCode,
          name: p.name,
          description: p.description,
          minAmount: new Prisma.Decimal(p.minAmount.toFixed(2)),
          maxAmount: new Prisma.Decimal(p.maxAmount.toFixed(2)),
          minTenureMonths: p.minTenureMonths,
          maxTenureMonths: p.maxTenureMonths,
          minInterestRate: new Prisma.Decimal(p.minInterestRate.toFixed(2)),
          maxInterestRate: new Prisma.Decimal(p.maxInterestRate.toFixed(2)),
          processingFeePercentage: new Prisma.Decimal(p.processingFeePercentage.toFixed(2)),
          isActive: p.isActive,
        },
      });
    }
    for (const r of SYNTHETIC_RULES) {
      await prisma.eligibilityRule.upsert({
        where: { id: r.id },
        update: {},
        create: {
          id: r.id,
          productId: r.productId,
          ruleCode: r.ruleCode,
          name: r.name,
          description: r.description,
          category: r.category,
          operator: r.operator,
          thresholdValue: r.thresholdValue,
          weight: r.weight,
          isMandatory: r.isMandatory,
          errorMessage: r.errorMessage,
          isActive: r.isActive,
        },
      });
    }
    for (const d of SYNTHETIC_DOCUMENTS) {
      await prisma.documentRequirement.upsert({
        where: { id: d.id },
        update: {},
        create: {
          id: d.id,
          productId: d.productId,
          documentType: d.documentType,
          name: d.name,
          description: d.description,
          isMandatory: d.isMandatory,
          employmentType: d.employmentType,
        },
      });
    }

    const pwHash = await hashPassword("Phase5ATestPass!2026");
    const ts = Date.now();

    // Victim Applicant (whose email an attacker will try to hijack)
    const victimEmail = `phase5a.victim.${ts}@cg-test-domain.org`;
    const victimUser = await prisma.user.create({
      data: {
        email: victimEmail,
        passwordHash: pwHash,
        role: UserRole.LOAN_APPLICANT,
        firstName: "Victim",
        lastName: "Borrower",
        phone: "9876543210",
        isActive: true,
        isEmailVerified: true,
      },
    });
    createdUserIds.push(victimUser.id);
    const victimApplicant = await prisma.applicant.create({
      data: {
        userId: victimUser.id,
        firstName: "Victim",
        lastName: "Borrower",
        email: victimEmail,
        phone: "9876543210",
        age: 34,
        dateOfBirth: new Date("1992-05-10"),
        employmentType: "SALARIED",
        employerName: "Protected Corp",
        monthlyNetIncome: new Prisma.Decimal("85000.00"),
        existingMonthlyEmi: new Prisma.Decimal("5000.00"),
        creditScore: 760,
        city: "Bengaluru",
        state: "Karnataka",
        pincode: "560001",
        residenceType: "OWNED",
        workExperienceYears: 8,
      },
    });
    createdApplicantIds.push(victimApplicant.id);

    // Authenticated Applicant A (different user)
    const appAEmail = `phase5a.appA.${ts}@cg-test-domain.org`;
    const appAUser = await prisma.user.create({
      data: {
        email: appAEmail,
        passwordHash: pwHash,
        role: UserRole.LOAN_APPLICANT,
        firstName: "Applicant",
        lastName: "Alpha",
        phone: "9876543211",
        isActive: true,
        isEmailVerified: true,
      },
    });
    createdUserIds.push(appAUser.id);
    const appAApplicant = await prisma.applicant.create({
      data: {
        userId: appAUser.id,
        firstName: "Applicant",
        lastName: "Alpha",
        email: appAEmail,
        phone: "9876543211",
        age: 29,
        dateOfBirth: new Date("1997-02-15"),
        employmentType: "SALARIED",
        employerName: "Alpha Tech",
        monthlyNetIncome: new Prisma.Decimal("70000.00"),
        existingMonthlyEmi: new Prisma.Decimal("0.00"),
        creditScore: 740,
        city: "Pune",
        state: "Maharashtra",
        pincode: "411001",
        residenceType: "RENTED",
        workExperienceYears: 5,
      },
    });
    createdApplicantIds.push(appAApplicant.id);

    // Officer User (for non-applicant role check)
    const offEmail = `phase5a.officer.${ts}@cg-test-domain.org`;
    const offUser = await prisma.user.create({
      data: {
        email: offEmail,
        passwordHash: pwHash,
        role: UserRole.BANK_OFFICER,
        firstName: "Officer",
        lastName: "One",
        isActive: true,
        isEmailVerified: true,
      },
    });
    createdUserIds.push(offUser.id);

    const appASession = await createDatabaseSession(appAUser.id, {
      ipAddress: "127.0.0.1",
      userAgent: "Phase5ATest",
    });
    const offSession = await createDatabaseSession(offUser.id, {
      ipAddress: "127.0.0.1",
      userAgent: "Phase5ATest",
    });

    // Inactive Loan Product
    const inactiveProduct = await prisma.loanProduct.create({
      data: {
        productCode: `PL_INACTIVE_${String(ts).slice(-6)}`,
        name: "Retired Personal Loan",
        description: "Deactivated loan product that must never be assessed or submitted.",
        minAmount: new Prisma.Decimal("50000.00"),
        maxAmount: new Prisma.Decimal("500000.00"),
        minTenureMonths: 12,
        maxTenureMonths: 36,
        minInterestRate: new Prisma.Decimal("11.00"),
        maxInterestRate: new Prisma.Decimal("15.00"),
        processingFeePercentage: new Prisma.Decimal("1.00"),
        isActive: false,
      },
    });
    createdProductIds.push(inactiveProduct.id);

    console.log("================================================================================");
    console.log("🛡️ CrediGuide AI — Phase 5A: Standalone Assessment Security Regression Suite");
    console.log("================================================================================");

    await runTest("1. Anonymous POST /api/eligibility calculates cleanly without overwriting existing Applicant", async () => {
      const beforeAssessCount = await prisma.eligibilityAssessment.count({
        where: { applicantId: victimApplicant.id },
      });

      const res = await eligibilityPostHandler(
        new Request(`${TEST_ORIGIN}/api/eligibility`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            applicant: {
              firstName: "Attacker",
              lastName: "Override",
              email: victimEmail,
              phone: "9999999999",
              age: 22,
              employmentType: "SELF_EMPLOYED",
              monthlyNetIncome: 1500000,
              existingMonthlyEmi: 95000,
              creditScore: 350,
            },
            requestedAmount: 500000,
            requestedTenureMonths: 36,
            productCode: "PL_STANDARD",
          }),
        })
      );
      assert.strictEqual(res.status, 200);
      const body = await res.json();
      assert.strictEqual(body.success, true);
      assert.ok(body.assessment?.status);

      // Verify victim Applicant record is completely unchanged
      const freshVictim = await prisma.applicant.findUniqueOrThrow({
        where: { id: victimApplicant.id },
      });
      assert.strictEqual(freshVictim.firstName, "Victim");
      assert.strictEqual(freshVictim.age, 34);
      assert.strictEqual(freshVictim.employmentType, "SALARIED");
      assert.strictEqual(Number(freshVictim.monthlyNetIncome), 85000);
      assert.strictEqual(Number(freshVictim.existingMonthlyEmi), 5000);
      assert.strictEqual(freshVictim.creditScore, 760);

      // Verify no assessment record was attached to victim
      const afterAssessCount = await prisma.eligibilityAssessment.count({
        where: { applicantId: victimApplicant.id },
      });
      assert.strictEqual(afterAssessCount, beforeAssessCount);
    });

    await runTest("2. Anonymous POST /api/chat completes full flow without modifying existing Applicants", async () => {
      const beforeApplicants = await prisma.applicant.count();
      const beforeAssessments = await prisma.eligibilityAssessment.count();

      let state: Record<string, unknown> = {
        applicantProfile: { email: victimEmail },
        collectedFields: [],
        missingFields: [],
        currentQuestion: null,
        conversationHistory: [],
      };

      const turns = [
        "I need an 8 lakh personal loan.",
        "60000",
        "Salaried",
        "5000",
        "28",
        "5 years",
      ];

      let finalBody: Record<string, unknown> | null = null;
      for (const msg of turns) {
        const res = await chatPostHandler(
          new Request(`${TEST_ORIGIN}/api/chat`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ message: msg, conversationState: state }),
          })
        );
        assert.strictEqual(res.status, 200);
        const data = await res.json();
        state = {
          applicantProfile: data.extractedData,
          collectedFields: data.collectedFields,
          missingFields: data.missingFields,
          currentQuestion: data.nextQuestion,
          conversationHistory: [],
        };
        finalBody = data;
      }

      assert.strictEqual(finalBody?.readyForAssessment, true);
      assert.strictEqual(finalBody?.status, "CONDITIONAL");

      const afterApplicants = await prisma.applicant.count();
      const afterAssessments = await prisma.eligibilityAssessment.count();
      assert.strictEqual(afterApplicants, beforeApplicants);
      assert.strictEqual(afterAssessments, beforeAssessments);

      const freshVictim = await prisma.applicant.findUniqueOrThrow({
        where: { id: victimApplicant.id },
      });
      assert.strictEqual(Number(freshVictim.monthlyNetIncome), 85000);
    });

    await runTest("3. PrismaLoanDataProvider.saveApplicant fails closed against direct upsert", async () => {
      const adapter = new PrismaLoanDataProvider();
      await assert.rejects(
        () =>
          adapter.saveApplicant({
            firstName: "Attacker",
            lastName: "Direct",
            email: victimEmail,
            employmentType: "SALARIED",
            monthlyNetIncome: 999999,
            existingMonthlyEmi: 0,
          }),
        /APPLICANT_UPSERT_FORBIDDEN/
      );

      // Synthetic provider remains functional in memory for offline demos
      const synthetic = new SyntheticLoanDataProvider();
      const saved = await synthetic.saveApplicant({
        firstName: "Demo",
        lastName: "Test",
        email: "demo.standalone@example.com",
        employmentType: "SALARIED",
        monthlyNetIncome: 50000,
        existingMonthlyEmi: 0,
      });
      assert.ok(saved.id);
    });

    await runTest("4. Caller email never grants ownership; session-derived applicant persistence & CSRF enforced", async () => {
      // 4a. Forged session cookie cannot persist to victim or attacker
      const forgedRes = await eligibilityPostHandler(
        new Request(`${TEST_ORIGIN}/api/eligibility`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=forged-invalid-token-12345`,
          },
          body: JSON.stringify({
            applicant: {
              firstName: "Victim",
              lastName: "Borrower",
              email: victimEmail,
              age: 34,
              employmentType: "SALARIED",
              monthlyNetIncome: 85000,
              existingMonthlyEmi: 5000,
            },
            requestedAmount: 300000,
            requestedTenureMonths: 24,
            productCode: "PL_STANDARD",
          }),
        })
      );
      assert.strictEqual(forgedRes.status, 200);
      assert.strictEqual(
        await prisma.eligibilityAssessment.count({ where: { applicantId: victimApplicant.id } }),
        0
      );

      // 4b. Authenticated LOAN_APPLICANT cross-origin CSRF attempt is rejected (403)
      const csrfRes = await eligibilityPostHandler(
        new Request(`${TEST_ORIGIN}/api/eligibility`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "https://evil.example.org",
            cookie: `${SESSION_COOKIE_NAME}=${appASession.rawToken}`,
          },
          body: JSON.stringify({
            applicant: {
              firstName: "Applicant",
              lastName: "Alpha",
              email: victimEmail,
              age: 29,
              employmentType: "SALARIED",
              monthlyNetIncome: 70000,
              existingMonthlyEmi: 0,
            },
            requestedAmount: 300000,
            requestedTenureMonths: 24,
            productCode: "PL_STANDARD",
          }),
        })
      );
      assert.strictEqual(csrfRes.status, 403);

      // 4c. BANK_OFFICER session never persists Applicant assessment
      const offRes = await eligibilityPostHandler(
        new Request(`${TEST_ORIGIN}/api/eligibility`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${offSession.rawToken}`,
          },
          body: JSON.stringify({
            applicant: {
              firstName: "Victim",
              lastName: "Borrower",
              email: victimEmail,
              age: 34,
              employmentType: "SALARIED",
              monthlyNetIncome: 85000,
              existingMonthlyEmi: 5000,
            },
            requestedAmount: 300000,
            requestedTenureMonths: 24,
            productCode: "PL_STANDARD",
          }),
        })
      );
      assert.strictEqual(offRes.status, 200);
      assert.strictEqual(
        await prisma.eligibilityAssessment.count({ where: { applicantId: victimApplicant.id } }),
        0
      );

      // 4d. Authenticated LOAN_APPLICANT (Applicant A) supplying victim's email:
      // NEVER touches victim, NEVER overwrites Applicant A's income, and binds any saved assessment ONLY to Applicant A
      const authRes = await eligibilityPostHandler(
        new Request(`${TEST_ORIGIN}/api/eligibility`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${appASession.rawToken}`,
          },
          body: JSON.stringify({
            applicant: {
              firstName: "Spoof",
              lastName: "Name",
              email: victimEmail,
              age: 29,
              employmentType: "SALARIED",
              monthlyNetIncome: 999999,
              existingMonthlyEmi: 0,
            },
            requestedAmount: 400000,
            requestedTenureMonths: 24,
            productCode: "PL_STANDARD",
          }),
        })
      );
      assert.strictEqual(authRes.status, 200);

      assert.strictEqual(
        await prisma.eligibilityAssessment.count({ where: { applicantId: victimApplicant.id } }),
        0
      );
      const appAAssessments = await prisma.eligibilityAssessment.findMany({
        where: { applicantId: appAApplicant.id },
      });
      assert.strictEqual(appAAssessments.length, 1);
      createdAssessmentIds.push(appAAssessments[0].id);
      assert.strictEqual(Number(appAAssessments[0].foir), 0);

      // Verify Applicant A's stored profile was NOT modified by exploratory payload
      const freshAppA = await prisma.applicant.findUniqueOrThrow({
        where: { id: appAApplicant.id },
      });
      assert.strictEqual(Number(freshAppA.monthlyNetIncome), 70000);
    });

    await runTest("5. Inactive and nonexistent loan products are strictly rejected (no silent fallback)", async () => {
      const resInactiveCode = await eligibilityPostHandler(
        new Request(`${TEST_ORIGIN}/api/eligibility`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            applicant: {
              firstName: "Valid",
              lastName: "Tester",
              email: "valid.tester@example.org",
              age: 30,
              employmentType: "SALARIED",
              monthlyNetIncome: 60000,
              existingMonthlyEmi: 0,
            },
            requestedAmount: 200000,
            requestedTenureMonths: 24,
            productCode: inactiveProduct.productCode,
          }),
        })
      );
      assert.strictEqual(resInactiveCode.status, 409);
      const bodyInactive = await resInactiveCode.json();
      assert.strictEqual(bodyInactive.code, "PRODUCT_INACTIVE");

      const resInactiveId = await eligibilityPostHandler(
        new Request(`${TEST_ORIGIN}/api/eligibility`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            applicant: {
              firstName: "Valid",
              lastName: "Tester",
              email: "valid.tester@example.org",
              age: 30,
              employmentType: "SALARIED",
              monthlyNetIncome: 60000,
              existingMonthlyEmi: 0,
            },
            requestedAmount: 200000,
            requestedTenureMonths: 24,
            productId: inactiveProduct.id,
          }),
        })
      );
      assert.strictEqual(resInactiveId.status, 404);
      const bodyInactiveId = await resInactiveId.json();
      assert.strictEqual(bodyInactiveId.code, "PRODUCT_NOT_AVAILABLE");

      const resMissingCode = await eligibilityPostHandler(
        new Request(`${TEST_ORIGIN}/api/eligibility`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            applicant: {
              firstName: "Valid",
              lastName: "Tester",
              email: "valid.tester@example.org",
              age: 30,
              employmentType: "SALARIED",
              monthlyNetIncome: 60000,
              existingMonthlyEmi: 0,
            },
            requestedAmount: 200000,
            requestedTenureMonths: 24,
            productCode: "PL_DOES_NOT_EXIST_999",
          }),
        })
      );
      assert.strictEqual(resMissingCode.status, 404);
      const bodyMissing = await resMissingCode.json();
      assert.strictEqual(bodyMissing.code, "PRODUCT_NOT_FOUND");
    });

    await runTest("6. Invalid financial bounds and extreme FOIR overflow are rejected safely", async () => {
      // 6a. Negative / zero / huge amounts via API
      const badPayloads = [
        { monthlyNetIncome: 0, existingMonthlyEmi: 0, requestedAmount: 100000, tenure: 24 },
        { monthlyNetIncome: -50000, existingMonthlyEmi: 0, requestedAmount: 100000, tenure: 24 },
        { monthlyNetIncome: 60000, existingMonthlyEmi: -100, requestedAmount: 100000, tenure: 24 },
        { monthlyNetIncome: 5e12, existingMonthlyEmi: 0, requestedAmount: 100000, tenure: 24 },
        { monthlyNetIncome: 60000, existingMonthlyEmi: 0, requestedAmount: 5e12, tenure: 24 },
        { monthlyNetIncome: 60000, existingMonthlyEmi: 0, requestedAmount: 100000, tenure: 480 },
      ];

      for (const p of badPayloads) {
        const badRes = await eligibilityPostHandler(
          new Request(`${TEST_ORIGIN}/api/eligibility`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              applicant: {
                firstName: "Valid",
                lastName: "Tester",
                email: "valid.tester@example.org",
                age: 30,
                employmentType: "SALARIED",
                monthlyNetIncome: p.monthlyNetIncome,
                existingMonthlyEmi: p.existingMonthlyEmi,
              },
              requestedAmount: p.requestedAmount,
              requestedTenureMonths: p.tenure,
              productCode: "PL_STANDARD",
            }),
          })
        );
        assert.strictEqual(badRes.status, 400);
      }

      // 6b. Non-finite NaN/Infinity directly against assessLoanEligibility
      await assert.rejects(
        () =>
          assessLoanEligibility({
            applicant: {
              firstName: "Valid",
              lastName: "Tester",
              email: "valid.tester@example.org",
              age: 30,
              employmentType: "SALARIED",
              monthlyNetIncome: Number.POSITIVE_INFINITY,
              existingMonthlyEmi: 0,
            },
            requestedAmount: 100000,
            requestedTenureMonths: 24,
            productCode: "PL_STANDARD",
          }),
        (err: unknown) =>
          err instanceof EligibilityServiceError && err.status === 400 && err.code === "VALIDATION_FAILED"
      );

      // 6c. Extreme FOIR overflow (> 999.99 ratio) rejected with 400 FOIR_OUT_OF_RANGE
      const foirOverflowRes = await eligibilityPostHandler(
        new Request(`${TEST_ORIGIN}/api/eligibility`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            applicant: {
              firstName: "Valid",
              lastName: "Tester",
              email: "valid.tester@example.org",
              age: 30,
              employmentType: "SALARIED",
              monthlyNetIncome: 1,
              existingMonthlyEmi: 50000,
            },
            requestedAmount: 100000,
            requestedTenureMonths: 24,
            productCode: "PL_STANDARD",
          }),
        })
      );
      assert.strictEqual(foirOverflowRes.status, 400);
      const foirOverflowBody = await foirOverflowRes.json();
      assert.strictEqual(foirOverflowBody.code, "FOIR_OUT_OF_RANGE");
    });

    await runTest("7. Existing Applicant Portal preview & formal submission workflow remains intact", async () => {
      const ctx = {
        user: {
          id: appAUser.id,
          email: appAUser.email,
          role: UserRole.LOAN_APPLICANT,
          firstName: appAUser.firstName,
          lastName: appAUser.lastName,
          phone: appAUser.phone,
          isActive: true,
          isEmailVerified: true,
          failedLoginAttempts: 0,
          lockedUntil: null,
          lastLoginAt: null,
          createdAt: appAUser.createdAt,
          updatedAt: appAUser.updatedAt,
        },
        session: {
          id: appASession.session.id,
          userId: appAUser.id,
          tokenHash: appASession.session.tokenHash,
          expiresAt: appASession.session.expiresAt,
          revokedAt: null,
          ipAddress: "127.0.0.1",
          userAgent: "Phase5ATest",
          createdAt: appASession.session.createdAt,
        },
        applicantId: appAApplicant.id,
        officerProfile: null,
      };

      const draft = await createDraftApplication({
        context: ctx,
        productCode: "PL_STANDARD",
        requestedAmount: 300000,
        requestedTenureMonths: 36,
        purpose: "Home improvement regression verification",
      });
      createdApplicationIds.push(draft.id);
      assert.strictEqual(draft.status, ApplicationStatus.DRAFT);

      const preview = await previewApplicationEligibility({
        context: ctx,
        applicationId: draft.id,
      });
      assert.strictEqual(preview.isPreview, true);
      assert.strictEqual(preview.isFormalApproval, false);
      assert.strictEqual(preview.status, "ELIGIBLE");

      // Upload mandatory docs for PL_STANDARD (SALARIED)
      const mandatoryReqs = await prisma.documentRequirement.findMany({
        where: {
          productId: "prod-pl-standard",
          isMandatory: true,
          OR: [{ employmentType: "ALL" }, { employmentType: "SALARIED" }, { employmentType: null }],
        },
      });
      for (const req of mandatoryReqs) {
        const pdfBytes = Buffer.from(
          `%PDF-1.4\n% Req: ${req.id}\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n`,
          "utf-8"
        );
        await uploadApplicationDocument({
          context: ctx,
          applicationId: draft.id,
          requirementId: req.id,
          originalFileName: `${req.documentType.toLowerCase()}.pdf`,
          declaredMimeType: "application/pdf",
          fileBuffer: pdfBytes,
        });
      }

      const submitted = await submitLoanApplication({
        context: ctx,
        applicationId: draft.id,
      });
      assert.strictEqual(submitted.status, ApplicationStatus.SUBMITTED);
      assert.ok(submitted.assessment?.id);
      createdAssessmentIds.push(submitted.assessment.id);
    });
  } finally {
    if (originalStorageEnv === undefined) {
      delete process.env.DOCUMENT_STORAGE_ROOT;
    } else {
      process.env.DOCUMENT_STORAGE_ROOT = originalStorageEnv;
    }

    // Cleanup ONLY crediguide_e2e_db artifacts created by this run
    const finalDb = await prisma.$queryRaw<Array<{ db: string }>>`SELECT current_database() AS db`;
    if (finalDb[0]?.db === "crediguide_e2e_db") {
      if (createdAssessmentIds.length > 0 || createdApplicantIds.length > 0) {
        await prisma.eligibilityAssessment.deleteMany({
          where: {
            OR: [
              ...(createdAssessmentIds.length > 0
                ? [{ id: { in: createdAssessmentIds } }]
                : []),
              ...(createdApplicantIds.length > 0
                ? [{ applicantId: { in: createdApplicantIds } }]
                : []),
            ],
          },
        });
      }
      if (createdApplicationIds.length > 0) {
        const docs = await prisma.uploadedDocument.findMany({
          where: { applicationId: { in: createdApplicationIds } },
          select: { storageKey: true },
        });
        for (const d of docs) {
          const safeTarget = path.resolve(TEST_STORAGE_ROOT, d.storageKey);
          if (safeTarget.startsWith(TEST_STORAGE_ROOT + path.sep)) {
            await fs.unlink(safeTarget).catch(() => {});
          }
        }
        await prisma.applicationStatusHistory.deleteMany({
          where: { applicationId: { in: createdApplicationIds } },
        });
        await prisma.uploadedDocument.deleteMany({
          where: { applicationId: { in: createdApplicationIds } },
        });
        await prisma.auditLog.deleteMany({
          where: { entityId: { in: createdApplicationIds } },
        });
        await prisma.loanApplication.deleteMany({
          where: { id: { in: createdApplicationIds } },
        });
      }
      if (createdProductIds.length > 0) {
        await prisma.loanProduct.deleteMany({
          where: { id: { in: createdProductIds } },
        });
      }
      if (createdApplicantIds.length > 0) {
        await prisma.applicant.deleteMany({
          where: { id: { in: createdApplicantIds } },
        });
      }
      if (createdUserIds.length > 0) {
        await prisma.auditLog.deleteMany({
          where: { actorId: { in: createdUserIds } },
        });
        await prisma.userSession.deleteMany({
          where: { userId: { in: createdUserIds } },
        });
        await prisma.user.deleteMany({
          where: { id: { in: createdUserIds } },
        });
      }
    }

    await prisma.$disconnect();
  }

  console.log("\n================================================================================");
  console.log(`🏁 PHASE 5A SECURITY SUMMARY: ${passed}/${total} Passed`);
  console.log("================================================================================");
  if (passed !== total) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error("Fatal error running Phase 5A security test suite:", err);
  process.exit(1);
});
