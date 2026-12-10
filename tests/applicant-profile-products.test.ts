import "dotenv/config";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Prisma } from "../src/generated/prisma/client";
import { UserRole } from "../src/generated/prisma/enums";
import { prisma } from "../src/lib/prisma";
import { hashPassword } from "../src/lib/auth/password";
import { createDatabaseSession, SESSION_COOKIE_NAME } from "../src/lib/auth/session";
import {
  calculateProfileCompletion,
  deriveAgeFromDateOfBirth,
  parseIsoDateStrict,
  UpdateApplicantProfileSchema,
} from "../src/lib/applicant/profile";
import {
  getApplicantProductCatalogue,
  computeProductEmiEstimate,
  createProductsCatalogueResponse,
} from "../src/lib/applicant/products";
import { calculateReducingBalanceEmi } from "../src/services/eligibility/financial-math";
import { ILoanDataProvider } from "../src/services/data/types";
import {
  GET as getProfileHandler,
  PUT as putProfileHandler,
} from "../src/app/api/applicant/profile/route";
import { GET as getDashboardHandler } from "../src/app/api/applicant/dashboard/route";
import { GET as getProductsHandler } from "../src/app/api/applicant/products/route";
import { AuthContext, AuthUser } from "../src/contexts/auth-context";
import ApplicantDashboardLayout from "../src/app/dashboard/layout";
import ApplicantProfilePage from "../src/app/dashboard/profile/page";
import ApplicantProductsPage from "../src/app/dashboard/products/page";
import { ProductDetailModal } from "../src/components/applicant/product-detail-modal";

const TEST_DOMAIN = "cg-test-domain.org";
const TEST_ORIGIN = "http://localhost:3000";
const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

let passedCount = 0;
let totalCount = 0;

async function runTest(name: string, fn: () => void | Promise<void>) {
  totalCount++;
  try {
    await fn();
    passedCount++;
    console.log(`  ✅ [PASS] ${name}`);
  } catch (err) {
    console.error(`  ❌ [FAIL] ${name}`);
    console.error(err);
    throw err;
  }
}

