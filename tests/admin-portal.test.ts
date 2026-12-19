import "dotenv/config";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Prisma } from "../src/generated/prisma/client";
import {
  ApplicationStatus,
  ReviewDecision,
  ReviewRecommendation,
  ReviewStage,
  UserRole,
} from "../src/generated/prisma/enums";
import { prisma } from "../src/lib/prisma";
import { hashPassword } from "../src/lib/auth/password";
import { createDatabaseSession, SESSION_COOKIE_NAME } from "../src/lib/auth/session";
import { generateApplicationNumber } from "../src/lib/applicant/applications";
import {
  submitLoanApplication,
  uploadApplicationDocument,
} from "../src/lib/applicant/applications-server";
import { PrismaLoanDataProvider } from "../src/services/data/prisma-adapter";
import { getApplicantProductCatalogue } from "../src/lib/applicant/products";
import {
  AdminAssignApplicationSchema,
  AdminCreateProductSchema,
  AdminCreateRuleSchema,
  AdminOfficerUpdateSchema,
  validateRuleConfiguration,
} from "../src/lib/admin/governance";
import { GET as adminDashboardHandler } from "../src/app/api/admin/dashboard/route";
import {
  GET as adminOfficersListHandler,
  POST as adminOfficerProvisionHandler,
} from "../src/app/api/admin/officers/route";
import { PATCH as adminOfficerUpdateHandler } from "../src/app/api/admin/officers/[id]/route";
import { GET as adminAppsListHandler } from "../src/app/api/admin/applications/route";
import { POST as adminAssignAppHandler } from "../src/app/api/admin/applications/[id]/assign/route";
import {
  GET as adminProductsListHandler,
  POST as adminProductCreateHandler,
} from "../src/app/api/admin/products/route";
import {
  GET as adminProductDetailHandler,
  PATCH as adminProductUpdateHandler,
} from "../src/app/api/admin/products/[id]/route";
import { POST as adminRuleCreateHandler } from "../src/app/api/admin/products/[id]/rules/route";
import { PATCH as adminRuleUpdateHandler } from "../src/app/api/admin/rules/[ruleId]/route";
import { POST as adminDocCreateHandler } from "../src/app/api/admin/products/[id]/documents/route";
import {
  PATCH as adminDocUpdateHandler,
  DELETE as adminDocDeleteHandler,
} from "../src/app/api/admin/document-requirements/[reqId]/route";
import { GET as adminAuditLogsHandler } from "../src/app/api/admin/audit-logs/route";
import { GET as officerDetailHandler } from "../src/app/api/officer/applications/[id]/route";
import { POST as officerReviewCreateHandler } from "../src/app/api/officer/applications/[id]/reviews/route";
import AdminDashboardPage from "../src/app/admin/page";
import AdminOfficersPage from "../src/app/admin/officers/page";
import AdminApplicationsAssignmentPage from "../src/app/admin/applications/page";
import AdminProductsPage from "../src/app/admin/products/page";
import AdminProductGovernancePage from "../src/app/admin/products/[id]/page";
import AdminAuditLogsPage from "../src/app/admin/audit-logs/page";

const TEST_DOMAIN = "cg-test-domain.org";
const TEST_ORIGIN = "http://localhost:3000";
const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const TEST_STORAGE_ROOT = path.resolve(
  process.cwd(),
  ".storage",
  `test-4e-${RUN_ID}`
);

