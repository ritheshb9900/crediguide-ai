import crypto from "crypto";
import fs from "fs/promises";
import path from "path";
import { Pool } from "pg";
import { test, expect, Page } from "@playwright/test";
import {
  E2E_TEST_DOMAIN,
  cleanupE2EUser,
  generateTestApplicantCredentials,
  provisionE2EUserForTest,
} from "./fixtures/test-environment";
import {
  SYNTHETIC_DOCUMENTS,
  SYNTHETIC_PRODUCTS,
  SYNTHETIC_RULES,
} from "../src/services/data/synthetic-data";

const E2E_STORAGE_ROOT = path.resolve(process.cwd(), ".storage", "e2e-documents");

const MINIMAL_PDF = Buffer.from(
  "%PDF-1.4\n% Officer E2E PDF\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n",
  "utf-8"
);
const MINIMAL_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49,
  0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02,
  0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde,
]);
const REPLACEMENT_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49,
  0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x02, 0x08, 0x02,
  0x00, 0x00, 0x00, 0xfd, 0xd4, 0x9a, 0x73,
]);

function requireE2EPool(): Pool {
  const e2eDbUrl = process.env.E2E_DATABASE_URL;
  if (!e2eDbUrl || e2eDbUrl.trim() === "") {
    throw new Error(
      "FATAL_E2E_CONFIGURATION_ERROR: process.env.E2E_DATABASE_URL is not set."
    );
  }
  return new Pool({ connectionString: e2eDbUrl });
}

async function assertE2EDatabase(pool: Pool): Promise<void> {
  const checkRes = await pool.query("SELECT current_database() as db;");
  if (checkRes.rows[0]?.db !== "crediguide_e2e_db") {
    throw new Error(
      `CRITICAL_SAFETY_FAIL: Target DB is ${checkRes.rows[0]?.db}, expected crediguide_e2e_db`
    );
  }
}

async function seedCatalogInE2EDatabase(): Promise<void> {
  const pool = requireE2EPool();
  try {
    await assertE2EDatabase(pool);

    for (const p of SYNTHETIC_PRODUCTS) {
      await pool.query(
        `INSERT INTO "loan_products" (
           "id", "productCode", "name", "description", "minAmount", "maxAmount",
           "minTenureMonths", "maxTenureMonths", "minInterestRate", "maxInterestRate",
           "processingFeePercentage", "isActive", "createdAt", "updatedAt"
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW(), NOW())
         ON CONFLICT ("id") DO UPDATE SET "updatedAt" = NOW();`,
        [
          p.id,
          p.productCode,
          p.name,
          p.description,
          p.minAmount,
          p.maxAmount,
          p.minTenureMonths,
          p.maxTenureMonths,
          p.minInterestRate,
          p.maxInterestRate,
          p.processingFeePercentage,
          p.isActive,
        ]
      );
    }

    for (const r of SYNTHETIC_RULES) {
      await pool.query(
        `INSERT INTO "eligibility_rules" (
           "id", "productId", "ruleCode", "name", "description", "category",
           "operator", "thresholdValue", "weight", "isMandatory", "errorMessage",
           "isActive", "createdAt", "updatedAt"
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW(), NOW())
         ON CONFLICT ("id") DO UPDATE SET "updatedAt" = NOW();`,
        [
          r.id,
          r.productId,
          r.ruleCode,
          r.name,
          r.description,
          r.category,
          r.operator,
          r.thresholdValue,
          r.weight,
          r.isMandatory,
          r.errorMessage,
          r.isActive,
        ]
      );
    }

    for (const d of SYNTHETIC_DOCUMENTS) {
      await pool.query(
        `INSERT INTO "document_requirements" (
           "id", "productId", "documentType", "name", "description",
           "isMandatory", "employmentType", "createdAt", "updatedAt"
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), NOW())
         ON CONFLICT ("id") DO UPDATE SET "updatedAt" = NOW();`,
        [
          d.id,
          d.productId,
          d.documentType,
          d.name,
          d.description,
          d.isMandatory,
          d.employmentType ?? "ALL",
        ]
      );
    }
  } finally {
    await pool.end();
  }
}