async function runSuite() {
  console.log("================================================================================");
  console.log("🧪 CrediGuide AI — Phase 4B.2: Applicant Profile & Product Catalogue Test Suite");
  console.log("================================================================================\n");

  const createdUserIds: string[] = [];
  const createdApplicantIds: string[] = [];
  const createdAssessmentIds: string[] = [];

  try {
    // =========================================================================
    // GROUP 1: SHARED PROFILE UTILITY & STRICT ZOD VALIDATION
    // =========================================================================
    console.log("--------------------------------------------------------------------------------");
    console.log("▶ GROUP 1: Shared Profile Utility, DOB/Age Derivation & Validation");
    console.log("--------------------------------------------------------------------------------");

    await runTest("1.1 parseIsoDateStrict accepts valid YYYY-MM-DD / ISO timestamps and rejects malformed inputs", () => {
      const valid = parseIsoDateStrict("1995-05-15");
      assert.ok(valid instanceof Date);
      assert.strictEqual(valid.getUTCFullYear(), 1995);
      assert.strictEqual(valid.getUTCMonth(), 4);
      assert.strictEqual(valid.getUTCDate(), 15);

      const validTimestamp = parseIsoDateStrict("1995-05-15T10:30:00.000Z");
      assert.ok(validTimestamp instanceof Date);
      assert.strictEqual(validTimestamp.toISOString(), "1995-05-15T00:00:00.000Z");

      const validOffsetTimestamp = parseIsoDateStrict("1995-05-15T14:30:00+05:30");
      assert.ok(validOffsetTimestamp instanceof Date);

      assert.ok(parseIsoDateStrict("2020-02-29") instanceof Date, "Valid leap day must pass");
      assert.strictEqual(parseIsoDateStrict("2021-02-29"), null, "Non-leap Feb 29 must be rejected");
      assert.strictEqual(parseIsoDateStrict("2020-02-30"), null, "Feb 30 must be rejected");
      assert.strictEqual(parseIsoDateStrict("2020-02-30T00:00:00Z"), null, "Invalid calendar timestamp must be rejected");
      assert.strictEqual(parseIsoDateStrict("1995-05-15Tinvalid"), null, "Malformed timestamp suffix must be rejected");
      assert.strictEqual(parseIsoDateStrict("1995-05-15T25:00:00Z"), null, "Out-of-range hour must be rejected");
      assert.strictEqual(parseIsoDateStrict("1995-05-15 10:00:00"), null, "Space-separated timestamp must be rejected");
      assert.strictEqual(parseIsoDateStrict("15-05-1995"), null, "Non-ISO format must be rejected");
      assert.strictEqual(parseIsoDateStrict("invalid"), null);
    });

    await runTest("1.2 deriveAgeFromDateOfBirth calculates exact completed years across birthday boundary", () => {
      const dob = new Date(Date.UTC(1996, 5, 15)); // June 15, 1996
      const dayBefore = new Date(Date.UTC(2026, 5, 14));
      const dayOf = new Date(Date.UTC(2026, 5, 15));

      assert.strictEqual(deriveAgeFromDateOfBirth(dob, dayBefore), 29);
      assert.strictEqual(deriveAgeFromDateOfBirth(dob, dayOf), 30);
    });

    await runTest("1.3 calculateProfileCompletion distinguishes salaried vs self-employed field requirements", () => {
      const base = {
        firstName: "Neha",
        lastName: "Verma",
        email: `neha@${TEST_DOMAIN}`,
        phone: "9876543210",
        employmentType: "SELF_EMPLOYED",
        employerName: null,
        monthlyNetIncome: new Prisma.Decimal("90000.00"),
        city: "Pune",
        state: "Maharashtra",
        pincode: "411001",
        residenceType: "OWNED",
        age: 31,
        dateOfBirth: new Date("1995-01-10"),
      };

      const selfEmpResult = calculateProfileCompletion(base);
      assert.strictEqual(selfEmpResult.totalFields, 11);
      assert.strictEqual(selfEmpResult.percentage, 100);
      assert.strictEqual(selfEmpResult.isComplete, true);

      const salariedMissingEmployer = calculateProfileCompletion({
        ...base,
        employmentType: "SALARIED",
        employerName: null,
      });
      assert.strictEqual(salariedMissingEmployer.totalFields, 12);
      assert.strictEqual(salariedMissingEmployer.completedFields, 11);
      assert.strictEqual(salariedMissingEmployer.isComplete, false);
      assert.deepStrictEqual(salariedMissingEmployer.missingFields, ["Employer Name"]);
    });

    await runTest("1.4 UpdateApplicantProfileSchema rejects role, email, age, and invalid financial inputs", () => {
      assert.strictEqual(
        UpdateApplicantProfileSchema.safeParse({}).success,
        false,
        "Must reject empty update object {}"
      );
      assert.strictEqual(
        UpdateApplicantProfileSchema.safeParse({ role: "BANK_ADMIN" }).success,
        false,
        "Must reject role mass-assignment"
      );
      assert.strictEqual(
        UpdateApplicantProfileSchema.safeParse({ email: `other@${TEST_DOMAIN}` }).success,
        false,
        "Must reject email modification"
      );
      assert.strictEqual(
        UpdateApplicantProfileSchema.safeParse({ age: 30 }).success,
        false,
        "Must reject direct client-supplied age"
      );
      assert.strictEqual(
        UpdateApplicantProfileSchema.safeParse({ monthlyNetIncome: 0 }).success,
        false,
        "Must reject zero monthly income"
      );
      assert.strictEqual(
        UpdateApplicantProfileSchema.safeParse({ existingMonthlyEmi: -500 }).success,
        false,
        "Must reject negative EMI"
      );
      assert.strictEqual(
        UpdateApplicantProfileSchema.safeParse({ creditScore: 250 }).success,
        false,
        "Must reject credit score < 300"
      );
      assert.strictEqual(
        UpdateApplicantProfileSchema.safeParse({ pincode: "56001" }).success,
        false,
        "Must reject 5-digit PIN code"
      );
      assert.strictEqual(
        UpdateApplicantProfileSchema.safeParse({ dateOfBirth: "2099-01-01" }).success,
        false,
        "Must reject future DOB"
      );
      assert.strictEqual(
        UpdateApplicantProfileSchema.safeParse({
          firstName: "Aarav",
          workExperienceYears: 4.5,
          monthlyNetIncome: 75000,
          pincode: "560001",
          residenceType: "RENTED",
        }).success,
        true
      );
    });

    // =========================================================================
    // GROUP 2: APPLICANT PROFILE API (REAL DB + AUTH + CSRF + OWNERSHIP)
    // =========================================================================
    console.log("\n--------------------------------------------------------------------------------");
    console.log("▶ GROUP 2: Applicant Profile API (GET / PUT / Ownership / CSRF)");
    console.log("--------------------------------------------------------------------------------");

    const pwHash = await hashPassword("TestStrongPass#2026!");

    // Provision Applicant A
    const userA = await prisma.user.create({
      data: {
        email: `profile.a.${RUN_ID}@${TEST_DOMAIN}`,
        passwordHash: pwHash,
        role: UserRole.LOAN_APPLICANT,
        firstName: "Karan",
        lastName: "Malhotra",
        phone: "9811111111",
        isActive: true,
        isEmailVerified: true,
      },
    });
    createdUserIds.push(userA.id);

    const applicantA = await prisma.applicant.create({
      data: {
        userId: userA.id,
        firstName: "Karan",
        lastName: "Malhotra",
        email: userA.email,
        phone: "9811111111",
        employmentType: "SALARIED",
        employerName: "Infosys",
        monthlyNetIncome: new Prisma.Decimal("65000.00"),
        existingMonthlyEmi: new Prisma.Decimal("5000.00"),
        creditScore: 760,
        city: "Bengaluru",
        state: "Karnataka",
      },
    });
    createdApplicantIds.push(applicantA.id);

    // Provision Applicant B (to verify zero cross-applicant IDOR)
    const userB = await prisma.user.create({
      data: {
        email: `profile.b.${RUN_ID}@${TEST_DOMAIN}`,
        passwordHash: pwHash,
        role: UserRole.LOAN_APPLICANT,
        firstName: "Riya",
        lastName: "Kapoor",
        isActive: true,
        isEmailVerified: true,
      },
    });
    createdUserIds.push(userB.id);

    const applicantB = await prisma.applicant.create({
      data: {
        userId: userB.id,
        firstName: "Riya",
        lastName: "Kapoor",
        email: userB.email,
        employmentType: "SELF_EMPLOYED",
        monthlyNetIncome: new Prisma.Decimal("120000.00"),
        existingMonthlyEmi: new Prisma.Decimal("0.00"),
      },
    });
    createdApplicantIds.push(applicantB.id);

    // Provision Officer & Admin (to verify role rejection)
    const officerUser = await prisma.user.create({
      data: {
        email: `officer.4b2.${RUN_ID}@${TEST_DOMAIN}`,
        passwordHash: pwHash,
        role: UserRole.BANK_OFFICER,
        firstName: "Vikram",
        lastName: "Rao",
        isActive: true,
        isEmailVerified: true,
      },
    });
    createdUserIds.push(officerUser.id);

    const adminUser = await prisma.user.create({
      data: {
        email: `admin.4b2.${RUN_ID}@${TEST_DOMAIN}`,
        passwordHash: pwHash,
        role: UserRole.BANK_ADMIN,
        firstName: "Ananya",
        lastName: "Iyer",
        isActive: true,
        isEmailVerified: true,
      },
    });
    createdUserIds.push(adminUser.id);

    // Provision LOAN_APPLICANT without an Applicant record (404 case)
    const orphanApplicantUser = await prisma.user.create({
      data: {
        email: `orphan.4b2.${RUN_ID}@${TEST_DOMAIN}`,
        passwordHash: pwHash,
        role: UserRole.LOAN_APPLICANT,
        firstName: "Orphan",
        lastName: "User",
        isActive: true,
        isEmailVerified: true,
      },
    });
    createdUserIds.push(orphanApplicantUser.id);

    // Provision temporary synthetic-guard test records (strictly scoped to RUN_ID for safe cleanup)
    const demoIdUser = await prisma.user.create({
      data: {
        email: `demo.id.guard.${RUN_ID}@${TEST_DOMAIN}`,
        passwordHash: pwHash,
        role: UserRole.LOAN_APPLICANT,
        firstName: "DemoId",
        lastName: "Guard",
        isActive: true,
        isEmailVerified: true,
      },
    });
    createdUserIds.push(demoIdUser.id);
    const demoIdApplicant = await prisma.applicant.create({
      data: {
        id: `demo-app-test-${RUN_ID}`,
        userId: demoIdUser.id,
        firstName: "DemoId",
        lastName: "Guard",
        email: demoIdUser.email,
        employmentType: "SALARIED",
        monthlyNetIncome: new Prisma.Decimal("50000.00"),
      },
    });
    createdApplicantIds.push(demoIdApplicant.id);

    const demoEmailUser = await prisma.user.create({
      data: {
        email: `Demo.Guard.${RUN_ID}@Example.com`,
        passwordHash: pwHash,
        role: UserRole.LOAN_APPLICANT,
        firstName: "DemoEmail",
        lastName: "Guard",
        isActive: true,
        isEmailVerified: true,
      },
    });
    createdUserIds.push(demoEmailUser.id);
    const demoEmailApplicant = await prisma.applicant.create({
      data: {
        userId: demoEmailUser.id,
        firstName: "DemoEmail",
        lastName: "Guard",
        email: demoEmailUser.email,
        employmentType: "SALARIED",
        monthlyNetIncome: new Prisma.Decimal("50000.00"),
      },
    });
    createdApplicantIds.push(demoEmailApplicant.id);

    // Seed a prior assessment on Applicant A to confirm profile edits never mutate prior assessments
    const stdProduct = await prisma.loanProduct.findUnique({
      where: { productCode: "PL_STANDARD" },
    });
    let priorAssessmentId: string | null = null;
    if (stdProduct) {
      const priorAssessment = await prisma.eligibilityAssessment.create({
        data: {
          applicantId: applicantA.id,
          productId: stdProduct.id,
          requestedAmount: new Prisma.Decimal("500000.00"),
          requestedTenureMonths: 36,
          status: "ELIGIBLE",
          eligibleAmount: new Prisma.Decimal("900000.00"),
          summary: "Immutable prior assessment snapshot",
          source: "PORTAL",
        },
      });
      priorAssessmentId = priorAssessment.id;
      createdAssessmentIds.push(priorAssessment.id);
    }

    const sessionA = await createDatabaseSession(userA.id);
    const officerSession = await createDatabaseSession(officerUser.id);
    const adminSession = await createDatabaseSession(adminUser.id);
    const orphanSession = await createDatabaseSession(orphanApplicantUser.id);
    const demoIdSession = await createDatabaseSession(demoIdUser.id);
    const demoEmailSession = await createDatabaseSession(demoEmailUser.id);

    await runTest("2.1 Unauthenticated GET and PUT /api/applicant/profile return HTTP 401", async () => {
      const getRes = await getProfileHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/profile`, { method: "GET" })
      );
      assert.strictEqual(getRes.status, 401);

      const putRes = await putProfileHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/profile`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
          },
          body: JSON.stringify({ firstName: "Hacker" }),
        })
      );
      assert.strictEqual(putRes.status, 401);
    });

    await runTest("2.2 Non-applicant roles (BANK_OFFICER and BANK_ADMIN) are rejected with HTTP 403", async () => {
      const officerRes = await getProfileHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/profile`, {
          method: "GET",
          headers: {
            cookie: `${SESSION_COOKIE_NAME}=${officerSession.rawToken}`,
          },
        })
      );
      assert.strictEqual(officerRes.status, 403);

      const adminGetRes = await getProfileHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/profile`, {
          method: "GET",
          headers: {
            cookie: `${SESSION_COOKIE_NAME}=${adminSession.rawToken}`,
          },
        })
      );
      assert.strictEqual(adminGetRes.status, 403);

      const adminPutRes = await putProfileHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/profile`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${adminSession.rawToken}`,
          },
          body: JSON.stringify({ firstName: "Admin" }),
        })
      );
      assert.strictEqual(adminPutRes.status, 403);
    });

    await runTest("2.3 CSRF enforcement rejects cross-origin PUT (403) and non-JSON PUT (415)", async () => {
      const crossOriginRes = await putProfileHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/profile`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Origin: "https://evil.attacker.example",
            cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
          },
          body: JSON.stringify({ city: "Mumbai" }),
        })
      );
      assert.strictEqual(crossOriginRes.status, 403);

      const badCtRes = await putProfileHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/profile`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
          },
          body: "city=Mumbai",
        })
      );
      assert.strictEqual(badCtRes.status, 415);
    });

    await runTest("2.4 Authenticated applicant GET returns full serialized profile without secrets & blocks IDOR", async () => {
      const res = await getProfileHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/profile?applicantId=${applicantB.id}`, {
          method: "GET",
          headers: {
            cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
          },
        })
      );
      assert.strictEqual(res.status, 200);
      const body = await res.json();
      assert.strictEqual(body.success, true);
      assert.strictEqual(body.profile.id, applicantA.id, "Must return strictly own profile, ignoring query IDOR");
      assert.strictEqual(body.profile.email, userA.email);
      assert.strictEqual(body.profile.monthlyNetIncome, 65000);
      assert.strictEqual(body.profile.existingMonthlyEmi, 5000);
      assert.strictEqual(body.profile.creditScore, 760);

      const rawJson = JSON.stringify(body);
      assert.strictEqual(rawJson.includes("passwordHash"), false);
      assert.strictEqual(rawJson.includes("tokenHash"), false);
      assert.strictEqual(rawJson.includes(applicantB.id), false);
    });

    await runTest("2.5 Valid PUT updates profile, derives age from DOB, syncs User, and updates completion", async () => {
      const res = await putProfileHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/profile?applicantId=${applicantB.id}`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
          },
          body: JSON.stringify({
            firstName: "Karanveer",
            lastName: "Malhotra-Updated",
            phone: "9822222222",
            dateOfBirth: "1994-03-10",
            workExperienceYears: 6.5,
            pincode: "560001",
            residenceType: "OWNED",
          }),
        })
      );

      assert.strictEqual(res.status, 200);
      const body = await res.json();
      assert.strictEqual(body.success, true);
      assert.strictEqual(body.profile.firstName, "Karanveer");
      assert.strictEqual(body.profile.lastName, "Malhotra-Updated");
      assert.strictEqual(body.profile.phone, "9822222222");
      assert.strictEqual(body.profile.dateOfBirth, "1994-03-10");
      assert.strictEqual(
        body.profile.age,
        deriveAgeFromDateOfBirth(new Date(Date.UTC(1994, 2, 10)))
      );
      assert.strictEqual(body.profile.workExperienceYears, 6.5);
      assert.strictEqual(body.profile.pincode, "560001");
      assert.strictEqual(body.profile.residenceType, "OWNED");
      assert.strictEqual(body.profile.profileCompletion.percentage, 100);
      assert.strictEqual(body.profile.profileCompletion.isComplete, true);

      // Verify omitted fields preserved
      assert.strictEqual(body.profile.monthlyNetIncome, 65000);
      assert.strictEqual(body.profile.employerName, "Infosys");
      assert.strictEqual(body.profile.city, "Bengaluru");

      // Verify User synchronization
      const syncedUser = await prisma.user.findUnique({ where: { id: userA.id } });
      assert.strictEqual(syncedUser?.firstName, "Karanveer");
      assert.strictEqual(syncedUser?.lastName, "Malhotra-Updated");
      assert.strictEqual(syncedUser?.phone, "9822222222");

      // Verify Applicant B untouched
      const untouchedB = await prisma.applicant.findUnique({ where: { id: applicantB.id } });
      assert.strictEqual(untouchedB?.firstName, "Riya");
    });

    await runTest("2.6 Partial PUT preserves all omitted fields and leaves prior assessments untouched", async () => {
      const res = await putProfileHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/profile`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
          },
          body: JSON.stringify({
            monthlyNetIncome: 82000,
          }),
        })
      );
      assert.strictEqual(res.status, 200);
      const body = await res.json();
      assert.strictEqual(body.profile.monthlyNetIncome, 82000);
      assert.strictEqual(body.profile.firstName, "Karanveer", "First name must remain preserved");
      assert.strictEqual(body.profile.pincode, "560001", "Pincode must remain preserved");

      if (priorAssessmentId) {
        const assessment = await prisma.eligibilityAssessment.findUnique({
          where: { id: priorAssessmentId },
        });
        assert.strictEqual(assessment?.status, "ELIGIBLE");
        assert.strictEqual(Number(assessment?.eligibleAmount), 900000);
      }
    });

    await runTest("2.7 PUT rejects email immutability & privilege escalation attempts (400)", async () => {
      const res = await putProfileHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/profile`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
          },
          body: JSON.stringify({
            email: "hijack@cg-test-domain.org",
            role: "BANK_ADMIN",
          }),
        })
      );
      assert.strictEqual(res.status, 400);

      const userAfter = await prisma.user.findUnique({ where: { id: userA.id } });
      assert.strictEqual(userAfter?.email, userA.email);
      assert.strictEqual(userAfter?.role, UserRole.LOAN_APPLICANT);
    });

    await runTest("2.8 Dashboard regression: GET /api/applicant/dashboard stays minimized and completion matches Profile API", async () => {
      const [dashRes, profRes] = await Promise.all([
        getDashboardHandler(
          new Request(`${TEST_ORIGIN}/api/applicant/dashboard`, {
            headers: { cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}` },
          })
        ),
        getProfileHandler(
          new Request(`${TEST_ORIGIN}/api/applicant/profile`, {
            headers: { cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}` },
          })
        ),
      ]);

      assert.strictEqual(dashRes.status, 200);
      assert.strictEqual(profRes.status, 200);

      const dashJson = await dashRes.json();
      const profJson = await profRes.json();

      assert.deepStrictEqual(
        dashJson.applicant.profileCompletion,
        profJson.profile.profileCompletion
      );

      const applicantKeys = Object.keys(dashJson.applicant);
      assert.deepStrictEqual(applicantKeys.sort(), [
        "firstName",
        "id",
        "lastName",
        "profileCompletion",
      ]);
      assert.strictEqual("user" in dashJson, false);
    });

    await runTest("2.9 Missing applicant record returns HTTP 404 on GET and PUT", async () => {
      const getMissing = await getProfileHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/profile`, {
          method: "GET",
          headers: { cookie: `${SESSION_COOKIE_NAME}=${orphanSession.rawToken}` },
        })
      );
      assert.strictEqual(getMissing.status, 404);
      const getBody = await getMissing.json();
      assert.strictEqual(getBody.error, "PROFILE_NOT_FOUND");

      const putMissing = await putProfileHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/profile`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${orphanSession.rawToken}`,
          },
          body: JSON.stringify({ firstName: "Ghost" }),
        })
      );
      assert.strictEqual(putMissing.status, 404);
      const putBody = await putMissing.json();
      assert.strictEqual(putBody.error, "PROFILE_NOT_FOUND");
    });

    await runTest("2.10 PUT rejects empty JSON {} (400 VALIDATION_FAILED) and malformed JSON (400 INVALID_JSON)", async () => {
      const emptyRes = await putProfileHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/profile`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
          },
          body: JSON.stringify({}),
        })
      );
      assert.strictEqual(emptyRes.status, 400);
      const emptyBody = await emptyRes.json();
      assert.strictEqual(emptyBody.error, "VALIDATION_FAILED");

      const badJsonRes = await putProfileHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/profile`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
          },
          body: "{not-valid-json",
        })
      );
      assert.strictEqual(badJsonRes.status, 400);
      const badJsonBody = await badJsonRes.json();
      assert.strictEqual(badJsonBody.error, "INVALID_JSON");
    });

    await runTest("2.11 PUT cleanly clears nullable fields (phone, employerName, dateOfBirth+age, creditScore)", async () => {
      const res = await putProfileHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/profile`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
          },
          body: JSON.stringify({
            phone: null,
            employerName: "",
            dateOfBirth: null,
            creditScore: null,
          }),
        })
      );
      assert.strictEqual(res.status, 200);
      const body = await res.json();
      assert.strictEqual(body.profile.phone, null);
      assert.strictEqual(body.profile.employerName, null);
      assert.strictEqual(body.profile.dateOfBirth, null);
      assert.strictEqual(body.profile.age, null, "Derived age must clear when dateOfBirth is cleared");
      assert.strictEqual(body.profile.creditScore, null);
      // Verify required fields remain intact
      assert.strictEqual(body.profile.firstName, "Karanveer");
      assert.strictEqual(body.profile.monthlyNetIncome, 82000);

      const userSynced = await prisma.user.findUnique({ where: { id: userA.id } });
      assert.strictEqual(userSynced?.phone, null, "User phone must sync to null");
    });

    await runTest("2.12 Synthetic applicant protection blocks PUT by demo-app- ID prefix and @example.com email", async () => {
      const idRes = await putProfileHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/profile`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${demoIdSession.rawToken}`,
          },
          body: JSON.stringify({ city: "Chennai" }),
        })
      );
      assert.strictEqual(idRes.status, 403);
      const idBody = await idRes.json();
      assert.strictEqual(idBody.error, "DEMO_APPLICANT_PROTECTED");

      const emailRes = await putProfileHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/profile`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${demoEmailSession.rawToken}`,
          },
          body: JSON.stringify({ city: "Chennai" }),
        })
      );
      assert.strictEqual(emailRes.status, 403);
      const emailBody = await emailRes.json();
      assert.strictEqual(emailBody.error, "DEMO_APPLICANT_PROTECTED");
    });

    // =========================================================================
    // GROUP 3: LOAN PRODUCT CATALOGUE API & SERVICE
    // =========================================================================
    console.log("\n--------------------------------------------------------------------------------");
    console.log("▶ GROUP 3: Loan Product Catalogue API, Filtering & Provider Safety");
    console.log("--------------------------------------------------------------------------------");

    await runTest("3.1 GET /api/applicant/products enforces auth (401) and applicant role (403 for officer/admin)", async () => {
      const unauth = await getProductsHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/products`)
      );
      assert.strictEqual(unauth.status, 401);

      const officer = await getProductsHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/products`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${officerSession.rawToken}` },
        })
      );
      assert.strictEqual(officer.status, 403);

      const admin = await getProductsHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/products`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${adminSession.rawToken}` },
        })
      );
      assert.strictEqual(admin.status, 403);
    });

    await runTest("3.2 GET /api/applicant/products returns active products with serialized rules & documents", async () => {
      const res = await getProductsHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/products`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}` },
        })
      );
      assert.strictEqual(res.status, 200);
      const body = await res.json();
      assert.strictEqual(body.success, true);
      assert.strictEqual(body.products.length, 4);

      for (const product of body.products) {
        assert.strictEqual(product.isActive, true);
        assert.strictEqual(typeof product.minAmount, "number");
        assert.strictEqual(typeof product.maxAmount, "number");
        assert.strictEqual(typeof product.minInterestRate, "number");
        assert.strictEqual(typeof product.maxInterestRate, "number");
        assert.strictEqual(typeof product.processingFeePercentage, "number");
        assert.ok(product.eligibilityRules.length > 0);
        assert.ok(product.documentRequirements.length > 0);
      }
    });

    await runTest("3.3 Product catalogue filters strictly exclude inactive products and support employment/amount filters", async () => {
      const mockProvider: ILoanDataProvider = {
        providerName: "MOCK_CATALOGUE_PROVIDER",
        getLoanProducts: async () => [
          {
            id: "active-1",
            productCode: "ACTIVE_SAL",
            name: "Salaried Active",
            description: "Desc",
            minAmount: new Prisma.Decimal("50000.00") as unknown as number,
            maxAmount: new Prisma.Decimal("500000.00") as unknown as number,
            minTenureMonths: 12,
            maxTenureMonths: 36,
            minInterestRate: new Prisma.Decimal("10.00") as unknown as number,
            maxInterestRate: new Prisma.Decimal("14.00") as unknown as number,
            processingFeePercentage: new Prisma.Decimal("1.00") as unknown as number,
            isActive: true,
          },
          {
            id: "inactive-2",
            productCode: "INACTIVE_PROD",
            name: "Hidden Inactive Product",
            description: "Should never appear",
            minAmount: 10000,
            maxAmount: 100000,
            minTenureMonths: 6,
            maxTenureMonths: 12,
            minInterestRate: 12,
            maxInterestRate: 15,
            processingFeePercentage: 1,
            isActive: false,
          },
        ],
        getLoanProductByCode: async () => null,
        getEligibilityRules: async (productId) =>
          productId === "active-1"
            ? [
                {
                  id: "r1",
                  productId: "active-1",
                  ruleCode: "EMPLOYMENT_TYPE",
                  name: "Employment",
                  description: "Salaried only",
                  category: "EMPLOYMENT",
                  operator: "IN",
                  thresholdValue: "SALARIED",
                  weight: 10,
                  isMandatory: true,
                  errorMessage: "Salaried only",
                  isActive: true,
                },
                {
                  id: "r-inactive",
                  productId: "active-1",
                  ruleCode: "OLD_RULE",
                  name: "Old Inactive Rule",
                  description: "Should be excluded",
                  category: "AGE",
                  operator: "GTE",
                  thresholdValue: "18",
                  weight: 5,
                  isMandatory: false,
                  errorMessage: "",
                  isActive: false,
                },
              ]
            : [],
        getDocumentRequirements: async () => [
          {
            id: "d1",
            productId: "active-1",
            documentType: "INCOME_PROOF",
            name: "Salary Slips",
            description: "Last 3 months",
            isMandatory: true,
            employmentType: "SALARIED",
          },
        ],
        getApplicantById: async () => null,
        getApplicantByEmail: async () => null,
        saveApplicant: async () => {
          throw new Error("Not implemented");
        },
        saveAssessment: async () => {
          throw new Error("Not implemented");
        },
      };

      const all = await getApplicantProductCatalogue(mockProvider);
      assert.strictEqual(all.length, 1);
      assert.strictEqual(all[0].productCode, "ACTIVE_SAL");
      assert.strictEqual(all[0].minAmount, 50000);
      assert.strictEqual(all[0].eligibilityRules.length, 1);
      assert.deepStrictEqual(all[0].employmentCategories, ["SALARIED"]);

      const selfEmployedOnly = await getApplicantProductCatalogue(mockProvider, {
        employmentType: "SELF_EMPLOYED",
      });
      assert.strictEqual(selfEmployedOnly.length, 0);

      const amountOutOfRange = await getApplicantProductCatalogue(mockProvider, {
        amount: 600000,
      });
      assert.strictEqual(amountOutOfRange.length, 0);

      const amountInRange = await getApplicantProductCatalogue(mockProvider, {
        amount: 200000,
      });
      assert.strictEqual(amountInRange.length, 1);
    });

    await runTest("3.4 Catalogue service propagates provider errors rather than inventing fake products", async () => {
      const failingProvider: ILoanDataProvider = {
        providerName: "FAILING_PROVIDER",
        getLoanProducts: async () => {
          throw new Error("Simulated data provider outage");
        },
        getLoanProductByCode: async () => null,
        getEligibilityRules: async () => [],
        getDocumentRequirements: async () => [],
        getApplicantById: async () => null,
        getApplicantByEmail: async () => null,
        saveApplicant: async () => {
          throw new Error("Not implemented");
        },
        saveAssessment: async () => {
          throw new Error("Not implemented");
        },
      };

      await assert.rejects(
        () => getApplicantProductCatalogue(failingProvider),
        /Simulated data provider outage/
      );

      // Verify HTTP route handler layer returns 503 CATALOGUE_UNAVAILABLE when provider fails
      const outageRes = await createProductsCatalogueResponse(
        new Request(`${TEST_ORIGIN}/api/applicant/products`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}` },
        }),
        failingProvider
      );
      assert.strictEqual(outageRes.status, 503);
      const outageBody = await outageRes.json();
      assert.strictEqual(outageBody.success, false);
      assert.strictEqual(outageBody.error, "CATALOGUE_UNAVAILABLE");
    });

    await runTest("3.5 GET /api/applicant/products rejects invalid amount filters with HTTP 400", async () => {
      const negRes = await getProductsHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/products?amount=-500`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}` },
        })
      );
      assert.strictEqual(negRes.status, 400);
      const negBody = await negRes.json();
      assert.strictEqual(negBody.error, "VALIDATION_FAILED");

      const nanRes = await getProductsHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/products?amount=abc`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}` },
        })
      );
      assert.strictEqual(nanRes.status, 400);
    });

    // =========================================================================
    // GROUP 4: EMI ESTIMATOR VALIDATION & FINANCIAL MATH ACCURACY
    // =========================================================================
    console.log("\n--------------------------------------------------------------------------------");
    console.log("▶ GROUP 4: Product EMI Estimator Calculations & Boundary Validation");
    console.log("--------------------------------------------------------------------------------");

    const sampleProductBounds = {
      minAmount: 50000,
      maxAmount: 2500000,
      minInterestRate: 10.5,
      maxInterestRate: 15.0,
      minTenureMonths: 12,
      maxTenureMonths: 84,
    };

    await runTest("4.1 computeProductEmiEstimate matches centralized calculateReducingBalanceEmi exactly", () => {
      const amount = 800000;
      const rate = 10.5;
      const tenure = 60;

      const expectedEmi = calculateReducingBalanceEmi(amount, rate, tenure);
      const res = computeProductEmiEstimate({
        amount,
        annualRatePercent: rate,
        tenureMonths: tenure,
        product: sampleProductBounds,
      });

      assert.strictEqual(res.isValid, true);
      assert.strictEqual(res.monthlyEmi, expectedEmi);
      assert.strictEqual(res.totalRepayment, Math.round(expectedEmi * tenure * 100) / 100);
      assert.strictEqual(
        res.totalInterestPayable,
        Math.round((res.totalRepayment - amount) * 100) / 100
      );
      assert.ok(res.totalInterestPayable > 0);
    });

    await runTest("4.2 EMI estimator accepts exact product boundary min and max values", () => {
      const minEst = computeProductEmiEstimate({
        amount: 50000,
        annualRatePercent: 10.5,
        tenureMonths: 12,
        product: sampleProductBounds,
      });
      assert.strictEqual(minEst.isValid, true);

      const maxEst = computeProductEmiEstimate({
        amount: 2500000,
        annualRatePercent: 15.0,
        tenureMonths: 84,
        product: sampleProductBounds,
      });
      assert.strictEqual(maxEst.isValid, true);
    });

    await runTest("4.3 EMI estimator supports zero-interest product configuration cleanly", () => {
      const zeroRateProduct = {
        ...sampleProductBounds,
        minInterestRate: 0,
      };
      const est = computeProductEmiEstimate({
        amount: 120000,
        annualRatePercent: 0,
        tenureMonths: 12,
        product: zeroRateProduct,
      });
      assert.strictEqual(est.isValid, true);
      assert.strictEqual(est.monthlyEmi, 10000);
      assert.strictEqual(est.totalRepayment, 120000);
      assert.strictEqual(est.totalInterestPayable, 0);
    });

    await runTest("4.4 EMI estimator safely rejects zero/negative/out-of-range/decimal-tenure inputs", () => {
      const negAmount = computeProductEmiEstimate({
        amount: -5000,
        annualRatePercent: 11,
        tenureMonths: 24,
        product: sampleProductBounds,
      });
      assert.strictEqual(negAmount.isValid, false);
      assert.ok(negAmount.errors.amount);

      const outRange = computeProductEmiEstimate({
        amount: 9999999,
        annualRatePercent: 25,
        tenureMonths: 120,
        product: sampleProductBounds,
      });
      assert.strictEqual(outRange.isValid, false);
      assert.ok(outRange.errors.amount);
      assert.ok(outRange.errors.annualRatePercent);
      assert.ok(outRange.errors.tenureMonths);

      const fractionalTenure = computeProductEmiEstimate({
        amount: 100000,
        annualRatePercent: 11,
        tenureMonths: 18.5,
        product: sampleProductBounds,
      });
      assert.strictEqual(fractionalTenure.isValid, false);
      assert.ok(fractionalTenure.errors.tenureMonths);
    });

    await runTest("4.5 EMI estimator handles 0.01% step rates including 9.99% and 13.99% product boundaries", () => {
      const primeBounds = {
        minAmount: 100000,
        maxAmount: 3000000,
        minInterestRate: 9.99,
        maxInterestRate: 13.5,
        minTenureMonths: 12,
        maxTenureMonths: 60,
      };
      const exactMinRate = computeProductEmiEstimate({
        amount: 500000,
        annualRatePercent: 9.99,
        tenureMonths: 36,
        product: primeBounds,
      });
      assert.strictEqual(exactMinRate.isValid, true);
      assert.strictEqual(
        exactMinRate.monthlyEmi,
        calculateReducingBalanceEmi(500000, 9.99, 36)
      );

      const stepUpRate = computeProductEmiEstimate({
        amount: 500000,
        annualRatePercent: 10.0,
        tenureMonths: 36,
        product: primeBounds,
      });
      assert.strictEqual(stepUpRate.isValid, true);
      assert.ok(stepUpRate.monthlyEmi >= exactMinRate.monthlyEmi);

      const expressBounds = {
        minAmount: 25000,
        maxAmount: 500000,
        minInterestRate: 13.99,
        maxInterestRate: 19.5,
        minTenureMonths: 6,
        maxTenureMonths: 36,
      };
      const expressMinRate = computeProductEmiEstimate({
        amount: 100000,
        annualRatePercent: 13.99,
        tenureMonths: 24,
        product: expressBounds,
      });
      assert.strictEqual(expressMinRate.isValid, true);
    });

    // =========================================================================
    // GROUP 5: UI COMPONENTS & NAVIGATION RENDERING
    // =========================================================================
    console.log("\n--------------------------------------------------------------------------------");
    console.log("▶ GROUP 5: Applicant UI Components & Navigation Verification");
    console.log("--------------------------------------------------------------------------------");

    await runTest("5.1 Layout activates My Profile and Loan Products while keeping Applications Coming Soon", () => {
      const mockApplicantUser: AuthUser = {
        id: "ui-user-1",
        email: `ui.applicant@${TEST_DOMAIN}`,
        firstName: "Asha",
        lastName: "Nair",
        role: UserRole.LOAN_APPLICANT,
        isEmailVerified: true,
        phone: "9876543210",
        applicantId: "ui-app-1",
        officerProfile: null,
      };

      const html = renderToStaticMarkup(
        React.createElement(
          AuthContext.Provider,
          {
            value: {
              user: mockApplicantUser,
              isAuthenticated: true,
              isLoading: false,
              error: null,
              login: async () => ({ success: true }),
              logout: async () => ({ success: true }),
              refreshUser: async () => ({ success: true, user: mockApplicantUser }),
            },
          },
          React.createElement(ApplicantDashboardLayout, null, React.createElement("div", null, "Content"))
        )
      );

      assert.ok(html.includes('href="/dashboard"'));
      assert.ok(html.includes('href="/dashboard/profile"'));
      assert.ok(html.includes('href="/dashboard/products"'));
      assert.ok(!html.includes('href="/applications"'));
      assert.ok(html.includes("Soon"));
    });

    await runTest("5.2 ProductDetailModal renders terms, rules, documents, EMI estimator, and disclaimer", () => {
      const mockProduct = {
        id: "prod-pl-standard",
        productCode: "PL_STANDARD",
        name: "CrediGuide Standard Personal Loan",
        description: "Universal personal loan",
        minAmount: 50000,
        maxAmount: 2500000,
        minTenureMonths: 12,
        maxTenureMonths: 84,
        minInterestRate: 10.5,
        maxInterestRate: 15.0,
        processingFeePercentage: 1.0,
        isActive: true,
        employmentCategories: ["SALARIED" as const, "SELF_EMPLOYED" as const],
        eligibilityRules: [
          {
            id: "r1",
            ruleCode: "AGE_RANGE",
            name: "Applicant Age Range",
            description: "Age 21 to 60 years",
            category: "AGE",
            operator: "BETWEEN",
            thresholdValue: "21,60",
            isMandatory: true,
          },
        ],
        documentRequirements: [
          {
            id: "d1",
            documentType: "IDENTITY_PROOF",
            name: "PAN Card",
            description: "Mandatory tax ID",
            isMandatory: true,
            employmentType: "ALL",
          },
        ],
      };

      const emptyHtml = renderToStaticMarkup(
        React.createElement(ProductDetailModal, { product: null, onClose: () => {} })
      );
      assert.strictEqual(emptyHtml, "");

      const modalHtml = renderToStaticMarkup(
        React.createElement(ProductDetailModal, { product: mockProduct, onClose: () => {} })
      );
      assert.ok(modalHtml.includes("CrediGuide Standard Personal Loan"));
      assert.ok(modalHtml.includes("Indicative EMI Estimator"));
      assert.ok(modalHtml.includes("Estimate Only"));
      assert.ok(modalHtml.includes("Applicant Age Range"));
      assert.ok(modalHtml.includes("PAN Card"));
      assert.ok(modalHtml.includes('step="0.01"'), "Interest rate input/slider must use 0.01 precision step");
    });

    await runTest("5.4 Regression: Layout preserves mounted child content during background refreshUser() when user exists", () => {
      const mockApplicantUser: AuthUser = {
        id: "ui-user-refresh",
        email: `ui.refresh@${TEST_DOMAIN}`,
        firstName: "Karanveer",
        lastName: "Malhotra",
        role: UserRole.LOAN_APPLICANT,
        isEmailVerified: true,
        phone: "9822222222",
        applicantId: "ui-app-refresh",
        officerProfile: null,
      };

      const htmlDuringBgRefresh = renderToStaticMarkup(
        React.createElement(
          AuthContext.Provider,
          {
            value: {
              user: mockApplicantUser,
              isAuthenticated: true,
              isLoading: true, // Simulates background refreshUser() after profile save
              error: null,
              login: async () => ({ success: true }),
              logout: async () => ({ success: true }),
              refreshUser: async () => ({ success: true, user: mockApplicantUser }),
            },
          },
          React.createElement(
            ApplicantDashboardLayout,
            null,
            React.createElement("div", { role: "status" }, "Your profile has been updated and saved.")
          )
        )
      );

      assert.ok(
        htmlDuringBgRefresh.includes("Your profile has been updated and saved."),
        "Children and save confirmation must stay mounted during background auth refresh"
      );
      assert.ok(
        !htmlDuringBgRefresh.includes("animate-pulse"),
        "Must NOT flash full-page loading skeleton during authenticated background refresh"
      );
    });

    await runTest("5.3 Profile & Products pages render cleanly in SSR initial loading state", () => {
      const profileHtml = renderToStaticMarkup(
        React.createElement(
          AuthContext.Provider,
          {
            value: {
              user: null,
              isAuthenticated: false,
              isLoading: false,
              error: null,
              login: async () => ({ success: true }),
              logout: async () => ({ success: true }),
              refreshUser: async () => ({ success: true, user: null }),
            },
          },
          React.createElement(ApplicantProfilePage)
        )
      );
      assert.ok(profileHtml.includes("animate-pulse"));

      const productsHtml = renderToStaticMarkup(React.createElement(ApplicantProductsPage));
      assert.ok(productsHtml.includes("animate-pulse"));
    });
  } finally {
    // Targeted cleanup strictly scoped to test records created during this run
    if (createdAssessmentIds.length > 0) {
      await prisma.eligibilityAssessment.deleteMany({
        where: { id: { in: createdAssessmentIds } },
      });
    }
    const safeApplicantIds = createdApplicantIds.filter(
      (id) => !id.startsWith("demo-app-") || id.startsWith("demo-app-test-")
    );
    if (safeApplicantIds.length > 0) {
      await prisma.applicant.deleteMany({
        where: { id: { in: safeApplicantIds } },
      });
    }
    if (createdUserIds.length > 0) {
      await prisma.userSession.deleteMany({
        where: { userId: { in: createdUserIds } },
      });
      await prisma.user.deleteMany({
        where: { id: { in: createdUserIds } },
      });
    }
  }

  console.log("\n================================================================================");
  console.log(`🏁 PHASE 4B.2 TEST SUMMARY: ${passedCount}/${totalCount} Passed (100% SUCCESS)`);
  console.log("================================================================================\n");

  if (passedCount !== totalCount) {
    process.exit(1);
  }
  process.exit(0);
}

runSuite().catch((err) => {
  console.error("Test execution failed:", err);
  process.exit(1);
});
