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

// Valid minimal binary fixtures matching magic-byte verification rules
const MINIMAL_PDF_BUFFER = Buffer.from(
  "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n",
  "utf-8"
);

const MINIMAL_PDF_BANK_BUFFER = Buffer.from(
  "%PDF-1.4\n% Bank Statement Fixture\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n",
  "utf-8"
);

const MINIMAL_PNG_BUFFER = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49,
  0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02,
  0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde,
]);

const MINIMAL_JPEG_BUFFER = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01,
  0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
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
         ON CONFLICT ("id") DO UPDATE SET
           "productCode" = EXCLUDED."productCode",
           "name" = EXCLUDED."name",
           "description" = EXCLUDED."description",
           "minAmount" = EXCLUDED."minAmount",
           "maxAmount" = EXCLUDED."maxAmount",
           "minTenureMonths" = EXCLUDED."minTenureMonths",
           "maxTenureMonths" = EXCLUDED."maxTenureMonths",
           "minInterestRate" = EXCLUDED."minInterestRate",
           "maxInterestRate" = EXCLUDED."maxInterestRate",
           "processingFeePercentage" = EXCLUDED."processingFeePercentage",
           "isActive" = EXCLUDED."isActive",
           "updatedAt" = NOW();`,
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
         ON CONFLICT ("id") DO UPDATE SET
           "productId" = EXCLUDED."productId",
           "ruleCode" = EXCLUDED."ruleCode",
           "name" = EXCLUDED."name",
           "description" = EXCLUDED."description",
           "category" = EXCLUDED."category",
           "operator" = EXCLUDED."operator",
           "thresholdValue" = EXCLUDED."thresholdValue",
           "weight" = EXCLUDED."weight",
           "isMandatory" = EXCLUDED."isMandatory",
           "errorMessage" = EXCLUDED."errorMessage",
           "isActive" = EXCLUDED."isActive",
           "updatedAt" = NOW();`,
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
         ON CONFLICT ("id") DO UPDATE SET
           "productId" = EXCLUDED."productId",
           "documentType" = EXCLUDED."documentType",
           "name" = EXCLUDED."name",
           "description" = EXCLUDED."description",
           "isMandatory" = EXCLUDED."isMandatory",
           "employmentType" = EXCLUDED."employmentType",
           "updatedAt" = NOW();`,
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

async function completeTestApplicantProfileInE2EDb(email: string): Promise<void> {
  const normalized = email.toLowerCase().trim();
  if (!normalized.endsWith(E2E_TEST_DOMAIN)) {
    throw new Error(`SECURITY_VIOLATION: Non-test email rejected: ${email}`);
  }
  const pool = requireE2EPool();
  try {
    await assertE2EDatabase(pool);
    const res = await pool.query(
      `UPDATE "applicants"
       SET "dateOfBirth" = '1993-05-15T00:00:00.000Z',
           "age" = 33,
           "employmentType" = 'SALARIED',
           "employerName" = 'CrediGuide E2E Systems Pvt Ltd',
           "monthlyNetIncome" = 95000.00,
           "existingMonthlyEmi" = 5000.00,
           "creditScore" = 780,
           "city" = 'Bengaluru',
           "state" = 'Karnataka',
           "pincode" = '560001',
           "residenceType" = 'OWNED',
           "workExperienceYears" = 6.5,
           "updatedAt" = NOW()
       WHERE lower("email") = lower($1);`,
      [normalized]
    );
    if (res.rowCount === 0) {
      throw new Error(`Applicant profile not found in crediguide_e2e_db for ${normalized}`);
    }
  } finally {
    await pool.end();
  }
}

async function cleanupE2EApplicationsAndUser(email: string): Promise<void> {
  const normalized = email.toLowerCase().trim();
  if (!normalized.endsWith(E2E_TEST_DOMAIN)) {
    throw new Error(`SECURITY_VIOLATION: Refusing cleanup for non-test email: ${email}`);
  }

  const pool = requireE2EPool();
  const storageKeysToRemove: string[] = [];

  try {
    await assertE2EDatabase(pool);

    const userRes = await pool.query(
      `SELECT "id" FROM "users" WHERE lower("email") = lower($1);`,
      [normalized]
    );
    const applicantRes = await pool.query(
      `SELECT "id" FROM "applicants" WHERE lower("email") = lower($1);`,
      [normalized]
    );

    const userIds = userRes.rows.map((r) => String(r.id));
    const applicantIds = applicantRes.rows.map((r) => String(r.id));

    if (applicantIds.length > 0) {
      const appRes = await pool.query(
        `SELECT "id", "assessmentId" FROM "loan_applications" WHERE "applicantId" = ANY($1::text[]);`,
        [applicantIds]
      );
      const appIds = appRes.rows.map((r) => String(r.id));
      const linkedAssessmentIds = appRes.rows
        .map((r) => (r.assessmentId ? String(r.assessmentId) : null))
        .filter((v): v is string => Boolean(v));

      if (linkedAssessmentIds.length > 0) {
        await pool.query(
          `DELETE FROM "assessment_criteria" WHERE "assessmentId" = ANY($1::text[]);`,
          [linkedAssessmentIds]
        );
        await pool.query(
          `DELETE FROM "eligibility_assessments" WHERE "id" = ANY($1::text[]);`,
          [linkedAssessmentIds]
        );
      }

      await pool.query(
        `DELETE FROM "eligibility_assessments" WHERE "applicantId" = ANY($1::text[]);`,
        [applicantIds]
      );

      if (appIds.length > 0) {
        const docsRes = await pool.query(
          `SELECT "storageKey" FROM "uploaded_documents" WHERE "applicationId" = ANY($1::text[]);`,
          [appIds]
        );
        for (const row of docsRes.rows) {
          if (typeof row.storageKey === "string" && row.storageKey.trim() !== "") {
            storageKeysToRemove.push(row.storageKey.trim());
          }
        }

        await pool.query(
          `DELETE FROM "uploaded_documents" WHERE "applicationId" = ANY($1::text[]);`,
          [appIds]
        );
        await pool.query(
          `DELETE FROM "application_status_history" WHERE "applicationId" = ANY($1::text[]);`,
          [appIds]
        );
        await pool.query(
          `DELETE FROM "application_reviews" WHERE "applicationId" = ANY($1::text[]);`,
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
    }
  } finally {
    await pool.end();
  }

  // Clean up only files owned by this E2E user inside the dedicated E2E storage directory
  for (const key of storageKeysToRemove) {
    if (
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\.(pdf|png|jpg|jpeg))?$/i.test(
        key
      )
    ) {
      const target = path.resolve(E2E_STORAGE_ROOT, key);
      if (target.startsWith(E2E_STORAGE_ROOT + path.sep)) {
        await fs.unlink(target).catch(() => undefined);
      }
    }
  }

  await cleanupE2EUser(normalized);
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

test.describe("Phase 4C — Applicant Loan Applications Browser E2E", () => {
  const provisionedEmails: string[] = [];

  test.beforeAll(async () => {
    await seedCatalogInE2EDatabase();
  });

  test.afterEach(async () => {
    while (provisionedEmails.length > 0) {
      const email = provisionedEmails.pop()!;
      await cleanupE2EApplicationsAndUser(email);
    }
  });

  test("Unauthorized & RBAC isolation for applications routes and APIs", async ({
    page,
  }) => {
    // 1. Unauthenticated UI access redirects to login
    await page.goto("/applications");
    await expect(page).toHaveURL(/\/auth\/login/);

    await page.goto("/applications/new");
    await expect(page).toHaveURL(/\/auth\/login/);

    // 2. Unauthenticated API call returns 401
    const unauthApiRes = await page.request.get("/api/applicant/applications");
    expect(unauthApiRes.status()).toBe(401);

    // 3. BANK_OFFICER cannot access applicant UI or applicant applications API
    const officerCreds = generateTestApplicantCredentials("officer-app-e2e");
    provisionedEmails.push(officerCreds.email);
    await provisionE2EUserForTest({
      role: "BANK_OFFICER",
      email: officerCreds.email,
      password: officerCreds.password,
      isEmailVerified: true,
    });

    await loginThroughUI(page, officerCreds.email, officerCreds.password);
    await page.goto("/applications");
    await expect(page.getByText(/Staff Role Detected/i)).toBeVisible({
      timeout: 10000,
    });

    const officerApiRes = await page.request.get("/api/applicant/applications");
    expect(officerApiRes.status()).toBe(403);
  });

  test("Full applicant journey: empty list -> draft save/resume -> docs upload -> preview -> submit -> tracking & withdrawal", async ({
    page,
  }) => {
    test.setTimeout(90000);

    const creds = generateTestApplicantCredentials("applicant-flow");
    provisionedEmails.push(creds.email);

    await provisionE2EUserForTest({
      role: "LOAN_APPLICANT",
      email: creds.email,
      password: creds.password,
      firstName: creds.firstName,
      lastName: creds.lastName,
      phone: creds.phone,
      isEmailVerified: true,
    });
    await completeTestApplicantProfileInE2EDb(creds.email);

    await loginThroughUI(page, creds.email, creds.password);

    // 1. Applications listing (Empty State)
    await page.goto("/applications");
    await expect(page.getByText(/My Loan Applications/i)).toBeVisible({
      timeout: 15000,
    });
    await expect(page.getByText(/No Loan Applications Yet/i)).toBeVisible();

    // 2. Navigate to New Application Wizard
    await page.getByRole("link", { name: /Start New Application/i }).click();
    await expect(page).toHaveURL(/\/applications\/new/);

    // Step 1: Loan selection & Save Draft
    const productSelect = page.locator("#wizard-product");
    await expect(productSelect).toBeVisible({ timeout: 15000 });
    await productSelect.selectOption({ value: "PL_STANDARD" });
    await page.locator("#wizard-amount").fill("250000");
    await page.locator("#wizard-tenure").fill("24");
    await page
      .locator("#wizard-purpose")
      .fill("Home office setup and solar backup equipment");

    await expect(page.getByText(/Estimated Monthly EMI/i)).toBeVisible();

    const createDraftResponsePromise = page.waitForResponse(
      (res) =>
        res.url().endsWith("/api/applicant/applications") &&
        res.request().method() === "POST"
    );
    await page.getByRole("button", { name: /Save Draft/i }).click();
    const createDraftResponse = await createDraftResponsePromise;
    expect(createDraftResponse.status()).toBe(201);
    const createdPayload = await createDraftResponse.json();
    const draftId: string = createdPayload.application.id;
    const applicationNumber: string = createdPayload.application.applicationNumber;
    expect(applicationNumber).toMatch(/^CG-APP-\d{6}-[A-Z0-9]{4}$/);

    // 3. Verify draft appears in /applications listing and Resume Draft
    await page.goto("/applications");
    await expect(page.getByText(applicationNumber).first()).toBeVisible({
      timeout: 15000,
    });
    await page.getByRole("button", { name: /Resume Draft/i }).first().click();
    await expect(page).toHaveURL(new RegExp(`/applications/new\\?draftId=${draftId}`));
    await expect(page.locator("#wizard-amount")).toHaveValue("250000");

    // Continue from Step 1 -> Step 2 (Applicant Profile Information)
    await page.getByRole("button", { name: /Save & Continue/i }).click();
    await expect(
      page.getByRole("heading", { name: /Step 2 — Applicant Profile Information/i })
    ).toBeVisible({
      timeout: 10000,
    });
    await expect(page.getByText("Bengaluru", { exact: true })).toBeVisible();
    await expect(page.getByText("Karnataka", { exact: true })).toBeVisible();

    // Continue from Step 2 -> Step 3 (Document Checklist)
    await page.getByRole("button", { name: /Continue to Documents/i }).click();
    await expect(page.locator('input[type="file"]').first()).toBeVisible({
      timeout: 10000,
    });

    // Upload required documents (SALARIED PL_STANDARD has 4 mandatory documents)
    const fileInputs = page.locator('input[type="file"]');
    const inputCount = await fileInputs.count();
    expect(inputCount).toBe(4);

    const samplePayloads = [
      { name: "pan-card.pdf", mimeType: "application/pdf", buffer: MINIMAL_PDF_BUFFER },
      { name: "aadhaar.png", mimeType: "image/png", buffer: MINIMAL_PNG_BUFFER },
      { name: "salary-slip.jpg", mimeType: "image/jpeg", buffer: MINIMAL_JPEG_BUFFER },
      { name: "bank-statement.pdf", mimeType: "application/pdf", buffer: MINIMAL_PDF_BANK_BUFFER },
    ];

    let firstUploadedDocId: string | null = null;
    for (let i = 0; i < inputCount; i++) {
      const sample = samplePayloads[i % samplePayloads.length];
      const uploadResponsePromise = page.waitForResponse(
        (res) =>
          res.url().includes(`/api/applicant/applications/${draftId}/documents`) &&
          res.request().method() === "POST"
      );
      await fileInputs.nth(i).setInputFiles({
        name: sample.name,
        mimeType: sample.mimeType,
        buffer: sample.buffer,
      });
      const uploadRes = await uploadResponsePromise;
      expect(uploadRes.status()).toBe(201);
      if (firstUploadedDocId === null) {
        const uploadJson = await uploadRes.json();
        firstUploadedDocId = uploadJson?.document?.id ?? null;
      }
    }

    const reviewBtn = page.getByRole("button", {
      name: "Review & Submit",
      exact: true,
    });
    await expect(reviewBtn).toBeEnabled({ timeout: 10000 });

    // Continue to Step 4: Review & Submit
    await reviewBtn.click();
    await expect(page.getByRole("button", { name: /Preview Eligibility/i })).toBeVisible({
      timeout: 10000,
    });

    // Preview deterministic eligibility (non-persistent preview)
    const previewResPromise = page.waitForResponse(
      (res) =>
        res.url().includes(`/api/applicant/applications/${draftId}/preview-eligibility`) &&
        res.request().method() === "POST"
    );
    await page.getByRole("button", { name: /Preview Eligibility/i }).click();
    const previewRes = await previewResPromise;
    expect(previewRes.status()).toBe(200);
    await expect(page.getByText(/Preview Status:/i)).toBeVisible();
    await expect(page.getByText(/constitute a final loan approval/i)).toBeVisible();

    // Accept declaration and Submit Application
    await page.locator('input[type="checkbox"]').check();
    const submitResPromise = page.waitForResponse(
      (res) =>
        res.url().includes(`/api/applicant/applications/${draftId}/submit`) &&
        res.request().method() === "POST"
    );
    await page.getByRole("button", { name: /Submit Application/i }).click();
    const submitRes = await submitResPromise;
    expect(submitRes.status()).toBe(200);

    // Verify redirect to tracking page (/applications/[id])
    await expect(page).toHaveURL(new RegExp(`/applications/${draftId}`), {
      timeout: 15000,
    });
    await expect(page.getByText(applicationNumber)).toBeVisible({ timeout: 10000 });
    await expect(page.getByText(/Submitted/i).first()).toBeVisible();
    await expect(page.getByText(/Status History/i)).toBeVisible();
    await expect(page.getByText(/pan-card\.pdf/i)).toBeVisible();

    if (firstUploadedDocId) {
      const downloadRes = await page.request.get(
        `/api/applicant/applications/${draftId}/documents/${firstUploadedDocId}`
      );
      expect(downloadRes.status()).toBe(200);
      expect(downloadRes.headers()["content-disposition"]).toContain("attachment");
      expect(downloadRes.headers()["x-content-type-options"]).toBe("nosniff");
    }

    // Verify Withdraw action works cleanly and transitions to WITHDRAWN
    const withdrawBtn = page.getByRole("button", { name: /Withdraw Application/i });
    await expect(withdrawBtn).toBeVisible();
    await withdrawBtn.click();

    const confirmWithdrawBtn = page.getByRole("button", {
      name: "Confirm Withdraw",
      exact: true,
    });
    const withdrawResPromise = page.waitForResponse(
      (res) =>
        res.url().includes(`/api/applicant/applications/${draftId}/withdraw`) &&
        res.request().method() === "POST"
    );
    await confirmWithdrawBtn.click();
    const withdrawRes = await withdrawResPromise;
    expect(withdrawRes.status()).toBe(200);

    await expect(page.getByText(/Withdrawn/i).first()).toBeVisible({
      timeout: 10000,
    });
  });

  test("Cross-applicant IDOR protection blocks viewing another applicant's application", async ({
    page,
  }) => {
    const ownerCreds = generateTestApplicantCredentials("owner-idor");
    const attackerCreds = generateTestApplicantCredentials("attacker-idor");
    provisionedEmails.push(ownerCreds.email, attackerCreds.email);

    await provisionE2EUserForTest({
      role: "LOAN_APPLICANT",
      email: ownerCreds.email,
      password: ownerCreds.password,
      isEmailVerified: true,
    });
    await provisionE2EUserForTest({
      role: "LOAN_APPLICANT",
      email: attackerCreds.email,
      password: attackerCreds.password,
      isEmailVerified: true,
    });

    // Owner creates a draft
    await loginThroughUI(page, ownerCreds.email, ownerCreds.password);
    const createdId = await page.evaluate(async () => {
      const res = await fetch("/api/applicant/applications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          productCode: "PL_STANDARD",
          requestedAmount: 150000,
          requestedTenureMonths: 18,
          purpose: "IDOR test loan draft",
        }),
      });
      const json = await res.json();
      return json?.application?.id as string;
    });
    expect(createdId).toBeTruthy();

    // Clear session & log in as another applicant
    await page.context().clearCookies();
    await loginThroughUI(page, attackerCreds.email, attackerCreds.password);

    const idorGetRes = await page.request.get(`/api/applicant/applications/${createdId}`);
    expect(idorGetRes.status()).toBe(403);

    await page.goto(`/applications/${createdId}`);
    await expect(
      page.getByText(/Unable to Load Application|permission|Access/i).first()
    ).toBeVisible({ timeout: 10000 });
  });
});