async function createAssignedApplicationInE2E(params: {
  applicantEmail: string;
  officerEmail: string;
  requestedAmount?: number;
}): Promise<{
  applicationId: string;
  applicationNumber: string;
  docIds: string[];
}> {
  const pool = requireE2EPool();
  try {
    await assertE2EDatabase(pool);

    const appRes = await pool.query(
      `SELECT "id" FROM "applicants" WHERE lower("email") = lower($1) LIMIT 1;`,
      [params.applicantEmail]
    );
    const offRes = await pool.query(
      `SELECT "id" FROM "users" WHERE lower("email") = lower($1) LIMIT 1;`,
      [params.officerEmail]
    );
    if (appRes.rows.length === 0 || offRes.rows.length === 0) {
      throw new Error("Missing applicant or officer in crediguide_e2e_db");
    }

    const applicantId = String(appRes.rows[0].id);
    const officerUserId = String(offRes.rows[0].id);
    await pool.query(
      `UPDATE "applicants" SET "age" = COALESCE("age", 31), "creditScore" = COALESCE("creditScore", 740) WHERE "id" = $1;`,
      [applicantId]
    );
    const applicationId = crypto.randomUUID();
    const assessmentId = crypto.randomUUID();
    const applicationNumber = `CG-APP-202612-${crypto.randomInt(1000, 9999)}`;
    const amount = params.requestedAmount ?? 250000;

    await pool.query(
      `INSERT INTO "eligibility_assessments" (
         "id", "applicantId", "productId", "requestedAmount", "requestedTenureMonths",
         "status", "eligibleAmount", "indicativeInterestRate", "indicativeEmi", "foir",
         "confidenceScore", "riskTier", "summary", "source", "createdAt", "updatedAt"
       ) VALUES ($1, $2, 'prod-pl-standard', $3, 24, 'ELIGIBLE', 900000, 10.50, 11594.01, 0.10, 1.0, 'LOW', 'All rules satisfied', 'PORTAL', NOW(), NOW());`,
      [assessmentId, applicantId, amount]
    );

    await pool.query(
      `INSERT INTO "loan_applications" (
         "id", "applicationNumber", "applicantId", "productId", "assessmentId", "assignedOfficerId",
         "requestedAmount", "requestedTenureMonths", "purpose", "status", "submissionDate", "createdAt", "updatedAt"
       ) VALUES ($1, $2, $3, 'prod-pl-standard', $4, $5, $6, 24, 'Officer E2E verification', 'SUBMITTED', NOW(), NOW(), NOW());`,
      [applicationId, applicationNumber, applicantId, assessmentId, officerUserId, amount]
    );

    // Save 4 valid mandatory docs for PL_STANDARD SALARIED into .storage/e2e-documents
    await fs.mkdir(E2E_STORAGE_ROOT, { recursive: true });
    const reqs = [
      { reqId: "doc-pl-std-pan", cat: "IDENTITY_PROOF", name: "pan.pdf", mime: "application/pdf", buf: MINIMAL_PDF, ext: "pdf" },
      { reqId: "doc-pl-std-aadhaar", cat: "ADDRESS_PROOF", name: "aadhaar.png", mime: "image/png", buf: MINIMAL_PNG, ext: "png" },
      { reqId: "doc-pl-std-sal-slips", cat: "INCOME_PROOF", name: "salary.pdf", mime: "application/pdf", buf: Buffer.concat([MINIMAL_PDF, Buffer.from("sal")]), ext: "pdf" },
      { reqId: "doc-pl-std-bank-stmt", cat: "BANK_STATEMENT", name: "bank.pdf", mime: "application/pdf", buf: Buffer.concat([MINIMAL_PDF, Buffer.from("bank")]), ext: "pdf" },
    ];
    const docIds: string[] = [];

    for (const item of reqs) {
      const docId = crypto.randomUUID();
      const storageKey = `${crypto.randomUUID()}.${item.ext}`;
      await fs.writeFile(path.join(E2E_STORAGE_ROOT, storageKey), item.buf);
      const hash = crypto.createHash("sha256").update(item.buf).digest("hex");

      await pool.query(
        `INSERT INTO "uploaded_documents" (
           "id", "applicationId", "requirementId", "category", "storageKey",
           "originalFileName", "mimeType", "fileSizeBytes", "fileHash",
           "verificationStatus", "uploadedAt", "updatedAt"
         ) VALUES ($1, $2, $3, $4::"DocumentCategory", $5, $6, $7, $8, $9, 'PENDING', NOW(), NOW());`,
        [
          docId,
          applicationId,
          item.reqId,
          item.cat,
          storageKey,
          item.name,
          item.mime,
          item.buf.byteLength,
          hash,
        ]
      );
      docIds.push(docId);
    }

    return { applicationId, applicationNumber, docIds };
  } finally {
    await pool.end();
  }
}

