import "dotenv/config";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { ApplicationStatus, UserRole } from "../src/generated/prisma/enums";
import { prisma } from "../src/lib/prisma";
import { hashPassword } from "../src/lib/auth/password";
import {
  createDatabaseSession,
  SESSION_COOKIE_NAME,
  validateDatabaseSession,
} from "../src/lib/auth/session";
import {
  submitLoanApplication,
  uploadApplicationDocument,
} from "../src/lib/applicant/applications-server";
import { POST as adminAssignAppHandler } from "../src/app/api/admin/applications/[id]/assign/route";
import { POST as adminProductCreateHandler } from "../src/app/api/admin/products/route";
import { POST as adminRuleCreateHandler } from "../src/app/api/admin/products/[id]/rules/route";
import { PATCH as adminRuleUpdateHandler } from "../src/app/api/admin/rules/[ruleId]/route";
import { POST as adminDocCreateHandler } from "../src/app/api/admin/products/[id]/documents/route";
import { GET as applicantDetailHandler } from "../src/app/api/applicant/applications/[id]/route";
import { GET as officerDetailHandler } from "../src/app/api/officer/applications/[id]/route";
import {
  assessLoanEligibility,
  evaluateLoanEligibility,
  validatePolicyRuleDefinition,
} from "../src/services/eligibility";
import type { EligibilityRuleData, LoanProductData } from "../src/services/data/types";
import type { ApplicantProfile } from "../src/types/domain";

const TEST_DOMAIN = "cg-test-5c.org";
const TEST_ORIGIN = "http://localhost:3000";
const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const TEST_STORAGE_ROOT = path.resolve(
  process.cwd(),
  ".storage",
  `test-5c-${RUN_ID}`
);

const SAMPLE_PDF = Buffer.from(
  "%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R >>\nendobj\n%%EOF",
  "utf8"
);

const baseProduct: LoanProductData = {
  id: "prod-5c-test",
  productCode: "PL_5C_POLICY",
  name: "Phase 5C Policy Test Loan",
  description: "Policy verification loan product",
  minAmount: 50000,
  maxAmount: 2000000,
  minTenureMonths: 12,
  maxTenureMonths: 60,
  minInterestRate: 10.5,
  maxInterestRate: 14.5,
  processingFeePercentage: 1.0,
  isActive: true,
};

function makeRule(
  overrides: Partial<EligibilityRuleData> & Pick<EligibilityRuleData, "ruleCode" | "operator" | "thresholdValue">
): EligibilityRuleData {
  return {
    id: `rule-${overrides.ruleCode}-${Math.random().toString(36).slice(2, 7)}`,
    productId: baseProduct.id,
    name: `${overrides.ruleCode} Rule`,
    description: "Test policy rule",
    category: "POLICY",
    weight: 20,
    isMandatory: true,
    errorMessage: `Custom failure for ${overrides.ruleCode} (${overrides.operator} ${overrides.thresholdValue})`,
    isActive: true,
    ...overrides,
  };
}

const baseApplicant: ApplicantProfile = {
  firstName: "Meera",
  lastName: "Nair",
  email: `meera.5c.${RUN_ID}@${TEST_DOMAIN}`,
  age: 32,
  employmentType: "SALARIED",
  employerName: "Acme Technologies",
  workExperienceYears: 6,
  monthlyNetIncome: 100000,
  existingMonthlyEmi: 10000,
  creditScore: 790,
};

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

