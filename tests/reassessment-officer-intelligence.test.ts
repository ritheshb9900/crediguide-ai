import "dotenv/config";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { NextRequest } from "next/server";

// Strictly force isolated E2E database before loading Prisma or server modules
process.env.IS_E2E = "true";

const TEST_DOMAIN = "cg-test-5d.org";
const TEST_ORIGIN = "http://localhost:3000";
const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const TEST_STORAGE_ROOT = path.resolve(
  process.cwd(),
  ".storage",
  `test-5d-${RUN_ID}`
);

const SAMPLE_PDF = Buffer.from(
  "%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R >>\nendobj\n%%EOF",
  "utf8"
);

async function runSuite() {
  const { ApplicationStatus, UserRole } = await import(
    "../src/generated/prisma/enums"
  );
  const { Prisma } = await import("../src/generated/prisma/client");
  const { prisma } = await import("../src/lib/prisma");
  const { hashPassword } = await import("../src/lib/auth/password");
  const {
    createDatabaseSession,
    SESSION_COOKIE_NAME,
    validateDatabaseSession,
  } = await import("../src/lib/auth/session");
  const { proxy } = await import("../src/proxy");
  const {
    submitLoanApplication,
    uploadApplicationDocument,
  } = await import("../src/lib/applicant/applications-server");
  const {
    canOfficerReassessStatus,
    detectAssessmentStaleness,
    OfficerFinancialVerificationSchema,
    OfficerReassessSchema,
    resolveEffectiveApplicantProfile,
  } = await import("../src/lib/officer/applications");
  const {
    getOfficerApplicationDetail,
    reassessLoanApplicationByOfficer,
    recordOfficerFinancialVerification,
  } = await import("../src/lib/officer/applications-server");
  const { POST: verifyPostHandler } = await import(
    "../src/app/api/officer/applications/[id]/verifications/route"
  );
  const { POST: reassessPostHandler } = await import(
    "../src/app/api/officer/applications/[id]/reassess/route"
  );
  const { GET: officerDetailHandler } = await import(
    "../src/app/api/officer/applications/[id]/route"
  );
  const { GET: applicantDetailHandler } = await import(
    "../src/app/api/applicant/applications/[id]/route"
  );
  const { GET: applicantDashboardHandler } = await import(
    "../src/app/api/applicant/dashboard/route"
  );
  const { POST: adminProductCreateHandler } = await import(
    "../src/app/api/admin/products/route"
  );
  const { POST: adminRuleCreateHandler } = await import(
    "../src/app/api/admin/products/[id]/rules/route"
  );
  const { PATCH: adminRuleUpdateHandler } = await import(
    "../src/app/api/admin/rules/[ruleId]/route"
  );
  const { POST: adminDocCreateHandler } = await import(
    "../src/app/api/admin/products/[id]/documents/route"
  );
  const { POST: adminAssignAppHandler } = await import(
    "../src/app/api/admin/applications/[id]/assign/route"
  );

  // Hard database safety guard
  const dbCheck = await prisma.$queryRaw<Array<{ db: string }>>`
    SELECT current_database() AS db
  `;
  if (dbCheck[0]?.db !== "crediguide_e2e_db") {
    throw new Error(
      `SAFETY_ABORT: Expected 'crediguide_e2e_db', connected to '${dbCheck[0]?.db}'.`
    );
  }

  console.log("================================================================================");
  console.log("🧪 CrediGuide AI — Phase 5D: Reassessment & Officer Intelligence Test Suite");
  console.log("================================================================================\n");

  const originalStorageEnv = process.env.DOCUMENT_STORAGE_ROOT;
  process.env.DOCUMENT_STORAGE_ROOT = TEST_STORAGE_ROOT;

  const createdUserIds: string[] = [];
  const createdApplicantIds: string[] = [];
  const createdApplicationIds: string[] = [];
  const createdAssessmentIds: string[] = [];
  const createdProductIds: string[] = [];

  let passed = 0;

  async function runTest(name: string, fn: () => void | Promise<void>) {
    try {
      await fn();
      passed += 1;
      console.log(`  ✅ [PASS] ${name}`);
    } catch (err) {
      console.error(`  ❌ [FAIL] ${name}`);
      console.error(err);
      throw err;
    }
  }

  try {
    // =========================================================================
    // GROUP 1: SCHEMAS, EFFECTIVE PROFILE MERGE & STALENESS DETECTION
    // =========================================================================
    console.log("--------------------------------------------------------------------------------");
    console.log("▶ GROUP 1: Verification Schemas, Profile Merging & Staleness Logic");
    console.log("--------------------------------------------------------------------------------");

    await runTest("1.1 Validation schemas enforce financial bounds, reason length, and reject empty overrides", () => {
      assert.strictEqual(
        OfficerFinancialVerificationSchema.safeParse({
          verificationReason: "Verified salary slips cleanly",
        }).success,
        false
      );
      assert.strictEqual(
        OfficerFinancialVerificationSchema.safeParse({
          verifiedMonthlyNetIncome: -5000,
          verificationReason: "Invalid negative income",
        }).success,
        false
      );
      assert.strictEqual(
        OfficerFinancialVerificationSchema.safeParse({
          verifiedCreditScore: 950,
          verificationReason: "Invalid credit score above 900",
        }).success,
        false
      );
      assert.strictEqual(
        OfficerFinancialVerificationSchema.safeParse({
          verifiedMonthlyNetIncome: 85000,
          verifiedCreditScore: 760,
          verificationReason: "Verified Form 16 and CIBIL report",
          extraField: "hack",
        }).success,
        false
      );
      assert.strictEqual(
        OfficerFinancialVerificationSchema.safeParse({
          verifiedMonthlyNetIncome: 85000,
          verifiedCreditScore: 760,
          verificationReason: "Verified Form 16 and CIBIL report",
        }).success,
        true
      );
      assert.strictEqual(
        OfficerReassessSchema.safeParse({ reassessmentReason: "ok" }).success,
        false
      );
      assert.strictEqual(
        OfficerReassessSchema.safeParse({
          reassessmentReason: "Re-evaluate with updated income proof",
        }).success,
        true
      );
      assert.strictEqual(canOfficerReassessStatus(ApplicationStatus.UNDER_REVIEW), true);
      assert.strictEqual(canOfficerReassessStatus(ApplicationStatus.APPROVED), false);
      assert.strictEqual(canOfficerReassessStatus(ApplicationStatus.REJECTED), false);
      assert.strictEqual(canOfficerReassessStatus(ApplicationStatus.DRAFT), false);
    });

    await runTest("1.2 resolveEffectiveApplicantProfile overlays verified values without altering declared profile", () => {
      const declared = {
        firstName: "Asha",
        lastName: "Verma",
        email: "asha@example.com",
        phone: "9876543210",
        age: 30,
        dateOfBirth: null,
        employmentType: "SALARIED",
        employerName: "Declared Co",
        workExperienceYears: 3,
        monthlyNetIncome: new Prisma.Decimal("50000.00"),
        existingMonthlyEmi: new Prisma.Decimal("5000.00"),
        creditScore: 680,
        city: "Pune",
        state: "Maharashtra",
        pincode: "411001",
        residenceType: "RENTED",
      };

      const { profile, usedVerifiedFields } = resolveEffectiveApplicantProfile(declared, {
        id: "ver-1",
        verifiedMonthlyNetIncome: new Prisma.Decimal("80000.00"),
        verifiedExistingMonthlyEmi: null,
        verifiedCreditScore: 775,
        verifiedEmploymentType: null,
        verifiedEmployerName: "Verified Corp",
        verifiedWorkExperienceYears: null,
      });

      assert.strictEqual(profile.monthlyNetIncome, 80000);
      assert.strictEqual(profile.existingMonthlyEmi, 5000);
      assert.strictEqual(profile.creditScore, 775);
      assert.strictEqual(profile.employerName, "Verified Corp");
      assert.strictEqual(profile.workExperienceYears, 3);
      assert.deepStrictEqual(usedVerifiedFields, [
        "monthlyNetIncome",
        "creditScore",
        "employerName",
      ]);
      // Declared object stayed intact
      assert.strictEqual(Number(declared.monthlyNetIncome), 50000);
    });

    await runTest("1.3 detectAssessmentStaleness accurately identifies changed inputs/policies and ignores unrelated updates", () => {
      const snapshot = {
        id: "assm-1",
        requestedAmount: new Prisma.Decimal("300000.00"),
        requestedTenureMonths: 36,
        indicativeInterestRate: new Prisma.Decimal("11.00"),
        financialVerificationId: null,
        createdAt: new Date(),
        criteria: [
          {
            ruleId: "rule-inc",
            criterionName: "Minimum Monthly Income",
            criterionCategory: "INCOME",
            actualValue: "₹60,000",
            expectedValue: "₹30,000 or higher [GTE 30000 • Wt 100 • Mandatory]",
            isMandatory: true,
          },
          {
            ruleId: null,
            criterionName: "Requested Loan Amount (Product Limits)",
            criterionCategory: "LOAN_AMOUNT",
            actualValue: "₹3,00,000",
            expectedValue: "₹50,000 to ₹15,00,000",
            isMandatory: true,
          },
        ],
      };

      const declared = {
        firstName: "Dev",
        lastName: "Patel",
        email: "dev@example.com",
        phone: "9999999999",
        age: 32,
        dateOfBirth: null,
        employmentType: "SALARIED",
        employerName: "Tech Ltd",
        workExperienceYears: 4,
        monthlyNetIncome: new Prisma.Decimal("60000.00"),
        existingMonthlyEmi: new Prisma.Decimal("0.00"),
        creditScore: 740,
        city: "Mumbai",
        state: "Maharashtra",
        pincode: "400001",
        residenceType: "OWNED",
      };

      const product = {
        id: "prod-1",
        isActive: true,
        minAmount: new Prisma.Decimal("50000.00"),
        maxAmount: new Prisma.Decimal("1500000.00"),
        minTenureMonths: 12,
        maxTenureMonths: 60,
        minInterestRate: new Prisma.Decimal("11.00"),
        rules: [
          {
            id: "rule-inc",
            productId: "prod-1",
            ruleCode: "MIN_INCOME",
            name: "Min Income",
            description: "Min income rule",
            category: "INCOME",
            operator: "GTE",
            thresholdValue: "30000",
            weight: 100,
            isMandatory: true,
            errorMessage: "Income too low",
            isActive: true,
          },
        ],
      };

      // Unchanged -> NOT stale
      const fresh = detectAssessmentStaleness({
        latestAssessment: snapshot,
        applicant: declared,
        activeVerification: null,
        applicationRequestedAmount: new Prisma.Decimal("300000.00"),
        applicationRequestedTenureMonths: 36,
        product,
      });
      assert.strictEqual(fresh.isStale, false);
      assert.strictEqual(fresh.reasons.length, 0);

      // Unrelated applicant field change (phone/pincode) -> still NOT stale
      const unrelated = detectAssessmentStaleness({
        latestAssessment: snapshot,
        applicant: { ...declared, phone: "9111111111", pincode: "560001" },
        activeVerification: null,
        applicationRequestedAmount: new Prisma.Decimal("300000.00"),
        applicationRequestedTenureMonths: 36,
        product,
      });
      assert.strictEqual(unrelated.isStale, false);

      // Policy threshold change -> stale
      const policyEdited = detectAssessmentStaleness({
        latestAssessment: snapshot,
        applicant: declared,
        activeVerification: null,
        applicationRequestedAmount: new Prisma.Decimal("300000.00"),
        applicationRequestedTenureMonths: 36,
        product: {
          ...product,
          rules: [{ ...product.rules[0], thresholdValue: "45000" }],
        },
      });
      assert.strictEqual(policyEdited.isStale, true);
      assert.ok(policyEdited.reasons.some((r) => r.includes("MIN_INCOME")));
    });

    // =========================================================================
    // SETUP ISOLATED USERS, PRODUCT, RULES & APPLICATION IN crediguide_e2e_db
    // =========================================================================
    const pwHash = await hashPassword("Phase5DPass#2026!");
    const [adminUser, officerA, officerB, applicantUser] = await Promise.all([
      prisma.user.create({
        data: {
          email: `admin.5d.${RUN_ID}@${TEST_DOMAIN}`,
          passwordHash: pwHash,
          role: UserRole.BANK_ADMIN,
          firstName: "Aditi",
          lastName: "Admin5D",
          isEmailVerified: true,
        },
      }),
      prisma.user.create({
        data: {
          email: `officer.a.5d.${RUN_ID}@${TEST_DOMAIN}`,
          passwordHash: pwHash,
          role: UserRole.BANK_OFFICER,
          firstName: "Karan",
          lastName: "OfficerA",
          isEmailVerified: true,
          officerProfile: {
            create: {
              employeeCode: `EMP-5DA-${RUN_ID.slice(0, 6).toUpperCase()}`,
              department: "Retail Underwriting",
              designation: "Credit Officer",
              approvalLimitAmount: 2000000,
            },
          },
        },
      }),
      prisma.user.create({
        data: {
          email: `officer.b.5d.${RUN_ID}@${TEST_DOMAIN}`,
          passwordHash: pwHash,
          role: UserRole.BANK_OFFICER,
          firstName: "Neha",
          lastName: "OfficerB",
          isEmailVerified: true,
          officerProfile: {
            create: {
              employeeCode: `EMP-5DB-${RUN_ID.slice(0, 6).toUpperCase()}`,
              department: "Retail Underwriting",
              designation: "Credit Officer",
              approvalLimitAmount: 2000000,
            },
          },
        },
      }),
      prisma.user.create({
        data: {
          email: `applicant.5d.${RUN_ID}@${TEST_DOMAIN}`,
          passwordHash: pwHash,
          role: UserRole.LOAN_APPLICANT,
          firstName: "Siddharth",
          lastName: "Applicant5D",
          isEmailVerified: true,
        },
      }),
    ]);
    createdUserIds.push(adminUser.id, officerA.id, officerB.id, applicantUser.id);

    const applicantRec = await prisma.applicant.create({
      data: {
        userId: applicantUser.id,
        firstName: "Siddharth",
        lastName: "Applicant5D",
        email: applicantUser.email,
        phone: "9876543210",
        age: 31,
        employmentType: "SALARIED",
        employerName: "Declared Employer Pvt Ltd",
        workExperienceYears: 2,
        monthlyNetIncome: 40000, // Initially fails MIN_INCOME 60000
        existingMonthlyEmi: 5000,
        creditScore: 620, // Initially fails MIN_CREDIT_SCORE 700
        city: "Chennai",
        state: "Tamil Nadu",
        pincode: "600001",
        residenceType: "OWNED",
      },
    });
    createdApplicantIds.push(applicantRec.id);

    const [adminSess, offASess, offBSess, appSess] = await Promise.all([
      createDatabaseSession(adminUser.id),
      createDatabaseSession(officerA.id),
      createDatabaseSession(officerB.id),
      createDatabaseSession(applicantUser.id),
    ]);

    const appVal = await validateDatabaseSession(appSess.rawToken);
    const offAVal = await validateDatabaseSession(offASess.rawToken);
    assert.ok(appVal.isValid && offAVal.isValid);
    const applicantCtx = appVal.context;
    const officerACtx = offAVal.context;

    const adminHeaders = {
      "Content-Type": "application/json",
      Origin: TEST_ORIGIN,
      cookie: `${SESSION_COOKIE_NAME}=${adminSess.rawToken}`,
    };

    const prodCode = `PL_5D_${Date.now().toString().slice(-6)}`;
    const prodRes = await adminProductCreateHandler(
      new Request(`${TEST_ORIGIN}/api/admin/products`, {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          productCode: prodCode,
          name: "Phase 5D Reassessment Product",
          description: "Product for Phase 5D reassessment and financial verification tests.",
          minAmount: 50000,
          maxAmount: 1500000,
          minTenureMonths: 12,
          maxTenureMonths: 60,
          minInterestRate: 11.0,
          maxInterestRate: 15.0,
          processingFeePercentage: 1.0,
          isActive: true,
        }),
      })
    );
    assert.strictEqual(prodRes.status, 201);
    const prodId = (await prodRes.json()).product.id as string;
    createdProductIds.push(prodId);

    const incomeRuleRes = await adminRuleCreateHandler(
      new Request(`${TEST_ORIGIN}/api/admin/products/${prodId}/rules`, {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          ruleCode: "MIN_INCOME",
          name: "Phase 5D Min Income",
          description: "Requires minimum ₹60,000 monthly net income",
          operator: "GTE",
          thresholdValue: "60000",
          weight: 50,
          isMandatory: true,
          errorMessage: "Monthly income must be at least ₹60,000.",
          isActive: true,
        }),
      }),
      { params: Promise.resolve({ id: prodId }) }
    );
    assert.strictEqual(incomeRuleRes.status, 201);
    const incomeRuleId = (await incomeRuleRes.json()).rule.id as string;

    const scoreRuleRes = await adminRuleCreateHandler(
      new Request(`${TEST_ORIGIN}/api/admin/products/${prodId}/rules`, {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          ruleCode: "MIN_CREDIT_SCORE",
          name: "Phase 5D Min Score",
          description: "Requires minimum 700 bureau score",
          operator: "GTE",
          thresholdValue: "700",
          weight: 50,
          isMandatory: true,
          errorMessage: "Credit score must be at least 700.",
          isActive: true,
        }),
      }),
      { params: Promise.resolve({ id: prodId }) }
    );
    assert.strictEqual(scoreRuleRes.status, 201);

    const docRes = await adminDocCreateHandler(
      new Request(`${TEST_ORIGIN}/api/admin/products/${prodId}/documents`, {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          documentType: "INCOME_PROOF",
          name: "Latest Salary Slips",
          description: "Verified payslip PDF",
          isMandatory: true,
          employmentType: "ALL",
        }),
      }),
      { params: Promise.resolve({ id: prodId }) }
    );
    assert.strictEqual(docRes.status, 201);

    const reqs = await prisma.documentRequirement.findMany({ where: { productId: prodId } });

    const draftApp = await prisma.loanApplication.create({
      data: {
        applicationNumber: `CG-APP-5D-${RUN_ID.slice(0, 8).toUpperCase()}`,
        applicantId: applicantRec.id,
        productId: prodId,
        requestedAmount: 400000,
        requestedTenureMonths: 36,
        purpose: "Phase 5D reassessment integration test",
        status: ApplicationStatus.DRAFT,
      },
    });
    createdApplicationIds.push(draftApp.id);

    await uploadApplicationDocument({
      context: applicantCtx,
      applicationId: draftApp.id,
      requirementId: reqs[0].id,
      originalFileName: "payslip.pdf",
      declaredMimeType: "application/pdf",
      fileBuffer: SAMPLE_PDF,
    });

    // Submit application -> initial assessment #1 (NOT_ELIGIBLE due to 40k income & 620 score)
    const submitted = await submitLoanApplication({
      context: applicantCtx,
      applicationId: draftApp.id,
    });
    assert.ok(submitted.assessment?.id);
    const initialAssessmentId = submitted.assessment.id;
    createdAssessmentIds.push(initialAssessmentId);
    assert.strictEqual(submitted.assessment.status, "NOT_ELIGIBLE");

    // Verify initial assessment has applicationId set cleanly
    const initialDbAssm = await prisma.eligibilityAssessment.findUniqueOrThrow({
      where: { id: initialAssessmentId },
    });
    assert.strictEqual(initialDbAssm.applicationId, draftApp.id);

    // Assign to Officer A
    const assignRes = await adminAssignAppHandler(
      new Request(`${TEST_ORIGIN}/api/admin/applications/${draftApp.id}/assign`, {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          officerUserId: officerA.id,
          reason: "Assigning application to Officer A for Phase 5D testing",
        }),
      }),
      { params: Promise.resolve({ id: draftApp.id }) }
    );
    assert.strictEqual(assignRes.status, 200);

    // =========================================================================
    // GROUP 2: RBAC, CSRF & ASSIGNMENT BOUNDARY ENFORCEMENT
    // =========================================================================
    console.log("\n--------------------------------------------------------------------------------");
    console.log("▶ GROUP 2: RBAC, CSRF, Cross-Officer IDOR & Terminal State Protections");
    console.log("--------------------------------------------------------------------------------");

    await runTest("2.1 Unauthenticated (401), Applicant (403), Admin (403), Unassigned Officer B (403) & CSRF (403) blocked", async () => {
      // Proxy blocks cross-origin CSRF
      const proxyCsrf = proxy(
        new NextRequest(`${TEST_ORIGIN}/api/officer/applications/${draftApp.id}/reassess`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "https://evil.example",
            cookie: `${SESSION_COOKIE_NAME}=${offASess.rawToken}`,
          },
        })
      );
      assert.strictEqual(proxyCsrf.status, 403);

      // Direct handler CSRF failure
      const directCsrf = await reassessPostHandler(
        new Request(`${TEST_ORIGIN}/api/officer/applications/${draftApp.id}/reassess`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            cookie: `${SESSION_COOKIE_NAME}=${offASess.rawToken}`,
          },
          body: JSON.stringify({ reassessmentReason: "Missing Origin CSRF test" }),
        }),
        { params: Promise.resolve({ id: draftApp.id }) }
      );
      assert.strictEqual(directCsrf.status, 403);

      // Unauthenticated (401)
      const unauth = await verifyPostHandler(
        new Request(`${TEST_ORIGIN}/api/officer/applications/${draftApp.id}/verifications`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: TEST_ORIGIN },
          body: JSON.stringify({
            verifiedMonthlyNetIncome: 85000,
            verificationReason: "Unauthenticated check",
          }),
        }),
        { params: Promise.resolve({ id: draftApp.id }) }
      );
      assert.strictEqual(unauth.status, 401);

      // Applicant, Admin, and Unassigned Officer B -> 403 on both routes
      for (const sess of [appSess, adminSess, offBSess]) {
        const denyVer = await verifyPostHandler(
          new Request(`${TEST_ORIGIN}/api/officer/applications/${draftApp.id}/verifications`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: TEST_ORIGIN,
              cookie: `${SESSION_COOKIE_NAME}=${sess.rawToken}`,
            },
            body: JSON.stringify({
              verifiedMonthlyNetIncome: 95000,
              verificationReason: "Unauthorized verification attempt",
            }),
          }),
          { params: Promise.resolve({ id: draftApp.id }) }
        );
        assert.strictEqual(denyVer.status, 403);

        const denyReassess = await reassessPostHandler(
          new Request(`${TEST_ORIGIN}/api/officer/applications/${draftApp.id}/reassess`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: TEST_ORIGIN,
              cookie: `${SESSION_COOKIE_NAME}=${sess.rawToken}`,
            },
            body: JSON.stringify({
              reassessmentReason: "Unauthorized reassessment attempt",
            }),
          }),
          { params: Promise.resolve({ id: draftApp.id }) }
        );
        assert.strictEqual(denyReassess.status, 403);
      }
    });

    await runTest("2.2 Terminal application statuses (APPROVED/REJECTED) block verification & reassessment (409)", async () => {
      const termApp = await prisma.loanApplication.create({
        data: {
          applicationNumber: `CG-APP-5DT-${RUN_ID.slice(0, 7).toUpperCase()}`,
          applicantId: applicantRec.id,
          productId: prodId,
          assignedOfficerId: officerA.id,
          requestedAmount: 200000,
          requestedTenureMonths: 24,
          status: ApplicationStatus.APPROVED,
          decisionDate: new Date(),
        },
      });
      createdApplicationIds.push(termApp.id);

      const verTerm = await verifyPostHandler(
        new Request(`${TEST_ORIGIN}/api/officer/applications/${termApp.id}/verifications`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${offASess.rawToken}`,
          },
          body: JSON.stringify({
            verifiedMonthlyNetIncome: 95000,
            verificationReason: "Terminal app verify attempt",
          }),
        }),
        { params: Promise.resolve({ id: termApp.id }) }
      );
      assert.strictEqual(verTerm.status, 409);

      const reassessTerm = await reassessPostHandler(
        new Request(`${TEST_ORIGIN}/api/officer/applications/${termApp.id}/reassess`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${offASess.rawToken}`,
          },
          body: JSON.stringify({
            reassessmentReason: "Terminal app reassess attempt",
          }),
        }),
        { params: Promise.resolve({ id: termApp.id }) }
      );
      assert.strictEqual(reassessTerm.status, 409);
    });

    // =========================================================================
    // GROUP 3: FINANCIAL VERIFICATION HISTORY, CONCURRENCY & ROLLBACK
    // =========================================================================
    console.log("\n--------------------------------------------------------------------------------");
    console.log("▶ GROUP 3: Financial Verification Lifecycle, History Retention & Concurrency");
    console.log("--------------------------------------------------------------------------------");

    let latestVerificationId = "";

    await runTest("3.1 Verification preserves Applicant profile, replaces active verification cleanly & logs audit", async () => {
      // Invalid numeric bounds rejected
      const badVer = await verifyPostHandler(
        new Request(`${TEST_ORIGIN}/api/officer/applications/${draftApp.id}/verifications`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${offASess.rawToken}`,
          },
          body: JSON.stringify({
            verifiedMonthlyNetIncome: -100,
            verificationReason: "Negative income should fail",
          }),
        }),
        { params: Promise.resolve({ id: draftApp.id }) }
      );
      assert.strictEqual(badVer.status, 400);

      // Verification #1
      const ver1Res = await verifyPostHandler(
        new Request(`${TEST_ORIGIN}/api/officer/applications/${draftApp.id}/verifications`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${offASess.rawToken}`,
          },
          body: JSON.stringify({
            verifiedMonthlyNetIncome: 75000,
            verifiedCreditScore: 730,
            verificationReason: "Initial Form 16 check confirmed 75k income",
          }),
        }),
        { params: Promise.resolve({ id: draftApp.id }) }
      );
      assert.strictEqual(ver1Res.status, 201);
      const ver1Body = await ver1Res.json();
      const ver1Id = ver1Body.application.activeVerificationId as string;
      assert.ok(ver1Id);

      // Verification #2 supersedes #1 while retaining #1 as inactive historical record
      const ver2Res = await verifyPostHandler(
        new Request(`${TEST_ORIGIN}/api/officer/applications/${draftApp.id}/verifications`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${offASess.rawToken}`,
          },
          body: JSON.stringify({
            verifiedMonthlyNetIncome: 95000,
            verifiedExistingMonthlyEmi: 5000,
            verifiedCreditScore: 785,
            verifiedWorkExperienceYears: 6,
            verificationReason: "Final audited payslips & bureau report confirmed 95k income and 785 score",
          }),
        }),
        { params: Promise.resolve({ id: draftApp.id }) }
      );
      assert.strictEqual(ver2Res.status, 201);
      const ver2Body = await ver2Res.json();
      latestVerificationId = ver2Body.application.activeVerificationId as string;
      assert.notStrictEqual(latestVerificationId, ver1Id);
      assert.strictEqual(ver2Body.application.financialVerifications.length, 2);
      assert.strictEqual(ver2Body.application.financialVerifications[0].isActive, true);
      assert.strictEqual(ver2Body.application.financialVerifications[1].isActive, false);

      // Original Applicant record remained 100% untouched!
      const untouchedApplicant = await prisma.applicant.findUniqueOrThrow({
        where: { id: applicantRec.id },
      });
      assert.strictEqual(Number(untouchedApplicant.monthlyNetIncome), 40000);
      assert.strictEqual(untouchedApplicant.creditScore, 620);

      // Audit logs captured both verification events
      const verAudits = await prisma.auditLog.findMany({
        where: {
          entityId: draftApp.id,
          action: "FINANCIAL_VERIFICATION_RECORDED",
        },
      });
      assert.strictEqual(verAudits.length, 2);

      // Transaction rollback keeps activeVerificationId intact
      await assert.rejects(() =>
        recordOfficerFinancialVerification({
          context: officerACtx,
          applicationId: draftApp.id,
          input: {
            verifiedMonthlyNetIncome: 110000,
            verificationReason: "Simulated DB failure before commit",
          },
          onBeforeCommit: async () => {
            throw new Error("SIMULATED_TX_FAILURE");
          },
        })
      );
      const postRollbackApp = await prisma.loanApplication.findUniqueOrThrow({
        where: { id: draftApp.id },
      });
      assert.strictEqual(postRollbackApp.activeVerificationId, latestVerificationId);
    });

    await runTest("3.2 Concurrent financial verifications maintain strictly one active row matching pointer", async () => {
      await Promise.all([
        verifyPostHandler(
          new Request(`${TEST_ORIGIN}/api/officer/applications/${draftApp.id}/verifications`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: TEST_ORIGIN,
              cookie: `${SESSION_COOKIE_NAME}=${offASess.rawToken}`,
            },
            body: JSON.stringify({
              verifiedMonthlyNetIncome: 95000,
              verifiedCreditScore: 785,
              verifiedWorkExperienceYears: 6,
              verificationReason: "Concurrent verify check A",
            }),
          }),
          { params: Promise.resolve({ id: draftApp.id }) }
        ),
        verifyPostHandler(
          new Request(`${TEST_ORIGIN}/api/officer/applications/${draftApp.id}/verifications`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: TEST_ORIGIN,
              cookie: `${SESSION_COOKIE_NAME}=${offASess.rawToken}`,
            },
            body: JSON.stringify({
              verifiedMonthlyNetIncome: 95000,
              verifiedCreditScore: 785,
              verifiedWorkExperienceYears: 6,
              verificationReason: "Concurrent verify check B",
            }),
          }),
          { params: Promise.resolve({ id: draftApp.id }) }
        ),
      ]);

      const activeRows = await prisma.applicationFinancialVerification.findMany({
        where: { applicationId: draftApp.id, isActive: true },
      });
      const currentApp = await prisma.loanApplication.findUniqueOrThrow({
        where: { id: draftApp.id },
      });
      assert.strictEqual(activeRows.length, 1);
      assert.strictEqual(currentApp.activeVerificationId, activeRows[0].id);
      latestVerificationId = activeRows[0].id;
    });

    // =========================================================================
    // GROUP 4: REASSESSMENT, IMMUTABLE HISTORY, CONCURRENCY & PRIVACY
    // =========================================================================
    console.log("\n--------------------------------------------------------------------------------");
    console.log("▶ GROUP 4: Deterministic Reassessment, History Immutability & Privacy");
    console.log("--------------------------------------------------------------------------------");

    await runTest("4.1 Reassessment uses active verified financials, updates pointer, preserves initial snapshot & logs audit", async () => {
      // Before reassessment: latest assessment should be flagged stale due to verified financials
      const detailBefore = await getOfficerApplicationDetail(officerACtx, draftApp.id);
      assert.strictEqual(detailBefore.application.staleness.isStale, true);
      assert.ok(
        detailBefore.application.staleness.reasons.some((r) =>
          r.includes("officer-verified financial information")
        )
      );

      // Trigger officer reassessment #1
      const reassessRes = await reassessPostHandler(
        new Request(`${TEST_ORIGIN}/api/officer/applications/${draftApp.id}/reassess`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${offASess.rawToken}`,
          },
          body: JSON.stringify({
            reassessmentReason: "Re-assessing after verified 95k income and 785 credit score",
          }),
        }),
        { params: Promise.resolve({ id: draftApp.id }) }
      );
      assert.strictEqual(reassessRes.status, 201);
      const reassessedBody = await reassessRes.json();
      const updatedApp = reassessedBody.application;

      assert.strictEqual(updatedApp.assessments.length, 2);
      assert.strictEqual(updatedApp.assessment.status, "ELIGIBLE");
      assert.strictEqual(updatedApp.assessment.riskTier, "LOW");
      assert.ok(updatedApp.assessment.riskScore >= 75);
      assert.strictEqual(updatedApp.assessment.source, "OFFICER_REASSESSMENT");
      assert.strictEqual(updatedApp.assessment.financialVerificationId, latestVerificationId);
      assert.strictEqual(updatedApp.assessment.triggeredBy.id, officerA.id);
      assert.notStrictEqual(updatedApp.assessmentId, initialAssessmentId);
      assert.strictEqual(updatedApp.staleness.isStale, false);

      createdAssessmentIds.push(updatedApp.assessment.id);

      // Historical assessment #1 remained 100% immutable!
      const preservedFirst = updatedApp.assessments.find(
        (a: { id: string }) => a.id === initialAssessmentId
      );
      assert.ok(preservedFirst);
      assert.strictEqual(preservedFirst.isLatest, false);
      assert.strictEqual(preservedFirst.status, "NOT_ELIGIBLE");
      assert.strictEqual(preservedFirst.source, "PORTAL");
      assert.strictEqual(preservedFirst.financialVerificationId, null);

      // Audit log captured APPLICATION_REASSESSED
      const reassessAudit = await prisma.auditLog.findFirst({
        where: { entityId: draftApp.id, action: "APPLICATION_REASSESSED" },
        orderBy: { timestamp: "desc" },
      });
      assert.ok(reassessAudit);
      const auditDetails = reassessAudit.details as Record<string, unknown>;
      assert.strictEqual(auditDetails.previousAssessmentId, initialAssessmentId);
      assert.strictEqual(auditDetails.newAssessmentId, updatedApp.assessment.id);
      assert.strictEqual(auditDetails.previousStatus, "NOT_ELIGIBLE");
      assert.strictEqual(auditDetails.newStatus, "ELIGIBLE");
      assert.strictEqual(auditDetails.financialVerificationId, latestVerificationId);
    });

    await runTest("4.2 Policy edit marks assessment stale; new reassessment reflects updated rule while prior snapshots stay immutable", async () => {
      // Admin raises MIN_INCOME from 60000 -> 120000 (above officer-verified 95000)
      const editRuleRes = await adminRuleUpdateHandler(
        new Request(`${TEST_ORIGIN}/api/admin/rules/${incomeRuleId}`, {
          method: "PATCH",
          headers: adminHeaders,
          body: JSON.stringify({
            thresholdValue: "120000",
            errorMessage: "Updated policy requires ₹1,20,000 monthly income.",
          }),
        }),
        { params: Promise.resolve({ ruleId: incomeRuleId }) }
      );
      assert.strictEqual(editRuleRes.status, 200);

      // Officer dossier detects policy staleness
      const offDetailStaleRes = await officerDetailHandler(
        new Request(`${TEST_ORIGIN}/api/officer/applications/${draftApp.id}`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${offASess.rawToken}` },
        }),
        { params: Promise.resolve({ id: draftApp.id }) }
      );
      assert.strictEqual(offDetailStaleRes.status, 200);
      const staleDossier = (await offDetailStaleRes.json()).application;
      assert.strictEqual(staleDossier.staleness.isStale, true);
      assert.ok(
        staleDossier.staleness.reasons.some((r: string) => r.includes("MIN_INCOME"))
      );
      const preEditAssessmentId = staleDossier.assessment.id as string;

      // Reassess under new 120000 rule -> NOT_ELIGIBLE
      const res3 = await reassessPostHandler(
        new Request(`${TEST_ORIGIN}/api/officer/applications/${draftApp.id}/reassess`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${offASess.rawToken}`,
          },
          body: JSON.stringify({
            reassessmentReason: "Re-assessing after MIN_INCOME raised to 120k",
          }),
        }),
        { params: Promise.resolve({ id: draftApp.id }) }
      );
      assert.strictEqual(res3.status, 201);
      const body3 = await res3.json();
      createdAssessmentIds.push(body3.application.assessment.id);

      assert.strictEqual(body3.application.assessments.length, 3);
      assert.strictEqual(body3.application.assessment.status, "NOT_ELIGIBLE");
      assert.strictEqual(body3.application.staleness.isStale, false);

      // Prior assessment #2 remains ELIGIBLE with old GTE 60000 snapshot
      const preservedSecond = body3.application.assessments.find(
        (a: { id: string }) => a.id === preEditAssessmentId
      );
      assert.strictEqual(preservedSecond.status, "ELIGIBLE");
      const incCrit2 = preservedSecond.criteria.find(
        (c: { criterionName: string }) => c.criterionName === "Minimum Monthly Income"
      );
      assert.ok(incCrit2.expectedValue.includes("GTE 60000"));
    });

    await runTest("4.3 Concurrent reassessments serialize cleanly under FOR UPDATE and preserve both history records", async () => {
      const [c1, c2] = await Promise.all([
        reassessLoanApplicationByOfficer({
          context: officerACtx,
          applicationId: draftApp.id,
          input: { reassessmentReason: "Concurrent reassessment A" },
        }),
        reassessLoanApplicationByOfficer({
          context: officerACtx,
          applicationId: draftApp.id,
          input: { reassessmentReason: "Concurrent reassessment B" },
        }),
      ]);

      createdAssessmentIds.push(c1.assessment!.id, c2.assessment!.id);

      const finalApp = await prisma.loanApplication.findUniqueOrThrow({
        where: { id: draftApp.id },
        include: { assessments: { orderBy: { createdAt: "desc" } } },
      });
      assert.strictEqual(finalApp.assessments.length, 5);
      assert.strictEqual(finalApp.assessmentId, finalApp.assessments[0].id);
      assert.strictEqual(finalApp.assessments[0].applicationId, draftApp.id);
    });

    await runTest("4.4 Reassessment without active verification falls back cleanly to applicant-declared profile", async () => {
      // Lower MIN_INCOME back to 35000 so declared 40k applicant passes without verification
      await adminRuleUpdateHandler(
        new Request(`${TEST_ORIGIN}/api/admin/rules/${incomeRuleId}`, {
          method: "PATCH",
          headers: adminHeaders,
          body: JSON.stringify({ thresholdValue: "35000" }),
        }),
        { params: Promise.resolve({ ruleId: incomeRuleId }) }
      );

      const noVerApp = await prisma.loanApplication.create({
        data: {
          applicationNumber: `CG-APP-5DN-${RUN_ID.slice(0, 7).toUpperCase()}`,
          applicantId: applicantRec.id,
          productId: prodId,
          assignedOfficerId: officerA.id,
          requestedAmount: 250000,
          requestedTenureMonths: 36,
          status: ApplicationStatus.UNDER_REVIEW,
          submissionDate: new Date(),
        },
      });
      createdApplicationIds.push(noVerApp.id);

      const resNoVer = await reassessLoanApplicationByOfficer({
        context: officerACtx,
        applicationId: noVerApp.id,
        input: { reassessmentReason: "Reassessment with declared profile only" },
      });
      assert.ok(resNoVer.assessment?.id);
      createdAssessmentIds.push(resNoVer.assessment.id);
      assert.strictEqual(resNoVer.activeVerification, null);
      assert.strictEqual(resNoVer.assessment.financialVerificationId, null);
      assert.strictEqual(resNoVer.assessment.status, "NOT_ELIGIBLE"); // creditScore 620 < 700
    });

    await runTest("4.5 Applicant detail and dashboard APIs strictly omit internal risk scores, verifications & officer reassessments", async () => {
      const appRes = await applicantDetailHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${draftApp.id}`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${appSess.rawToken}` },
        }),
        { params: Promise.resolve({ id: draftApp.id }) }
      );
      assert.strictEqual(appRes.status, 200);
      const appJson = await appRes.json();
      assert.strictEqual("riskTier" in appJson.application.assessment, false);
      assert.strictEqual("riskScore" in appJson.application.assessment, false);
      assert.strictEqual("confidenceScore" in appJson.application.assessment, false);
      assert.strictEqual("financialVerifications" in appJson.application, false);
      assert.strictEqual("activeVerification" in appJson.application, false);
      assert.strictEqual("assessments" in appJson.application, false);
      assert.strictEqual("staleness" in appJson.application, false);
      assert.strictEqual(
        appJson.application.assessment.summary.includes("[Risk Score:"),
        false
      );

      const dashRes = await applicantDashboardHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/dashboard`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${appSess.rawToken}` },
        })
      );
      assert.strictEqual(dashRes.status, 200);
      const dashJson = await dashRes.json();
      // Only non-officer assessments (initial submission) appear in applicant recentAssessments
      assert.strictEqual(dashJson.recentAssessments.length, 1);
      assert.strictEqual(dashJson.recentAssessments[0].id, initialAssessmentId);
      assert.strictEqual(
        dashJson.recentAssessments[0].summary.includes("[Risk Score:"),
        false
      );
    });

    console.log(`\n🏁 PHASE 5D TEST SUMMARY: ${passed} Passed (100% SUCCESS)`);
  } finally {
    if (originalStorageEnv === undefined) {
      delete process.env.DOCUMENT_STORAGE_ROOT;
    } else {
      process.env.DOCUMENT_STORAGE_ROOT = originalStorageEnv;
    }

    await fs.rm(TEST_STORAGE_ROOT, { recursive: true, force: true }).catch(() => {});

    // Cleanup strictly on crediguide_e2e_db in ON DELETE RESTRICT safe order:
    // eligibilityAssessment -> applicationFinancialVerification -> loanApplication -> product -> applicant -> user
    if (
      createdAssessmentIds.length > 0 ||
      createdApplicantIds.length > 0 ||
      createdApplicationIds.length > 0
    ) {
      await prisma.eligibilityAssessment.deleteMany({
        where: {
          OR: [
            ...(createdAssessmentIds.length > 0
              ? [{ id: { in: createdAssessmentIds } }]
              : []),
            ...(createdApplicantIds.length > 0
              ? [{ applicantId: { in: createdApplicantIds } }]
              : []),
            ...(createdApplicationIds.length > 0
              ? [{ applicationId: { in: createdApplicationIds } }]
              : []),
          ],
        },
      });
    }
    if (createdApplicationIds.length > 0) {
      await prisma.applicationFinancialVerification.deleteMany({
        where: { applicationId: { in: createdApplicationIds } },
      });
      await prisma.applicationStatusHistory.deleteMany({
        where: { applicationId: { in: createdApplicationIds } },
      });
      await prisma.applicationReview.deleteMany({
        where: { applicationId: { in: createdApplicationIds } },
      });
      await prisma.uploadedDocument.deleteMany({
        where: { applicationId: { in: createdApplicationIds } },
      });
      await prisma.auditLog.deleteMany({
        where: {
          entityId: { in: [...createdApplicationIds, ...createdProductIds] },
        },
      });
      await prisma.loanApplication.deleteMany({
        where: { id: { in: createdApplicationIds } },
      });
    }
    if (createdProductIds.length > 0) {
      await prisma.documentRequirement.deleteMany({
        where: { productId: { in: createdProductIds } },
      });
      await prisma.eligibilityRule.deleteMany({
        where: { productId: { in: createdProductIds } },
      });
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
      await prisma.officerProfile.deleteMany({
        where: { userId: { in: createdUserIds } },
      });
      await prisma.user.deleteMany({
        where: { id: { in: createdUserIds } },
      });
    }

    await prisma.$disconnect();
  }
}

runSuite().catch((err) => {
  console.error("FATAL PHASE 5D TEST FAILURE:", err);
  process.exit(1);
});
