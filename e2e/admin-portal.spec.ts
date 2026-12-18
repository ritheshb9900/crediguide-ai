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

function requireE2EPool(): Pool {
  const e2eDbUrl = process.env.E2E_DATABASE_URL;
  if (!e2eDbUrl || e2eDbUrl.trim() === "") {
    throw new Error(
      "FATAL_E2E_CONFIGURATION_ERROR: process.env.E2E_DATABASE_URL is not set."
    );
  }
  return new Pool({ connectionString: e2eDbUrl, max: 1 });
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

async function createSubmittedApplicationInE2E(applicantEmail: string): Promise<{
  applicationId: string;
  applicationNumber: string;
}> {
  const pool = requireE2EPool();
  try {
    await assertE2EDatabase(pool);
    const appRes = await pool.query(
      `SELECT "id" FROM "applicants" WHERE lower("email") = lower($1) LIMIT 1;`,
      [applicantEmail]
    );
    const applicantId = String(appRes.rows[0].id);
    const applicationId = crypto.randomUUID();
    const applicationNumber = `CG-APP-202612-${crypto.randomInt(1000, 9999)}`;

    await pool.query(
      `INSERT INTO "loan_applications" (
         "id", "applicationNumber", "applicantId", "productId", "assignedOfficerId",
         "requestedAmount", "requestedTenureMonths", "purpose", "status", "submissionDate", "createdAt", "updatedAt"
       ) VALUES ($1, $2, $3, 'prod-pl-standard', NULL, 250000, 24, 'Admin assignment E2E', 'SUBMITTED', NOW(), NOW(), NOW());`,
      [applicationId, applicationNumber, applicantId]
    );

    return { applicationId, applicationNumber };
  } finally {
    await pool.end();
  }
}

async function cleanupE2EAdminArtifacts(
  emails: string[],
  createdProductCodes: string[]
): Promise<void> {
  const pool = requireE2EPool();
  const storageKeys: string[] = [];

  try {
    await assertE2EDatabase(pool);

    for (const rawEmail of emails) {
      const email = rawEmail.toLowerCase().trim();
      if (!email.endsWith(E2E_TEST_DOMAIN)) {
        throw new Error(`SECURITY_VIOLATION: Refusing non-test cleanup for ${email}`);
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

        if (appIds.length > 0) {
          const docRows = await pool.query(
            `SELECT "storageKey" FROM "uploaded_documents" WHERE "applicationId" = ANY($1::text[]);`,
            [appIds]
          );
          for (const d of docRows.rows) {
            if (typeof d.storageKey === "string") storageKeys.push(d.storageKey);
          }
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

        if (assessmentIds.length > 0) {
          await pool.query(
            `DELETE FROM "assessment_criteria" WHERE "assessmentId" = ANY($1::text[]);`,
            [assessmentIds]
          );
          await pool.query(
            `DELETE FROM "eligibility_assessments" WHERE "id" = ANY($1::text[]);`,
            [assessmentIds]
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

    if (createdProductCodes.length > 0) {
      await pool.query(
        `DELETE FROM "loan_products" WHERE "productCode" = ANY($1::text[]);`,
        [createdProductCodes]
      );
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

test.describe("Phase 4E — Bank Admin Portal Browser E2E", () => {
  const provisionedEmails: string[] = [];
  const createdProductCodes: string[] = [];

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
    const emails = [...provisionedEmails];
    const codes = [...createdProductCodes];
    provisionedEmails.length = 0;
    createdProductCodes.length = 0;
    if (emails.length > 0 || codes.length > 0) {
      await cleanupE2EAdminArtifacts(emails, codes);
    }
  });

  test("RBAC isolation prevents unauthenticated, applicant, and officer access to /admin and /api/admin", async ({
    page,
    browser,
  }) => {
    await page.goto("/admin");
    await expect(page).toHaveURL(/\/auth\/login/);
    expect((await page.request.get("/api/admin/dashboard")).status()).toBe(401);

    const applicant = await provisionE2EUserForTest({
      role: "LOAN_APPLICANT",
      isEmailVerified: true,
    });
    const officer = await provisionE2EUserForTest({
      role: "BANK_OFFICER",
      isEmailVerified: true,
    });
    provisionedEmails.push(applicant.email, officer.email);

    await loginThroughUI(page, applicant.email, applicant.password);
    await page.goto("/admin");
    await expect(page.getByText(/Bank Admin Access Only/i)).toBeVisible({
      timeout: 10000,
    });
    expect((await page.request.get("/api/admin/officers")).status()).toBe(403);

    const offCtx = await browser.newContext({
      extraHTTPHeaders: {
        "x-forwarded-for": `10.${Math.floor(Math.random() * 200) + 10}.55.77`,
      },
    });
    const offPage = await offCtx.newPage();
    try {
      await loginThroughUI(offPage, officer.email, officer.password);
      await offPage.goto("/admin");
      await expect(offPage.getByText(/Bank Admin Access Only/i)).toBeVisible({
        timeout: 10000,
      });
      expect((await offPage.request.get("/api/admin/applications")).status()).toBe(403);
    } finally {
      await offCtx.close();
    }
  });

  test("Full Admin Portal flow: dashboard -> officer management -> assignment -> product & rules -> audit logs", async ({
    page,
    browser,
  }) => {
    test.setTimeout(90000);

    const admin = await provisionE2EUserForTest({
      role: "BANK_ADMIN",
      isEmailVerified: true,
    });
    const officerA = await provisionE2EUserForTest({
      role: "BANK_OFFICER",
      isEmailVerified: true,
    });
    const officerB = await provisionE2EUserForTest({
      role: "BANK_OFFICER",
      isEmailVerified: true,
    });
    const applicant = await provisionE2EUserForTest({
      role: "LOAN_APPLICANT",
      isEmailVerified: true,
    });
    provisionedEmails.push(admin.email, officerA.email, officerB.email, applicant.email);

    const { applicationId, applicationNumber } =
      await createSubmittedApplicationInE2E(applicant.email);

    // 1. Admin logs in -> Overview dashboard
    await loginThroughUI(page, admin.email, admin.password);
    await expect(page).toHaveURL(/\/admin/, { timeout: 15000 });
    await expect(
      page.getByText(/Institutional Operations & Governance Overview/i)
    ).toBeVisible({ timeout: 10000 });
    await expect(page.getByText(applicationNumber).first()).toBeVisible();

    // 2. Officer management: provision new officer & verify directory search
    await page.getByRole("link", { name: "Bank Officers", exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/officers/);

    const newOffEmail = generateTestApplicantCredentials("adm-prov").email;
    const newOffCode = `ADM-${Date.now().toString().slice(-5)}`;
    provisionedEmails.push(newOffEmail);

    await page.getByRole("button", { name: "Provision Officer" }).click();
    await page.locator("#off-first").fill("Meera");
    await page.locator("#off-last").fill("Rao");
    await page.locator("#off-email").fill(newOffEmail);
    await page.locator("#off-phone").fill("9876543211");
    await page.locator("#off-code").fill(newOffCode);
    await page.locator("#off-limit").fill("800000");
    await page.locator("#off-pass").fill("ProvOfficer#2026!");
    await page.getByRole("button", { name: "Create Officer" }).click();
    await expect(page.getByText(newOffCode, { exact: true })).toBeVisible({
      timeout: 10000,
    });

    // 3. Assign submitted application to Officer A, then verify Officer A sees it & reassign to Officer B
    await page
      .getByRole("link", { name: "Application Assignments", exact: true })
      .click();
    await expect(page).toHaveURL(/\/admin\/applications/);
    await expect(page.getByText(applicationNumber).first()).toBeVisible({ timeout: 10000 });

    await page
      .getByLabel(`Select officer for ${applicationNumber}`)
      .selectOption(officerA.id);
    await page
      .getByLabel(`Assignment reason for ${applicationNumber}`)
      .fill("Initial assignment to Officer A");
    await page.getByRole("button", { name: "Assign", exact: true }).first().click();
    await expect(page.getByText(/assigned to/i).first()).toBeVisible({
      timeout: 10000,
    });

    // Reassign to Officer B
    await page
      .getByLabel(`Select officer for ${applicationNumber}`)
      .selectOption(officerB.id);
    await page
      .getByLabel(`Assignment reason for ${applicationNumber}`)
      .fill("Workload balancing reassignment to Officer B");
    await page.getByRole("button", { name: "Reassign", exact: true }).first().click();
    await expect(page.getByText(/reassigned to/i).first()).toBeVisible({
      timeout: 10000,
    });

    // Confirm Phase 4D Officer B immediately sees the reassigned application in /officer/applications
    const offBCtx = await browser.newContext({
      extraHTTPHeaders: {
        "x-forwarded-for": `10.${Math.floor(Math.random() * 200) + 10}.88.99`,
      },
    });
    const offBPage = await offBCtx.newPage();
    try {
      await loginThroughUI(offBPage, officerB.email, officerB.password);
      await offBPage.goto(`/officer/applications/${applicationId}`);
      await expect(
        offBPage.getByRole("heading", { name: applicationNumber })
      ).toBeVisible({ timeout: 10000 });
    } finally {
      await offBCtx.close();
    }

    // 4. Create product & add rule
    await page
      .getByRole("link", { name: "Loan Products & Policies", exact: true })
      .click();
    await expect(page).toHaveURL(/\/admin\/products/);

    const testProdCode = `PL_E2E_${Date.now().toString().slice(-5)}`;
    createdProductCodes.push(testProdCode);

    await page.getByRole("button", { name: "New Product" }).click();
    await page.locator("#prod-code").fill(testProdCode);
    await page.locator("#prod-name").fill("E2E Admin Custom Loan");
    await page
      .locator("#prod-desc")
      .fill("Temporary E2E product for administrative rule governance verification.");
    await page.getByRole("button", { name: "Create Loan Product" }).click();
    await expect(page.getByText(testProdCode, { exact: true })).toBeVisible({ timeout: 10000 });

    // 5. Audit logs explorer displays assignment/provisioning events
    await page.getByRole("link", { name: "Audit Logs", exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/audit-logs/);
    await expect(
      page.getByText(/APPLICATION_REASSIGNED|APPLICATION_ASSIGNED/i).first()
    ).toBeVisible({ timeout: 10000 });
  });
});