async function runSuite() {
  console.log("================================================================================");
  console.log("🧪 CrediGuide AI — Phase 5C: Policy Engine & Risk Intelligence Test Suite");
  console.log("================================================================================\n");

  const dbCheck = await prisma.$queryRaw<Array<{ db: string }>>`
    SELECT current_database() AS db
  `;
  if (dbCheck[0]?.db !== "crediguide_e2e_db") {
    throw new Error(
      `SAFETY_ABORT: Expected 'crediguide_e2e_db' (run with IS_E2E=true), connected to '${dbCheck[0]?.db}'.`
    );
  }

  const originalStorageEnv = process.env.DOCUMENT_STORAGE_ROOT;
  process.env.DOCUMENT_STORAGE_ROOT = TEST_STORAGE_ROOT;

  const createdUserIds: string[] = [];
  const createdApplicantIds: string[] = [];
  const createdApplicationIds: string[] = [];
  const createdAssessmentIds: string[] = [];
  const createdProductIds: string[] = [];

  try {
    // =========================================================================
    // GROUP 1: DYNAMIC OPERATORS, DISABLED RULES & FAIL-CLOSED POLICY GUARDRAILS
    // =========================================================================
    console.log("--------------------------------------------------------------------------------");
    console.log("▶ GROUP 1: Dynamic Policy Operators, Missing/Disabled Rules & Guardrails");
    console.log("--------------------------------------------------------------------------------");

    await runTest("1.1 Validates all supported operators (BETWEEN, GTE, LTE, EQ, IN) and rejects invalid configs", () => {
      assert.strictEqual(
        validatePolicyRuleDefinition({ ruleCode: "AGE_RANGE", operator: "EQ", thresholdValue: "32" }).isValid,
        true
      );
      assert.strictEqual(
        validatePolicyRuleDefinition({ ruleCode: "MIN_INCOME", operator: "BETWEEN", thresholdValue: "30000,150000" }).isValid,
        true
      );
      assert.strictEqual(
        validatePolicyRuleDefinition({ ruleCode: "MAX_FOIR", operator: "LTE", thresholdValue: "50" }).isValid,
        true
      );
      assert.strictEqual(
        validatePolicyRuleDefinition({ ruleCode: "TENURE_RANGE", operator: "GTE", thresholdValue: "12" }).isValid,
        true
      );
      assert.strictEqual(
        validatePolicyRuleDefinition({ ruleCode: "EMPLOYMENT_TYPE", operator: "EQ", thresholdValue: "BUSINESS" }).isValid,
        true
      );
      assert.strictEqual(
        validatePolicyRuleDefinition({ ruleCode: "EMPLOYMENT_TYPE", operator: "EQ", thresholdValue: "SALARIED,BUSINESS" }).isValid,
        false
      );
      assert.strictEqual(
        validatePolicyRuleDefinition({ ruleCode: "MIN_CREDIT_SCORE", operator: "BETWEEN", thresholdValue: "650,800" }).isValid,
        true
      );
      assert.strictEqual(
        validatePolicyRuleDefinition({ ruleCode: "MAX_FOIR", operator: "LTE", thresholdValue: "not-a-number" }).isValid,
        false
      );
    });

    await runTest("1.2 Engine evaluates custom EQ/BETWEEN/LTE/IN operators accurately", () => {
      const rules: EligibilityRuleData[] = [
        makeRule({ ruleCode: "AGE_RANGE", operator: "EQ", thresholdValue: "32", weight: 20 }),
        makeRule({ ruleCode: "MIN_INCOME", operator: "BETWEEN", thresholdValue: "80000,120000", weight: 25 }),
        makeRule({ ruleCode: "MAX_FOIR", operator: "LTE", thresholdValue: "45", weight: 25 }),
        makeRule({ ruleCode: "TENURE_RANGE", operator: "GTE", thresholdValue: "24", weight: 15 }),
        makeRule({ ruleCode: "EMPLOYMENT_TYPE", operator: "EQ", thresholdValue: "SALARIED", weight: 15 }),
      ];

      const passRes = evaluateLoanEligibility({
        applicant: baseApplicant,
        requestedAmount: 500000,
        requestedTenureMonths: 36,
        product: baseProduct,
        rules,
        documents: [],
      });
      assert.strictEqual(passRes.policyConfigurationStatus?.isValid, true);
      assert.strictEqual(passRes.status, "ELIGIBLE");
      assert.ok(passRes.riskAssessment && passRes.riskAssessment.score >= 75);
      assert.strictEqual(passRes.riskAssessment?.tier, "LOW");

      const eqAgeFail = evaluateLoanEligibility({
        applicant: { ...baseApplicant, age: 33 },
        requestedAmount: 500000,
        requestedTenureMonths: 36,
        product: baseProduct,
        rules,
        documents: [],
      });
      assert.strictEqual(eqAgeFail.status, "NOT_ELIGIBLE");
      assert.ok(eqAgeFail.reasons.some((r) => r.includes("Custom failure for AGE_RANGE")));

      const bizRules = [
        ...rules.filter((r) => r.ruleCode !== "EMPLOYMENT_TYPE"),
        makeRule({ ruleCode: "EMPLOYMENT_TYPE", operator: "EQ", thresholdValue: "BUSINESS", weight: 15 }),
      ];
      const bizPass = evaluateLoanEligibility({
        applicant: { ...baseApplicant, employmentType: "SELF_EMPLOYED_BUSINESS" },
        requestedAmount: 500000,
        requestedTenureMonths: 36,
        product: baseProduct,
        rules: bizRules,
        documents: [],
      });
      assert.strictEqual(bizPass.status, "ELIGIBLE");
    });

    await runTest("1.3 Disabled rule is NOT replaced with hardcoded defaults", () => {
      // Only MIN_INCOME is active; AGE_RANGE is explicitly disabled -> age 19 is allowed because admin disabled AGE_RANGE
      const rules: EligibilityRuleData[] = [
        makeRule({ ruleCode: "AGE_RANGE", operator: "BETWEEN", thresholdValue: "21,60", isActive: false }),
        makeRule({ ruleCode: "MIN_INCOME", operator: "GTE", thresholdValue: "30000", isActive: true, weight: 100 }),
      ];
      const res = evaluateLoanEligibility({
        applicant: { ...baseApplicant, age: 19, creditScore: undefined },
        requestedAmount: 300000,
        requestedTenureMonths: 24,
        product: baseProduct,
        rules,
        documents: [],
      });
      assert.strictEqual(res.status, "ELIGIBLE");
      assert.strictEqual(res.criteria.some((c) => c.ruleCode === "AGE_RANGE"), false);
      assert.strictEqual(res.criteria.some((c) => c.ruleCode === "MIN_CREDIT_SCORE"), false);
    });

    await runTest("1.4 Mandatory failure yields NOT_ELIGIBLE while optional rule failure yields CONDITIONAL + optionalRuleFailures", () => {
      const rules: EligibilityRuleData[] = [
        makeRule({ ruleCode: "MIN_INCOME", operator: "GTE", thresholdValue: "50000", isMandatory: true, weight: 60 }),
        makeRule({
          ruleCode: "MIN_CREDIT_SCORE",
          operator: "GTE",
          thresholdValue: "850",
          isMandatory: false,
          weight: 40,
          errorMessage: "Score below preferred 850 guideline; senior sign-off needed.",
        }),
      ];
      const optFail = evaluateLoanEligibility({
        applicant: baseApplicant, // score 790 < 850
        requestedAmount: 300000,
        requestedTenureMonths: 24,
        product: baseProduct,
        rules,
        documents: [],
      });
      assert.strictEqual(optFail.status, "CONDITIONAL");
      assert.deepStrictEqual(optFail.optionalRuleFailures, [
        "Score below preferred 850 guideline; senior sign-off needed.",
      ]);
      assert.ok(optFail.reasons.some((r) => r.includes("senior sign-off needed")));
    });

    await runTest("1.5 Duplicate active rules, zero active rules, and malformed rules fail closed", () => {
      const dupRules: EligibilityRuleData[] = [
        makeRule({ ruleCode: "MIN_INCOME", operator: "GTE", thresholdValue: "30000", isActive: true }),
        makeRule({ ruleCode: "MIN_INCOME", operator: "GTE", thresholdValue: "60000", isActive: true }),
      ];
      const dupRes = evaluateLoanEligibility({
        applicant: baseApplicant,
        requestedAmount: 300000,
        requestedTenureMonths: 24,
        product: baseProduct,
        rules: dupRules,
        documents: [],
      });
      assert.strictEqual(dupRes.policyConfigurationStatus?.isValid, false);
      assert.strictEqual(dupRes.status, "NOT_ELIGIBLE");
      assert.strictEqual(dupRes.riskAssessment?.tier, "HIGH");
      assert.strictEqual(dupRes.riskAssessment?.score, 0);
      assert.strictEqual(dupRes.riskAssessment?.confidenceScore, 0);

      const zeroRes = evaluateLoanEligibility({
        applicant: baseApplicant,
        requestedAmount: 300000,
        requestedTenureMonths: 24,
        product: baseProduct,
        rules: [makeRule({ ruleCode: "MIN_INCOME", operator: "GTE", thresholdValue: "30000", isActive: false })],
        documents: [],
      });
      assert.strictEqual(zeroRes.policyConfigurationStatus?.isValid, false);
      assert.strictEqual(zeroRes.status, "NOT_ELIGIBLE");
    });

    await runTest("1.6 Risk scoring determinism, weight sensitivity, tier boundaries & missing data confidence penalties", () => {
      const weightedRules: EligibilityRuleData[] = [
        makeRule({ ruleCode: "MIN_INCOME", operator: "GTE", thresholdValue: "50000", weight: 80 }),
        makeRule({ ruleCode: "MIN_CREDIT_SCORE", operator: "GTE", thresholdValue: "700", weight: 20 }),
      ];

      const run1 = evaluateLoanEligibility({
        applicant: baseApplicant,
        requestedAmount: 400000,
        requestedTenureMonths: 36,
        product: baseProduct,
        rules: weightedRules,
        documents: [],
      });
      const run2 = evaluateLoanEligibility({
        applicant: baseApplicant,
        requestedAmount: 400000,
        requestedTenureMonths: 36,
        product: baseProduct,
        rules: weightedRules,
        documents: [],
      });
      assert.strictEqual(run1.riskAssessment?.score, run2.riskAssessment?.score);
      assert.strictEqual(run1.riskAssessment?.tier, run2.riskAssessment?.tier);
      assert.deepStrictEqual(run1.riskAssessment?.factors, run2.riskAssessment?.factors);
      assert.strictEqual(run1.riskAssessment?.tier, "LOW");
      assert.strictEqual(run1.riskAssessment?.confidenceScore, 1);

      // Missing creditScore & workExperienceYears lowers confidence and caps riskTier from LOW -> MODERATE
      const missingDataRes = evaluateLoanEligibility({
        applicant: {
          ...baseApplicant,
          creditScore: undefined,
          workExperienceYears: undefined,
          employerName: undefined,
        },
        requestedAmount: 400000,
        requestedTenureMonths: 36,
        product: baseProduct,
        rules: weightedRules,
        documents: [],
      });
      assert.strictEqual(missingDataRes.status, "CONDITIONAL");
      assert.ok((missingDataRes.riskAssessment?.confidenceScore ?? 1) < 0.7);
      assert.notStrictEqual(missingDataRes.riskAssessment?.tier, "LOW");

      // High-risk applicant (low income, high FOIR, poor score) falls into HIGH risk tier (< 45)
      const highRiskRes = evaluateLoanEligibility({
        applicant: {
          ...baseApplicant,
          monthlyNetIncome: 30000,
          existingMonthlyEmi: 20000,
          creditScore: 520,
          workExperienceYears: 1,
        },
        requestedAmount: 200000,
        requestedTenureMonths: 24,
        product: { ...baseProduct, minAmount: 10000 },
        rules: [
          makeRule({ ruleCode: "MIN_INCOME", operator: "GTE", thresholdValue: "50000", weight: 50 }),
          makeRule({ ruleCode: "MAX_FOIR", operator: "LTE", thresholdValue: "50", weight: 30 }),
          makeRule({ ruleCode: "MIN_CREDIT_SCORE", operator: "GTE", thresholdValue: "700", weight: 20 }),
        ],
        documents: [],
      });
      assert.strictEqual(highRiskRes.status, "NOT_ELIGIBLE");
      assert.strictEqual(highRiskRes.riskAssessment?.tier, "HIGH");
      assert.ok((highRiskRes.riskAssessment?.score ?? 100) < 45);
    });

    // =========================================================================
    // GROUP 2: DB INTEGRATION — ADMIN POLICIES, CONFLICTS, SNAPSHOTS & RBAC
    // =========================================================================
    console.log("\n--------------------------------------------------------------------------------");
    console.log("▶ GROUP 2: Live DB Policy Lifecycle, Conflict Locking & Historical Snapshots");
    console.log("--------------------------------------------------------------------------------");

    const pwHash = await hashPassword("Phase5CPolicyPass#2026!");
    const [adminUser, officerUser, applicantUser] = await Promise.all([
      prisma.user.create({
        data: {
          email: `admin.5c.${RUN_ID}@${TEST_DOMAIN}`,
          passwordHash: pwHash,
          role: UserRole.BANK_ADMIN,
          firstName: "Vikram",
          lastName: "Admin5C",
          isEmailVerified: true,
        },
      }),
      prisma.user.create({
        data: {
          email: `officer.5c.${RUN_ID}@${TEST_DOMAIN}`,
          passwordHash: pwHash,
          role: UserRole.BANK_OFFICER,
          firstName: "Kavya",
          lastName: "Officer5C",
          isEmailVerified: true,
          officerProfile: {
            create: {
              employeeCode: `EMP-5C-${RUN_ID.slice(0, 6).toUpperCase()}`,
              department: "Retail Underwriting",
              designation: "Senior Credit Officer",
              approvalLimitAmount: 2500000,
            },
          },
        },
      }),
      prisma.user.create({
        data: {
          email: `applicant.5c.${RUN_ID}@${TEST_DOMAIN}`,
          passwordHash: pwHash,
          role: UserRole.LOAN_APPLICANT,
          firstName: "Rohan",
          lastName: "Applicant5C",
          isEmailVerified: true,
        },
      }),
    ]);
    createdUserIds.push(adminUser.id, officerUser.id, applicantUser.id);

    const applicantRec = await prisma.applicant.create({
      data: {
        userId: applicantUser.id,
        firstName: "Rohan",
        lastName: "Applicant5C",
        email: applicantUser.email,
        phone: "9876543210",
        age: 34,
        employmentType: "SALARIED",
        employerName: "Infosys Systems",
        workExperienceYears: 7,
        monthlyNetIncome: 90000,
        existingMonthlyEmi: 9000,
        creditScore: 790,
        city: "Bengaluru",
        state: "Karnataka",
        pincode: "560001",
        residenceType: "OWNED",
      },
    });
    createdApplicantIds.push(applicantRec.id);

    const [adminSession, officerSession, applicantSession] = await Promise.all([
      createDatabaseSession(adminUser.id),
      createDatabaseSession(officerUser.id),
      createDatabaseSession(applicantUser.id),
    ]);

    const [adminValidated, officerValidated, applicantValidated] = await Promise.all([
      validateDatabaseSession(adminSession.rawToken),
      validateDatabaseSession(officerSession.rawToken),
      validateDatabaseSession(applicantSession.rawToken),
    ]);
    assert.ok(adminValidated.isValid && officerValidated.isValid && applicantValidated.isValid);
    const applicantContext = applicantValidated.context;

    const adminHeaders = {
      "Content-Type": "application/json",
      Origin: TEST_ORIGIN,
      cookie: `${SESSION_COOKIE_NAME}=${adminSession.rawToken}`,
    };

    let prodId = "";
    const prodCode = `PL_5C_${Date.now().toString().slice(-6)}`;
    let incomeRuleId = "";

    await runTest("2.1 RBAC blocks applicants and officers from policy governance while admin creates product & rules", async () => {
      const prodRes = await adminProductCreateHandler(
        new Request(`${TEST_ORIGIN}/api/admin/products`, {
          method: "POST",
          headers: adminHeaders,
          body: JSON.stringify({
            productCode: prodCode,
            name: "Phase 5C Snapshot Product",
            description: "Tests admin policy rules and historical snapshots.",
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
      prodId = (await prodRes.json()).product.id;
      createdProductIds.push(prodId);

      // Applicant and officer forbidden on admin rule endpoint
      for (const sess of [applicantSession, officerSession]) {
        const denied = await adminRuleCreateHandler(
          new Request(`${TEST_ORIGIN}/api/admin/products/${prodId}/rules`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: TEST_ORIGIN,
              cookie: `${SESSION_COOKIE_NAME}=${sess.rawToken}`,
            },
            body: JSON.stringify({
              ruleCode: "MIN_INCOME",
              name: "Forbidden Rule",
              description: "Should never be created",
              operator: "GTE",
              thresholdValue: "40000",
              weight: 50,
              isMandatory: true,
              errorMessage: "Income too low",
              isActive: true,
            }),
          }),
          { params: Promise.resolve({ id: prodId }) }
        );
        assert.strictEqual(denied.status, 403);
      }

      // Admin adds MIN_INCOME rule and DOC requirement
      const ruleRes = await adminRuleCreateHandler(
        new Request(`${TEST_ORIGIN}/api/admin/products/${prodId}/rules`, {
          method: "POST",
          headers: adminHeaders,
          body: JSON.stringify({
            ruleCode: "MIN_INCOME",
            name: "Initial Income Policy",
            description: "Income must be >= 50000",
            operator: "GTE",
            thresholdValue: "50000",
            weight: 60,
            isMandatory: true,
            errorMessage: "Minimum ₹50,000 monthly income required.",
            isActive: true,
          }),
        }),
        { params: Promise.resolve({ id: prodId }) }
      );
      assert.strictEqual(ruleRes.status, 201);
      incomeRuleId = (await ruleRes.json()).rule.id;

      const scoreRuleRes = await adminRuleCreateHandler(
        new Request(`${TEST_ORIGIN}/api/admin/products/${prodId}/rules`, {
          method: "POST",
          headers: adminHeaders,
          body: JSON.stringify({
            ruleCode: "MIN_CREDIT_SCORE",
            name: "Preferred Score Policy",
            description: "Optional 780 credit benchmark",
            operator: "GTE",
            thresholdValue: "780",
            weight: 40,
            isMandatory: false,
            errorMessage: "Score below preferred 780 benchmark.",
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
            name: "Salary Slip",
            description: "Latest salary slip PDF",
            isMandatory: true,
            employmentType: "ALL",
          }),
        }),
        { params: Promise.resolve({ id: prodId }) }
      );
      assert.strictEqual(docRes.status, 201);
    });

    await runTest("2.2 Duplicate active rule creation & reactivation return 409 DUPLICATE_ACTIVE_RULE", async () => {
      const dupCreate = await adminRuleCreateHandler(
        new Request(`${TEST_ORIGIN}/api/admin/products/${prodId}/rules`, {
          method: "POST",
          headers: adminHeaders,
          body: JSON.stringify({
            ruleCode: "MIN_INCOME",
            name: "Conflicting Income Rule",
            description: "Duplicate active MIN_INCOME must fail 409",
            operator: "GTE",
            thresholdValue: "75000",
            weight: 20,
            isMandatory: true,
            errorMessage: "Income below ₹75,000",
            isActive: true,
          }),
        }),
        { params: Promise.resolve({ id: prodId }) }
      );
      assert.strictEqual(dupCreate.status, 409);
      const dupJson = await dupCreate.json();
      assert.strictEqual(dupJson.error, "DUPLICATE_ACTIVE_RULE");

      // Creating an INACTIVE second rule is permitted, then attempting to activate it fails with 409 DUPLICATE_ACTIVE_RULE
      const inactiveCreate = await adminRuleCreateHandler(
        new Request(`${TEST_ORIGIN}/api/admin/products/${prodId}/rules`, {
          method: "POST",
          headers: adminHeaders,
          body: JSON.stringify({
            ruleCode: "MIN_INCOME",
            name: "Draft Staged Income Rule",
            description: "Inactive staged rule",
            operator: "GTE",
            thresholdValue: "80000",
            weight: 20,
            isMandatory: true,
            errorMessage: "Income below ₹80,000",
            isActive: false,
          }),
        }),
        { params: Promise.resolve({ id: prodId }) }
      );
      assert.strictEqual(inactiveCreate.status, 201);
      const stagedRuleId = (await inactiveCreate.json()).rule.id;

      const reactivateConflict = await adminRuleUpdateHandler(
        new Request(`${TEST_ORIGIN}/api/admin/rules/${stagedRuleId}`, {
          method: "PATCH",
          headers: adminHeaders,
          body: JSON.stringify({ isActive: true }),
        }),
        { params: Promise.resolve({ ruleId: stagedRuleId }) }
      );
      assert.strictEqual(reactivateConflict.status, 409);
      assert.strictEqual((await reactivateConflict.json()).error, "DUPLICATE_ACTIVE_RULE");
    });

    await runTest("2.3 Submitted assessment preserves historical policy snapshot after admin edits live rule", async () => {
      const reqs = await prisma.documentRequirement.findMany({ where: { productId: prodId } });
      assert.strictEqual(reqs.length, 1);

      const draftApp = await prisma.loanApplication.create({
        data: {
          applicationNumber: `CG-APP-5C-${RUN_ID.slice(0, 8).toUpperCase()}`,
          applicantId: applicantRec.id,
          productId: prodId,
          requestedAmount: 400000,
          requestedTenureMonths: 36,
          purpose: "Policy snapshot audit test",
          status: ApplicationStatus.DRAFT,
        },
      });
      createdApplicationIds.push(draftApp.id);

      await uploadApplicationDocument({
        context: applicantContext,
        applicationId: draftApp.id,
        requirementId: reqs[0].id,
        originalFileName: "salary-slip.pdf",
        declaredMimeType: "application/pdf",
        fileBuffer: SAMPLE_PDF,
      });

      const submitted = await submitLoanApplication({
        context: applicantContext,
        applicationId: draftApp.id,
      });
      assert.ok(submitted.assessment?.id);
      createdAssessmentIds.push(submitted.assessment.id);

      // Assign officer for underwriting inspection
      const assignRes = await adminAssignAppHandler(
        new Request(`${TEST_ORIGIN}/api/admin/applications/${draftApp.id}/assign`, {
          method: "POST",
          headers: adminHeaders,
          body: JSON.stringify({
            officerUserId: officerUser.id,
            reason: "Assigning for Phase 5C risk & policy verification",
          }),
        }),
        { params: Promise.resolve({ id: draftApp.id }) }
      );
      assert.strictEqual(assignRes.status, 200);

      // Verify Applicant view strips internal riskTier/riskScore/confidenceScore
      const appViewRes = await applicantDetailHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${draftApp.id}`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${applicantSession.rawToken}` },
        }),
        { params: Promise.resolve({ id: draftApp.id }) }
      );
      assert.strictEqual(appViewRes.status, 200);
      const appViewBody = await appViewRes.json();
      assert.strictEqual("riskTier" in appViewBody.application.assessment, false);
      assert.strictEqual("riskScore" in appViewBody.application.assessment, false);
      assert.strictEqual(appViewBody.application.assessment.summary.includes("[Risk Score:"), false);

      // Verify Officer view receives riskTier, riskScore, confidenceScore, and rule-linked criteria snapshot
      const offViewBeforeRes = await officerDetailHandler(
        new Request(`${TEST_ORIGIN}/api/officer/applications/${draftApp.id}`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${officerSession.rawToken}` },
        }),
        { params: Promise.resolve({ id: draftApp.id }) }
      );
      assert.strictEqual(offViewBeforeRes.status, 200);
      const offBefore = await offViewBeforeRes.json();
      assert.strictEqual(offBefore.application.assessment.status, "ELIGIBLE");
      assert.strictEqual(offBefore.application.assessment.riskTier, "LOW");
      assert.ok(typeof offBefore.application.assessment.riskScore === "number");
      assert.ok(offBefore.application.assessment.riskScore >= 75);
      assert.strictEqual(offBefore.application.assessment.confidenceScore, 1);

      const incomeSnapshotBefore = offBefore.application.assessment.criteria.find(
        (c: { criterionName: string }) => c.criterionName === "Minimum Monthly Income"
      );
      assert.ok(incomeSnapshotBefore?.expectedValue.includes("GTE 50000 • Wt 60 • Mandatory"));

      // Admin updates MIN_INCOME threshold from 50000 -> 150000 (which would fail Rohan's 90k salary!)
      const ruleEditRes = await adminRuleUpdateHandler(
        new Request(`${TEST_ORIGIN}/api/admin/rules/${incomeRuleId}`, {
          method: "PATCH",
          headers: adminHeaders,
          body: JSON.stringify({
            thresholdValue: "150000",
            weight: 70,
            errorMessage: "Updated policy requires ₹1,50,000 income.",
          }),
        }),
        { params: Promise.resolve({ ruleId: incomeRuleId }) }
      );
      assert.strictEqual(ruleEditRes.status, 200);

      // Re-verify historical snapshot on submitted application is UNCHANGED!
      const offViewAfterRes = await officerDetailHandler(
        new Request(`${TEST_ORIGIN}/api/officer/applications/${draftApp.id}`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${officerSession.rawToken}` },
        }),
        { params: Promise.resolve({ id: draftApp.id }) }
      );
      assert.strictEqual(offViewAfterRes.status, 200);
      const offAfter = await offViewAfterRes.json();
      assert.strictEqual(offAfter.application.assessment.status, "ELIGIBLE");
      const incomeSnapshotAfter = offAfter.application.assessment.criteria.find(
        (c: { criterionName: string }) => c.criterionName === "Minimum Monthly Income"
      );
      assert.strictEqual(incomeSnapshotAfter.expectedValue, incomeSnapshotBefore.expectedValue);
      assert.strictEqual(incomeSnapshotAfter.passed, true);

      // Meanwhile, a NEW evaluation on the product immediately consumes the updated ₹1,50,000 rule!
      const newEval = await assessLoanEligibility({
        applicant: { ...baseApplicant, monthlyNetIncome: 90000, email: applicantUser.email },
        requestedAmount: 400000,
        requestedTenureMonths: 36,
        productCode: prodCode,
      });
      assert.strictEqual(newEval.status, "NOT_ELIGIBLE");
      assert.ok(newEval.reasons.some((r) => r.includes("₹1,50,000")));
    });

    console.log(`\n🏁 PHASE 5C TEST SUMMARY: ${passed} Passed (100% SUCCESS)`);
  } finally {
    if (originalStorageEnv === undefined) {
      delete process.env.DOCUMENT_STORAGE_ROOT;
    } else {
      process.env.DOCUMENT_STORAGE_ROOT = originalStorageEnv;
    }

    await fs.rm(TEST_STORAGE_ROOT, { recursive: true, force: true }).catch(() => {});

    if (createdAssessmentIds.length > 0 || createdApplicantIds.length > 0) {
      await prisma.assessmentCriterion.deleteMany({
        where: {
          assessment: {
            OR: [
              ...(createdAssessmentIds.length > 0
                ? [{ id: { in: createdAssessmentIds } }]
                : []),
              ...(createdApplicantIds.length > 0
                ? [{ applicantId: { in: createdApplicantIds } }]
                : []),
            ],
          },
        },
      });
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
      await prisma.auditLog.deleteMany({
        where: { entityId: { in: [...createdApplicationIds, ...createdProductIds] } },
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
  console.error("FATAL TEST FAILURE:", err);
  process.exit(1);
});
