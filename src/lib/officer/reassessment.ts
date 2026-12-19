import { z } from "zod";
import { ApplicationStatus, Prisma } from "@/generated/prisma/client";
import { resolveApplicantAge } from "@/lib/applicant/applications";
import { toFinancialNumber, toRequiredFinancialNumber } from "@/lib/financial";
import { formatCurrencyINR } from "@/lib/utils";
import {
  detectPolicyRuleConflicts,
  formatRuleThresholdSummary,
} from "@/services/eligibility/policy-rules";
import type { EligibilityRuleData } from "@/services/data/types";
import type { ApplicantProfile, EmploymentType } from "@/types/domain";

export const OFFICER_REASSESSABLE_STATUSES = [
  ApplicationStatus.SUBMITTED,
  ApplicationStatus.UNDER_REVIEW,
  ApplicationStatus.DOCUMENTS_REQUIRED,
  ApplicationStatus.CONDITIONALLY_ELIGIBLE,
  ApplicationStatus.RECOMMENDED,
] as const;

export function canOfficerReassessStatus(status: ApplicationStatus): boolean {
  return (OFFICER_REASSESSABLE_STATUSES as readonly ApplicationStatus[]).includes(status);
}

const VERIFIED_EMPLOYMENT_TYPES = [
  "SALARIED",
  "SELF_EMPLOYED",
  "SELF_EMPLOYED_PROFESSIONAL",
  "SELF_EMPLOYED_BUSINESS",
] as const;

const nullableTrimmedText = (maxLen: number) =>
  z.preprocess((val) => {
    if (val === undefined) return undefined;
    if (val === null) return null;
    if (typeof val === "string") {
      const trimmed = val.trim();
      return trimmed === "" ? null : trimmed;
    }
    return val;
  }, z.string().max(maxLen).nullable().optional());

export const OfficerFinancialVerificationSchema = z
  .object({
    verifiedMonthlyNetIncome: z
      .number()
      .finite("Verified monthly net income must be a valid finite number.")
      .positive("Verified monthly net income must be greater than zero.")
      .max(100_000_000, "Verified monthly net income exceeds maximum ceiling.")
      .nullable()
      .optional(),
    verifiedExistingMonthlyEmi: z
      .number()
      .finite("Verified existing monthly EMI must be a valid finite number.")
      .min(0, "Verified existing monthly EMI cannot be negative.")
      .max(100_000_000, "Verified existing monthly EMI exceeds maximum ceiling.")
      .nullable()
      .optional(),
    verifiedCreditScore: z
      .number()
      .int("Verified credit score must be a whole number.")
      .min(300, "Verified credit score must be at least 300.")
      .max(900, "Verified credit score cannot exceed 900.")
      .nullable()
      .optional(),
    verifiedEmploymentType: z
      .enum(VERIFIED_EMPLOYMENT_TYPES)
      .nullable()
      .optional(),
    verifiedEmployerName: nullableTrimmedText(150),
    verifiedWorkExperienceYears: z
      .number()
      .finite("Verified work experience must be a valid finite number.")
      .min(0, "Verified work experience cannot be negative.")
      .max(70, "Verified work experience cannot exceed 70 years.")
      .nullable()
      .optional(),
    verificationReason: z
      .string()
      .trim()
      .min(5, "Verification reason must be at least 5 characters.")
      .max(1000, "Verification reason cannot exceed 1000 characters."),
  })
  .strict()
  .refine(
    (data) =>
      (data.verifiedMonthlyNetIncome !== undefined &&
        data.verifiedMonthlyNetIncome !== null) ||
      (data.verifiedExistingMonthlyEmi !== undefined &&
        data.verifiedExistingMonthlyEmi !== null) ||
      (data.verifiedCreditScore !== undefined && data.verifiedCreditScore !== null) ||
      (data.verifiedEmploymentType !== undefined &&
        data.verifiedEmploymentType !== null) ||
      (data.verifiedEmployerName !== undefined && data.verifiedEmployerName !== null) ||
      (data.verifiedWorkExperienceYears !== undefined &&
        data.verifiedWorkExperienceYears !== null),
    {
      message:
        "At least one verified financial or employment value must be provided.",
    }
  );

export type OfficerFinancialVerificationInput = z.infer<
  typeof OfficerFinancialVerificationSchema
>;

export const OfficerReassessSchema = z
  .object({
    reassessmentReason: z
      .string()
      .trim()
      .min(5, "Reassessment reason must be at least 5 characters.")
      .max(1000, "Reassessment reason cannot exceed 1000 characters."),
  })
  .strict();

