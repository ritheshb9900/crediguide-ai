import crypto from "crypto";
import { Pool } from "pg";
import { test, expect, type Page } from "@playwright/test";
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

const VIEWPORTS = [
  { name: "mobile-360", width: 360, height: 800 },
  { name: "mobile-390", width: 390, height: 844 },
  { name: "mobile-430", width: 430, height: 932 },
  { name: "tablet-768", width: 768, height: 1024 },
  { name: "laptop-1366", width: 1366, height: 768 },
  { name: "desktop-1920", width: 1920, height: 1080 },
] as const;

function requireE2EPool(): Pool {
  const e2eDbUrl = process.env.E2E_DATABASE_URL;
  if (!e2eDbUrl || e2eDbUrl.trim() === "") {
    throw new Error("FATAL_E2E_CONFIGURATION_ERROR: E2E_DATABASE_URL is not set.");
  }
  return new Pool({ connectionString: e2eDbUrl, max: 1 });
}

async function assertE2EDatabase(pool: Pool): Promise<void> {
  const res = await pool.query("SELECT current_database() AS db;");
  if (res.rows[0]?.db !== "crediguide_e2e_db") {
    throw new Error(`CRITICAL_SAFETY_FAIL: Expected crediguide_e2e_db, got ${res.rows[0]?.db}`);
  }
}