async function cleanupE2EOfficerDataForEmails(emails: string[]): Promise<void> {
  const pool = requireE2EPool();
  const storageKeys: string[] = [];

  try {
    await assertE2EDatabase(pool);

    for (const rawEmail of emails) {
      const email = rawEmail.toLowerCase().trim();
      if (!email.endsWith(E2E_TEST_DOMAIN)) {
        throw new Error(`SECURITY_VIOLATION: Non-test email rejected: ${email}`);
      }

      const userRes = await pool.query(
        `SELECT "id" FROM "users" WHERE lower("email") = lower($1);`,
        [email]
      );
      const appRes = await pool.query(
        `SELECT "id" FROM "applicants" WHERE lower("email") = lower($1);`,
        [email]
      );

      const userIds = userRes.rows.map((r) => String(r.id));
      const applicantIds = appRes.rows.map((r) => String(r.id));

      if (applicantIds.length > 0 || userIds.length > 0) {
        const loanApps = await pool.query(
          `SELECT "id", "assessmentId" FROM "loan_applications"
           WHERE "applicantId" = ANY($1::text[]) OR "assignedOfficerId" = ANY($2::text[]);`,
          [applicantIds, userIds]
        );
        const appIds = loanApps.rows.map((r) => String(r.id));
        const assessmentIds = loanApps.rows
          .map((r) => (r.assessmentId ? String(r.assessmentId) : null))
          .filter((x): x is string => Boolean(x));

        if (appIds.length > 0 || assessmentIds.length > 0) {
          await pool.query(
            `DELETE FROM "assessment_criteria" WHERE "assessmentId" IN (
               SELECT "id" FROM "eligibility_assessments"
               WHERE ("applicationId" = ANY($1::text[]) OR "id" = ANY($2::text[]))
             );`,
            [appIds, assessmentIds]
          );
          await pool.query(
            `DELETE FROM "eligibility_assessments"
             WHERE "applicationId" = ANY($1::text[]) OR "id" = ANY($2::text[]);`,
            [appIds, assessmentIds]
          );
        }

        if (appIds.length > 0) {
          const docRows = await pool.query(
            `SELECT "storageKey" FROM "uploaded_documents" WHERE "applicationId" = ANY($1::text[]);`,
            [appIds]
          );
          for (const d of docRows.rows) {
            if (typeof d.storageKey === "string") {
              storageKeys.push(d.storageKey);
            }
          }

          await pool.query(
            `DELETE FROM "application_financial_verifications" WHERE "applicationId" = ANY($1::text[]);`,
            [appIds]
          );

          await pool.query(
            `DELETE FROM "application_reviews" WHERE "applicationId" = ANY($1::text[]);`,
            [appIds]
          );
          await pool.query(
            `DELETE FROM "application_status_history" WHERE "applicationId" = ANY($1::text[]);`,
            [appIds]
          );
          await pool.query(
            `DELETE FROM "uploaded_documents" WHERE "applicationId" = ANY($1::text[]);`,
            [appIds]
          );
          await pool.query(
            `DELETE FROM "audit_logs" WHERE "entityId" = ANY($1::text[]);`,
            [appIds]
          );
          await pool.query(
            `DELETE FROM "loan_applications" WHERE "id" = ANY($1::text[]);`,
            [appIds]
          );
        }
      }

      if (userIds.length > 0) {
        await pool.query(
          `DELETE FROM "audit_logs" WHERE "actorId" = ANY($1::text[]);`,
          [userIds]
        );
        await pool.query(
          `DELETE FROM "officer_profiles" WHERE "userId" = ANY($1::text[]);`,
          [userIds]
        );
      }
    }
  } finally {
    await pool.end();
  }

  for (const key of storageKeys) {
    if (/^[0-9a-f-]+\.(pdf|png|jpg|jpeg)$/i.test(key)) {
      const target = path.resolve(E2E_STORAGE_ROOT, key);
      if (target.startsWith(E2E_STORAGE_ROOT + path.sep)) {
        await fs.unlink(target).catch(() => undefined);
      }
    }
  }

  for (const email of emails) {
    await cleanupE2EUser(email);
  }
}

