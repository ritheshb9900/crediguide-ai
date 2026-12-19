import "dotenv/config";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { Prisma } from "../src/generated/prisma/client";
import {
  ApplicationStatus,
  DocumentVerificationStatus,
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
import { proxy } from "../src/proxy";
import {
  canOfficerTransitionStatus,
  OfficerDocumentVerifySchema,
  OfficerQueueQuerySchema,
  OfficerReviewCreateSchema,
  OfficerTransitionSchema,
} from "../src/lib/officer/applications";
import { GET as officerDashboardHandler } from "../src/app/api/officer/dashboard/route";
import { GET as officerQueueHandler } from "../src/app/api/officer/applications/route";
import { GET as officerDetailHandler } from "../src/app/api/officer/applications/[id]/route";
import { GET as officerDocDownloadHandler } from "../src/app/api/officer/applications/[id]/documents/[docId]/route";
import { POST as officerDocVerifyHandler } from "../src/app/api/officer/applications/[id]/documents/[docId]/verify/route";
import { POST as officerReviewCreateHandler } from "../src/app/api/officer/applications/[id]/reviews/route";
import { POST as officerTransitionHandler } from "../src/app/api/officer/applications/[id]/transition/route";
import {
  GET as applicantDetailHandler,
  PUT as applicantUpdateHandler,
} from "../src/app/api/applicant/applications/[id]/route";
import { POST as applicantWithdrawHandler } from "../src/app/api/applicant/applications/[id]/withdraw/route";
import { POST as applicantDocUploadHandler } from "../src/app/api/applicant/applications/[id]/documents/route";
import { DELETE as applicantDocDeleteHandler } from "../src/app/api/applicant/applications/[id]/documents/[docId]/route";
import { POST as applicantResubmitHandler } from "../src/app/api/applicant/applications/[id]/resubmit/route";
import OfficerDashboardPage from "../src/app/officer/page";
import OfficerApplicationsQueuePage from "../src/app/officer/applications/page";
import OfficerApplicationWorkspacePage from "../src/app/officer/applications/[id]/page";

const TEST_DOMAIN = "cg-test-domain.org";
const TEST_ORIGIN = "http://localhost:3000";
const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const TEST_STORAGE_ROOT = path.resolve(
  process.cwd(),
  ".storage",
  `test-4d-${RUN_ID}`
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
  console.log("🧪 CrediGuide AI — Phase 4D: Bank Officer Portal & Underwriting Test Suite");
  console.log("================================================================================\n");

  const originalStorageEnv = process.env.DOCUMENT_STORAGE_ROOT;
  process.env.DOCUMENT_STORAGE_ROOT = TEST_STORAGE_ROOT;

  const createdUserIds: string[] = [];
  const createdApplicantIds: string[] = [];
  const createdApplicationIds: string[] = [];
  const createdAssessmentIds: string[] = [];

  try {
    // =========================================================================
    // GROUP 1: OFFICER DOMAIN SCHEMAS & TRANSITION RULES
    // =========================================================================
    console.log("--------------------------------------------------------------------------------");
    console.log("▶ GROUP 1: Officer Validation Schemas, State Machine & Proxy CSRF Perimeter");
    console.log("--------------------------------------------------------------------------------");

    await runTest("1.1 Officer validation schemas enforce strict inputs and mandatory reasons", () => {
      assert.strictEqual(
        OfficerQueueQuerySchema.safeParse({ status: "DRAFT" }).success,
        false,
        "DRAFT status must be excluded from officer queue filter"
      );
      assert.strictEqual(
        OfficerQueueQuerySchema.safeParse({
          search: "CG-APP",
          status: "SUBMITTED",
          page: "2",
          pageSize: "10",
        }).success,
        true
      );

      // Document rejection requires reason >= 5 chars
      assert.strictEqual(
        OfficerDocumentVerifySchema.safeParse({
          decision: "REJECTED",
          rejectionReason: "bad",
        }).success,
        false
      );
      assert.strictEqual(
        OfficerDocumentVerifySchema.safeParse({
          decision: "VERIFIED",
          rejectionReason: "Should not exist",
        }).success,
        false
      );
      assert.strictEqual(
        OfficerDocumentVerifySchema.safeParse({
          decision: "REJECTED",
          rejectionReason: "Blurry scan on page 2",
        }).success,
        true
      );

      // Review rejects unknown fields and requires notes
      assert.strictEqual(
        OfficerReviewCreateSchema.safeParse({
          stage: "INITIAL_SCRUTINY",
          recommendation: "RECOMMEND_APPROVAL",
          decision: "PENDING",
          reviewNotes: "Verified employment and salary credits.",
          extraField: "injected",
        }).success,
        false
      );

      // Officer transition cannot target DRAFT or WITHDRAWN and requires rejectionReason for REJECTED
      assert.strictEqual(
        OfficerTransitionSchema.safeParse({
          toStatus: "WITHDRAWN",
          changeReason: "Attempting applicant action",
        }).success,
        false
      );
      assert.strictEqual(
        OfficerTransitionSchema.safeParse({
          toStatus: "REJECTED",
          changeReason: "Policy threshold failure",
        }).success,
        false
      );
      assert.strictEqual(
        OfficerTransitionSchema.safeParse({
          toStatus: "REJECTED",
          changeReason: "Policy threshold failure",
          rejectionReason: "FOIR exceeds maximum allowable product limit.",
        }).success,
        true
      );
    });

    await runTest("1.2 Officer state machine forbids DRAFT source and WITHDRAWN target", () => {
      assert.strictEqual(
        canOfficerTransitionStatus(ApplicationStatus.DRAFT, ApplicationStatus.SUBMITTED),
        false
      );
      assert.strictEqual(
        canOfficerTransitionStatus(ApplicationStatus.SUBMITTED, ApplicationStatus.WITHDRAWN),
        false
      );
      assert.strictEqual(
        canOfficerTransitionStatus(ApplicationStatus.SUBMITTED, ApplicationStatus.UNDER_REVIEW),
        true
      );
      assert.strictEqual(
        canOfficerTransitionStatus(ApplicationStatus.UNDER_REVIEW, ApplicationStatus.APPROVED),
        true
      );
      assert.strictEqual(
        canOfficerTransitionStatus(ApplicationStatus.APPROVED, ApplicationStatus.DISBURSED),
        true
      );
      assert.strictEqual(
        canOfficerTransitionStatus(ApplicationStatus.REJECTED, ApplicationStatus.APPROVED),
        false
      );
    });

    await runTest("1.3 Proxy enforces early CSRF perimeter on /api/officer/ mutations", () => {
      const badOriginReq = new NextRequest(
        `${TEST_ORIGIN}/api/officer/applications/app-1/transition`,
        {
          method: "POST",
          headers: {
            Origin: "https://evil.example",
            "Content-Type": "application/json",
            cookie: `${SESSION_COOKIE_NAME}=placeholder-cookie`,
          },
          body: JSON.stringify({}),
        }
      );
      const res403 = proxy(badOriginReq);
      assert.strictEqual(res403.status, 403);

      const badCtReq = new NextRequest(
        `${TEST_ORIGIN}/api/officer/applications/app-1/reviews`,
        {
          method: "POST",
          headers: {
            Origin: TEST_ORIGIN,
            "Content-Type": "text/plain",
            cookie: `${SESSION_COOKIE_NAME}=placeholder-cookie`,
          },
          body: "hello",
        }
      );
      const res415 = proxy(badCtReq);
      assert.strictEqual(res415.status, 415);
    });

    // =========================================================================
    // PROVISION ISOLATED TEST USERS, APPLICANTS & OFFICERS
    // =========================================================================
    const pwHash = await hashPassword("OfficerPortalPass#2026!");

    const applicantUser = await prisma.user.create({
      data: {
        email: `applicant.4d.${RUN_ID}@${TEST_DOMAIN}`,
        passwordHash: pwHash,
        role: UserRole.LOAN_APPLICANT,
        firstName: "Kavya",
        lastName: "Nair",
        phone: "9811112233",
        isActive: true,
        isEmailVerified: true,
      },
    });
    createdUserIds.push(applicantUser.id);

    const applicant = await prisma.applicant.create({
      data: {
        userId: applicantUser.id,
        firstName: "Kavya",
        lastName: "Nair",
        email: applicantUser.email,
        phone: "9811112233",
        dateOfBirth: new Date("1992-08-10T00:00:00.000Z"),
        age: 34,
        employmentType: "SALARIED",
        employerName: "Infosys Limited",
        workExperienceYears: 8,
        monthlyNetIncome: new Prisma.Decimal("110000.00"),
        existingMonthlyEmi: new Prisma.Decimal("10000.00"),
        creditScore: 790,
        city: "Bengaluru",
        state: "Karnataka",
        pincode: "560100",
        residenceType: "OWNED",
      },
    });
    createdApplicantIds.push(applicant.id);

    const officerAUser = await prisma.user.create({
      data: {
        email: `officer.a.${RUN_ID}@${TEST_DOMAIN}`,
        passwordHash: pwHash,
        role: UserRole.BANK_OFFICER,
        firstName: "Vikram",
        lastName: "Mehta",
        isActive: true,
        isEmailVerified: true,
        officerProfile: {
          create: {
            employeeCode: `EMP-4DA-${RUN_ID}`,
            department: "Retail Lending",
            branchCode: "BLR01",
            designation: "Credit Officer",
            approvalLimitAmount: new Prisma.Decimal("500000.00"),
          },
        },
      },
    });
    createdUserIds.push(officerAUser.id);

    const officerBUser = await prisma.user.create({
      data: {
        email: `officer.b.${RUN_ID}@${TEST_DOMAIN}`,
        passwordHash: pwHash,
        role: UserRole.BANK_OFFICER,
        firstName: "Neha",
        lastName: "Kapoor",
        isActive: true,
        isEmailVerified: true,
        officerProfile: {
          create: {
            employeeCode: `EMP-4DB-${RUN_ID}`,
            department: "Underwriting",
            branchCode: "MUM02",
            designation: "Senior Underwriter",
            approvalLimitAmount: new Prisma.Decimal("2000000.00"),
          },
        },
      },
    });
    createdUserIds.push(officerBUser.id);

    const officerNoProfileUser = await prisma.user.create({
      data: {
        email: `officer.noprof.${RUN_ID}@${TEST_DOMAIN}`,
        passwordHash: pwHash,
        role: UserRole.BANK_OFFICER,
        firstName: "Missing",
        lastName: "Profile",
        isActive: true,
        isEmailVerified: true,
      },
    });
    createdUserIds.push(officerNoProfileUser.id);

    const adminUser = await prisma.user.create({
      data: {
        email: `admin.4d.${RUN_ID}@${TEST_DOMAIN}`,
        passwordHash: pwHash,
        role: UserRole.BANK_ADMIN,
        firstName: "Bank",
        lastName: "Admin",
        isActive: true,
        isEmailVerified: true,
      },
    });
    createdUserIds.push(adminUser.id);

    const applicantSession = await createDatabaseSession(applicantUser.id);
    const officerASession = await createDatabaseSession(officerAUser.id);
    const officerBSession = await createDatabaseSession(officerBUser.id);
    const officerNoProfSession = await createDatabaseSession(officerNoProfileUser.id);
    const adminSession = await createDatabaseSession(adminUser.id);

    const stdProduct = await prisma.loanProduct.findUniqueOrThrow({
      where: { productCode: "PL_STANDARD" },
      include: { documentRequirements: true },
    });
    const flexiProduct = await prisma.loanProduct.findUniqueOrThrow({
      where: { productCode: "PL_EXPRESS_FLEXI" },
      include: { documentRequirements: true },
    });

    const stdReqs = stdProduct.documentRequirements.filter(
      (r) => r.isMandatory && (r.employmentType === "ALL" || r.employmentType === "SALARIED")
    );
    const flexiReqs = flexiProduct.documentRequirements.filter(
      (r) => r.isMandatory && (r.employmentType === "ALL" || r.employmentType === "SALARIED")
    );

    const makeApplicantContext = () => ({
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
    });

    // Helper to create and formally submit an application
    async function createSubmittedApp(
      productId: string,
      reqs: typeof stdReqs,
      amount: string,
      assignedOfficerId: string | null,
      tag: string
    ) {
      const app = await prisma.loanApplication.create({
        data: {
          applicationNumber: generateApplicationNumber(),
          applicantId: applicant.id,
          productId,
          requestedAmount: new Prisma.Decimal(amount),
          requestedTenureMonths: 24,
          purpose: `Phase 4D test ${tag}`,
          status: ApplicationStatus.DRAFT,
        },
      });
      createdApplicationIds.push(app.id);

      const docs = [];
      const buffers = [SAMPLE_PDF, SAMPLE_PNG, SAMPLE_JPEG];
      for (let i = 0; i < reqs.length; i++) {
        const baseBuf = buffers[i % buffers.length];
        const uploaded = await uploadApplicationDocument({
          context: makeApplicantContext(),
          applicationId: app.id,
          requirementId: reqs[i].id,
          fileBuffer: Buffer.concat([baseBuf, Buffer.from(`%${tag}-${i}`)]),
          originalFileName: `doc-${tag}-${i}.${i % 3 === 0 ? "pdf" : i % 3 === 1 ? "png" : "jpg"}`,
          declaredMimeType:
            i % 3 === 0 ? "application/pdf" : i % 3 === 1 ? "image/png" : "image/jpeg",
        });
        docs.push(uploaded);
      }

      const submitted = await submitLoanApplication({
        context: makeApplicantContext(),
        applicationId: app.id,
      });
      if (submitted.assessment?.id) {
        createdAssessmentIds.push(submitted.assessment.id);
      }

      if (assignedOfficerId) {
        await prisma.loanApplication.update({
          where: { id: app.id },
          data: { assignedOfficerId },
        });
      }

      return { appId: app.id, applicationNumber: app.applicationNumber, docIds: docs.map((d) => d.id) };
    }

    // App 1: Assigned to Officer A, within Officer A limit (300,000 <= 500,000)
    const app1 = await createSubmittedApp(
      stdProduct.id,
      stdReqs,
      "300000.00",
      officerAUser.id,
      `within-${RUN_ID}`
    );

    // App 2: Assigned to Officer A, above Officer A limit (450,000 -> no, 800,000 wait -> use Express 400k or Std 750k)
    const app2 = await createSubmittedApp(
      flexiProduct.id,
      flexiReqs,
      "750000.00", // Wait: check flexi maxAmount (500000)! Use DRAFT? No, create with 450000 or set assignedOfficerId on another product
      officerAUser.id,
      `second-${RUN_ID}`
    ).catch(async () => {
      // PL_EXPRESS_FLEXI maxAmount is 500,000; create on PL_PRIME_SALARIED instead so 750,000 is valid!
      const primeProd = await prisma.loanProduct.findUniqueOrThrow({
        where: { productCode: "PL_PRIME_SALARIED" },
        include: { documentRequirements: true },
      });
      const primeReqs = primeProd.documentRequirements.filter(
        (r) => r.isMandatory && (r.employmentType === "ALL" || r.employmentType === "SALARIED")
      );
      return createSubmittedApp(
        primeProd.id,
        primeReqs,
        "750000.00",
        officerAUser.id,
        `limit-${RUN_ID}`
      );
    });

    // Unassigned submitted application (assignedOfficerId = null) + DRAFT assigned to Officer A + Deleted app assigned to Officer A
    const unassignedApp = await prisma.loanApplication.create({
      data: {
        applicationNumber: generateApplicationNumber(),
        applicantId: applicant.id,
        productId: flexiProduct.id,
        requestedAmount: new Prisma.Decimal("100000.00"),
        requestedTenureMonths: 12,
        status: ApplicationStatus.SUBMITTED,
        submissionDate: new Date(),
        assignedOfficerId: null,
      },
    });
    createdApplicationIds.push(unassignedApp.id);

    const assignedDraftApp = await prisma.loanApplication.create({
      data: {
        applicationNumber: generateApplicationNumber(),
        applicantId: applicant.id,
        productId: flexiProduct.id,
        requestedAmount: new Prisma.Decimal("100000.00"),
        requestedTenureMonths: 12,
        status: ApplicationStatus.DRAFT,
        assignedOfficerId: officerAUser.id,
      },
    });
    createdApplicationIds.push(assignedDraftApp.id);

    const deletedApp = await prisma.loanApplication.create({
      data: {
        applicationNumber: generateApplicationNumber(),
        applicantId: applicant.id,
        productId: flexiProduct.id,
        requestedAmount: new Prisma.Decimal("100000.00"),
        requestedTenureMonths: 12,
        status: ApplicationStatus.SUBMITTED,
        assignedOfficerId: officerAUser.id,
        isDeleted: true,
        deletedAt: new Date(),
      },
    });
    createdApplicationIds.push(deletedApp.id);

    // =========================================================================
    // GROUP 2: OFFICER RBAC, DASHBOARD, QUEUE & ASSIGNMENT IDOR PROTECTION
    // =========================================================================
    console.log("\n--------------------------------------------------------------------------------");
    console.log("▶ GROUP 2: Officer RBAC, Dashboard, Queue Filtering & Assignment IDOR");
    console.log("--------------------------------------------------------------------------------");

    await runTest("2.1 Officer routes reject unauthenticated (401), applicant (403), admin (403), and missing OfficerProfile (403)", async () => {
      const unauthRes = await officerDashboardHandler(
        new Request(`${TEST_ORIGIN}/api/officer/dashboard`)
      );
      assert.strictEqual(unauthRes.status, 401);

      const appRes = await officerDashboardHandler(
        new Request(`${TEST_ORIGIN}/api/officer/dashboard`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${applicantSession.rawToken}` },
        })
      );
      assert.strictEqual(appRes.status, 403);

      const admRes = await officerQueueHandler(
        new Request(`${TEST_ORIGIN}/api/officer/applications`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${adminSession.rawToken}` },
        })
      );
      assert.strictEqual(admRes.status, 403);

      const noProfRes = await officerDashboardHandler(
        new Request(`${TEST_ORIGIN}/api/officer/dashboard`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${officerNoProfSession.rawToken}` },
        })
      );
      assert.strictEqual(noProfRes.status, 403);
      const noProfBody = await noProfRes.json();
      assert.strictEqual(noProfBody.error, "OFFICER_PROFILE_MISSING");
    });

    await runTest("2.2 Officer dashboard & queue isolate strictly to assigned non-DRAFT non-deleted apps with filtering & sorting", async () => {
      const dashRes = await officerDashboardHandler(
        new Request(`${TEST_ORIGIN}/api/officer/dashboard`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${officerASession.rawToken}` },
        })
      );
      assert.strictEqual(dashRes.status, 200);
      const dashBody = await dashRes.json();
      assert.strictEqual(dashBody.summary.totalAssigned, 2);
      assert.strictEqual(dashBody.summary.awaitingReview, 2);
      assert.strictEqual(dashBody.officer.employeeCode, `EMP-4DA-${RUN_ID}`);
      assert.strictEqual(dashBody.officer.approvalLimitAmount, 500000);

      // Officer B has 0 assigned applications
      const dashBRes = await officerDashboardHandler(
        new Request(`${TEST_ORIGIN}/api/officer/dashboard`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${officerBSession.rawToken}` },
        })
      );
      assert.strictEqual(dashBRes.status, 200);
      const dashBBody = await dashBRes.json();
      assert.strictEqual(dashBBody.summary.totalAssigned, 0);

      // Queue search, productCode filter, sorting & pagination for Officer A
      const queueRes = await officerQueueHandler(
        new Request(
          `${TEST_ORIGIN}/api/officer/applications?search=${encodeURIComponent(app1.applicationNumber)}&sortBy=requestedAmount&sortOrder=asc&page=1&pageSize=10`,
          {
            headers: { cookie: `${SESSION_COOKIE_NAME}=${officerASession.rawToken}` },
          }
        )
      );
      assert.strictEqual(queueRes.status, 200);
      const queueBody = await queueRes.json();
      assert.strictEqual(queueBody.applications.length, 1);
      assert.strictEqual(queueBody.applications[0].id, app1.appId);
      assert.strictEqual(queueBody.pagination.totalCount, 1);

      const allQueueRes = await officerQueueHandler(
        new Request(
          `${TEST_ORIGIN}/api/officer/applications?sortBy=requestedAmount&sortOrder=asc&page=1&pageSize=1`,
          {
            headers: { cookie: `${SESSION_COOKIE_NAME}=${officerASession.rawToken}` },
          }
        )
      );
      assert.strictEqual(allQueueRes.status, 200);
      const allQueueBody = await allQueueRes.json();
      assert.strictEqual(allQueueBody.pagination.totalCount, 2);
      assert.strictEqual(allQueueBody.pagination.totalPages, 2);
      assert.strictEqual(allQueueBody.applications[0].requestedAmount, 300000);
    });

    await runTest("2.3 Cross-officer IDOR, unassigned access, DRAFT exclusion, and deleted rejection", async () => {
      // Officer B cannot access Officer A's application detail
      const idorDetail = await officerDetailHandler(
        new Request(`${TEST_ORIGIN}/api/officer/applications/${app1.appId}`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${officerBSession.rawToken}` },
        }),
        { params: Promise.resolve({ id: app1.appId }) }
      );
      assert.strictEqual(idorDetail.status, 403);

      // Unassigned application denied to Officer A
      const unassignedDetail = await officerDetailHandler(
        new Request(`${TEST_ORIGIN}/api/officer/applications/${unassignedApp.id}`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${officerASession.rawToken}` },
        }),
        { params: Promise.resolve({ id: unassignedApp.id }) }
      );
      assert.strictEqual(unassignedDetail.status, 403);

      // Assigned DRAFT excluded from Officer A
      const draftDetail = await officerDetailHandler(
        new Request(`${TEST_ORIGIN}/api/officer/applications/${assignedDraftApp.id}`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${officerASession.rawToken}` },
        }),
        { params: Promise.resolve({ id: assignedDraftApp.id }) }
      );
      assert.strictEqual(draftDetail.status, 403);

      // Deleted application rejected with 404
      const deletedDetail = await officerDetailHandler(
        new Request(`${TEST_ORIGIN}/api/officer/applications/${deletedApp.id}`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${officerASession.rawToken}` },
        }),
        { params: Promise.resolve({ id: deletedApp.id }) }
      );
      assert.strictEqual(deletedDetail.status, 404);
    });

    // =========================================================================
    // GROUP 3: DOCUMENT VERIFICATION, SAFE DOWNLOAD & CROSS-APP TAMPERING
    // =========================================================================
    console.log("\n--------------------------------------------------------------------------------");
    console.log("▶ GROUP 3: Secure Document Verification, Download Headers & Tampering Defense");
    console.log("--------------------------------------------------------------------------------");

    await runTest("3.1 Officer detail strips storageKey and download streams with safe security headers", async () => {
      const detailRes = await officerDetailHandler(
        new Request(`${TEST_ORIGIN}/api/officer/applications/${app1.appId}`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${officerASession.rawToken}` },
        }),
        { params: Promise.resolve({ id: app1.appId }) }
      );
      assert.strictEqual(detailRes.status, 200);
      const detailBody = await detailRes.json();
      assert.strictEqual(JSON.stringify(detailBody).includes("storageKey"), false);
      assert.ok(detailBody.application.assessment?.foir !== undefined);
      assert.strictEqual(detailBody.application.assessment?.existingFoirPercentage, 9.09);
      assert.ok(
        typeof detailBody.application.assessment?.totalFoirPercentage === "number" &&
          detailBody.application.assessment.totalFoirPercentage > 9.09
      );
      assert.strictEqual(detailBody.application.assessment?.criteria?.length, 9);

      // Verify officer detail endpoint matches DB assessment percentage identically
      const dbApp = await prisma.loanApplication.findUniqueOrThrow({
        where: { id: app1.appId },
        include: { assessment: true },
      });
      assert.strictEqual(Number(dbApp.assessment?.foir), 9.09);

      // Authorized officer download
      const dlRes = await officerDocDownloadHandler(
        new Request(`${TEST_ORIGIN}/api/officer/applications/${app1.appId}/documents/${app1.docIds[0]}`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${officerASession.rawToken}` },
        }),
        { params: Promise.resolve({ id: app1.appId, docId: app1.docIds[0] }) }
      );
      assert.strictEqual(dlRes.status, 200);
      assert.ok(dlRes.headers.get("content-disposition")?.startsWith("attachment;"));
      assert.strictEqual(dlRes.headers.get("x-content-type-options"), "nosniff");
      assert.ok(dlRes.headers.get("cache-control")?.includes("no-store"));
      assert.ok(dlRes.headers.get("content-security-policy")?.includes("sandbox"));

      // Cross-application document ID tampering (app2's doc queried under app1)
      const crossAppDl = await officerDocDownloadHandler(
        new Request(`${TEST_ORIGIN}/api/officer/applications/${app1.appId}/documents/${app2.docIds[0]}`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${officerASession.rawToken}` },
        }),
        { params: Promise.resolve({ id: app1.appId, docId: app2.docIds[0] }) }
      );
      assert.strictEqual(crossAppDl.status, 404);

      // Cross-officer download IDOR blocked (403)
      const crossOfficerDl = await officerDocDownloadHandler(
        new Request(`${TEST_ORIGIN}/api/officer/applications/${app1.appId}/documents/${app1.docIds[0]}`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${officerBSession.rawToken}` },
        }),
        { params: Promise.resolve({ id: app1.appId, docId: app1.docIds[0] }) }
      );
      assert.strictEqual(crossOfficerDl.status, 403);
    });

    await runTest("3.2 Document verify & reject record verifier, timestamps, rejection reason, and audit logs", async () => {
      // Missing rejection reason rejected with 400
      const missingReasonRes = await officerDocVerifyHandler(
        new Request(`${TEST_ORIGIN}/api/officer/applications/${app1.appId}/documents/${app1.docIds[0]}/verify`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${officerASession.rawToken}`,
          },
          body: JSON.stringify({ decision: "REJECTED" }),
        }),
        { params: Promise.resolve({ id: app1.appId, docId: app1.docIds[0] }) }
      );
      assert.strictEqual(missingReasonRes.status, 400);

      // Verify doc[0]
      const verifyRes = await officerDocVerifyHandler(
        new Request(`${TEST_ORIGIN}/api/officer/applications/${app1.appId}/documents/${app1.docIds[0]}/verify`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${officerASession.rawToken}`,
          },
          body: JSON.stringify({ decision: "VERIFIED" }),
        }),
        { params: Promise.resolve({ id: app1.appId, docId: app1.docIds[0] }) }
      );
      assert.strictEqual(verifyRes.status, 200);
      const verifyBody = await verifyRes.json();
      assert.strictEqual(verifyBody.document.verificationStatus, "VERIFIED");

      // Reject doc[1]
      const rejectRes = await officerDocVerifyHandler(
        new Request(`${TEST_ORIGIN}/api/officer/applications/${app1.appId}/documents/${app1.docIds[1]}/verify`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${officerASession.rawToken}`,
          },
          body: JSON.stringify({
            decision: "REJECTED",
            rejectionReason: "Address page illegible; please re-upload clear scan.",
          }),
        }),
        { params: Promise.resolve({ id: app1.appId, docId: app1.docIds[1] }) }
      );
      assert.strictEqual(rejectRes.status, 200);
      const rejectBody = await rejectRes.json();
      assert.strictEqual(rejectBody.document.verificationStatus, "REJECTED");

      const dbDoc = await prisma.uploadedDocument.findUniqueOrThrow({
        where: { id: app1.docIds[1] },
      });
      assert.strictEqual(dbDoc.verifiedByUserId, officerAUser.id);
      assert.ok(dbDoc.verifiedAt instanceof Date);

      const auditEntry = await prisma.auditLog.findFirst({
        where: {
          actorId: officerAUser.id,
          entityId: app1.docIds[1],
          action: "DOCUMENT_REJECTED",
        },
      });
      assert.ok(auditEntry, "AuditLog must record DOCUMENT_REJECTED");
    });

    // =========================================================================
    // GROUP 4: REVIEWS, APPROVAL LIMITS, TRANSITIONS, CONCURRENCY & RE-UPLOAD
    // =========================================================================
    console.log("\n--------------------------------------------------------------------------------");
    console.log("▶ GROUP 4: Append-Only Reviews, Approval Limits, Transitions & Document Replacement");
    console.log("--------------------------------------------------------------------------------");

    await runTest("4.1 Officer creates append-only review while applicant API remains strictly isolated", async () => {
      const reviewRes = await officerReviewCreateHandler(
        new Request(`${TEST_ORIGIN}/api/officer/applications/${app1.appId}/reviews`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${officerASession.rawToken}`,
          },
          body: JSON.stringify({
            stage: ReviewStage.DOCUMENT_VERIFICATION,
            recommendation: ReviewRecommendation.REQUEST_MORE_INFO,
            decision: ReviewDecision.DEFERRED,
            recommendedAmount: 300000,
            recommendedRate: 11.25,
            recommendedTenure: 24,
            reviewNotes: "CONFIDENTIAL OFFICER NOTE: Income verified; awaiting clearer address proof.",
            conditions: "Require clear Aadhaar scan",
          }),
        }),
        { params: Promise.resolve({ id: app1.appId }) }
      );
      assert.strictEqual(reviewRes.status, 201);
      const reviewBody = await reviewRes.json();
      assert.strictEqual(reviewBody.application.reviews.length, 1);

      // Applicant GET detail must NEVER expose internal reviews or reviewNotes
      const applicantRes = await applicantDetailHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${app1.appId}`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${applicantSession.rawToken}` },
        }),
        { params: Promise.resolve({ id: app1.appId }) }
      );
      assert.strictEqual(applicantRes.status, 200);
      const applicantJsonStr = JSON.stringify(await applicantRes.json());
      assert.strictEqual(applicantJsonStr.includes("CONFIDENTIAL OFFICER NOTE"), false);
      assert.strictEqual(applicantJsonStr.includes("assignedOfficerId"), false);
      assert.strictEqual(applicantJsonStr.includes("reviewNotes"), false);
    });

    await runTest("4.2 Officer moves app1 to DOCUMENTS_REQUIRED; applicant safely uploads replacement & resubmits", async () => {
      const toDocsReqRes = await officerTransitionHandler(
        new Request(`${TEST_ORIGIN}/api/officer/applications/${app1.appId}/transition`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${officerASession.rawToken}`,
          },
          body: JSON.stringify({
            toStatus: "DOCUMENTS_REQUIRED",
            changeReason: "Address proof rejected due to illegible text",
          }),
        }),
        { params: Promise.resolve({ id: app1.appId }) }
      );
      assert.strictEqual(toDocsReqRes.status, 200);

      // Applicant cannot make arbitrary parameter edits in DOCUMENTS_REQUIRED (409)
      const editAttempt = await applicantUpdateHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${app1.appId}`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${applicantSession.rawToken}`,
          },
          body: JSON.stringify({ requestedAmount: 450000 }),
        }),
        { params: Promise.resolve({ id: app1.appId }) }
      );
      assert.strictEqual(editAttempt.status, 409);

      // Applicant CANNOT delete an officer-VERIFIED document during DOCUMENTS_REQUIRED (409)
      const deleteVerifiedRes = await applicantDocDeleteHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${app1.appId}/documents/${app1.docIds[0]}`, {
          method: "DELETE",
          headers: {
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${applicantSession.rawToken}`,
          },
        }),
        { params: Promise.resolve({ id: app1.appId, docId: app1.docIds[0] }) }
      );
      assert.strictEqual(deleteVerifiedRes.status, 409);
      const delVerBody = await deleteVerifiedRes.json();
      assert.strictEqual(delVerBody.error, "DOCUMENT_VERIFIED");

      // Resubmit before uploading replacement fails with 400 DOCUMENTS_INCOMPLETE
      const earlyResubmit = await applicantResubmitHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${app1.appId}/resubmit`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${applicantSession.rawToken}`,
          },
          body: JSON.stringify({}),
        }),
        { params: Promise.resolve({ id: app1.appId }) }
      );
      assert.strictEqual(earlyResubmit.status, 400);
      const earlyBody = await earlyResubmit.json();
      assert.strictEqual(earlyBody.error, "DOCUMENTS_INCOMPLETE");

      // Magic-byte validation still enforced during DOCUMENTS_REQUIRED (SVG blocked 415)
      const badFd = new FormData();
      badFd.append("requirementId", stdReqs[1].id);
      badFd.append(
        "file",
        new File([Buffer.from("<svg></svg>", "utf8")], "fake.png", { type: "image/png" })
      );
      const badUploadRes = await applicantDocUploadHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${app1.appId}/documents`, {
          method: "POST",
          headers: {
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${applicantSession.rawToken}`,
          },
          body: badFd,
        }),
        { params: Promise.resolve({ id: app1.appId }) }
      );
      assert.strictEqual(badUploadRes.status, 415);

      // Applicant uploads valid replacement document while preserving REJECTED doc record & audit history
      const goodFd = new FormData();
      goodFd.append("requirementId", stdReqs[1].id);
      goodFd.append(
        "file",
        new File(
          [Buffer.concat([SAMPLE_PNG, Buffer.from(`replacement-${RUN_ID}`)])],
          "address-clear.png",
          { type: "image/png" }
        )
      );
      const goodUploadRes = await applicantDocUploadHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${app1.appId}/documents`, {
          method: "POST",
          headers: {
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${applicantSession.rawToken}`,
          },
          body: goodFd,
        }),
        { params: Promise.resolve({ id: app1.appId }) }
      );
      assert.strictEqual(goodUploadRes.status, 201);
      const goodUploadBody = await goodUploadRes.json();
      assert.strictEqual(goodUploadBody.document.verificationStatus, "PENDING");

      // Rejected officer document record remains preserved intact
      const preservedRejected = await prisma.uploadedDocument.findUniqueOrThrow({
        where: { id: app1.docIds[1] },
      });
      assert.strictEqual(preservedRejected.verificationStatus, DocumentVerificationStatus.REJECTED);
      assert.strictEqual(preservedRejected.verifiedByUserId, officerAUser.id);
      assert.strictEqual(preservedRejected.deletedAt, null);

      // Resubmit transitions DOCUMENTS_REQUIRED -> SUBMITTED cleanly
      const resubmitRes = await applicantResubmitHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${app1.appId}/resubmit`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${applicantSession.rawToken}`,
          },
          body: JSON.stringify({}),
        }),
        { params: Promise.resolve({ id: app1.appId }) }
      );
      assert.strictEqual(resubmitRes.status, 200);
      const resubmitBody = await resubmitRes.json();
      assert.strictEqual(resubmitBody.application.status, "SUBMITTED");

      // Officer can proceed SUBMITTED -> UNDER_REVIEW -> APPROVED (within 500k limit)
      const underReviewRes = await officerTransitionHandler(
        new Request(`${TEST_ORIGIN}/api/officer/applications/${app1.appId}/transition`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${officerASession.rawToken}`,
          },
          body: JSON.stringify({
            toStatus: "UNDER_REVIEW",
            changeReason: "Replacement document received; resuming credit scrutiny",
          }),
        }),
        { params: Promise.resolve({ id: app1.appId }) }
      );
      assert.strictEqual(underReviewRes.status, 200);

      const approveRes = await officerTransitionHandler(
        new Request(`${TEST_ORIGIN}/api/officer/applications/${app1.appId}/transition`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${officerASession.rawToken}`,
          },
          body: JSON.stringify({
            toStatus: "APPROVED",
            changeReason: "All policy checks and KYC verification satisfied within sanction limit",
            approvedAmount: 300000,
            approvedInterestRate: 11.25,
            approvedTenureMonths: 24,
          }),
        }),
        { params: Promise.resolve({ id: app1.appId }) }
      );
      assert.strictEqual(approveRes.status, 200);
      const approveBody = await approveRes.json();
      assert.strictEqual(approveBody.application.status, "APPROVED");
      assert.strictEqual(approveBody.application.approvedAmount, 300000);
    });

    await runTest("4.3 Officer approval-limit enforcement blocks > 500k APPROVED (403) and allows RECOMMENDED escalation", async () => {
      // Concurrently race Officer UNDER_REVIEW vs Applicant WITHDRAW on app2
      const [officerStartRes, applicantWithdrawRes] = await Promise.all([
        officerTransitionHandler(
          new Request(`${TEST_ORIGIN}/api/officer/applications/${app2.appId}/transition`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: TEST_ORIGIN,
              cookie: `${SESSION_COOKIE_NAME}=${officerASession.rawToken}`,
            },
            body: JSON.stringify({
              toStatus: "UNDER_REVIEW",
              changeReason: "Starting scrutiny for high-value application",
            }),
          }),
          { params: Promise.resolve({ id: app2.appId }) }
        ),
        applicantWithdrawHandler(
          new Request(`${TEST_ORIGIN}/api/applicant/applications/${app2.appId}/withdraw`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: TEST_ORIGIN,
              cookie: `${SESSION_COOKIE_NAME}=${applicantSession.rawToken}`,
            },
            body: JSON.stringify({ reason: "Race test" }),
          }),
          { params: Promise.resolve({ id: app2.appId }) }
        ),
      ]);

      const raceStatuses = [officerStartRes.status, applicantWithdrawRes.status].sort();
      assert.deepStrictEqual(
        raceStatuses,
        [200, 409],
        "Concurrent officer scrutiny vs applicant withdrawal must allow strictly 1 winner"
      );

      // Force app2 into UNDER_REVIEW if applicant happened to win the race first, using a fresh high-value app or check
      const currentApp2 = await prisma.loanApplication.findUniqueOrThrow({
        where: { id: app2.appId },
      });
      let targetHighAppId = app2.appId;
      if (currentApp2.status === ApplicationStatus.WITHDRAWN) {
        const primeProd = await prisma.loanProduct.findUniqueOrThrow({
          where: { productCode: "PL_PRIME_SALARIED" },
          include: { documentRequirements: true },
        });
        const primeReqs = primeProd.documentRequirements.filter(
          (r) => r.isMandatory && (r.employmentType === "ALL" || r.employmentType === "SALARIED")
        );
        const replacementHigh = await createSubmittedApp(
          primeProd.id,
          primeReqs,
          "750000.00",
          officerAUser.id,
          `limit-b-${RUN_ID}`
        );
        targetHighAppId = replacementHigh.appId;
        await officerTransitionHandler(
          new Request(`${TEST_ORIGIN}/api/officer/applications/${targetHighAppId}/transition`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: TEST_ORIGIN,
              cookie: `${SESSION_COOKIE_NAME}=${officerASession.rawToken}`,
            },
            body: JSON.stringify({
              toStatus: "UNDER_REVIEW",
              changeReason: "Starting scrutiny on high-value loan",
            }),
          }),
          { params: Promise.resolve({ id: targetHighAppId }) }
        );
      }

      // Officer A has limit 500,000 -> attempting APPROVED for 750,000 must fail 403 APPROVAL_LIMIT_EXCEEDED
      const overLimitApprove = await officerTransitionHandler(
        new Request(`${TEST_ORIGIN}/api/officer/applications/${targetHighAppId}/transition`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${officerASession.rawToken}`,
          },
          body: JSON.stringify({
            toStatus: "APPROVED",
            changeReason: "Attempting approval above officer sanction authority",
            approvedAmount: 750000,
            approvedInterestRate: 10.5,
            approvedTenureMonths: 24,
          }),
        }),
        { params: Promise.resolve({ id: targetHighAppId }) }
      );
      assert.strictEqual(overLimitApprove.status, 403);
      const overLimitBody = await overLimitApprove.json();
      assert.strictEqual(overLimitBody.error, "APPROVAL_LIMIT_EXCEEDED");

      // Officer A can escalate via RECOMMENDED cleanly
      const escalateRes = await officerTransitionHandler(
        new Request(`${TEST_ORIGIN}/api/officer/applications/${targetHighAppId}/transition`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${officerASession.rawToken}`,
          },
          body: JSON.stringify({
            toStatus: "RECOMMENDED",
            changeReason: "Amount exceeds branch limit; recommended for senior committee sanction",
          }),
        }),
        { params: Promise.resolve({ id: targetHighAppId }) }
      );
      assert.strictEqual(escalateRes.status, 200);
      const escalateBody = await escalateRes.json();
      assert.strictEqual(escalateBody.application.status, "RECOMMENDED");
    });

    // =========================================================================
    // GROUP 5: OFFICER PORTAL UI PAGES SSR CHECK
    // =========================================================================
    console.log("\n--------------------------------------------------------------------------------");
    console.log("▶ GROUP 5: Officer Portal UI Pages SSR Rendering");
    console.log("--------------------------------------------------------------------------------");

    await runTest("5.1 Officer Dashboard, Assigned Queue, and Workspace pages render cleanly in SSR", () => {
      const dashHtml = renderToStaticMarkup(React.createElement(OfficerDashboardPage));
      assert.ok(dashHtml.includes("animate-pulse"));

      const queueHtml = renderToStaticMarkup(React.createElement(OfficerApplicationsQueuePage));
      assert.ok(queueHtml.includes("Assigned Application Queue"));

      const workspaceHtml = renderToStaticMarkup(React.createElement(OfficerApplicationWorkspacePage));
      assert.ok(workspaceHtml.includes("Application Workspace Unavailable"));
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
  console.log(`🏁 PHASE 4D OFFICER PORTAL SUMMARY: ${passedCount}/${totalCount} Passed (100% SUCCESS)`);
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