export type OfficerReassessInput = z.infer<typeof OfficerReassessSchema>;

export interface VerifiedFinancialSnapshot {
  id: string;
  verifiedMonthlyNetIncome: Prisma.Decimal | number | string | null;
  verifiedExistingMonthlyEmi: Prisma.Decimal | number | string | null;
  verifiedCreditScore: number | null;
  verifiedEmploymentType: string | null;
  verifiedEmployerName: string | null;
  verifiedWorkExperienceYears: number | null;
}

export interface DeclaredApplicantSnapshot {
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  age: number | null;
  dateOfBirth: Date | null;
  employmentType: string;
  employerName: string | null;
  workExperienceYears: number | null;
  monthlyNetIncome: Prisma.Decimal | number | string;
  existingMonthlyEmi: Prisma.Decimal | number | string;
  creditScore: number | null;
  city: string | null;
  state: string | null;
  pincode: string | null;
  residenceType: string | null;
}

/**
 * Merges active officer-verified overrides cleanly on top of applicant-declared
 * values for deterministic reassessment without mutating the Applicant profile.
 */
export function resolveEffectiveApplicantProfile(
  declared: DeclaredApplicantSnapshot,
  activeVerification: VerifiedFinancialSnapshot | null | undefined
): {
  profile: ApplicantProfile;
  usedVerifiedFields: string[];
} {
  const usedVerifiedFields: string[] = [];

  const declaredIncome = toRequiredFinancialNumber(
    declared.monthlyNetIncome,
    "monthlyNetIncome"
  );
  const verifiedIncome = toFinancialNumber(
    activeVerification?.verifiedMonthlyNetIncome
  );
  if (verifiedIncome !== undefined && verifiedIncome !== null) {
    usedVerifiedFields.push("monthlyNetIncome");
  }

  const declaredEmi = toRequiredFinancialNumber(
    declared.existingMonthlyEmi,
    "existingMonthlyEmi"
  );
  const verifiedEmi = toFinancialNumber(
    activeVerification?.verifiedExistingMonthlyEmi
  );
  if (verifiedEmi !== undefined && verifiedEmi !== null) {
    usedVerifiedFields.push("existingMonthlyEmi");
  }

  let effectiveCreditScore = declared.creditScore ?? undefined;
  if (
    activeVerification?.verifiedCreditScore !== undefined &&
    activeVerification?.verifiedCreditScore !== null
  ) {
    effectiveCreditScore = activeVerification.verifiedCreditScore;
    usedVerifiedFields.push("creditScore");
  }

  let effectiveEmploymentType = declared.employmentType;
  if (
    activeVerification?.verifiedEmploymentType !== undefined &&
    activeVerification?.verifiedEmploymentType !== null
  ) {
    effectiveEmploymentType = activeVerification.verifiedEmploymentType;
    usedVerifiedFields.push("employmentType");
  }

  let effectiveEmployerName = declared.employerName ?? undefined;
  if (
    activeVerification?.verifiedEmployerName !== undefined &&
    activeVerification?.verifiedEmployerName !== null
  ) {
    effectiveEmployerName = activeVerification.verifiedEmployerName;
    usedVerifiedFields.push("employerName");
  }

  let effectiveWorkExperience = declared.workExperienceYears ?? undefined;
  if (
    activeVerification?.verifiedWorkExperienceYears !== undefined &&
    activeVerification?.verifiedWorkExperienceYears !== null
  ) {
    effectiveWorkExperience = activeVerification.verifiedWorkExperienceYears;
    usedVerifiedFields.push("workExperienceYears");
  }

  const age = resolveApplicantAge(declared) ?? 0;

  return {
    profile: {
      firstName: declared.firstName,
      lastName: declared.lastName,
      email: declared.email,
      phone: declared.phone ?? undefined,
      age,
      dateOfBirth: declared.dateOfBirth
        ? declared.dateOfBirth.toISOString().slice(0, 10)
        : undefined,
      employmentType: effectiveEmploymentType as EmploymentType,
      employerName: effectiveEmployerName,
      monthlyNetIncome: verifiedIncome ?? declaredIncome,
      existingMonthlyEmi: verifiedEmi ?? declaredEmi,
      creditScore: effectiveCreditScore,
      city: declared.city ?? undefined,
      state: declared.state ?? undefined,
      pincode: declared.pincode ?? undefined,
      residenceType:
        (declared.residenceType as ApplicantProfile["residenceType"]) ?? undefined,
      workExperienceYears: effectiveWorkExperience,
    },
    usedVerifiedFields,
  };
}

