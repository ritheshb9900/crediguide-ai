import "dotenv/config";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Prisma } from "../src/generated/prisma/client";
import { UserRole, ApplicationStatus } from "../src/generated/prisma/enums";
import { prisma } from "../src/lib/prisma";
import { hashPassword } from "../src/lib/auth/password";
import { createDatabaseSession, SESSION_COOKIE_NAME } from "../src/lib/auth/session";
import { validateContentType } from "../src/lib/auth/csrf";
import {
  canTransitionApplicationStatus,
  CreateApplicationSchema,
  generateApplicationNumber,
  MAX_PERSISTABLE_FOIR_PERCENT,
  parsePersistableFoirPercentage,
  resolvePersistedAssessmentFoir,
  UpdateApplicationSchema,
} from "../src/lib/applicant/applications";
import {
  MAX_DOCUMENT_SIZE_BYTES,
  sanitizeDocumentFileName,
  validateDocumentFile,
} from "../src/lib/applicant/documents";
import {
  LocalDiskDocumentStorageProvider,
  resolveSafeStoragePath,
  StorageSecurityError,
} from "../src/services/storage";
import {
  submitLoanApplication,
  uploadApplicationDocument,
} from "../src/lib/applicant/applications-server";
import { sanitizeAuditDetails } from "../src/lib/audit";
import {
  GET as listApplicationsHandler,
  POST as createApplicationHandler,
} from "../src/app/api/applicant/applications/route";
import {
  GET as getApplicationDetailHandler,
  PUT as updateApplicationHandler,
} from "../src/app/api/applicant/applications/[id]/route";
import { POST as previewEligibilityHandler } from "../src/app/api/applicant/applications/[id]/preview-eligibility/route";
import { POST as submitApplicationHandler } from "../src/app/api/applicant/applications/[id]/submit/route";
import { POST as withdrawApplicationHandler } from "../src/app/api/applicant/applications/[id]/withdraw/route";
import { POST as uploadDocumentHandler } from "../src/app/api/applicant/applications/[id]/documents/route";
import {
  GET as downloadDocumentHandler,
  DELETE as deleteDocumentHandler,
} from "../src/app/api/applicant/applications/[id]/documents/[docId]/route";
import ApplicantApplicationsPage from "../src/app/applications/page";
import NewApplicationWizardPage from "../src/app/applications/new/page";
import ApplicationDetailPage from "../src/app/applications/[id]/page";
import { ProductDetailModal } from "../src/components/applicant/product-detail-modal";

const TEST_DOMAIN = "cg-test-domain.org";
const TEST_ORIGIN = "http://localhost:3000";
const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const TEST_STORAGE_ROOT = path.resolve(
  process.cwd(),
  ".storage",
  `test-4c-${RUN_ID}`
);