async function loginThroughUI(page: Page, email: string, password: string): Promise<void> {
  await page.goto("/auth/login");
  await page.locator('input[name="email"]').fill(email);
  await page.locator('input[name="password"]').fill(password);
  await page.getByRole("button", { name: /Sign In/i }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/auth/login"), {
    timeout: 15000,
  });
}

test.describe("Phase 4D — Bank Officer Portal Browser E2E", () => {
  const provisionedEmails: string[] = [];

  test.beforeAll(async () => {
    await seedCatalogInE2EDatabase();
  });

  test.beforeEach(async ({ page }) => {
    const o1 = Math.floor(Math.random() * 200) + 10;
    const o2 = Math.floor(Math.random() * 200) + 10;
    const o3 = Math.floor(Math.random() * 200) + 10;
    await page.setExtraHTTPHeaders({
      "x-forwarded-for": `10.${o1}.${o2}.${o3}`,
    });
  });

  test.afterEach(async () => {
    if (provisionedEmails.length > 0) {
      const toClean = [...provisionedEmails];
      provisionedEmails.length = 0;
      await cleanupE2EOfficerDataForEmails(toClean);
    }
  });

  test("RBAC and Cross-Officer IDOR protection on /officer routes and APIs", async ({
    page,
  }) => {
    // 1. Unauthenticated /officer redirects to login
    await page.goto("/officer");
    await expect(page).toHaveURL(/\/auth\/login/);

    const unauthApi = await page.request.get("/api/officer/dashboard");
    expect(unauthApi.status()).toBe(401);

    // 2. Applicant blocked from /officer UI and /api/officer/dashboard (403)
    const applicantCreds = generateTestApplicantCredentials("app-no-off");
    provisionedEmails.push(applicantCreds.email);
    await provisionE2EUserForTest({
      role: "LOAN_APPLICANT",
      email: applicantCreds.email,
      password: applicantCreds.password,
      isEmailVerified: true,
    });
    await loginThroughUI(page, applicantCreds.email, applicantCreds.password);
    await page.goto("/officer");
    await expect(page.getByText(/Bank Officer Access Only/i)).toBeVisible({
      timeout: 10000,
    });
    const appApi = await page.request.get("/api/officer/dashboard");
    expect(appApi.status()).toBe(403);

    // 3. Cross-officer IDOR: Officer B cannot open Officer A's application dossier
    const officerACreds = generateTestApplicantCredentials("off-a");
    const officerBCreds = generateTestApplicantCredentials("off-b");
    provisionedEmails.push(officerACreds.email, officerBCreds.email);

    await provisionE2EUserForTest({
      role: "BANK_OFFICER",
      email: officerACreds.email,
      password: officerACreds.password,
      isEmailVerified: true,
    });
    await provisionE2EUserForTest({
      role: "BANK_OFFICER",
      email: officerBCreds.email,
      password: officerBCreds.password,
      isEmailVerified: true,
    });

    const created = await createAssignedApplicationInE2E({
      applicantEmail: applicantCreds.email,
      officerEmail: officerACreds.email,
    });

    await page.context().clearCookies();
    await loginThroughUI(page, officerBCreds.email, officerBCreds.password);
    const idorRes = await page.request.get(
      `/api/officer/applications/${created.applicationId}`
    );
    expect(idorRes.status()).toBe(403);

    await page.goto(`/officer/applications/${created.applicationId}`);
    await expect(
      page.getByText(/Application Workspace Unavailable|not assigned/i).first()
    ).toBeVisible({ timeout: 10000 });
  });

  test("End-to-end Officer Portal workflow: dashboard -> queue -> document reject & applicant re-upload -> verify -> review -> approve", async ({
    page,
    browser,
  }) => {
    test.setTimeout(90000);

    const applicantCreds = generateTestApplicantCredentials("e2e-off-app");
    const officerCreds = generateTestApplicantCredentials("e2e-off-user");
    provisionedEmails.push(applicantCreds.email, officerCreds.email);

    await provisionE2EUserForTest({
      role: "LOAN_APPLICANT",
      email: applicantCreds.email,
      password: applicantCreds.password,
      isEmailVerified: true,
    });
    await provisionE2EUserForTest({
      role: "BANK_OFFICER",
      email: officerCreds.email,
      password: officerCreds.password,
      isEmailVerified: true,
    });

    const { applicationId, applicationNumber, docIds } =
      await createAssignedApplicationInE2E({
        applicantEmail: applicantCreds.email,
        officerEmail: officerCreds.email,
        requestedAmount: 250000,
      });

    // 1. Officer logs in and lands on /officer Dashboard
    await loginThroughUI(page, officerCreds.email, officerCreds.password);
    await expect(page).toHaveURL(/\/officer/, { timeout: 15000 });
    await expect(
      page.getByText(/Bank Officer Underwriting Workbench/i)
    ).toBeVisible({ timeout: 10000 });
    await expect(page.getByText(applicationNumber).first()).toBeVisible();

    // 2. Navigate to Assigned Queue, filter/search, open workspace
    await page.getByRole("link", { name: "Assigned Queue", exact: true }).click();
    await expect(page).toHaveURL(/\/officer\/applications/);
    await page.getByLabel("Search assigned applications").fill(applicationNumber);
    await page.getByRole("button", { name: "Search" }).click();
    await expect(page.getByText(applicationNumber).first()).toBeVisible();
    await page.getByRole("button", { name: /Open Review/i }).first().click();
    await expect(page).toHaveURL(new RegExp(`/officer/applications/${applicationId}`));

    // 3. Download a document via authenticated officer API and check safe headers
    const dlRes = await page.request.get(
      `/api/officer/applications/${applicationId}/documents/${docIds[0]}`
    );
    expect(dlRes.status()).toBe(200);
    expect(dlRes.headers()["content-disposition"]).toContain("attachment");
    expect(dlRes.headers()["x-content-type-options"]).toBe("nosniff");

    // 4. Reject pan.pdf and transition application to DOCUMENTS_REQUIRED
    const panRow = page.locator("div").filter({ hasText: "pan.pdf" }).filter({ has: page.getByRole("button", { name: "Reject", exact: true }) }).last();
    await panRow.getByRole("button", { name: "Reject", exact: true }).click();
    await page
      .getByPlaceholder(/Blurry scan/i)
      .fill("PAN scan cropped; upload full clear PAN card.");
    await page.getByRole("button", { name: "Confirm Document Rejection" }).click();
    await expect(page.getByText(/Document marked as rejected/i)).toBeVisible({
      timeout: 10000,
    });

    await page.locator("#transition-target").selectOption("DOCUMENTS_REQUIRED");
    await page
      .locator("#transition-reason")
      .fill("Rejected PAN proof requires replacement upload.");
    await page
      .getByRole("button", { name: /Transition to DOCUMENTS_REQUIRED/i })
      .click();
    await expect(
      page.getByText(/Application transitioned to DOCUMENTS_REQUIRED/i)
    ).toBeVisible({ timeout: 10000 });

    // 5. Log in as Applicant in an isolated context, upload replacement on /applications/[id] & resubmit
    const applicantContext = await browser.newContext({
      extraHTTPHeaders: {
        "x-forwarded-for": `10.${Math.floor(Math.random() * 200) + 10}.${Math.floor(Math.random() * 200) + 10}.${Math.floor(Math.random() * 200) + 10}`,
      },
    });
    const applicantPage = await applicantContext.newPage();
    try {
      await loginThroughUI(
        applicantPage,
        applicantCreds.email,
        applicantCreds.password
      );
      await applicantPage.goto(`/applications/${applicationId}`);
      await expect(
        applicantPage.getByText(/Upload Replacement Documents/i)
      ).toBeVisible({
        timeout: 10000,
      });

      // Upload replacement file to PAN Card requirement
      const panReqCard = applicantPage
        .locator("div")
        .filter({ hasText: "Permanent Account Number (PAN) Card" })
        .filter({ has: applicantPage.locator('input[type="file"]') })
        .last();
      const uploadResPromise = applicantPage.waitForResponse(
        (res) =>
          res.url().includes(`/api/applicant/applications/${applicationId}/documents`) &&
          res.request().method() === "POST"
      );
      await panReqCard.locator('input[type="file"]').setInputFiles({
        name: "pan-replacement.png",
        mimeType: "image/png",
        buffer: REPLACEMENT_PNG,
      });
      const uploadRes = await uploadResPromise;
      expect(uploadRes.status()).toBe(201);

      await applicantPage
        .getByRole("button", { name: /Resubmit Documents for Review/i })
        .click();
      await expect(
        applicantPage.getByText(
          /Replacement documents submitted for bank officer review/i
        )
      ).toBeVisible({ timeout: 10000 });
    } finally {
      await applicantContext.close();
    }

    // 6. Officer reloads workspace, records internal review, transitions UNDER_REVIEW -> APPROVED
    await page.reload();
    await expect(
      page.getByRole("heading", { name: applicationNumber })
    ).toBeVisible({ timeout: 10000 });

    await page
      .locator("#review-notes")
      .fill("Verified replacement Aadhaar scan and confirmed 10% FOIR affordability.");
    await page.getByRole("button", { name: "Record Review" }).click();
    await expect(page.getByText(/Append-only officer review recorded/i)).toBeVisible({
      timeout: 10000,
    });

    await page.locator("#transition-target").selectOption("UNDER_REVIEW");
    await page.locator("#transition-reason").fill("Starting final credit underwriting review");
    await page.getByRole("button", { name: /Transition to UNDER_REVIEW/i }).click();
    await expect(
      page.getByText(/Application transitioned to UNDER_REVIEW/i)
    ).toBeVisible({ timeout: 10000 });

    // 6b. Record verified financials & trigger deterministic reassessment in browser
    await page.getByRole("button", { name: "Record Verified Financials" }).click();
    await page.locator("#ver-income").fill("105000");
    await page.locator("#ver-score").fill("790");
    await page
      .locator("#ver-reason")
      .fill("Verified Form 16 income ₹1,05,000 and bureau score 790.");
    await page.getByRole("button", { name: "Save Verified Values" }).click();
    await expect(
      page.getByText(/Officer financial verification saved without altering applicant-declared profile/i)
    ).toBeVisible({ timeout: 10000 });
    await expect(page.getByText(/Potentially Stale/i)).toBeVisible();

    await page
      .locator("#reassessment-reason")
      .fill("Re-assessing with verified income and credit score before sanction");
    await page.getByRole("button", { name: "Trigger Reassessment" }).click();
    await expect(
      page.getByText(/Deterministic reassessment completed and recorded in assessment history/i)
    ).toBeVisible({ timeout: 10000 });
    await expect(
      page.getByText(/Eligibility Assessment History \(2\)/i)
    ).toBeVisible();

    await page.locator("#transition-target").selectOption("APPROVED");
    await page.locator("#transition-reason").fill("Sanctioned within officer authority limit");
    await page.getByRole("button", { name: /Transition to APPROVED/i }).click();
    await expect(
      page.getByText(/Application transitioned to APPROVED/i)
    ).toBeVisible({ timeout: 10000 });
    await expect(page.getByText(/Sanctioned Loan Terms/i)).toBeVisible();
  });
});