export interface StalenessAssessmentSnapshot {
  id: string;
  requestedAmount: Prisma.Decimal | number | string;
  requestedTenureMonths: number;
  indicativeInterestRate: Prisma.Decimal | number | string | null;
  financialVerificationId?: string | null;
  createdAt: Date;
  criteria: Array<{
    ruleId: string | null;
    criterionName: string;
    criterionCategory: string;
    actualValue: string;
    expectedValue: string;
    isMandatory: boolean;
  }>;
}

export interface AssessmentStalenessResult {
  isStale: boolean;
  reasons: string[];
  checkedAt: string;
}

/**
 * Deterministically inspects whether the latest persisted assessment is potentially
 * stale relative to current effective borrower data, active financial verifications,
 * loan terms, product configuration, or active admin eligibility policies.
 * Never triggers automatic reassessment and never mutates historical snapshots.
 */
export function detectAssessmentStaleness(params: {
  latestAssessment: StalenessAssessmentSnapshot | null | undefined;
  applicant: DeclaredApplicantSnapshot;
  activeVerification: VerifiedFinancialSnapshot | null | undefined;
  applicationRequestedAmount: Prisma.Decimal | number | string;
  applicationRequestedTenureMonths: number;
  product: {
    id: string;
    isActive: boolean;
    minAmount: Prisma.Decimal | number | string;
    maxAmount: Prisma.Decimal | number | string;
    minTenureMonths: number;
    maxTenureMonths: number;
    minInterestRate: Prisma.Decimal | number | string;
    rules: Array<{
      id: string;
      productId: string;
      ruleCode: string;
      name: string;
      description: string;
      category: string;
      operator: string;
      thresholdValue: string;
      weight: number;
      isMandatory: boolean;
      errorMessage: string;
      isActive: boolean;
    }>;
  };
}): AssessmentStalenessResult {
  const checkedAt = new Date().toISOString();
  const latest = params.latestAssessment;

  if (!latest) {
    return {
      isStale: true,
      reasons: ["No eligibility assessment is linked to this application yet."],
      checkedAt,
    };
  }

  const reasons: string[] = [];

  // 1. Active officer financial verification change
  const currentVerificationId = params.activeVerification?.id ?? null;
  const assessedVerificationId = latest.financialVerificationId ?? null;
  if (currentVerificationId !== assessedVerificationId) {
    reasons.push(
      currentVerificationId
        ? "New officer-verified financial information has been recorded since the last assessment."
        : "Active officer financial verification pointer differs from the last assessment."
    );
  }

  // 2. Loan request parameters change
  const currentReqAmount = toRequiredFinancialNumber(
    params.applicationRequestedAmount,
    "requestedAmount"
  );
  const assessedReqAmount = toRequiredFinancialNumber(
    latest.requestedAmount,
    "assessedRequestedAmount"
  );
  if (
    Math.abs(currentReqAmount - assessedReqAmount) > 0.01 ||
    params.applicationRequestedTenureMonths !== latest.requestedTenureMonths
  ) {
    reasons.push(
      "Application requested loan amount or tenure differs from the last assessment."
    );
  }

  // 3. Loan product status or pricing/bounds changes
  if (!params.product.isActive) {
    reasons.push(
      "Loan product has been marked inactive since the last assessment."
    );
  }

  const currentMinRate = toRequiredFinancialNumber(
    params.product.minInterestRate,
    "minInterestRate"
  );
  const assessedRate = toFinancialNumber(latest.indicativeInterestRate);
  if (
    assessedRate !== null &&
    assessedRate !== undefined &&
    Math.abs(currentMinRate - assessedRate) > 0.001
  ) {
    reasons.push(
      `Product minimum interest rate changed (${assessedRate.toFixed(2)}% -> ${currentMinRate.toFixed(2)}%).`
    );
  }

  const productMinAmount = toRequiredFinancialNumber(
    params.product.minAmount,
    "productMinAmount"
  );
  const productMaxAmount = toRequiredFinancialNumber(
    params.product.maxAmount,
    "productMaxAmount"
  );
  const limitCriterion = latest.criteria.find(
    (c) => c.criterionCategory === "LOAN_AMOUNT" || c.criterionName.includes("Product Limits")
  );
  if (limitCriterion) {
    const expectedBounds = `${formatCurrencyINR(productMinAmount)} to ${formatCurrencyINR(productMaxAmount)}`;
    if (limitCriterion.expectedValue !== expectedBounds) {
      reasons.push(
        "Loan product minimum or maximum amount limits changed since the last assessment."
      );
    }
  }

  // 4. Effective borrower financial/profile changes (only underwriting-relevant fields)
  const { profile: effective } = resolveEffectiveApplicantProfile(
    params.applicant,
    params.activeVerification
  );

  // Only flag profile drift if effective inputs already match verification snapshot pointer
  // (when verification IDs already differ, reason #1 already surfaced it cleanly).
  if (currentVerificationId === assessedVerificationId) {
    const ageCrit = latest.criteria.find((c) => c.criterionCategory === "AGE");
    if (ageCrit && ageCrit.actualValue !== `${effective.age} years`) {
      reasons.push("Applicant age changed since the last assessment.");
    }

    const incomeCrit = latest.criteria.find((c) => c.criterionCategory === "INCOME");
    if (
      incomeCrit &&
      incomeCrit.actualValue !== formatCurrencyINR(effective.monthlyNetIncome)
    ) {
      reasons.push(
        "Monthly net income changed relative to the last assessment snapshot."
      );
    }

    const existingFoirCrit = latest.criteria.find(
      (c) =>
        c.criterionCategory === "FOIR" ||
        c.criterionName === "Existing Debt Burden (Existing FOIR)"
    );
    if (existingFoirCrit) {
      const expectedEmiFragment = `(${formatCurrencyINR(effective.existingMonthlyEmi)} / month)`;
      if (!existingFoirCrit.actualValue.includes(expectedEmiFragment)) {
        reasons.push(
          "Existing monthly EMI changed relative to the last assessment snapshot."
        );
      }
    }

    const creditCrit = latest.criteria.find(
      (c) => c.criterionCategory === "CREDIT_SCORE"
    );
    if (creditCrit) {
      const expectedCreditStr =
        effective.creditScore !== undefined
          ? `${effective.creditScore}`
          : "Not provided";
      if (creditCrit.actualValue !== expectedCreditStr) {
        reasons.push(
          "Applicant credit bureau score changed relative to the last assessment snapshot."
        );
      }
    }

    const empCrit = latest.criteria.find(
      (c) => c.criterionCategory === "EMPLOYMENT"
    );
    if (empCrit && empCrit.actualValue !== effective.employmentType) {
      reasons.push(
        "Applicant employment type changed relative to the last assessment snapshot."
      );
    }
  }

  // 5. Active admin-configured EligibilityRule policy changes
  const rulesData: EligibilityRuleData[] = params.product.rules.map((r) => ({
    id: r.id,
    productId: r.productId,
    ruleCode: r.ruleCode,
    name: r.name,
    description: r.description,
    category: r.category,
    operator: r.operator,
    thresholdValue: r.thresholdValue,
    weight: r.weight,
    isMandatory: r.isMandatory,
    errorMessage: r.errorMessage,
    isActive: r.isActive,
  }));

  const conflictAnalysis = detectPolicyRuleConflicts(rulesData);
  if (!conflictAnalysis.isValid) {
    reasons.push(
      `Current product eligibility policy has configuration errors: ${conflictAnalysis.errors.join(" ")}`
    );
  } else {
    // Compare active rule criteria against snapshot (exclude FOIR_TOTAL advisory duplicate)
    const snapshotRuleCriteria = latest.criteria.filter(
      (c) => c.ruleId !== null && c.criterionCategory !== "FOIR_TOTAL"
    );

    if (snapshotRuleCriteria.length !== conflictAnalysis.ruleMap.size) {
      reasons.push(
        "Active eligibility rules were added, activated, or deactivated since the last assessment."
      );
    } else {
      for (const entry of conflictAnalysis.ruleMap.values()) {
        const matchedSnap = snapshotRuleCriteria.find(
          (c) => c.ruleId === entry.rule.id
        );
        if (!matchedSnap) {
          reasons.push(
            `Active rule '${entry.rule.ruleCode}' differs from the policy snapshot used in the last assessment.`
          );
          break;
        }
        const expectedSuffix = `[${formatRuleThresholdSummary(
          entry.validation,
          entry.rule.weight,
          entry.rule.isMandatory
        )}]`;
        if (!matchedSnap.expectedValue.includes(expectedSuffix)) {
          reasons.push(
            `Eligibility rule '${entry.rule.ruleCode}' threshold, operator, weight, or mandatory setting changed since the last assessment.`
          );
          break;
        }
      }
    }
  }

  return {
    isStale: reasons.length > 0,
    reasons,
    checkedAt,
  };
}