// Valid minimal magic-byte payloads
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
  console.log("🧪 CrediGuide AI — Phase 4C: Applications, Documents, Eligibility & Tracking Suite");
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
    // GROUP 1: DOMAIN VALIDATION, STATE MACHINE, STORAGE & FILE SECURITY
    // =========================================================================
    console.log("--------------------------------------------------------------------------------");
    console.log("▶ GROUP 1: Domain Validation, State Machine, Private Storage & File Magic Bytes");
    console.log("--------------------------------------------------------------------------------");

    await runTest("1.1 Application number format & uniqueness across generated batch", () => {
      const generated = new Set<string>();
      for (let i = 0; i < 100; i++) {
        const num = generateApplicationNumber(new Date(Date.UTC(2026, 11, 18)));
        assert.match(num, /^CG-APP-202612-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$/);
        generated.add(num);
      }
      assert.strictEqual(generated.size, 100, "Generated numbers should be collision-free");
    });

    await runTest("1.2 Strict Zod schemas reject forged applicantId, status, assessmentId, assignedOfficerId", () => {
      assert.strictEqual(
        CreateApplicationSchema.safeParse({
          productCode: "PL_STANDARD",
          requestedAmount: 500000,
          requestedTenureMonths: 36,
          applicantId: "victim-id",
        }).success,
        false
      );
      assert.strictEqual(
        CreateApplicationSchema.safeParse({
          productCode: "PL_STANDARD",
          requestedAmount: 500000,
          requestedTenureMonths: 36,
          status: "APPROVED",
        }).success,
        false
      );
      assert.strictEqual(
        UpdateApplicationSchema.safeParse({
          requestedAmount: 400000,
          assessmentId: "forged-assessment",
        }).success,
        false
      );
      assert.strictEqual(
        UpdateApplicationSchema.safeParse({
          requestedAmount: 400000,
          assignedOfficerId: "forged-officer",
        }).success,
        false
      );
    });

    await runTest("1.3 State transition rules enforce valid lifecycle transitions", () => {
      assert.strictEqual(
        canTransitionApplicationStatus(ApplicationStatus.DRAFT, ApplicationStatus.SUBMITTED),
        true
      );
      assert.strictEqual(
        canTransitionApplicationStatus(ApplicationStatus.DRAFT, ApplicationStatus.APPROVED),
        false
      );
      assert.strictEqual(
        canTransitionApplicationStatus(ApplicationStatus.SUBMITTED, ApplicationStatus.WITHDRAWN),
        true
      );
      assert.strictEqual(
        canTransitionApplicationStatus(ApplicationStatus.REJECTED, ApplicationStatus.SUBMITTED),
        false
      );
      assert.strictEqual(
        canTransitionApplicationStatus(ApplicationStatus.WITHDRAWN, ApplicationStatus.DRAFT),
        false
      );
    });

    await runTest("1.4 File validation accepts valid PDF, PNG, JPEG and rejects SVG, HTML, executables, >5MB", () => {
      const pdfOk = validateDocumentFile({
        buffer: SAMPLE_PDF,
        originalFileName: "../../secret/PAN Card.pdf",
        declaredMimeType: "application/pdf",
      });
      assert.strictEqual(pdfOk.isValid, true);
      if (pdfOk.isValid) {
        assert.strictEqual(pdfOk.mimeType, "application/pdf");
        assert.strictEqual(pdfOk.sanitizedFileName, "PAN Card.pdf");
        assert.strictEqual(pdfOk.fileHash.length, 64);
      }

      const pngOk = validateDocumentFile({
        buffer: SAMPLE_PNG,
        originalFileName: "salary.png",
        declaredMimeType: "image/png",
      });
      assert.strictEqual(pngOk.isValid, true);

      const jpgOk = validateDocumentFile({
        buffer: SAMPLE_JPEG,
        originalFileName: "photo.jpeg",
        declaredMimeType: "image/jpeg",
      });
      assert.strictEqual(jpgOk.isValid, true);

      // Spoofed HTML claiming PDF
      const htmlSpoof = validateDocumentFile({
        buffer: Buffer.from("<html><script>alert(1)</script></html>", "utf8"),
        originalFileName: "malicious.pdf",
        declaredMimeType: "application/pdf",
      });
      assert.strictEqual(htmlSpoof.isValid, false);

      // SVG rejection
      const svgReject = validateDocumentFile({
        buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>', "utf8"),
        originalFileName: "icon.svg",
        declaredMimeType: "image/svg+xml",
      });
      assert.strictEqual(svgReject.isValid, false);

      // Executable MZ rejection
      const exeReject = validateDocumentFile({
        buffer: Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]),
        originalFileName: "payload.exe",
        declaredMimeType: "application/octet-stream",
      });
      assert.strictEqual(exeReject.isValid, false);

      // Extension mismatch (PDF bytes named .html)
      const extMismatch = validateDocumentFile({
        buffer: SAMPLE_PDF,
        originalFileName: "page.html",
        declaredMimeType: "application/pdf",
      });
      assert.strictEqual(extMismatch.isValid, false);

      // Over 5 MB rejection
      const huge = Buffer.alloc(MAX_DOCUMENT_SIZE_BYTES + 1, 0x25);
      huge.write("%PDF-", 0, "ascii");
      const sizeReject = validateDocumentFile({
        buffer: huge,
        originalFileName: "huge.pdf",
        declaredMimeType: "application/pdf",
      });
      assert.strictEqual(sizeReject.isValid, false);
      if (!sizeReject.isValid) {
        assert.strictEqual(sizeReject.status, 413);
      }

      assert.strictEqual(sanitizeDocumentFileName("../../../etc/passwd", "pdf"), "passwd.pdf");
    });

    await runTest("1.5 Private storage prevents public dir, prevents path traversal, and validates multipart CSRF", () => {
      assert.throws(
        () => new LocalDiskDocumentStorageProvider(path.resolve(process.cwd(), "public", "docs")),
        StorageSecurityError
      );
      assert.throws(
        () => resolveSafeStoragePath(TEST_STORAGE_ROOT, "../escape.pdf"),
        StorageSecurityError
      );
      assert.throws(
        () => resolveSafeStoragePath(TEST_STORAGE_ROOT, "..\\..\\escape.pdf"),
        StorageSecurityError
      );
      assert.throws(
        () => resolveSafeStoragePath(TEST_STORAGE_ROOT, "not-a-uuid-key.pdf"),
        StorageSecurityError
      );

      // Default CSRF still rejects multipart/form-data
      const multipartReq = new Request(`${TEST_ORIGIN}/api/auth/login`, {
        method: "POST",
        headers: {
          "content-type": "multipart/form-data; boundary=----TestBoundary123",
        },
      });
      assert.strictEqual(validateContentType(multipartReq).isValid, false);
      assert.strictEqual(
        validateContentType(multipartReq, { allowMultipart: true }).isValid,
        true
      );

      const missingBoundaryReq = new Request(`${TEST_ORIGIN}/api/applicant/applications/x/documents`, {
        method: "POST",
        headers: { "content-type": "multipart/form-data" },
      });
      assert.strictEqual(
        validateContentType(missingBoundaryReq, { allowMultipart: true }).isValid,
        false
      );

      const sanitized = sanitizeAuditDetails({
        password: "secret",
        tokenHash: "abc",
        storageKey: "uuid.pdf",
        fileBuffer: Buffer.from("raw"),
        safeField: "ok",
      }) as Record<string, unknown>;
      assert.strictEqual("password" in sanitized, false);
      assert.strictEqual("tokenHash" in sanitized, false);
      assert.strictEqual("storageKey" in sanitized, false);
      assert.strictEqual("fileBuffer" in sanitized, false);
      assert.strictEqual(sanitized.safeField, "ok");
    });

    await runTest("1.6 parsePersistableFoirPercentage preserves percentage precision (8.33, 0.40) and rejects overflows, with legacy compatibility", () => {
      assert.strictEqual(MAX_PERSISTABLE_FOIR_PERCENT, 999.99);
      assert.strictEqual(parsePersistableFoirPercentage(0), 0);
      assert.strictEqual(parsePersistableFoirPercentage(0.4), 0.4);
      assert.strictEqual(parsePersistableFoirPercentage(8.33), 8.33);
      assert.strictEqual(parsePersistableFoirPercentage(50), 50);
      assert.strictEqual(parsePersistableFoirPercentage(999.99), 999.99);

      // Overflow & non-finite / negative values must fail cleanly without clamping
      assert.strictEqual(parsePersistableFoirPercentage(1000), null);
      assert.strictEqual(parsePersistableFoirPercentage(1000.01), null);
      assert.strictEqual(parsePersistableFoirPercentage(-5), null);
      assert.strictEqual(parsePersistableFoirPercentage(Number.NaN), null);
      assert.strictEqual(parsePersistableFoirPercentage(Number.POSITIVE_INFINITY), null);

      // Backward compatibility for legacy ratio-formatted rows vs canonical percentages
      const canonicalSmall = resolvePersistedAssessmentFoir({
        storedFoir: new Prisma.Decimal("0.40"),
        criteria: [
          {
            criterionName: "Existing Debt Burden (Existing FOIR)",
            actualValue: "0.40% (₹400 / month)",
          },
          {
            criterionName: "Total Proposed Debt Burden (Total FOIR)",
            actualValue: "21.50% (₹21,500 / month)",
          },
        ],
      });
      assert.strictEqual(canonicalSmall.existingFoirPercentage, 0.4);
      assert.strictEqual(canonicalSmall.totalFoirPercentage, 21.5);
      assert.strictEqual(canonicalSmall.isLegacyRatioRecord, false);

      const legacyRatio = resolvePersistedAssessmentFoir({
        storedFoir: new Prisma.Decimal("0.08"),
        criteria: [
          {
            criterionName: "Existing FOIR (Configurable Demonstration Rule)",
            actualValue: "8.33% (₹5,000 / month)",
          },
        ],
        applicant: {
          monthlyNetIncome: new Prisma.Decimal("60000.00"),
          existingMonthlyEmi: new Prisma.Decimal("5000.00"),
        },
        indicativeEmi: 17195.12,
      });
      assert.strictEqual(legacyRatio.existingFoirPercentage, 8.33);
      assert.strictEqual(legacyRatio.totalFoirPercentage, 36.99);
      assert.strictEqual(legacyRatio.isLegacyRatioRecord, true);
    });

    // =========================================================================
    // PROVISION ISOLATED TEST USERS & APPLICANTS IN DB
    // =========================================================================
    const pwHash = await hashPassword("Phase4CTestPass#2026!");

    const userA = await prisma.user.create({
      data: {
        email: `app.a.${RUN_ID}@${TEST_DOMAIN}`,
        passwordHash: pwHash,
        role: UserRole.LOAN_APPLICANT,
        firstName: "Arjun",
        lastName: "Verma",
        phone: "9812345678",
        isActive: true,
        isEmailVerified: true,
      },
    });
    createdUserIds.push(userA.id);

    const applicantA = await prisma.applicant.create({
      data: {
        userId: userA.id,
        firstName: "Arjun",
        lastName: "Verma",
        email: userA.email,
        phone: "9812345678",
        dateOfBirth: new Date("1993-04-12T00:00:00.000Z"),
        age: 33,
        employmentType: "SALARIED",
        employerName: "Wipro Technologies",
        workExperienceYears: 7,
        monthlyNetIncome: new Prisma.Decimal("95000.00"),
        existingMonthlyEmi: new Prisma.Decimal("10000.00"),
        creditScore: 785,
        city: "Bengaluru",
        state: "Karnataka",
        pincode: "560001",
        residenceType: "OWNED",
      },
    });
    createdApplicantIds.push(applicantA.id);

    const userB = await prisma.user.create({
      data: {
        email: `app.b.${RUN_ID}@${TEST_DOMAIN}`,
        passwordHash: pwHash,
        role: UserRole.LOAN_APPLICANT,
        firstName: "Meera",
        lastName: "Joshi",
        isActive: true,
        isEmailVerified: true,
      },
    });
    createdUserIds.push(userB.id);

    const applicantB = await prisma.applicant.create({
      data: {
        userId: userB.id,
        firstName: "Meera",
        lastName: "Joshi",
        email: userB.email,
        employmentType: "SALARIED",
        monthlyNetIncome: new Prisma.Decimal("45000.00"),
        existingMonthlyEmi: new Prisma.Decimal("0.00"),
        // Intentionally incomplete profile for testing PROFILE_INCOMPLETE
      },
    });
    createdApplicantIds.push(applicantB.id);

    const officerUser = await prisma.user.create({
      data: {
        email: `officer.4c.${RUN_ID}@${TEST_DOMAIN}`,
        passwordHash: pwHash,
        role: UserRole.BANK_OFFICER,
        firstName: "Credit",
        lastName: "Officer",
        isActive: true,
        isEmailVerified: true,
      },
    });
    createdUserIds.push(officerUser.id);

    const sessionA = await createDatabaseSession(userA.id);
    const sessionB = await createDatabaseSession(userB.id);
    const officerSession = await createDatabaseSession(officerUser.id);

    const stdProduct = await prisma.loanProduct.findUniqueOrThrow({
      where: { productCode: "PL_STANDARD" },
      include: { documentRequirements: true },
    });
    const flexiProduct = await prisma.loanProduct.findUniqueOrThrow({
      where: { productCode: "PL_EXPRESS_FLEXI" },
      include: { documentRequirements: true },
    });

    // =========================================================================
    // GROUP 2: APPLICATION LIFECYCLE, SECURITY & IDOR
    // =========================================================================
    console.log("\n--------------------------------------------------------------------------------");
    console.log("▶ GROUP 2: Application CRUD, CSRF, RBAC, IDOR & Withdrawal Lifecycle");
    console.log("--------------------------------------------------------------------------------");

    let appAId = "";

    await runTest("2.1 Unauthenticated and non-applicant role requests are rejected (401 / 403)", async () => {
      const unauthGet = await listApplicationsHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications`)
      );
      assert.strictEqual(unauthGet.status, 401);

      const officerGet = await listApplicationsHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${officerSession.rawToken}` },
        })
      );
      assert.strictEqual(officerGet.status, 403);

      const csrfBad = await createApplicationHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "https://attacker.example",
            cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
          },
          body: JSON.stringify({
            productCode: "PL_STANDARD",
            requestedAmount: 300000,
            requestedTenureMonths: 36,
          }),
        })
      );
      assert.strictEqual(csrfBad.status, 403);
    });

    await runTest("2.2 Draft creation validates product, amount, tenure, rejects forged fields, and omits initial history", async () => {
      const invalidProductRes = await createApplicationHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
          },
          body: JSON.stringify({
            productCode: "NON_EXISTENT_PROD",
            requestedAmount: 300000,
            requestedTenureMonths: 36,
          }),
        })
      );
      assert.strictEqual(invalidProductRes.status, 404);

      const badAmountRes = await createApplicationHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
          },
          body: JSON.stringify({
            productCode: "PL_STANDARD",
            requestedAmount: 1000, // below minAmount 50,000
            requestedTenureMonths: 36,
          }),
        })
      );
      assert.strictEqual(badAmountRes.status, 400);

      const forgedRes = await createApplicationHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
          },
          body: JSON.stringify({
            productCode: "PL_STANDARD",
            requestedAmount: 400000,
            requestedTenureMonths: 36,
            applicantId: applicantB.id,
          }),
        })
      );
      assert.strictEqual(forgedRes.status, 400);

      const validRes = await createApplicationHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
          },
          body: JSON.stringify({
            productCode: "PL_STANDARD",
            requestedAmount: 400000,
            requestedTenureMonths: 36,
            purpose: "Home Renovation",
          }),
        })
      );
      assert.strictEqual(validRes.status, 201);
      const body = await validRes.json();
      assert.strictEqual(body.success, true);
      assert.strictEqual(body.application.status, "DRAFT");
      assert.match(body.application.applicationNumber, /^CG-APP-\d{6}-[A-Z0-9]{4}$/);
      assert.strictEqual(body.application.statusHistory.length, 0);
      appAId = body.application.id;
      createdApplicationIds.push(appAId);

      // Verify zero ApplicationStatusHistory rows created on initial draft
      const historyCount = await prisma.applicationStatusHistory.count({
        where: { applicationId: appAId },
      });
      assert.strictEqual(historyCount, 0);

      // Verify AuditLog recorded
      const audit = await prisma.auditLog.findFirst({
        where: { entityType: "APPLICATION", entityId: appAId, action: "APPLICATION_DRAFT_CREATED" },
      });
      assert.ok(audit, "Draft creation must create an AuditLog entry");
    });

    await runTest("2.3 Draft update succeeds, IDOR by Applicant B is blocked (403), and sensitive fields are excluded", async () => {
      const updateRes = await updateApplicationHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${appAId}`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
          },
          body: JSON.stringify({
            requestedAmount: 500000,
            requestedTenureMonths: 48,
            purpose: "Debt Consolidation",
          }),
        }),
        { params: Promise.resolve({ id: appAId }) }
      );
      assert.strictEqual(updateRes.status, 200);
      const updatedBody = await updateRes.json();
      assert.strictEqual(updatedBody.application.requestedAmount, 500000);
      assert.strictEqual(updatedBody.application.requestedTenureMonths, 48);

      const rawJson = JSON.stringify(updatedBody);
      assert.strictEqual(rawJson.includes("reviewNotes"), false);
      assert.strictEqual(rawJson.includes("assignedOfficerId"), false);
      assert.strictEqual(rawJson.includes("confidenceScore"), false);
      assert.strictEqual(rawJson.includes("riskTier"), false);
      assert.strictEqual(rawJson.includes("storageKey"), false);

      // Applicant B IDOR attempts
      const idorGet = await getApplicationDetailHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${appAId}`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${sessionB.rawToken}` },
        }),
        { params: Promise.resolve({ id: appAId }) }
      );
      assert.strictEqual(idorGet.status, 403);

      const idorPut = await updateApplicationHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${appAId}`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${sessionB.rawToken}`,
          },
          body: JSON.stringify({ requestedAmount: 250000 }),
        }),
        { params: Promise.resolve({ id: appAId }) }
      );
      assert.strictEqual(idorPut.status, 403);
    });

    await runTest("2.4 Deleted application access is rejected with HTTP 404", async () => {
      const deletedDraft = await prisma.loanApplication.create({
        data: {
          applicationNumber: generateApplicationNumber(),
          applicantId: applicantA.id,
          productId: stdProduct.id,
          requestedAmount: new Prisma.Decimal("200000.00"),
          requestedTenureMonths: 24,
          status: ApplicationStatus.DRAFT,
          isDeleted: true,
          deletedAt: new Date(),
        },
      });
      createdApplicationIds.push(deletedDraft.id);

      const getDeletedRes = await getApplicationDetailHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${deletedDraft.id}`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}` },
        }),
        { params: Promise.resolve({ id: deletedDraft.id }) }
      );
      assert.strictEqual(getDeletedRes.status, 404);
    });

    // =========================================================================
    // GROUP 3: DOCUMENT UPLOAD, MAGIC BYTES, PRIVATE DOWNLOAD, SOFT DELETE & CLEANUP
    // =========================================================================
    console.log("\n--------------------------------------------------------------------------------");
    console.log("▶ GROUP 3: Document Upload, Download, Soft Deletion, Limits & Failure Cleanup");
    console.log("--------------------------------------------------------------------------------");

    const salariedStdReqs = stdProduct.documentRequirements.filter(
      (r) => r.isMandatory && (r.employmentType === "ALL" || r.employmentType === "SALARIED")
    );
    const selfOnlyStdReq = stdProduct.documentRequirements.find(
      (r) => r.employmentType === "SELF_EMPLOYED"
    );
    const otherProductReq = flexiProduct.documentRequirements[0];

    const uploadedDocIds: string[] = [];

    await runTest("3.1 Upload rejects JSON Content-Type, invalid requirementId, wrong employment req, and bad signatures", async () => {
      const jsonCtRes = await uploadDocumentHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${appAId}/documents`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
          },
          body: JSON.stringify({}),
        }),
        { params: Promise.resolve({ id: appAId }) }
      );
      assert.strictEqual(jsonCtRes.status, 415);

      const wrongProdForm = new FormData();
      wrongProdForm.append("requirementId", otherProductReq.id);
      wrongProdForm.append("file", new File([SAMPLE_PDF], "pan.pdf", { type: "application/pdf" }));
      const wrongProdRes = await uploadDocumentHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${appAId}/documents`, {
          method: "POST",
          headers: {
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
          },
          body: wrongProdForm,
        }),
        { params: Promise.resolve({ id: appAId }) }
      );
      assert.strictEqual(wrongProdRes.status, 400);

      if (selfOnlyStdReq) {
        const wrongEmpForm = new FormData();
        wrongEmpForm.append("requirementId", selfOnlyStdReq.id);
        wrongEmpForm.append("file", new File([SAMPLE_PDF], "itr.pdf", { type: "application/pdf" }));
        const wrongEmpRes = await uploadDocumentHandler(
          new Request(`${TEST_ORIGIN}/api/applicant/applications/${appAId}/documents`, {
            method: "POST",
            headers: {
              Origin: TEST_ORIGIN,
              cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
            },
            body: wrongEmpForm,
          }),
          { params: Promise.resolve({ id: appAId }) }
        );
        assert.strictEqual(wrongEmpRes.status, 400);
      }

      const spoofForm = new FormData();
      spoofForm.append("requirementId", salariedStdReqs[0].id);
      spoofForm.append(
        "file",
        new File([Buffer.from("<!doctype html><script>alert(1)</script>")], "fake.pdf", {
          type: "application/pdf",
        })
      );
      const spoofRes = await uploadDocumentHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${appAId}/documents`, {
          method: "POST",
          headers: {
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
          },
          body: spoofForm,
        }),
        { params: Promise.resolve({ id: appAId }) }
      );
      assert.strictEqual(spoofRes.status, 415);
    });

    await runTest("3.2 Valid PDF, PNG, JPEG uploads succeed privately, reject duplicates (409), and stream safely on GET", async () => {
      const filesToUpload = [
        { req: salariedStdReqs[0], buf: SAMPLE_PDF, name: "pan-card.pdf", mime: "application/pdf" },
        { req: salariedStdReqs[1], buf: SAMPLE_PNG, name: "aadhaar.png", mime: "image/png" },
        { req: salariedStdReqs[2], buf: SAMPLE_JPEG, name: "payslip.jpg", mime: "image/jpeg" },
      ];

      for (const item of filesToUpload) {
        const fd = new FormData();
        fd.append("requirementId", item.req.id);
        fd.append("file", new File([item.buf], item.name, { type: item.mime }));

        const res = await uploadDocumentHandler(
          new Request(`${TEST_ORIGIN}/api/applicant/applications/${appAId}/documents`, {
            method: "POST",
            headers: {
              Origin: TEST_ORIGIN,
              cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
            },
            body: fd,
          }),
          { params: Promise.resolve({ id: appAId }) }
        );
        assert.strictEqual(res.status, 201);
        const json = await res.json();
        assert.strictEqual(json.success, true);
        assert.strictEqual("storageKey" in json.document, false, "Must never expose storageKey");
        uploadedDocIds.push(json.document.id);
      }

      // Duplicate fileHash rejected with 409
      const dupFd = new FormData();
      dupFd.append("requirementId", salariedStdReqs[0].id);
      dupFd.append("file", new File([SAMPLE_PDF], "pan-copy.pdf", { type: "application/pdf" }));
      const dupRes = await uploadDocumentHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${appAId}/documents`, {
          method: "POST",
          headers: {
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
          },
          body: dupFd,
        }),
        { params: Promise.resolve({ id: appAId }) }
      );
      assert.strictEqual(dupRes.status, 409);

      // Authenticated download returns exact bytes & safe headers
      const dlRes = await downloadDocumentHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${appAId}/documents/${uploadedDocIds[0]}`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}` },
        }),
        { params: Promise.resolve({ id: appAId, docId: uploadedDocIds[0] }) }
      );
      assert.strictEqual(dlRes.status, 200);
      assert.strictEqual(dlRes.headers.get("content-type"), "application/pdf");
      assert.ok(dlRes.headers.get("content-disposition")?.startsWith("attachment;"));
      assert.strictEqual(dlRes.headers.get("x-content-type-options"), "nosniff");
      assert.ok(dlRes.headers.get("cache-control")?.includes("no-store"));
      assert.ok(dlRes.headers.get("content-security-policy")?.includes("sandbox"));
      const downloadedBytes = Buffer.from(await dlRes.arrayBuffer());
      assert.deepStrictEqual(downloadedBytes, SAMPLE_PDF);

      // Applicant B IDOR download blocked (403)
      const idorDlRes = await downloadDocumentHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${appAId}/documents/${uploadedDocIds[0]}`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${sessionB.rawToken}` },
        }),
        { params: Promise.resolve({ id: appAId, docId: uploadedDocIds[0] }) }
      );
      assert.strictEqual(idorDlRes.status, 403);
    });

    await runTest("3.3 Failed DB upload transaction cleans up ONLY its own storage file and preserves existing files", async () => {
      const filesBefore = await fs.readdir(TEST_STORAGE_ROOT);
      const uniqueBuf = Buffer.concat([SAMPLE_PDF, Buffer.from(`\n%run-${RUN_ID}`)]);

      await assert.rejects(
        () =>
          uploadApplicationDocument({
            context: {
              user: {
                id: userA.id,
                email: userA.email,
                role: userA.role,
                firstName: userA.firstName,
                lastName: userA.lastName,
                phone: userA.phone,
                isActive: true,
                isEmailVerified: true,
                failedLoginAttempts: 0,
                lockedUntil: null,
                lastLoginAt: null,
                createdAt: new Date(),
                updatedAt: new Date(),
              },
              session: sessionA.session,
              applicantId: applicantA.id,
              officerProfile: null,
            },
            applicationId: appAId,
            requirementId: salariedStdReqs[0].id,
            fileBuffer: uniqueBuf,
            originalFileName: "rollback-test.pdf",
            declaredMimeType: "application/pdf",
            onBeforeDbCommit: async () => {
              throw new Error("Simulated DB commit failure");
            },
          }),
        /Simulated DB commit failure/
      );

      const filesAfter = await fs.readdir(TEST_STORAGE_ROOT);
      assert.deepStrictEqual(
        filesAfter.sort(),
        filesBefore.sort(),
        "Storage directory must contain exact same pre-existing files after failed upload cleanup"
      );
    });

    await runTest("3.4 Soft deletion marks deletedAt and maximum 15 active documents limit is enforced", async () => {
      // Soft-delete the 3rd doc, then re-upload it so soft-delete flow is verified
      const docToDeleteId = uploadedDocIds[2];
      const delRes = await deleteDocumentHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${appAId}/documents/${docToDeleteId}`, {
          method: "DELETE",
          headers: {
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
          },
        }),
        { params: Promise.resolve({ id: appAId, docId: docToDeleteId }) }
      );
      assert.strictEqual(delRes.status, 200);

      const dbDeletedDoc = await prisma.uploadedDocument.findUnique({
        where: { id: docToDeleteId },
      });
      assert.ok(dbDeletedDoc?.deletedAt instanceof Date, "Soft delete must set deletedAt");

      const dlAfterDel = await downloadDocumentHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${appAId}/documents/${docToDeleteId}`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}` },
        }),
        { params: Promise.resolve({ id: appAId, docId: docToDeleteId }) }
      );
      assert.strictEqual(dlAfterDel.status, 404);

      // Re-upload all remaining mandatory docs + test 15-doc cap on a separate temporary draft
      const capDraft = await prisma.loanApplication.create({
        data: {
          applicationNumber: generateApplicationNumber(),
          applicantId: applicantA.id,
          productId: stdProduct.id,
          requestedAmount: new Prisma.Decimal("300000.00"),
          requestedTenureMonths: 24,
          status: ApplicationStatus.DRAFT,
        },
      });
      createdApplicationIds.push(capDraft.id);

      for (let i = 0; i < 15; i++) {
        const buf = Buffer.concat([SAMPLE_PDF, Buffer.from(`\n%doc-${i}`)]);
        const fd = new FormData();
        fd.append("requirementId", salariedStdReqs[0].id);
        fd.append("file", new File([buf], `doc-${i}.pdf`, { type: "application/pdf" }));
        const res = await uploadDocumentHandler(
          new Request(`${TEST_ORIGIN}/api/applicant/applications/${capDraft.id}/documents`, {
            method: "POST",
            headers: {
              Origin: TEST_ORIGIN,
              cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
            },
            body: fd,
          }),
          { params: Promise.resolve({ id: capDraft.id }) }
        );
        assert.strictEqual(res.status, 201);
      }

      const sixteenthBuf = Buffer.concat([SAMPLE_PDF, Buffer.from("\n%doc-16")]);
      const fd16 = new FormData();
      fd16.append("requirementId", salariedStdReqs[0].id);
      fd16.append("file", new File([sixteenthBuf], "doc-16.pdf", { type: "application/pdf" }));
      const res16 = await uploadDocumentHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${capDraft.id}/documents`, {
          method: "POST",
          headers: {
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
          },
          body: fd16,
        }),
        { params: Promise.resolve({ id: capDraft.id }) }
      );
      assert.strictEqual(res16.status, 400);
      const body16 = await res16.json();
      assert.strictEqual(body16.error, "MAX_DOCUMENTS_EXCEEDED");
    });

    await runTest("3.5 Oversized document upload is rejected BEFORE buffering file contents", async () => {
      let arrayBufferCalled = false;
      const oversizedEntry = {
        size: MAX_DOCUMENT_SIZE_BYTES + 1,
        name: "oversized.pdf",
        type: "application/pdf",
        arrayBuffer: async () => {
          arrayBufferCalled = true;
          throw new Error("SHOULD_NOT_BUFFER_OVERSIZED_FILE");
        },
      };

      const baseReq = new Request(`${TEST_ORIGIN}/api/applicant/applications/${appAId}/documents`, {
        method: "POST",
        headers: {
          "Content-Type": "multipart/form-data; boundary=----CrediGuideTestBoundary",
          Origin: TEST_ORIGIN,
          cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
        },
        body: "placeholder",
      });

      const mockReq = Object.create(baseReq, {
        formData: {
          value: async () => ({
            get: (key: string) => {
              if (key === "file") return oversizedEntry;
              if (key === "requirementId") return salariedStdReqs[0].id;
              return null;
            },
          }),
        },
      }) as Request;

      const oversizedRes = await uploadDocumentHandler(mockReq, {
        params: Promise.resolve({ id: appAId }),
      });
      assert.strictEqual(oversizedRes.status, 413);
      const oversizedBody = await oversizedRes.json();
      assert.strictEqual(oversizedBody.error, "FILE_TOO_LARGE");
      assert.strictEqual(
        arrayBufferCalled,
        false,
        "arrayBuffer() must not be invoked when declared file size exceeds 5 MB"
      );
    });

    // =========================================================================
    // GROUP 4: ELIGIBILITY PREVIEW, FORMAL SUBMISSION, ATOMICITY & CONCURRENCY
    // =========================================================================
    console.log("\n--------------------------------------------------------------------------------");
    console.log("▶ GROUP 4: Eligibility Preview, Atomic Submission, Rollback & Concurrency");
    console.log("--------------------------------------------------------------------------------");

    await runTest("4.1 Eligibility preview evaluates deterministically without persisting EligibilityAssessment", async () => {
      const beforeAssessments = await prisma.eligibilityAssessment.count({
        where: { applicantId: applicantA.id },
      });

      const previewRes = await previewEligibilityHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${appAId}/preview-eligibility`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
          },
          body: JSON.stringify({}),
        }),
        { params: Promise.resolve({ id: appAId }) }
      );
      assert.strictEqual(previewRes.status, 200);
      const body = await previewRes.json();
      assert.strictEqual(body.success, true);
      assert.strictEqual(body.preview.isPreview, true);
      assert.strictEqual(body.preview.isFormalApproval, false);
      assert.strictEqual(body.preview.status, "ELIGIBLE");
      assert.strictEqual(body.preview.criteria.length, 9);

      const afterAssessments = await prisma.eligibilityAssessment.count({
        where: { applicantId: applicantA.id },
      });
      assert.strictEqual(
        afterAssessments,
        beforeAssessments,
        "Preview must NOT persist formal EligibilityAssessment"
      );
    });

    await runTest("4.2 Submission rejects incomplete profile and missing mandatory documents", async () => {
      // 1. Missing mandatory documents on appA (we soft-deleted doc 3 earlier, plus 4th req if any)
      const missingDocsRes = await submitApplicationHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${appAId}/submit`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
          },
          body: JSON.stringify({}),
        }),
        { params: Promise.resolve({ id: appAId }) }
      );
      assert.strictEqual(missingDocsRes.status, 400);
      const missingDocsBody = await missingDocsRes.json();
      assert.strictEqual(missingDocsBody.error, "DOCUMENTS_INCOMPLETE");

      // 2. Incomplete profile on Applicant B
      const appB = await prisma.loanApplication.create({
        data: {
          applicationNumber: generateApplicationNumber(),
          applicantId: applicantB.id,
          productId: stdProduct.id,
          requestedAmount: new Prisma.Decimal("200000.00"),
          requestedTenureMonths: 24,
          status: ApplicationStatus.DRAFT,
        },
      });
      createdApplicationIds.push(appB.id);

      const incompleteProfileRes = await submitApplicationHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${appB.id}/submit`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${sessionB.rawToken}`,
          },
          body: JSON.stringify({}),
        }),
        { params: Promise.resolve({ id: appB.id }) }
      );
      assert.strictEqual(incompleteProfileRes.status, 400);
      const incompleteBody = await incompleteProfileRes.json();
      assert.strictEqual(incompleteBody.error, "PROFILE_INCOMPLETE");
    });

    await runTest("4.3 Inactive loan product is rejected on submit (409 PRODUCT_INACTIVE)", async () => {
      const inactiveProduct = await prisma.loanProduct.create({
        data: {
          productCode: `PL_INACTIVE_${RUN_ID}`,
          name: "Inactive Test Product",
          description: "Test inactive product",
          minAmount: new Prisma.Decimal("50000.00"),
          maxAmount: new Prisma.Decimal("500000.00"),
          minTenureMonths: 12,
          maxTenureMonths: 36,
          minInterestRate: new Prisma.Decimal("11.00"),
          maxInterestRate: new Prisma.Decimal("14.00"),
          processingFeePercentage: new Prisma.Decimal("1.00"),
          isActive: false,
        },
      });
      createdProductIds.push(inactiveProduct.id);

      const inactiveApp = await prisma.loanApplication.create({
        data: {
          applicationNumber: generateApplicationNumber(),
          applicantId: applicantA.id,
          productId: inactiveProduct.id,
          requestedAmount: new Prisma.Decimal("100000.00"),
          requestedTenureMonths: 12,
          status: ApplicationStatus.DRAFT,
        },
      });
      createdApplicationIds.push(inactiveApp.id);

      const inactiveRes = await submitApplicationHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${inactiveApp.id}/submit`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
          },
          body: JSON.stringify({}),
        }),
        { params: Promise.resolve({ id: inactiveApp.id }) }
      );
      assert.strictEqual(inactiveRes.status, 409);
      const inactiveBody = await inactiveRes.json();
      assert.strictEqual(inactiveBody.error, "PRODUCT_INACTIVE");
    });

    await runTest("4.4 Failed submission transaction rolls back assessment, criteria, history, audit & DRAFT status", async () => {
      // Upload remaining mandatory salaried documents for appA
      for (let i = 2; i < salariedStdReqs.length; i++) {
        const buf = Buffer.concat([SAMPLE_JPEG, Buffer.from(`req-${i}-${RUN_ID}`)]);
        const fd = new FormData();
        fd.append("requirementId", salariedStdReqs[i].id);
        fd.append("file", new File([buf], `mandatory-${i}.jpg`, { type: "image/jpeg" }));
        const upRes = await uploadDocumentHandler(
          new Request(`${TEST_ORIGIN}/api/applicant/applications/${appAId}/documents`, {
            method: "POST",
            headers: {
              Origin: TEST_ORIGIN,
              cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
            },
            body: fd,
          }),
          { params: Promise.resolve({ id: appAId }) }
        );
        assert.strictEqual(upRes.status, 201);
      }

      const assessmentsBefore = await prisma.eligibilityAssessment.count({
        where: { applicantId: applicantA.id },
      });

      await assert.rejects(
        () =>
          submitLoanApplication({
            context: {
              user: {
                id: userA.id,
                email: userA.email,
                role: userA.role,
                firstName: userA.firstName,
                lastName: userA.lastName,
                phone: userA.phone,
                isActive: true,
                isEmailVerified: true,
                failedLoginAttempts: 0,
                lockedUntil: null,
                lastLoginAt: null,
                createdAt: new Date(),
                updatedAt: new Date(),
              },
              session: sessionA.session,
              applicantId: applicantA.id,
              officerProfile: null,
            },
            applicationId: appAId,
            onBeforeCommit: async () => {
              throw new Error("Simulated submission tx failure");
            },
          }),
        /Simulated submission tx failure/
      );

      const assessmentsAfter = await prisma.eligibilityAssessment.count({
        where: { applicantId: applicantA.id },
      });
      assert.strictEqual(assessmentsAfter, assessmentsBefore, "Assessment must roll back");

      const appAfterRollback = await prisma.loanApplication.findUniqueOrThrow({
        where: { id: appAId },
      });
      assert.strictEqual(appAfterRollback.status, ApplicationStatus.DRAFT);
      assert.strictEqual(appAfterRollback.assessmentId, null);
    });

    await runTest("4.5 Concurrent duplicate submissions allow strictly 1 success, persist assessment & criteria, and block 2nd (409)", async () => {
      const [res1, res2] = await Promise.all([
        submitApplicationHandler(
          new Request(`${TEST_ORIGIN}/api/applicant/applications/${appAId}/submit`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: TEST_ORIGIN,
              cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
            },
            body: JSON.stringify({}),
          }),
          { params: Promise.resolve({ id: appAId }) }
        ),
        submitApplicationHandler(
          new Request(`${TEST_ORIGIN}/api/applicant/applications/${appAId}/submit`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: TEST_ORIGIN,
              cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
            },
            body: JSON.stringify({}),
          }),
          { params: Promise.resolve({ id: appAId }) }
        ),
      ]);

      const statuses = [res1.status, res2.status].sort();
      assert.deepStrictEqual(statuses, [200, 409], "Concurrent submit must succeed once and fail once with 409");

      const submittedApp = await prisma.loanApplication.findUniqueOrThrow({
        where: { id: appAId },
        include: {
          assessment: { include: { criteria: true } },
          statusHistory: true,
        },
      });
      assert.strictEqual(submittedApp.status, ApplicationStatus.SUBMITTED);
      assert.ok(submittedApp.assessmentId, "LoanApplication.assessmentId must be linked");
      assert.ok(submittedApp.assessment, "EligibilityAssessment must be persisted");
      assert.strictEqual(submittedApp.assessment.criteria.length, 9);
      // Verify FOIR percentage stored accurately (10,000 / 95,000 = 10.53%)
      assert.strictEqual(Number(submittedApp.assessment.foir), 10.53);
      // Verify capacity & product limit criteria are NOT mapped to MIN_CREDIT_SCORE
      const capCrit = submittedApp.assessment.criteria.find((c) =>
        c.criterionName.includes("Borrowing Capacity")
      );
      const limitCrit = submittedApp.assessment.criteria.find((c) =>
        c.criterionName.includes("Product Limits")
      );
      const scoreCrit = submittedApp.assessment.criteria.find((c) =>
        c.criterionName.includes("Credit Score Requirement")
      );
      assert.strictEqual(capCrit?.ruleId, null);
      assert.strictEqual(capCrit?.criterionCategory, "CAPACITY");
      assert.strictEqual(limitCrit?.ruleId, null);
      assert.strictEqual(limitCrit?.criterionCategory, "LOAN_AMOUNT");
      assert.ok(scoreCrit?.ruleId, "Credit Score Requirement maps to MIN_CREDIT_SCORE ruleId");
      assert.strictEqual(scoreCrit?.criterionCategory, "CREDIT_SCORE");
      assert.strictEqual(submittedApp.statusHistory.length, 1);
      assert.strictEqual(submittedApp.statusHistory[0].fromStatus, ApplicationStatus.DRAFT);
      assert.strictEqual(submittedApp.statusHistory[0].toStatus, ApplicationStatus.SUBMITTED);
      createdAssessmentIds.push(submittedApp.assessment.id);

      // Editing submitted application must fail with 409
      const editSubmittedRes = await updateApplicationHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${appAId}`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
          },
          body: JSON.stringify({ requestedAmount: 200000 }),
        }),
        { params: Promise.resolve({ id: appAId }) }
      );
      assert.strictEqual(editSubmittedRes.status, 409);

      // Uploading doc to submitted application must fail with 409
      const postSubmitFd = new FormData();
      postSubmitFd.append("requirementId", salariedStdReqs[0].id);
      postSubmitFd.append("file", new File([Buffer.concat([SAMPLE_PDF, Buffer.from("late")])], "late.pdf", { type: "application/pdf" }));
      const lateUploadRes = await uploadDocumentHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${appAId}/documents`, {
          method: "POST",
          headers: {
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
          },
          body: postSubmitFd,
        }),
        { params: Promise.resolve({ id: appAId }) }
      );
      assert.strictEqual(lateUploadRes.status, 409);

      // Second draft for same product cannot be submitted while first is active (409 DUPLICATE_ACTIVE_APPLICATION)
      const dupDraft = await prisma.loanApplication.create({
        data: {
          applicationNumber: generateApplicationNumber(),
          applicantId: applicantA.id,
          productId: stdProduct.id,
          requestedAmount: new Prisma.Decimal("250000.00"),
          requestedTenureMonths: 24,
          status: ApplicationStatus.DRAFT,
        },
      });
      createdApplicationIds.push(dupDraft.id);

      const dupSubmitRes = await submitApplicationHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${dupDraft.id}/submit`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
          },
          body: JSON.stringify({}),
        }),
        { params: Promise.resolve({ id: dupDraft.id }) }
      );
      assert.strictEqual(dupSubmitRes.status, 409);
      const dupSubmitBody = await dupSubmitRes.json();
      assert.strictEqual(dupSubmitBody.error, "DUPLICATE_ACTIVE_APPLICATION");
    });

    await runTest("4.6 Withdrawal transitions SUBMITTED -> WITHDRAWN without hard delete and blocks second withdrawal (409)", async () => {
      const withdrawRes = await withdrawApplicationHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${appAId}/withdraw`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
          },
          body: JSON.stringify({ reason: "No longer needed" }),
        }),
        { params: Promise.resolve({ id: appAId }) }
      );
      assert.strictEqual(withdrawRes.status, 200);
      const withdrawBody = await withdrawRes.json();
      assert.strictEqual(withdrawBody.application.status, "WITHDRAWN");
      assert.strictEqual(withdrawBody.application.statusHistory.length, 2);

      // Record remains soft-preserved (never hard-deleted)
      const persisted = await prisma.loanApplication.findUnique({
        where: { id: appAId },
      });
      assert.ok(persisted);
      assert.strictEqual(persisted.isDeleted, false);
      assert.strictEqual(persisted.status, ApplicationStatus.WITHDRAWN);

      // Second withdrawal rejected with 409
      const secondWithdraw = await withdrawApplicationHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${appAId}/withdraw`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
          },
          body: JSON.stringify({}),
        }),
        { params: Promise.resolve({ id: appAId }) }
      );
      assert.strictEqual(secondWithdraw.status, 409);

      // Applicant listing returns only non-deleted applications belonging to Applicant A
      const listRes = await listApplicationsHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications`, {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}` },
        })
      );
      assert.strictEqual(listRes.status, 200);
      const listBody = await listRes.json();
      assert.strictEqual(listBody.success, true);
      assert.ok(listBody.applications.some((a: { id: string }) => a.id === appAId));
      assert.strictEqual(
        listBody.applications.some((a: { applicantId?: string }) => "applicantId" in a),
        false
      );

      // Draft withdrawal (DRAFT -> WITHDRAWN) succeeds & UNDER_REVIEW withdrawal is rejected (409)
      const draftWithdrawTarget = await prisma.loanApplication.create({
        data: {
          applicationNumber: generateApplicationNumber(),
          applicantId: applicantA.id,
          productId: stdProduct.id,
          requestedAmount: new Prisma.Decimal("150000.00"),
          requestedTenureMonths: 18,
          status: ApplicationStatus.DRAFT,
        },
      });
      createdApplicationIds.push(draftWithdrawTarget.id);

      const draftWithdrawRes = await withdrawApplicationHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${draftWithdrawTarget.id}/withdraw`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
          },
          body: JSON.stringify({}),
        }),
        { params: Promise.resolve({ id: draftWithdrawTarget.id }) }
      );
      assert.strictEqual(draftWithdrawRes.status, 200);
      const draftWithdrawBody = await draftWithdrawRes.json();
      assert.strictEqual(draftWithdrawBody.application.status, "WITHDRAWN");
      assert.strictEqual(draftWithdrawBody.application.statusHistory[0].fromStatus, "DRAFT");
      assert.strictEqual(draftWithdrawBody.application.statusHistory[0].toStatus, "WITHDRAWN");

      const underReviewApp = await prisma.loanApplication.create({
        data: {
          applicationNumber: generateApplicationNumber(),
          applicantId: applicantA.id,
          productId: stdProduct.id,
          requestedAmount: new Prisma.Decimal("150000.00"),
          requestedTenureMonths: 18,
          status: ApplicationStatus.UNDER_REVIEW,
        },
      });
      createdApplicationIds.push(underReviewApp.id);

      const underReviewWithdrawRes = await withdrawApplicationHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${underReviewApp.id}/withdraw`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${sessionA.rawToken}`,
          },
          body: JSON.stringify({}),
        }),
        { params: Promise.resolve({ id: underReviewApp.id }) }
      );
      assert.strictEqual(underReviewWithdrawRes.status, 409);
    });

    await runTest("4.7 Extreme FOIR ratio exceeding Decimal(5,2) fails cleanly (400) with rollback, while 999.99 succeeds", async () => {
      const userFoir = await prisma.user.create({
        data: {
          email: `app.foir.${RUN_ID}@${TEST_DOMAIN}`,
          passwordHash: pwHash,
          role: UserRole.LOAN_APPLICANT,
          firstName: "Rohan",
          lastName: "Kulkarni",
          phone: "9812345699",
          isActive: true,
          isEmailVerified: true,
        },
      });
      createdUserIds.push(userFoir.id);

      const applicantFoir = await prisma.applicant.create({
        data: {
          userId: userFoir.id,
          firstName: "Rohan",
          lastName: "Kulkarni",
          email: userFoir.email,
          phone: "9812345699",
          dateOfBirth: new Date("1991-07-20T00:00:00.000Z"),
          age: 35,
          employmentType: "SALARIED",
          employerName: "Test Corp",
          workExperienceYears: 5,
          monthlyNetIncome: new Prisma.Decimal("1000.00"),
          existingMonthlyEmi: new Prisma.Decimal("10000.00"), // 1000.00% (> 999.99% Decimal(5,2) ceiling)
          creditScore: 760,
          city: "Pune",
          state: "Maharashtra",
          pincode: "411001",
          residenceType: "OWNED",
        },
      });
      createdApplicantIds.push(applicantFoir.id);

      const sessionFoir = await createDatabaseSession(userFoir.id);

      const draftFoir = await prisma.loanApplication.create({
        data: {
          applicationNumber: generateApplicationNumber(),
          applicantId: applicantFoir.id,
          productId: stdProduct.id,
          requestedAmount: new Prisma.Decimal("100000.00"),
          requestedTenureMonths: 24,
          status: ApplicationStatus.DRAFT,
        },
      });
      createdApplicationIds.push(draftFoir.id);

      for (let i = 0; i < salariedStdReqs.length; i++) {
        await uploadApplicationDocument({
          context: {
            user: {
              id: userFoir.id,
              email: userFoir.email,
              role: userFoir.role,
              firstName: userFoir.firstName,
              lastName: userFoir.lastName,
              phone: userFoir.phone,
              isActive: true,
              isEmailVerified: true,
              failedLoginAttempts: 0,
              lockedUntil: null,
              lastLoginAt: null,
              createdAt: new Date(),
              updatedAt: new Date(),
            },
            session: sessionFoir.session,
            applicantId: applicantFoir.id,
            officerProfile: null,
          },
          applicationId: draftFoir.id,
          requirementId: salariedStdReqs[i].id,
          fileBuffer: Buffer.concat([SAMPLE_PDF, Buffer.from(`\n%foir-doc-${i}`)]),
          originalFileName: `foir-doc-${i}.pdf`,
          declaredMimeType: "application/pdf",
        });
      }

      const overflowRes = await submitApplicationHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${draftFoir.id}/submit`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${sessionFoir.rawToken}`,
          },
          body: JSON.stringify({}),
        }),
        { params: Promise.resolve({ id: draftFoir.id }) }
      );
      assert.strictEqual(overflowRes.status, 400);
      const overflowBody = await overflowRes.json();
      assert.strictEqual(overflowBody.error, "FOIR_OUT_OF_RANGE");

      // Rollback preserved: zero assessments & status remains DRAFT
      const assessmentsAfterOverflow = await prisma.eligibilityAssessment.count({
        where: { applicantId: applicantFoir.id },
      });
      assert.strictEqual(assessmentsAfterOverflow, 0);
      const draftAfterOverflow = await prisma.loanApplication.findUniqueOrThrow({
        where: { id: draftFoir.id },
      });
      assert.strictEqual(draftAfterOverflow.status, ApplicationStatus.DRAFT);

      // Update EMI to representable percentage boundary (999.99% existing FOIR)
      await prisma.applicant.update({
        where: { id: applicantFoir.id },
        data: { existingMonthlyEmi: new Prisma.Decimal("9999.90") },
      });

      const boundaryRes = await submitApplicationHandler(
        new Request(`${TEST_ORIGIN}/api/applicant/applications/${draftFoir.id}/submit`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: TEST_ORIGIN,
            cookie: `${SESSION_COOKIE_NAME}=${sessionFoir.rawToken}`,
          },
          body: JSON.stringify({}),
        }),
        { params: Promise.resolve({ id: draftFoir.id }) }
      );
      assert.strictEqual(boundaryRes.status, 200);

      const submittedFoirApp = await prisma.loanApplication.findUniqueOrThrow({
        where: { id: draftFoir.id },
        include: { assessment: true },
      });
      assert.strictEqual(submittedFoirApp.status, ApplicationStatus.SUBMITTED);
      assert.ok(submittedFoirApp.assessment);
      assert.strictEqual(Number(submittedFoirApp.assessment.foir), 999.99);
      createdAssessmentIds.push(submittedFoirApp.assessment.id);
    });

    // =========================================================================
    // GROUP 5: UI PAGES SSR RENDERING & NAVIGATION LINKS
    // =========================================================================
    console.log("\n--------------------------------------------------------------------------------");
    console.log("▶ GROUP 5: Applicant UI Pages SSR & Catalogue Apply Now Integration");
    console.log("--------------------------------------------------------------------------------");

    await runTest("5.1 Applications pages render cleanly in SSR and ProductDetailModal links to /applications/new", () => {
      const listHtml = renderToStaticMarkup(React.createElement(ApplicantApplicationsPage));
      assert.ok(listHtml.includes("animate-pulse"));

      const wizardHtml = renderToStaticMarkup(React.createElement(NewApplicationWizardPage));
      assert.ok(wizardHtml.includes("animate-pulse"));

      const detailHtml = renderToStaticMarkup(React.createElement(ApplicationDetailPage));
      assert.ok(detailHtml.includes("Application Unavailable"));

      const modalHtml = renderToStaticMarkup(
        React.createElement(ProductDetailModal, {
          product: {
            id: "prod-1",
            productCode: "PL_STANDARD",
            name: "Standard Loan",
            description: "Desc",
            minAmount: 50000,
            maxAmount: 2500000,
            minTenureMonths: 12,
            maxTenureMonths: 84,
            minInterestRate: 10.5,
            maxInterestRate: 15.0,
            processingFeePercentage: 1.0,
            isActive: true,
            employmentCategories: ["SALARIED"],
            eligibilityRules: [],
            documentRequirements: [],
          },
          onClose: () => {},
        })
      );
      assert.ok(modalHtml.includes('/applications/new?product=PL_STANDARD'));
      assert.ok(modalHtml.includes("Apply Now"));
    });
  } finally {
    if (originalStorageEnv === undefined) {
      delete process.env.DOCUMENT_STORAGE_ROOT;
    } else {
      process.env.DOCUMENT_STORAGE_ROOT = originalStorageEnv;
    }

    // Remove ONLY this test run's isolated storage directory
    await fs.rm(TEST_STORAGE_ROOT, { recursive: true, force: true }).catch(() => {});

    // Clean up ONLY records created by this test run
    if (createdApplicationIds.length > 0) {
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
    if (createdProductIds.length > 0) {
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
  console.log(`🏁 PHASE 4C TEST SUMMARY: ${passedCount}/${totalCount} Passed (100% SUCCESS)`);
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