const SAMPLE_PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF", "utf8");
const SAMPLE_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52,
]);
const SAMPLE_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
  0xff, 0xd9,
]);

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
  console.log("🧪 CrediGuide AI — Phase 4E: Bank Admin Portal & Policy Governance Test Suite");
  console.log("================================================================================\n");

  const originalStorageEnv = process.env.DOCUMENT_STORAGE_ROOT;
  process.env.DOCUMENT_STORAGE_ROOT = TEST_STORAGE_ROOT;

  const createdUserIds: string[] = [];
  const createdApplicantIds: string[] = [];
  const createdApplicationIds: string[] = [];
  const createdAssessmentIds: string[] = [];
  const createdProductIds: string[] = [];

  try {
    // =========================================================================
    // GROUP 1: ADMIN DOMAIN VALIDATION & SCHEMA SAFEGUARDS
    // =========================================================================
    console.log("--------------------------------------------------------------------------------");
    console.log("▶ GROUP 1: Admin Zod Schemas, Rule Validators & Privilege Protections");
    console.log("--------------------------------------------------------------------------------");

    await runTest("1.1 Officer update schema rejects role, email, employeeCode, and passwordHash modifications", () => {
      assert.strictEqual(
        AdminOfficerUpdateSchema.safeParse({ role: "BANK_ADMIN" }).success,
        false
      );
      assert.strictEqual(
        AdminOfficerUpdateSchema.safeParse({ email: "hijack@evil.test" }).success,
        false
      );
      assert.strictEqual(
        AdminOfficerUpdateSchema.safeParse({ employeeCode: "NEWCODE" }).success,
        false
      );
      assert.strictEqual(
        AdminOfficerUpdateSchema.safeParse({ passwordHash: "hash" }).success,
        false
      );
      assert.strictEqual(
        AdminOfficerUpdateSchema.safeParse({ approvalLimitAmount: 750000 }).success,
        true
      );
      assert.strictEqual(
        AdminOfficerUpdateSchema.safeParse({ approvalLimitAmount: -100 }).success,
        false
      );
    });

    await runTest("1.2 Product & EligibilityRule validators strictly match deterministic engine rules", () => {
      assert.strictEqual(
        AdminCreateProductSchema.safeParse({
          productCode: "bad code!",
          name: "Test",
          description: "Long enough test description",
          minAmount: 50000,
          maxAmount: 100000,
          minTenureMonths: 12,
          maxTenureMonths: 24,
          minInterestRate: 10,
          maxInterestRate: 14,
          processingFeePercentage: 1,
        }).success,
        false
      );
      assert.strictEqual(
        AdminCreateProductSchema.safeParse({
          productCode: "PL_TEST_LOWHIGH",
          name: "Test Loan",
          description: "Long enough test description",
          minAmount: 200000,
          maxAmount: 100000,
          minTenureMonths: 12,
          maxTenureMonths: 24,
          minInterestRate: 10,
          maxInterestRate: 14,
          processingFeePercentage: 1,
        }).success,
        false
      );

      assert.strictEqual(
        validateRuleConfiguration({
          ruleCode: "AGE_RANGE",
          operator: "BETWEEN",
          thresholdValue: "60,21",
        }).isValid,
        false
      );
      assert.strictEqual(
        validateRuleConfiguration({
          ruleCode: "MAX_FOIR",
          operator: "LTE",
          thresholdValue: "105",
        }).isValid,
        false
      );
      assert.strictEqual(
        validateRuleConfiguration({
          ruleCode: "MIN_CREDIT_SCORE",
          operator: "GTE",
          thresholdValue: "200",
        }).isValid,
        false
      );
      assert.strictEqual(
        validateRuleConfiguration({
          ruleCode: "MIN_INCOME",
          operator: "BETWEEN",
          thresholdValue: "30000",
        }).isValid,
        false
      );
      assert.strictEqual(
        AdminCreateRuleSchema.safeParse({
          ruleCode: "AGE_RANGE",
          name: "Age Rule",
          description: "Valid age range requirement",
          operator: "BETWEEN",
          thresholdValue: "21,60",
          weight: 20,
          isMandatory: true,
          errorMessage: "Age must be 21 to 60 years.",
        }).success,
        true
      );
      assert.strictEqual(
        AdminAssignApplicationSchema.safeParse({
          officerUserId: "u1",
          reason: "ok",
        }).success,
        false
      );
    });

    // =========================================================================
    // PROVISION ISOLATED TEST ADMIN, OFFICERS & APPLICANT
    // =========================================================================
    const pwHash = await hashPassword("AdminPortalPass#2026!");

    const adminUser = await prisma.user.create({
      data: {
        email: `admin.4e.${RUN_ID}@${TEST_DOMAIN}`,
        passwordHash: pwHash,
        role: UserRole.BANK_ADMIN,
        firstName: "Aarav",
        lastName: "Admin",
        isActive: true,
        isEmailVerified: true,
      },
    });
    createdUserIds.push(adminUser.id);

    const officerA = await prisma.user.create({
      data: {
        email: `off.a.4e.${RUN_ID}@${TEST_DOMAIN}`,
        passwordHash: pwHash,
        role: UserRole.BANK_OFFICER,
        firstName: "Priya",
        lastName: "Sharma",
        isActive: true,
        isEmailVerified: true,
        officerProfile: {
          create: {
            employeeCode: `E4EA-${RUN_ID}`,
            department: "Retail Lending",
            branchCode: "BLR01",
            designation: "Credit Officer",
            approvalLimitAmount: new Prisma.Decimal("500000.00"),
          },
        },
      },
    });
    createdUserIds.push(officerA.id);

    const officerB = await prisma.user.create({
      data: {
        email: `off.b.4e.${RUN_ID}@${TEST_DOMAIN}`,
        passwordHash: pwHash,
        role: UserRole.BANK_OFFICER,
        firstName: "Karan",
        lastName: "Verma",
        isActive: true,
        isEmailVerified: true,
        officerProfile: {
          create: {
            employeeCode: `E4EB-${RUN_ID}`,
            department: "Underwriting",
            branchCode: "DEL01",
            designation: "Senior Underwriter",
            approvalLimitAmount: new Prisma.Decimal("1500000.00"),
          },
        },
      },
    });
    createdUserIds.push(officerB.id);

    const applicantUser = await prisma.user.create({
      data: {
        email: `app.4e.${RUN_ID}@${TEST_DOMAIN}`,
        passwordHash: pwHash,
        role: UserRole.LOAN_APPLICANT,
        firstName: "Sanya",
        lastName: "Iyer",
        phone: "9822223344",
        isActive: true,
        isEmailVerified: true,
      },
    });
    createdUserIds.push(applicantUser.id);

    const applicant = await prisma.applicant.create({
      data: {
        userId: applicantUser.id,
        firstName: "Sanya",
        lastName: "Iyer",
        email: applicantUser.email,
        phone: "9822223344",
        dateOfBirth: new Date("1991-03-14T00:00:00.000Z"),
        age: 35,
        employmentType: "SALARIED",
        employerName: "TCS Limited",
        workExperienceYears: 9,
        monthlyNetIncome: new Prisma.Decimal("90000.00"),
        existingMonthlyEmi: new Prisma.Decimal("5000.00"),
        creditScore: 780,
        city: "Chennai",
        state: "Tamil Nadu",
        pincode: "600001",
        residenceType: "OWNED",
      },
    });
    createdApplicantIds.push(applicant.id);

    const adminSession = await createDatabaseSession(adminUser.id);
    const officerASession = await createDatabaseSession(officerA.id);
    const officerBSession = await createDatabaseSession(officerB.id);
    const applicantSession = await createDatabaseSession(applicantUser.id);

    // =========================================================================
    // GROUP 2: RBAC, CSRF, DASHBOARD & OFFICER MANAGEMENT
    // =========================================================================
    console.log("\n--------------------------------------------------------------------------------");
    console.log("▶ GROUP 2: Admin RBAC, CSRF, Dashboard, Officer Management & Session Revocation");
    console.log("--------------------------------------------------------------------------------");

    await runTest("2.1 Admin APIs reject unauthenticated (401), applicant (403), officer (403), and bad CSRF (403/415)", async () => {
      assert.strictEqual(
        (await adminDashboardHandler(new Request(`${TEST_ORIGIN}/api/admin/dashboard`))).status,
        401
      );
      assert.strictEqual(
        (
          await adminDashboardHandler(
            new Request(`${TEST_ORIGIN}/api/admin/dashboard`, {
              headers: { cookie: `${SESSION_COOKIE_NAME}=${applicantSession.rawToken}` },
            })
          )
        ).status,
        403
      );
      assert.strictEqual(
        (
          await adminOfficersListHandler(
            new Request(`${TEST_ORIGIN}/api/admin/officers`, {
              headers: { cookie: `${SESSION_COOKIE_NAME}=${officerASession.rawToken}` },
            })
          )
        ).status,
        403
      );

      // CSRF cross-origin & Content-Type rejection
      assert.strictEqual(
        (
          await adminProductCreateHandler(
            new Request(`${TEST_ORIGIN}/api/admin/products`, {
              method: "POST",
              headers: {
                Origin: "https://evil.test",
                "Content-Type": "application/json",
                cookie: `${SESSION_COOKIE_NAME}=${adminSession.rawToken}`,
              },
              body: JSON.stringify({}),
            })
          )
        ).status,
        403
      );
      assert.strictEqual(
        (
          await adminOfficerUpdateHandler(
            new Request(`${TEST_ORIGIN}/api/admin/officers/${officerA.id}`, {
              method: "PATCH",
              headers: {
                Origin: TEST_ORIGIN,
                "Content-Type": "text/plain",
                cookie: `${SESSION_COOKIE_NAME}=${adminSession.rawToken}`,
              },
              body: "bad",
            }),
            { params: Promise.resolve({ id: officerA.id }) }
          )
        ).status,
        415
      );
    });

    await runTest("2.2 Officer provisioning records AuditLog, directory filters accurately, and deactivation revokes sessions", async () => {
      const empCode = `E4EP-${Date.now().toString().slice(-4)}`;
      const provRes = await adminOfficerProvisionHandler(
        new Request(`${TEST_ORIGIN}/api/admin/officers`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${adminSession.rawToken}`,
          },
          body: JSON.stringify({
            firstName: "Provisioned",
            lastName: "Officer",
            email: `prov.4e.${RUN_ID}@${TEST_DOMAIN}`,
            phone: "9812345670",
            employeeCode: empCode,
            department: "Risk Control",
            branchCode: "MUM01",
            designation: "Risk Officer",
            approvalLimitAmount: 600000,
            temporaryPassword: "OfficerInitPass#2026!",
          }),
        })
      );
      assert.strictEqual(provRes.status, 201);
      const provBody = await provRes.json();
      createdUserIds.push(provBody.officer.userId);

      const provAudit = await prisma.auditLog.findFirst({
        where: {
          actorId: adminUser.id,
          entityId: provBody.officer.userId,
          action: "OFFICER_PROVISIONED",
        },
      });
      assert.ok(provAudit, "POST /api/admin/officers must record OFFICER_PROVISIONED AuditLog");

      // Directory search by employee code
      const dirRes = await adminOfficersListHandler(
        new Request(
          `${TEST_ORIGIN}/api/admin/officers?search=${encodeURIComponent(empCode)}&isActive=true`,
          {
            headers: { cookie: `${SESSION_COOKIE_NAME}=${adminSession.rawToken}` },
          }
        )
      );
      assert.strictEqual(dirRes.status, 200);
      const dirBody = await dirRes.json();
      assert.strictEqual(dirBody.officers.length, 1);
      assert.strictEqual(dirBody.officers[0].employeeCode, empCode);

      // Admin cannot self-deactivate
      const selfRes = await adminOfficerUpdateHandler(
        new Request(`${TEST_ORIGIN}/api/admin/officers/${adminUser.id}`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${adminSession.rawToken}`,
          },
          body: JSON.stringify({ isActive: false }),
        }),
        { params: Promise.resolve({ id: adminUser.id }) }
      );
      assert.strictEqual(selfRes.status, 403);

      // Update Officer A approval limit and deactivate/reactivate provisioned officer
      const updateARes = await adminOfficerUpdateHandler(
        new Request(`${TEST_ORIGIN}/api/admin/officers/${officerA.id}`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${adminSession.rawToken}`,
          },
          body: JSON.stringify({ approvalLimitAmount: 750000 }),
        }),
        { params: Promise.resolve({ id: officerA.id }) }
      );
      assert.strictEqual(updateARes.status, 200);
      assert.strictEqual((await updateARes.json()).officer.approvalLimitAmount, 750000);

      // Create active session for provisioned officer, then deactivate -> session must revoke immediately
      const provSession = await createDatabaseSession(provBody.officer.userId);
      const deactRes = await adminOfficerUpdateHandler(
        new Request(`${TEST_ORIGIN}/api/admin/officers/${provBody.officer.userId}`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${adminSession.rawToken}`,
          },
          body: JSON.stringify({ isActive: false }),
        }),
        { params: Promise.resolve({ id: provBody.officer.userId }) }
      );
      assert.strictEqual(deactRes.status, 200);
      const deactBody = await deactRes.json();
      assert.strictEqual(deactBody.officer.isActive, false);
      assert.ok(deactBody.officer.revokedSessionsCount >= 1);

      const sessionAfterDeact = await prisma.userSession.findUniqueOrThrow({
        where: { id: provSession.session.id },
      });
      assert.ok(sessionAfterDeact.revokedAt instanceof Date);
    });

    // =========================================================================
    // GROUP 3: APPLICATION ASSIGNMENT, REASSIGNMENT & CONCURRENCY
    // =========================================================================
    console.log("\n--------------------------------------------------------------------------------");
    console.log("▶ GROUP 3: Application Assignment, Reassignment, Concurrency & History Preservation");
    console.log("--------------------------------------------------------------------------------");

    const stdProduct = await prisma.loanProduct.findUniqueOrThrow({
      where: { productCode: "PL_STANDARD" },
      include: { documentRequirements: true },
    });
    const stdReqs = stdProduct.documentRequirements.filter(
      (r) => r.isMandatory && (r.employmentType === "ALL" || r.employmentType === "SALARIED")
    );

    const draftApp = await prisma.loanApplication.create({
      data: {
        applicationNumber: generateApplicationNumber(),
        applicantId: applicant.id,
        productId: stdProduct.id,
        requestedAmount: new Prisma.Decimal("250000.00"),
        requestedTenureMonths: 24,
        purpose: "Admin assignment verification",
        status: ApplicationStatus.DRAFT,
      },
    });
    createdApplicationIds.push(draftApp.id);

    const uploadedDocIds: string[] = [];
    const bufs = [SAMPLE_PDF, SAMPLE_PNG, SAMPLE_JPEG];
    for (let i = 0; i < stdReqs.length; i++) {
      const up = await uploadApplicationDocument({
        context: {
          user: {
            id: applicantUser.id,
            email: applicantUser.email,
            role: applicantUser.role,
            firstName: applicantUser.firstName,
            lastName: applicantUser.lastName,
            phone: applicantUser.phone,
            isActive: true,
            isEmailVerified: true,
            failedLoginAttempts: 0,
            lockedUntil: null,
            lastLoginAt: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
          session: applicantSession.session,
          applicantId: applicant.id,
          officerProfile: null,
        },
        applicationId: draftApp.id,
        requirementId: stdReqs[i].id,
        fileBuffer: Buffer.concat([bufs[i % bufs.length], Buffer.from(`%4e-${i}`)]),
        originalFileName: `doc-4e-${i}.${i % 3 === 0 ? "pdf" : i % 3 === 1 ? "png" : "jpg"}`,
        declaredMimeType:
          i % 3 === 0 ? "application/pdf" : i % 3 === 1 ? "image/png" : "image/jpeg",
      });
      uploadedDocIds.push(up.id);
    }

    const submittedApp = await submitLoanApplication({
      context: {
        user: {
          id: applicantUser.id,
          email: applicantUser.email,
          role: applicantUser.role,
          firstName: applicantUser.firstName,
          lastName: applicantUser.lastName,
          phone: applicantUser.phone,
          isActive: true,
          isEmailVerified: true,
          failedLoginAttempts: 0,
          lockedUntil: null,
          lastLoginAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        session: applicantSession.session,
        applicantId: applicant.id,
        officerProfile: null,
      },
      applicationId: draftApp.id,
    });
    if (submittedApp.assessment?.id) {
      createdAssessmentIds.push(submittedApp.assessment.id);
    }

    // Create a separate unsubmitted DRAFT & an inactive officer check target
    const unsubmittedDraft = await prisma.loanApplication.create({
      data: {
        applicationNumber: generateApplicationNumber(),
        applicantId: applicant.id,
        productId: stdProduct.id,
        requestedAmount: new Prisma.Decimal("150000.00"),
        requestedTenureMonths: 12,
        status: ApplicationStatus.DRAFT,
      },
    });
    createdApplicationIds.push(unsubmittedDraft.id);

    await runTest("3.1 Assignment rejects DRAFT apps, inactive officers, non-officers, and concurrent conflicts", async () => {
      // DRAFT cannot be assigned (409)
      const draftAssign = await adminAssignAppHandler(
        new Request(`${TEST_ORIGIN}/api/admin/applications/${unsubmittedDraft.id}/assign`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${adminSession.rawToken}`,
          },
          body: JSON.stringify({
            officerUserId: officerA.id,
            reason: "Attempt assigning draft application",
          }),
        }),
        { params: Promise.resolve({ id: unsubmittedDraft.id }) }
      );
      assert.strictEqual(draftAssign.status, 409);

      // Non-officer user rejected (400)
      const nonOffAssign = await adminAssignAppHandler(
        new Request(`${TEST_ORIGIN}/api/admin/applications/${draftApp.id}/assign`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${adminSession.rawToken}`,
          },
          body: JSON.stringify({
            officerUserId: applicantUser.id,
            reason: "Attempt assigning applicant user",
          }),
        }),
        { params: Promise.resolve({ id: draftApp.id }) }
      );
      assert.strictEqual(nonOffAssign.status, 400);

      // Inactive officer rejected (409)
      const deactivatedId = createdUserIds.find((id) => id !== adminUser.id && id !== officerA.id && id !== officerB.id && id !== applicantUser.id)!;
      const inactiveAssign = await adminAssignAppHandler(
        new Request(`${TEST_ORIGIN}/api/admin/applications/${draftApp.id}/assign`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${adminSession.rawToken}`,
          },
          body: JSON.stringify({
            officerUserId: deactivatedId,
            reason: "Attempt assigning deactivated officer",
          }),
        }),
        { params: Promise.resolve({ id: draftApp.id }) }
      );
      assert.strictEqual(inactiveAssign.status, 409);

      // Concurrent initial assignment with expectedAssignedOfficerId: null allows strictly 1 success
      const [c1, c2] = await Promise.all([
        adminAssignAppHandler(
          new Request(`${TEST_ORIGIN}/api/admin/applications/${draftApp.id}/assign`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: TEST_ORIGIN,
              cookie: `${SESSION_COOKIE_NAME}=${adminSession.rawToken}`,
            },
            body: JSON.stringify({
              officerUserId: officerA.id,
              expectedAssignedOfficerId: null,
              reason: "Concurrent initial assignment 1",
            }),
          }),
          { params: Promise.resolve({ id: draftApp.id }) }
        ),
        adminAssignAppHandler(
          new Request(`${TEST_ORIGIN}/api/admin/applications/${draftApp.id}/assign`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: TEST_ORIGIN,
              cookie: `${SESSION_COOKIE_NAME}=${adminSession.rawToken}`,
            },
            body: JSON.stringify({
              officerUserId: officerB.id,
              expectedAssignedOfficerId: null,
              reason: "Concurrent initial assignment 2",
            }),
          }),
          { params: Promise.resolve({ id: draftApp.id }) }
        ),
      ]);
      const raceStatuses = [c1.status, c2.status].sort();
      assert.deepStrictEqual(raceStatuses, [200, 409]);

      // Normalize to Officer A if B won race so next step can test Officer A review -> reassignment to Officer B
      const cur = await prisma.loanApplication.findUniqueOrThrow({ where: { id: draftApp.id } });
      if (cur.assignedOfficerId !== officerA.id) {
        const moveToARes = await adminAssignAppHandler(
          new Request(`${TEST_ORIGIN}/api/admin/applications/${draftApp.id}/assign`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: TEST_ORIGIN,
              cookie: `${SESSION_COOKIE_NAME}=${adminSession.rawToken}`,
            },
            body: JSON.stringify({
              officerUserId: officerA.id,
              expectedAssignedOfficerId: officerB.id,
              reason: "Setup assignment to Officer A for Phase 4D handoff test",
            }),
          }),
          { params: Promise.resolve({ id: draftApp.id }) }
        );
        assert.strictEqual(moveToARes.status, 200);
      }
    });

    await runTest("3.2 Reassignment preserves reviews/docs/history and immediately shifts Phase 4D Officer access", async () => {
      // Officer A records a review & sees the application
      const revRes = await officerReviewCreateHandler(
        new Request(`${TEST_ORIGIN}/api/officer/applications/${draftApp.id}/reviews`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${officerASession.rawToken}`,
          },
          body: JSON.stringify({
            stage: ReviewStage.INITIAL_SCRUTINY,
            recommendation: ReviewRecommendation.RECOMMEND_APPROVAL,
            decision: ReviewDecision.PENDING,
            reviewNotes: "Officer A initial check prior to reassignment.",
          }),
        }),
        { params: Promise.resolve({ id: draftApp.id }) }
      );
      assert.strictEqual(revRes.status, 201);

      const historyCountBefore = await prisma.applicationStatusHistory.count({
        where: { applicationId: draftApp.id },
      });

      // Admin reassigns from Officer A to Officer B
      const reassignRes = await adminAssignAppHandler(
        new Request(`${TEST_ORIGIN}/api/admin/applications/${draftApp.id}/assign`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${adminSession.rawToken}`,
          },
          body: JSON.stringify({
            officerUserId: officerB.id,
            expectedAssignedOfficerId: officerA.id,
            reason: "Rebalancing underwriting workload to Officer B",
          }),
        }),
        { params: Promise.resolve({ id: draftApp.id }) }
      );
      assert.strictEqual(reassignRes.status, 200);
      const reassignBody = await reassignRes.json();
      assert.strictEqual(reassignBody.application.assignedOfficerId, officerB.id);

      // Phase 4D immediate access shift: Officer A -> 403, Officer B -> 200
      const officerAAfter = await officerDetailHandler(
        new Request(`${TEST_ORIGIN}/api/officer/applications/${draftApp.id}`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${officerASession.rawToken}` },
        }),
        { params: Promise.resolve({ id: draftApp.id }) }
      );
      assert.strictEqual(officerAAfter.status, 403);

      const officerBAfter = await officerDetailHandler(
        new Request(`${TEST_ORIGIN}/api/officer/applications/${draftApp.id}`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${officerBSession.rawToken}` },
        }),
        { params: Promise.resolve({ id: draftApp.id }) }
      );
      assert.strictEqual(officerBAfter.status, 200);
      const officerBBody = await officerBAfter.json();
      assert.strictEqual(officerBBody.application.reviews.length, 1);
      assert.strictEqual(officerBBody.application.documents.length, stdReqs.length);

      // Assignment must NOT invent synthetic ApplicationStatusHistory transitions
      const historyCountAfter = await prisma.applicationStatusHistory.count({
        where: { applicationId: draftApp.id },
      });
      assert.strictEqual(historyCountAfter, historyCountBefore);

      // Admin assignment list filtering
      const assignedListRes = await adminAppsListHandler(
        new Request(`${TEST_ORIGIN}/api/admin/applications?assignment=assigned&search=${encodeURIComponent(submittedApp.applicationNumber)}`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${adminSession.rawToken}` },
        })
      );
      assert.strictEqual(assignedListRes.status, 200);
      assert.strictEqual((await assignedListRes.json()).applications.length, 1);
    });

    // =========================================================================
    // GROUP 4: PRODUCTS, POLICIES, DATA ADAPTER SAFEGUARD & AUDIT EXPLORER
    // =========================================================================
    console.log("\n--------------------------------------------------------------------------------");
    console.log("▶ GROUP 4: Product Governance, Rules, Synthetic Fallback Guard, Docs & Audit");
    console.log("--------------------------------------------------------------------------------");

    await runTest("4.1 Admin product CRUD, deactivation hides from applicant catalogue, and prevents synthetic fallback", async () => {
      const prodCode = `PL_ADMIN_${Date.now().toString().slice(-6)}`;
      const createRes = await adminProductCreateHandler(
        new Request(`${TEST_ORIGIN}/api/admin/products`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${adminSession.rawToken}`,
          },
          body: JSON.stringify({
            productCode: prodCode,
            name: "Admin Test Credit Line",
            description: "Created during automated governance verification test.",
            minAmount: 50000,
            maxAmount: 1000000,
            minTenureMonths: 12,
            maxTenureMonths: 48,
            minInterestRate: 11.0,
            maxInterestRate: 15.5,
            processingFeePercentage: 1.0,
            isActive: true,
          }),
        })
      );
      assert.strictEqual(createRes.status, 201);
      const createBody = await createRes.json();
      const testProdId: string = createBody.product.id;
      createdProductIds.push(testProdId);

      // Explicit Data Adapter Safeguard: empty DB query for rules/docs/missing code must NOT fall back to synthetic data!
      const adapter = new PrismaLoanDataProvider();
      const emptyRules = await adapter.getEligibilityRules(testProdId);
      assert.deepStrictEqual(
        emptyRules,
        [],
        "PrismaLoanDataProvider.getEligibilityRules must return [] when DB query succeeds with zero active rules"
      );
      const emptyDocs = await adapter.getDocumentRequirements(testProdId);
      assert.deepStrictEqual(
        emptyDocs,
        [],
        "PrismaLoanDataProvider.getDocumentRequirements must return [] when DB has zero requirements"
      );
      const missingProd = await adapter.getLoanProductByCode("NON_EXISTENT_PRODUCT_CODE_999");
      assert.strictEqual(
        missingProd,
        null,
        "PrismaLoanDataProvider.getLoanProductByCode must return null when DB record does not exist"
      );

      // Deactivating product removes it from applicant catalogue while admin listing still shows it
      const deactProdRes = await adminProductUpdateHandler(
        new Request(`${TEST_ORIGIN}/api/admin/products/${testProdId}`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${adminSession.rawToken}`,
          },
          body: JSON.stringify({ isActive: false }),
        }),
        { params: Promise.resolve({ id: testProdId }) }
      );
      assert.strictEqual(deactProdRes.status, 200);

      const applicantCatalogue = await getApplicantProductCatalogue(adapter);
      assert.strictEqual(
        applicantCatalogue.some((p) => p.id === testProdId),
        false
      );

      const adminListRes = await adminProductsListHandler(
        new Request(`${TEST_ORIGIN}/api/admin/products`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${adminSession.rawToken}` },
        })
      );
      assert.strictEqual(adminListRes.status, 200);
      assert.strictEqual(
        (await adminListRes.json()).products.some((p: { id: string; isActive: boolean }) => p.id === testProdId && p.isActive === false),
        true
      );
    });

    await runTest("4.2 Rule governance enforces engine validation, blocks last-rule deactivation, and keeps assessments immutable", async () => {
      const testProdId = createdProductIds[0];
      const ruleRes = await adminRuleCreateHandler(
        new Request(`${TEST_ORIGIN}/api/admin/products/${testProdId}/rules`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${adminSession.rawToken}`,
          },
          body: JSON.stringify({
            ruleCode: "MIN_CREDIT_SCORE",
            name: "Admin Minimum Score",
            description: "Requires bureau credit score >= 700",
            operator: "GTE",
            thresholdValue: "700",
            weight: 20,
            isMandatory: true,
            errorMessage: "Credit score must be >= 700.",
            isActive: true,
          }),
        }),
        { params: Promise.resolve({ id: testProdId }) }
      );
      assert.strictEqual(ruleRes.status, 201);
      const ruleId = (await ruleRes.json()).rule.id as string;

      // Deactivating final active rule for product fails with 409 LAST_ACTIVE_RULE
      const lastRuleRes = await adminRuleUpdateHandler(
        new Request(`${TEST_ORIGIN}/api/admin/rules/${ruleId}`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${adminSession.rawToken}`,
          },
          body: JSON.stringify({ isActive: false }),
        }),
        { params: Promise.resolve({ ruleId }) }
      );
      assert.strictEqual(lastRuleRes.status, 409);
      assert.strictEqual((await lastRuleRes.json()).error, "LAST_ACTIVE_RULE");

      // Updating rule threshold succeeds and logs diff
      const updateRuleRes = await adminRuleUpdateHandler(
        new Request(`${TEST_ORIGIN}/api/admin/rules/${ruleId}`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${adminSession.rawToken}`,
          },
          body: JSON.stringify({ thresholdValue: "720" }),
        }),
        { params: Promise.resolve({ ruleId }) }
      );
      assert.strictEqual(updateRuleRes.status, 200);
      assert.strictEqual((await updateRuleRes.json()).rule.thresholdValue, "720");

      // Historical assessment snapshot on draftApp remains preserved intact
      const snapshot = await prisma.eligibilityAssessment.findUniqueOrThrow({
        where: { id: submittedApp.assessment!.id },
        include: { criteria: true },
      });
      assert.strictEqual(snapshot.criteria.length, 9);
    });

    await runTest("4.3 Document requirement CRUD blocks deleting referenced requirement (409 REQUIREMENT_IN_USE)", async () => {
      // Referenced requirement on PL_STANDARD cannot be deleted (409 REQUIREMENT_IN_USE)
      const referencedReqId = stdReqs[0].id;
      const inUseRes = await adminDocDeleteHandler(
        new Request(`${TEST_ORIGIN}/api/admin/document-requirements/${referencedReqId}`, {
          method: "DELETE",
          headers: {
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${adminSession.rawToken}`,
          },
        }),
        { params: Promise.resolve({ reqId: referencedReqId }) }
      );
      assert.strictEqual(inUseRes.status, 409);
      assert.strictEqual((await inUseRes.json()).error, "REQUIREMENT_IN_USE");

      // Create unused requirement on test product -> update -> delete cleanly
      const testProdId = createdProductIds[0];
      const docCreateRes = await adminDocCreateHandler(
        new Request(`${TEST_ORIGIN}/api/admin/products/${testProdId}/documents`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${adminSession.rawToken}`,
          },
          body: JSON.stringify({
            documentType: "TAX_RETURN",
            name: "Unused Admin Tax Doc",
            description: "Unused tax document requirement for deletion test",
            isMandatory: false,
            employmentType: "SELF_EMPLOYED",
          }),
        }),
        { params: Promise.resolve({ id: testProdId }) }
      );
      assert.strictEqual(docCreateRes.status, 201);
      const reqId = (await docCreateRes.json()).requirement.id as string;

      const docPatchRes = await adminDocUpdateHandler(
        new Request(`${TEST_ORIGIN}/api/admin/document-requirements/${reqId}`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${adminSession.rawToken}`,
          },
          body: JSON.stringify({ isMandatory: true }),
        }),
        { params: Promise.resolve({ reqId }) }
      );
      assert.strictEqual(docPatchRes.status, 200);

      const docDelRes = await adminDocDeleteHandler(
        new Request(`${TEST_ORIGIN}/api/admin/document-requirements/${reqId}`, {
          method: "DELETE",
          headers: {
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${adminSession.rawToken}`,
          },
        }),
        { params: Promise.resolve({ reqId }) }
      );
      assert.strictEqual(docDelRes.status, 200);
    });

    await runTest("4.4 Admin Dashboard & Audit Log Explorer return database-backed sanitized records", async () => {
      const dashRes = await adminDashboardHandler(
        new Request(`${TEST_ORIGIN}/api/admin/dashboard`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${adminSession.rawToken}` },
        })
      );
      assert.strictEqual(dashRes.status, 200);
      const dashBody = await dashRes.json();
      const minExpectedApplicants = process.env.IS_E2E === "true" ? 1 : 14;
      assert.ok(dashBody.metrics.totalApplicants >= minExpectedApplicants);
      assert.ok(dashBody.metrics.activeOfficers >= 2);

      const prodDetailRes = await adminProductDetailHandler(
        new Request(`${TEST_ORIGIN}/api/admin/products/${createdProductIds[0]}`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${adminSession.rawToken}` },
        }),
        { params: Promise.resolve({ id: createdProductIds[0] }) }
      );
      assert.strictEqual(prodDetailRes.status, 200);

      const auditRes = await adminAuditLogsHandler(
        new Request(
          `${TEST_ORIGIN}/api/admin/audit-logs?actorRole=BANK_ADMIN&entityType=APPLICATION`,
          {
            headers: { cookie: `${SESSION_COOKIE_NAME}=${adminSession.rawToken}` },
          }
        )
      );
      assert.strictEqual(auditRes.status, 200);
      const auditBody = await auditRes.json();
      assert.ok(auditBody.logs.length >= 1);
      const auditJson = JSON.stringify(auditBody);
      assert.strictEqual(auditJson.includes("passwordHash"), false);
      assert.strictEqual(auditJson.includes("tokenHash"), false);
      assert.strictEqual(auditJson.includes("storageKey"), false);
    });

    // =========================================================================
    // GROUP 5: ADMIN UI SSR RENDERING
    // =========================================================================
    console.log("\n--------------------------------------------------------------------------------");
    console.log("▶ GROUP 5: Admin Portal UI Pages SSR Rendering");
    console.log("--------------------------------------------------------------------------------");

    await runTest("5.1 Admin pages render cleanly in SSR initial loading state", () => {
      assert.ok(renderToStaticMarkup(React.createElement(AdminDashboardPage)).includes("animate-pulse"));
      assert.ok(renderToStaticMarkup(React.createElement(AdminOfficersPage)).includes("Bank Officer Management"));
      assert.ok(renderToStaticMarkup(React.createElement(AdminApplicationsAssignmentPage)).includes("Application Assignment Console"));
      assert.ok(renderToStaticMarkup(React.createElement(AdminProductsPage)).includes("Loan Products &amp; Policy Governance"));
      assert.ok(renderToStaticMarkup(React.createElement(AdminProductGovernancePage)).includes("Product Unavailable"));
      assert.ok(renderToStaticMarkup(React.createElement(AdminAuditLogsPage)).includes("Regulatory Audit Log Explorer"));
    });
  } finally {
    if (originalStorageEnv === undefined) {
      delete process.env.DOCUMENT_STORAGE_ROOT;
    } else {
      process.env.DOCUMENT_STORAGE_ROOT = originalStorageEnv;
    }

    await fs.rm(TEST_STORAGE_ROOT, { recursive: true, force: true }).catch(() => {});

    const safeApplicantIds = createdApplicantIds.filter(
      (id) => !id.startsWith("demo-app-")
    );
    if (createdAssessmentIds.length > 0 || safeApplicantIds.length > 0) {
      await prisma.eligibilityAssessment.deleteMany({
        where: {
          OR: [
            ...(createdAssessmentIds.length > 0
              ? [{ id: { in: createdAssessmentIds } }]
              : []),
            ...(safeApplicantIds.length > 0
              ? [{ applicantId: { in: safeApplicantIds } }]
              : []),
          ],
        },
      });
    }
    if (createdApplicationIds.length > 0) {
      await prisma.applicationReview.deleteMany({
        where: { applicationId: { in: createdApplicationIds } },
      });
      await prisma.applicationStatusHistory.deleteMany({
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
      await prisma.eligibilityRule.deleteMany({
        where: { productId: { in: createdProductIds } },
      });
      await prisma.documentRequirement.deleteMany({
        where: { productId: { in: createdProductIds } },
      });
      await prisma.loanProduct.deleteMany({
        where: { id: { in: createdProductIds } },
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
    }
    if (safeApplicantIds.length > 0) {
      await prisma.applicant.deleteMany({
        where: { id: { in: safeApplicantIds } },
      });
    }
    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({
        where: { id: { in: createdUserIds } },
      });
    }
  }

  console.log("\n================================================================================");
  console.log(`🏁 PHASE 4E ADMIN PORTAL SUMMARY: ${passedCount}/${totalCount} Passed (100% SUCCESS)`);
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