async function ensureCatalogSeededInE2E(): Promise<void> {
  const pool = requireE2EPool();
  try {
    await assertE2EDatabase(pool);
    for (const p of SYNTHETIC_PRODUCTS) {
      await pool.query(
        `INSERT INTO "loan_products" (
           "id", "productCode", "name", "description", "minAmount", "maxAmount",
           "minTenureMonths", "maxTenureMonths", "minInterestRate", "maxInterestRate",
           "processingFeePercentage", "isActive", "createdAt", "updatedAt"
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW(),NOW())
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
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW(),NOW())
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
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,NOW(),NOW())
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

async function loginViaUI(page: Page, email: string, password: string): Promise<void> {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/auth/login");
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(password);
  await page.getByRole("button", { name: "Sign In" }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/auth/login"), { timeout: 15000 });
}

test.describe("Phase 7 — Responsive, Accessibility, Safety Dialogs & PWA E2E", () => {
  test.describe.configure({ mode: "serial" });

  let applicantEmail = "";
  let applicantPassword = "";
  let officerEmail = "";
  let officerPassword = "";
  let adminEmail = "";
  let adminPassword = "";
  let secondOfficerEmail = "";
  let createdAppId = "";
  let createdDocReqId = "";

  test.beforeAll(async () => {
    await ensureCatalogSeededInE2E();

    const appCreds = generateTestApplicantCredentials("p7.app");
    applicantEmail = appCreds.email;
    applicantPassword = appCreds.password;
    const appUser = await provisionE2EUserForTest({
      email: applicantEmail,
      password: applicantPassword,
      role: "LOAN_APPLICANT",
      isEmailVerified: true,
      firstName: "PhaseSeven",
      lastName: "Applicant",
    });

    const offCreds = generateTestApplicantCredentials("p7.off");
    officerEmail = offCreds.email;
    officerPassword = offCreds.password;
    const offUser = await provisionE2EUserForTest({
      email: officerEmail,
      password: officerPassword,
      role: "BANK_OFFICER",
      isEmailVerified: true,
      firstName: "PhaseSeven",
      lastName: "Officer",
    });

    const off2Creds = generateTestApplicantCredentials("p7.off2");
    secondOfficerEmail = off2Creds.email;
    await provisionE2EUserForTest({
      email: secondOfficerEmail,
      password: off2Creds.password,
      role: "BANK_OFFICER",
      isEmailVerified: true,
      firstName: "Deactivate",
      lastName: "Candidate",
    });

    const admCreds = generateTestApplicantCredentials("p7.adm");
    adminEmail = admCreds.email;
    adminPassword = admCreds.password;
    await provisionE2EUserForTest({
      email: adminEmail,
      password: adminPassword,
      role: "BANK_ADMIN",
      isEmailVerified: true,
      firstName: "PhaseSeven",
      lastName: "Admin",
    });

    const pool = requireE2EPool();
    try {
      await assertE2EDatabase(pool);
      const applicantRes = await pool.query(
        `UPDATE "applicants"
         SET "age" = 30, "employmentType" = 'SALARIED', "employerName" = 'CrediGuide Tech',
             "monthlyNetIncome" = 85000, "existingMonthlyEmi" = 5000, "creditScore" = 760,
             "workExperienceYears" = 5, "city" = 'Bengaluru', "state" = 'Karnataka',
             "pincode" = '560001', "residenceType" = 'RENTED'
         WHERE "userId" = $1 RETURNING "id";`,
        [appUser.id]
      );
      const applicantId = String(applicantRes.rows[0].id);

      createdAppId = crypto.randomUUID();
      const assessmentId = crypto.randomUUID();
      const appNumber = `CG-APP-202612-P7${crypto.randomInt(10, 99)}`;

      await pool.query(
        `INSERT INTO "eligibility_assessments" (
           "id", "applicantId", "productId", "requestedAmount", "requestedTenureMonths",
           "status", "eligibleAmount", "indicativeInterestRate", "indicativeEmi",
           "foir", "confidenceScore", "riskTier", "summary", "source", "createdAt", "updatedAt"
         ) VALUES ($1, $2, 'prod-pl-standard', 500000, 36, 'ELIGIBLE', 1000000, 10.50, 16251.22,
                   25.00, 1.0, 'LOW', 'Phase 7 E2E Snapshot [Risk Score: 88/100 • Tier: LOW]', 'PORTAL', NOW(), NOW());`,
        [assessmentId, applicantId]
      );

      await pool.query(
        `INSERT INTO "loan_applications" (
           "id", "applicationNumber", "applicantId", "productId", "assessmentId",
           "assignedOfficerId", "requestedAmount", "requestedTenureMonths", "purpose",
           "status", "submissionDate", "createdAt", "updatedAt"
         ) VALUES ($1, $2, $3, 'prod-pl-standard', $4, $5, 500000, 36, 'Phase 7 E2E Test',
                   'UNDER_REVIEW', NOW(), NOW(), NOW());`,
        [createdAppId, appNumber, applicantId, assessmentId, offUser.id]
      );

      await pool.query(
        `UPDATE "eligibility_assessments" SET "applicationId" = $1 WHERE "id" = $2;`,
        [createdAppId, assessmentId]
      );

      createdDocReqId = crypto.randomUUID();
      await pool.query(
        `INSERT INTO "document_requirements" (
           "id", "productId", "documentType", "name", "description",
           "isMandatory", "employmentType", "createdAt", "updatedAt"
         ) VALUES ($1, 'prod-pl-standard', 'OTHER', 'Phase 7 Disposable Requirement',
                   'Temporary unused document requirement for confirmation dialog test', false, 'ALL', NOW(), NOW());`,
        [createdDocReqId]
      );
    } finally {
      await pool.end();
    }
  });

  test.afterAll(async () => {
    const pool = requireE2EPool();
    try {
      await assertE2EDatabase(pool);
      if (createdAppId) {
        await pool.query(
          `UPDATE "loan_applications" SET "assessmentId" = NULL, "activeVerificationId" = NULL WHERE "id" = $1;`,
          [createdAppId]
        );
        await pool.query(
          `DELETE FROM "assessment_criteria" WHERE "assessmentId" IN (SELECT "id" FROM "eligibility_assessments" WHERE "applicationId" = $1);`,
          [createdAppId]
        );
        await pool.query(`DELETE FROM "eligibility_assessments" WHERE "applicationId" = $1;`, [createdAppId]);
        await pool.query(`DELETE FROM "application_financial_verifications" WHERE "applicationId" = $1;`, [createdAppId]);
        await pool.query(`DELETE FROM "application_reviews" WHERE "applicationId" = $1;`, [createdAppId]);
        await pool.query(`DELETE FROM "application_status_history" WHERE "applicationId" = $1;`, [createdAppId]);
        await pool.query(`DELETE FROM "uploaded_documents" WHERE "applicationId" = $1;`, [createdAppId]);
        await pool.query(`DELETE FROM "audit_logs" WHERE "entityId" = $1;`, [createdAppId]);
        await pool.query(`DELETE FROM "loan_applications" WHERE "id" = $1;`, [createdAppId]);
      }
      if (createdDocReqId) {
        await pool.query(`DELETE FROM "document_requirements" WHERE "id" = $1;`, [createdDocReqId]);
      }

      const emails = [applicantEmail, officerEmail, secondOfficerEmail, adminEmail].filter(Boolean);
      for (const em of emails) {
        if (!em.endsWith(E2E_TEST_DOMAIN)) {
          throw new Error(`SECURITY_VIOLATION: ${em}`);
        }
        await pool.query(
          `DELETE FROM "audit_logs" WHERE "actorId" IN (SELECT "id" FROM "users" WHERE lower("email") = lower($1)) OR "entityId" IN (SELECT "id" FROM "users" WHERE lower("email") = lower($1));`,
          [em]
        );
        await pool.query(
          `DELETE FROM "officer_profiles" WHERE "userId" IN (SELECT "id" FROM "users" WHERE lower("email") = lower($1));`,
          [em]
        );
      }
    } finally {
      await pool.end();
    }

    for (const em of [applicantEmail, officerEmail, secondOfficerEmail, adminEmail].filter(Boolean)) {
      await cleanupE2EUser(em);
    }
  });

  test("Homepage loads at scrollY=0 with hero H1, responsive chat, and mobile header toggle", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto("/", { waitUntil: "networkidle" });
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.waitForTimeout(150);

      const metrics = await page.evaluate(() => {
        const h1 = document.querySelector("h1");
        const h1Rect = h1 ? h1.getBoundingClientRect() : null;
        return {
          scrollY: window.scrollY,
          overflowPx: document.documentElement.scrollWidth - window.innerWidth,
          h1VisibleTop: h1Rect ? h1Rect.top >= 0 && h1Rect.top < window.innerHeight : false,
          hasSkipLink: Boolean(document.querySelector('a[href="#main-content"]')),
          chatInputHasLabel: Boolean(
            document.querySelector('label[for="chat-message-input"]')
          ),
        };
      });

      expect(metrics.scrollY, `${vp.name} scrollY`).toBe(0);
      expect(metrics.h1VisibleTop, `${vp.name} Hero H1 visible`).toBe(true);
      expect(metrics.overflowPx, `${vp.name} horizontal overflow`).toBeLessThanOrEqual(0);
      expect(metrics.hasSkipLink).toBe(true);
      expect(metrics.chatInputHasLabel).toBe(true);
    }

    // Mobile chat contextual suggestions & progress toggle at 360x800
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto("/");
    const menuBtn = page.getByRole("button", { name: "Open main menu" });
    await expect(menuBtn).toBeVisible();
    await menuBtn.click();
    await expect(page.locator("#header-mobile-menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#header-mobile-menu")).toBeHidden();

    const progressBtn = page.getByRole("button", { name: /Progress \(0\/6\)/i });
    await expect(progressBtn).toHaveAttribute("aria-expanded", "false");
    await progressBtn.click();
    await expect(progressBtn).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator("#chat-progress-panel")).toBeVisible();

    // Turn 1 contextual prompt advances to monthlyNetIncome prompts
    await page.getByRole("button", { name: "I need an 8 lakh personal loan." }).click();
    await expect(page.getByRole("button", { name: "₹60,000 monthly income" })).toBeVisible({ timeout: 10000 });
  });

  test("Auth routes have H1 landmarks and zero overflow across all 6 viewports", async ({ page }) => {
    for (const route of ["/auth/login", "/auth/register", "/auth/forgot-password"]) {
      await page.goto(route, { waitUntil: "networkidle" });
      for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.waitForTimeout(120);
        const check = await page.evaluate(() => ({
          overflowPx: document.documentElement.scrollWidth - window.innerWidth,
          h1Count: document.querySelectorAll("h1").length,
        }));
        expect(check.overflowPx, `${route} @ ${vp.name}`).toBeLessThanOrEqual(0);
        expect(check.h1Count, `${route} @ ${vp.name} H1`).toBe(1);
      }
    }
  });

  test("Applicant portal has zero overflow across all 6 viewports and ProductDetailModal traps/restores focus", async ({ page }) => {
    await loginViaUI(page, applicantEmail, applicantPassword);

    for (const route of [
      "/dashboard",
      "/dashboard/profile",
      "/dashboard/products",
      "/applications",
      "/applications/new",
      `/applications/${createdAppId}`,
    ]) {
      await page.goto(route, { waitUntil: "networkidle" });
      await page.waitForTimeout(200);
      for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.waitForTimeout(100);
        const overflowPx = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth
        );
        expect(overflowPx, `${route} @ ${vp.name}`).toBeLessThanOrEqual(0);
      }
    }

    // Modal focus trap & focus restoration test on /dashboard/products
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto("/dashboard/products", { waitUntil: "networkidle" });
    const triggerBtn = page.getByRole("button", { name: /Details & EMI/i }).first();
    await triggerBtn.focus();
    await triggerBtn.click();

    const modal = page.getByRole("dialog");
    await expect(modal).toBeVisible();
    await expect(page.getByRole("button", { name: "Close product details" })).toBeFocused();

    // Tabbing wraps cleanly inside dialog
    for (let i = 0; i < 15; i++) {
      await page.keyboard.press("Tab");
      const insideModal = await page.evaluate(() => {
        const dialog = document.querySelector('[role="dialog"]');
        return Boolean(dialog && dialog.contains(document.activeElement));
      });
      expect(insideModal).toBe(true);
    }

    await page.keyboard.press("Escape");
    await expect(modal).toBeHidden();
    await expect(triggerBtn).toBeFocused();
  });

  test("Officer portal has zero overflow across 6 viewports and stacked financial comparison cards on 360px", async ({ page }) => {
    await loginViaUI(page, officerEmail, officerPassword);

    for (const route of [
      "/officer",
      "/officer/applications",
      `/officer/applications/${createdAppId}`,
    ]) {
      await page.goto(route, { waitUntil: "networkidle" });
      await page.waitForTimeout(200);
      for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.waitForTimeout(100);
        const overflowPx = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth
        );
        expect(overflowPx, `${route} @ ${vp.name}`).toBeLessThanOrEqual(0);
      }
    }

    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(`/officer/applications/${createdAppId}`, { waitUntil: "networkidle" });
    await expect(page.getByText("Monthly Net Income").first()).toBeVisible();
  });

  test("Admin portal has zero overflow across 6 viewports, labeled product inputs, mobile cards, and destructive confirmations", async ({ page }) => {
    await loginViaUI(page, adminEmail, adminPassword);

    for (const route of [
      "/admin",
      "/admin/applications",
      "/admin/officers",
      "/admin/products",
      "/admin/products/prod-pl-standard",
      "/admin/audit-logs",
    ]) {
      await page.goto(route, { waitUntil: "networkidle" });
      await page.waitForTimeout(200);
      for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.waitForTimeout(100);
        const check = await page.evaluate(() => ({
          overflowPx: document.documentElement.scrollWidth - window.innerWidth,
          h1Count: document.querySelectorAll("h1").length,
          unlabeledInputs: Array.from(
            document.querySelectorAll("input:not([type='hidden'])")
          ).filter((el) => {
            const s = window.getComputedStyle(el);
            if (s.display === "none" || s.visibility === "hidden") return false;
            const id = el.getAttribute("id");
            const hasFor = id ? Boolean(document.querySelector(`label[for="${CSS.escape(id)}"]`)) : false;
            const hasWrap = Boolean(el.closest("label"));
            const hasAria = Boolean(el.getAttribute("aria-label") || el.getAttribute("aria-labelledby"));
            return !hasFor && !hasWrap && !hasAria;
          }).length,
        }));
        expect(check.overflowPx, `${route} @ ${vp.name}`).toBeLessThanOrEqual(0);
        expect(check.h1Count, `${route} @ ${vp.name} H1`).toBe(1);
        expect(check.unlabeledInputs, `${route} @ ${vp.name} unlabeled inputs`).toBe(0);
      }
    }

    // Mobile cards + confirmation dialog before Officer deactivation
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto("/admin/officers", { waitUntil: "networkidle" });
    const candidateRow = page.locator("div.md\\:hidden > div", { hasText: secondOfficerEmail });
    await expect(candidateRow).toBeVisible();
    await expect(candidateRow).toContainText("Deactivate Candidate");
    await candidateRow.getByRole("button", { name: "Deactivate" }).click();

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("immediately revoke all active database sessions");
    await dialog.getByRole("button", { name: "Keep Officer Active" }).click();
    await expect(dialog).toBeHidden();
    await expect(candidateRow).toContainText("Active");

    await candidateRow.getByRole("button", { name: "Deactivate" }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Deactivate & Revoke Sessions" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("status")).toContainText("deactivated and active sessions revoked");

    // Confirmation dialog before Document Requirement deletion
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto("/admin/products/prod-pl-standard", { waitUntil: "networkidle" });
    const reqRow = page.locator("div", { hasText: "Phase 7 Disposable Requirement" }).filter({
      has: page.getByRole("button", { name: "Delete" }),
    }).last();
    await reqRow.getByRole("button", { name: "Delete" }).click();

    const docDialog = page.getByRole("dialog");
    await expect(docDialog).toBeVisible();
    await docDialog.getByRole("button", { name: "Cancel" }).click();
    await expect(docDialog).toBeHidden();
    await expect(page.getByText("Phase 7 Disposable Requirement")).toBeVisible();

    await reqRow.getByRole("button", { name: "Delete" }).click();
    await docDialog.getByRole("button", { name: "Delete Requirement" }).click();
    await expect(docDialog).toBeHidden();
    await expect(page.getByText("Unused document requirement deleted.")).toBeVisible();
  });

  test("PWA manifest, branded icons, offline fallback, and strict private-cache exclusion", async ({ page }) => {
    const manifestRes = await page.request.get("/manifest.webmanifest");
    expect(manifestRes.status()).toBe(200);
    const manifestJson = await manifestRes.json();
    expect(manifestJson.name).toContain("CrediGuide AI");
    expect(manifestJson.short_name).toBe("CrediGuide AI");
    expect(manifestJson.display).toBe("standalone");
    expect(manifestJson.icons.length).toBeGreaterThanOrEqual(2);

    for (const icon of manifestJson.icons) {
      const iconRes = await page.request.get(icon.src);
      expect(iconRes.status()).toBe(200);
      expect(iconRes.headers()["content-type"]).toContain("image/png");
    }

    const offlineRes = await page.request.get("/offline");
    expect(offlineRes.status()).toBe(200);

    // Register SW on '/' and verify authenticated API/portal paths never enter CacheStorage
    await page.goto("/", { waitUntil: "networkidle" });
    await page.evaluate(async () => {
      if ("serviceWorker" in navigator) {
        await navigator.serviceWorker.ready;
      }
    });

    await loginViaUI(page, applicantEmail, applicantPassword);
    await page.goto("/dashboard", { waitUntil: "networkidle" });
    await page.evaluate(async () => {
      await fetch("/api/applicant/dashboard", { credentials: "include" });
      await fetch("/api/auth/me", { credentials: "include" });
    });

    const cachedUrls = await page.evaluate(async () => {
      const names = await caches.keys();
      const urls: string[] = [];
      for (const name of names) {
        const cache = await caches.open(name);
        const reqs = await cache.keys();
        for (const r of reqs) {
          urls.push(new URL(r.url).pathname);
        }
      }
      return urls;
    });

    for (const cachedPath of cachedUrls) {
      expect(cachedPath.startsWith("/api/")).toBe(false);
      expect(cachedPath.startsWith("/dashboard")).toBe(false);
      expect(cachedPath.startsWith("/applications")).toBe(false);
      expect(cachedPath.startsWith("/officer")).toBe(false);
      expect(cachedPath.startsWith("/admin")).toBe(false);
      expect(cachedPath.startsWith("/auth")).toBe(false);
    }
  });
});
