import crypto from "node:crypto";
import { z } from "zod";
import { ApplicationStatus, Prisma } from "@/generated/prisma/client";
import { toFinancialNumber, toRequiredFinancialNumber } from "@/lib/financial";
import {
  calculateProfileCompletion,
  deriveAgeFromDateOfBirth,
  ProfileCompletionInput,
} from "@/lib/applicant/profile";
import { isDocumentRequirementApplicable } from "@/lib/applicant/documents";
import {
  calculateExistingFoir,
  calculateReducingBalanceEmi,
  calculateTotalFoir,
} from "@/services/eligibility/financial-math";
import {
  ApplicantProfile,
  DeterministicAssessmentResponse,
} from "@/types/domain";

const APP_NUMBER_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

const nullablePurposeSchema = z.preprocess(
  (val) => {
    if (val === undefined) return undefined;
    if (val === null) return null;
    if (typeof val === "string") {
      const trimmed = val.trim();
      return trimmed === "" ? null : trimmed;
    }
    return val;
  },
  z
    .string()
    .min(3, "Loan purpose must be at least 3 characters long.")
    .max(200, "Loan purpose must not exceed 200 characters.")
    .nullable()
    .optional()
);

/**
 * Strict schema for creating a DRAFT loan application.
 * Rejects any client-supplied status, applicantId, assignedOfficerId, assessmentId, or approval fields.
 */
export const CreateApplicationSchema = z
  .object({
    productCode: z
      .string()
      .trim()
      .min(1, "Product code is required.")
      .max(64, "Product code is too long.")
      .optional(),
    productId: z
      .string()
      .trim()
      .min(1, "Product ID is required.")
      .max(64, "Product ID is too long.")
      .optional(),
    requestedAmount: z
      .number()
      .finite("Requested loan amount must be a valid finite number.")
      .positive("Requested loan amount must be greater than zero.")
      .max(100000000, "Requested loan amount exceeds maximum limit."),
    requestedTenureMonths: z
      .number()
      .int("Requested tenure must be a whole number of months.")
      .min(1, "Requested tenure must be at least 1 month.")
      .max(360, "Requested tenure cannot exceed 360 months."),
    purpose: nullablePurposeSchema,
  })
  .strict()
  .refine((data) => Boolean(data.productCode || data.productId), {
    message: "Either productCode or productId must be provided.",
    path: ["productCode"],
  });

export type CreateApplicationInput = z.infer<typeof CreateApplicationSchema>;

/**
 * Strict schema for updating a DRAFT loan application.
 * Rejects any client-supplied status, applicantId, assignedOfficerId, assessmentId, or approval fields.
 */
export const UpdateApplicationSchema = z
  .object({
    productCode: z
      .string()
      .trim()
      .min(1, "Product code cannot be empty.")
      .max(64, "Product code is too long.")
      .optional(),
    productId: z
      .string()
      .trim()
      .min(1, "Product ID cannot be empty.")
      .max(64, "Product ID is too long.")
      .optional(),
    requestedAmount: z
      .number()
      .finite("Requested loan amount must be a valid finite number.")
      .positive("Requested loan amount must be greater than zero.")
      .max(100000000, "Requested loan amount exceeds maximum limit.")
      .optional(),
    requestedTenureMonths: z
      .number()
      .int("Requested tenure must be a whole number of months.")
      .min(1, "Requested tenure must be at least 1 month.")
      .max(360, "Requested tenure cannot exceed 360 months.")
      .optional(),
    purpose: nullablePurposeSchema,
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one application field must be provided for update.",
  });

export type UpdateApplicationInput = z.infer<typeof UpdateApplicationSchema>;

export const WithdrawApplicationSchema = z
  .object({
    reason: z.preprocess(
      (val) => {
        if (val === undefined) return undefined;
        if (val === null) return null;
        if (typeof val === "string") {
          const trimmed = val.trim();
          return trimmed === "" ? null : trimmed;
        }
        return val;
      },
      z
        .string()
        .min(3, "Withdrawal reason must be at least 3 characters.")
        .max(300, "Withdrawal reason must not exceed 300 characters.")
        .nullable()
        .optional()
    ),
  })
  .strict();

/**
 * Active in-progress statuses that prevent duplicate submissions for the same product.
 */
export const ACTIVE_APPLICATION_STATUSES: readonly ApplicationStatus[] = [
  ApplicationStatus.SUBMITTED,
  ApplicationStatus.UNDER_REVIEW,
  ApplicationStatus.DOCUMENTS_REQUIRED,
  ApplicationStatus.CONDITIONALLY_ELIGIBLE,
  ApplicationStatus.RECOMMENDED,
];

/**
 * Statuses that an applicant is permitted to withdraw in Phase 4C.
 */
export const APPLICANT_WITHDRAWABLE_STATUSES: readonly ApplicationStatus[] = [
  ApplicationStatus.DRAFT,
  ApplicationStatus.SUBMITTED,
];

/**
 * Authoritative application lifecycle state machine transitions.
 */
export const ALLOWED_APPLICATION_TRANSITIONS: Record<
  ApplicationStatus,
  readonly ApplicationStatus[]
> = {
  [ApplicationStatus.DRAFT]: [
    ApplicationStatus.SUBMITTED,
    ApplicationStatus.WITHDRAWN,
  ],
  [ApplicationStatus.SUBMITTED]: [
    ApplicationStatus.UNDER_REVIEW,
    ApplicationStatus.DOCUMENTS_REQUIRED,
    ApplicationStatus.WITHDRAWN,
  ],
  [ApplicationStatus.UNDER_REVIEW]: [
    ApplicationStatus.DOCUMENTS_REQUIRED,
    ApplicationStatus.CONDITIONALLY_ELIGIBLE,
    ApplicationStatus.RECOMMENDED,
    ApplicationStatus.APPROVED,
    ApplicationStatus.REJECTED,
  ],
  [ApplicationStatus.DOCUMENTS_REQUIRED]: [
    ApplicationStatus.UNDER_REVIEW,
    ApplicationStatus.SUBMITTED,
    ApplicationStatus.WITHDRAWN,
    ApplicationStatus.REJECTED,
  ],
  [ApplicationStatus.CONDITIONALLY_ELIGIBLE]: [
    ApplicationStatus.RECOMMENDED,
    ApplicationStatus.APPROVED,
    ApplicationStatus.REJECTED,
    ApplicationStatus.WITHDRAWN,
  ],
  [ApplicationStatus.RECOMMENDED]: [
    ApplicationStatus.APPROVED,
    ApplicationStatus.REJECTED,
  ],
  [ApplicationStatus.APPROVED]: [ApplicationStatus.DISBURSED],
  [ApplicationStatus.REJECTED]: [],
  [ApplicationStatus.DISBURSED]: [],
  [ApplicationStatus.WITHDRAWN]: [],
};

export function canTransitionApplicationStatus(
  fromStatus: ApplicationStatus,
  toStatus: ApplicationStatus
): boolean {
  const allowed = ALLOWED_APPLICATION_TRANSITIONS[fromStatus];
  return Array.isArray(allowed) ? allowed.includes(toStatus) : false;
}

export function canApplicantWithdrawStatus(status: ApplicationStatus): boolean {
  return (
    APPLICANT_WITHDRAWABLE_STATUSES.includes(status) &&
    canTransitionApplicationStatus(status, ApplicationStatus.WITHDRAWN)
  );
}

/**
 * Generates a collision-safe application reference number in `CG-APP-YYYYMM-XXXX` format.
 */
export function generateApplicationNumber(referenceDate: Date = new Date()): string {
  const year = referenceDate.getUTCFullYear();
  const month = String(referenceDate.getUTCMonth() + 1).padStart(2, "0");
  let suffix = "";
  for (let i = 0; i < 4; i++) {
    const idx = crypto.randomInt(0, APP_NUMBER_ALPHABET.length);
    suffix += APP_NUMBER_ALPHABET[idx];
  }
  return `CG-APP-${year}${month}-${suffix}`;
}

export interface ProductLimitBounds {
  minAmount: Prisma.Decimal | number;
  maxAmount: Prisma.Decimal | number;
  minTenureMonths: number;
  maxTenureMonths: number;
  isActive: boolean;
}

export function validateLoanParametersAgainstProduct(params: {
  requestedAmount: number;
  requestedTenureMonths: number;
  product: ProductLimitBounds;
}):
  | { isValid: true }
  | {
      isValid: false;
      errors: { requestedAmount?: string; requestedTenureMonths?: string };
      message: string;
    } {
  const { requestedAmount, requestedTenureMonths, product } = params;
  const minAmount = toRequiredFinancialNumber(product.minAmount, "minAmount");
  const maxAmount = toRequiredFinancialNumber(product.maxAmount, "maxAmount");
  const errors: { requestedAmount?: string; requestedTenureMonths?: string } = {};

  if (!Number.isFinite(requestedAmount) || requestedAmount <= 0) {
    errors.requestedAmount = "Requested loan amount must be greater than zero.";
  } else if (requestedAmount < minAmount || requestedAmount > maxAmount) {
    errors.requestedAmount = `Requested amount must be between ₹${minAmount.toLocaleString("en-IN")} and ₹${maxAmount.toLocaleString("en-IN")} for this product.`;
  }

  if (
    !Number.isFinite(requestedTenureMonths) ||
    !Number.isInteger(requestedTenureMonths) ||
    requestedTenureMonths <= 0
  ) {
    errors.requestedTenureMonths = "Requested tenure must be a whole number of months.";
  } else if (
    requestedTenureMonths < product.minTenureMonths ||
    requestedTenureMonths > product.maxTenureMonths
  ) {
    errors.requestedTenureMonths = `Requested tenure must be between ${product.minTenureMonths} and ${product.maxTenureMonths} months for this product.`;
  }

  if (Object.keys(errors).length > 0) {
    return {
      isValid: false,
      errors,
      message:
        errors.requestedAmount ||
        errors.requestedTenureMonths ||
        "Loan parameters are outside product limits.",
    };
  }

  return { isValid: true };
}

export function resolveApplicantAge(applicant: {
  age: number | null;
  dateOfBirth: Date | null;
}): number | null {
  if (typeof applicant.age === "number" && applicant.age > 0) {
    return applicant.age;
  }
  if (applicant.dateOfBirth instanceof Date && !Number.isNaN(applicant.dateOfBirth.getTime())) {
    return deriveAgeFromDateOfBirth(applicant.dateOfBirth);
  }
  return null;
}

export interface SubmissionReadinessInput {
  applicant: ProfileCompletionInput & {
    existingMonthlyEmi: unknown;
    creditScore: number | null;
    workExperienceYears: number | null;
  };
  product: ProductLimitBounds & { id: string; name: string };
  requestedAmount: number;
  requestedTenureMonths: number;
  documentRequirements: Array<{
    id: string;
    documentType: string;
    name: string;
    isMandatory: boolean;
    employmentType: string | null;
  }>;
  activeDocuments: Array<{
    id: string;
    requirementId: string | null;
    deletedAt: Date | null;
  }>;
}

export interface SubmissionReadinessResult {
  isReady: boolean;
  missingProfileFields: string[];
  missingDocuments: Array<{ id: string; name: string; documentType: string }>;
  parameterErrors: { requestedAmount?: string; requestedTenureMonths?: string };
  productInactive: boolean;
}

export function checkApplicationSubmissionReadiness(
  input: SubmissionReadinessInput
): SubmissionReadinessResult {
  const profileCompletion = calculateProfileCompletion(input.applicant);
  const resolvedAge = resolveApplicantAge(input.applicant);
  const missingProfileFields = [...profileCompletion.missingFields];

  if (
    (resolvedAge === null || resolvedAge < 18 || resolvedAge > 100) &&
    !missingProfileFields.includes("Age / Date of Birth")
  ) {
    missingProfileFields.push("Age / Date of Birth");
  }

  const paramCheck = validateLoanParametersAgainstProduct({
    requestedAmount: input.requestedAmount,
    requestedTenureMonths: input.requestedTenureMonths,
    product: input.product,
  });

  const applicableMandatoryReqs = input.documentRequirements.filter(
    (req) =>
      req.isMandatory &&
      isDocumentRequirementApplicable(req.employmentType, input.applicant.employmentType)
  );

  const uploadedRequirementIds = new Set(
    input.activeDocuments
      .filter((doc) => doc.deletedAt === null && Boolean(doc.requirementId))
      .map((doc) => doc.requirementId as string)
  );

  const missingDocuments = applicableMandatoryReqs
    .filter((req) => !uploadedRequirementIds.has(req.id))
    .map((req) => ({
      id: req.id,
      name: req.name,
      documentType: req.documentType,
    }));

  const productInactive = !input.product.isActive;
  const parameterErrors = paramCheck.isValid ? {} : paramCheck.errors;

  const isReady =
    !productInactive &&
    missingProfileFields.length === 0 &&
    missingDocuments.length === 0 &&
    paramCheck.isValid;

  return {
    isReady,
    missingProfileFields,
    missingDocuments,
    parameterErrors,
    productInactive,
  };
}

/**
 * Converts an `Applicant` DB record into the `ApplicantProfile` contract required by `evaluateLoanEligibility()`.
 */
export function toEngineApplicantProfile(applicant: {
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  age: number | null;
  dateOfBirth: Date | null;
  employmentType: string;
  employerName: string | null;
  monthlyNetIncome: Prisma.Decimal | number | string;
  existingMonthlyEmi: Prisma.Decimal | number | string;
  creditScore: number | null;
  city: string | null;
  state: string | null;
  pincode: string | null;
  residenceType: string | null;
  workExperienceYears: number | null;
}): ApplicantProfile {
  const age = resolveApplicantAge(applicant) ?? 0;
  return {
    firstName: applicant.firstName,
    lastName: applicant.lastName,
    email: applicant.email,
    phone: applicant.phone ?? undefined,
    age,
    dateOfBirth: applicant.dateOfBirth
      ? applicant.dateOfBirth.toISOString().slice(0, 10)
      : undefined,
    employmentType: applicant.employmentType as ApplicantProfile["employmentType"],
    employerName: applicant.employerName ?? undefined,
    monthlyNetIncome: toRequiredFinancialNumber(
      applicant.monthlyNetIncome,
      "monthlyNetIncome"
    ),
    existingMonthlyEmi: toRequiredFinancialNumber(
      applicant.existingMonthlyEmi,
      "existingMonthlyEmi"
    ),
    creditScore: applicant.creditScore ?? undefined,
    city: applicant.city ?? undefined,
    state: applicant.state ?? undefined,
    pincode: applicant.pincode ?? undefined,
    residenceType: (applicant.residenceType ?? undefined) as ApplicantProfile["residenceType"],
    workExperienceYears: applicant.workExperienceYears ?? undefined,
  };
}

export function serializeUploadedDocument(doc: {
  id: string;
  requirementId: string | null;
  category: string;
  originalFileName: string;
  mimeType: string;
  fileSizeBytes: number;
  fileHash: string | null;
  verificationStatus: string;
  rejectionReason: string | null;
  verifiedAt: Date | null;
  uploadedAt: Date;
}) {
  // Strictly omit `storageKey` and `verifiedByUserId`
  return {
    id: doc.id,
    requirementId: doc.requirementId,
    category: doc.category,
    originalFileName: doc.originalFileName,
    mimeType: doc.mimeType,
    fileSizeBytes: doc.fileSizeBytes,
    fileHash: doc.fileHash,
    verificationStatus: doc.verificationStatus,
    rejectionReason: doc.rejectionReason,
    verifiedAt: doc.verifiedAt ? doc.verifiedAt.toISOString() : null,
    uploadedAt: doc.uploadedAt.toISOString(),
  };
}

export function serializeApplicantApplicationSummary(app: {
  id: string;
  applicationNumber: string;
  status: ApplicationStatus;
  requestedAmount: Prisma.Decimal | number | string;
  requestedTenureMonths: number;
  purpose: string | null;
  submissionDate: Date | null;
  decisionDate: Date | null;
  approvedAmount: Prisma.Decimal | number | string | null;
  approvedInterestRate: Prisma.Decimal | number | string | null;
  approvedTenureMonths: number | null;
  createdAt: Date;
  updatedAt: Date;
  product: {
    id: string;
    productCode: string;
    name: string;
    minInterestRate: Prisma.Decimal | number | string;
    maxInterestRate: Prisma.Decimal | number | string;
  };
  _count?: {
    documents: number;
  };
}) {
  const requestedAmount = toRequiredFinancialNumber(
    app.requestedAmount,
    "requestedAmount"
  );
  const minInterestRate = toRequiredFinancialNumber(
    app.product.minInterestRate,
    "minInterestRate"
  );
  const indicativeEmi = calculateReducingBalanceEmi(
    requestedAmount,
    minInterestRate,
    app.requestedTenureMonths
  );

  return {
    id: app.id,
    applicationNumber: app.applicationNumber,
    status: app.status,
    requestedAmount,
    requestedTenureMonths: app.requestedTenureMonths,
    purpose: app.purpose,
    indicativeEmi,
    submissionDate: app.submissionDate ? app.submissionDate.toISOString() : null,
    decisionDate: app.decisionDate ? app.decisionDate.toISOString() : null,
    approvedAmount: toFinancialNumber(app.approvedAmount) ?? null,
    approvedInterestRate: toFinancialNumber(app.approvedInterestRate) ?? null,
    approvedTenureMonths: app.approvedTenureMonths ?? null,
    createdAt: app.createdAt.toISOString(),
    updatedAt: app.updatedAt.toISOString(),
    documentCount: app._count?.documents ?? undefined,
    product: {
      id: app.product.id,
      productCode: app.product.productCode,
      name: app.product.name,
      minInterestRate,
      maxInterestRate: toRequiredFinancialNumber(
        app.product.maxInterestRate,
        "maxInterestRate"
      ),
    },
  };
}

export function serializeApplicantApplicationDetail(app: {
  id: string;
  applicationNumber: string;
  status: ApplicationStatus;
  requestedAmount: Prisma.Decimal | number | string;
  requestedTenureMonths: number;
  purpose: string | null;
  submissionDate: Date | null;
  decisionDate: Date | null;
  approvedAmount: Prisma.Decimal | number | string | null;
  approvedInterestRate: Prisma.Decimal | number | string | null;
  approvedTenureMonths: number | null;
  rejectionReason: string | null;
  createdAt: Date;
  updatedAt: Date;
  product: {
    id: string;
    productCode: string;
    name: string;
    description: string;
    minAmount: Prisma.Decimal | number | string;
    maxAmount: Prisma.Decimal | number | string;
    minTenureMonths: number;
    maxTenureMonths: number;
    minInterestRate: Prisma.Decimal | number | string;
    maxInterestRate: Prisma.Decimal | number | string;
    processingFeePercentage: Prisma.Decimal | number | string;
    isActive: boolean;
    documentRequirements?: Array<{
      id: string;
      documentType: string;
      name: string;
      description: string;
      isMandatory: boolean;
      employmentType: string | null;
    }>;
  };
  documents: Array<{
    id: string;
    requirementId: string | null;
    category: string;
    originalFileName: string;
    mimeType: string;
    fileSizeBytes: number;
    fileHash: string | null;
    verificationStatus: string;
    rejectionReason: string | null;
    verifiedAt: Date | null;
    uploadedAt: Date;
    deletedAt: Date | null;
  }>;
  assessment: {
    id: string;
    status: string;
    requestedAmount: Prisma.Decimal | number | string;
    requestedTenureMonths: number;
    eligibleAmount: Prisma.Decimal | number | string | null;
    indicativeInterestRate: Prisma.Decimal | number | string | null;
    indicativeEmi: Prisma.Decimal | number | string | null;
    foir?: Prisma.Decimal | number | string | null;
    summary: string;
    disclaimer: string;
    createdAt: Date;
    criteria: Array<{
      id: string;
      criterionName: string;
      criterionCategory: string;
      passed: boolean;
      actualValue: string;
      expectedValue: string;
      explanation: string;
      isMandatory: boolean;
    }>;
  } | null;
  applicant?: {
    monthlyNetIncome?: Prisma.Decimal | number | string | null;
    existingMonthlyEmi?: Prisma.Decimal | number | string | null;
  } | null;
  statusHistory: Array<{
    id: string;
    fromStatus: ApplicationStatus;
    toStatus: ApplicationStatus;
    changeReason: string | null;
    createdAt: Date;
  }>;
}) {
  const requestedAmount = toRequiredFinancialNumber(
    app.requestedAmount,
    "requestedAmount"
  );
  const minInterestRate = toRequiredFinancialNumber(
    app.product.minInterestRate,
    "minInterestRate"
  );
  const indicativeEmi = calculateReducingBalanceEmi(
    requestedAmount,
    minInterestRate,
    app.requestedTenureMonths
  );

  // Strictly omit internal reviewNotes, reviews, assignedOfficerId, auditLogs, confidenceScore, riskTier, storageKey
  return {
    id: app.id,
    applicationNumber: app.applicationNumber,
    status: app.status,
    requestedAmount,
    requestedTenureMonths: app.requestedTenureMonths,
    purpose: app.purpose,
    indicativeEmi,
    submissionDate: app.submissionDate ? app.submissionDate.toISOString() : null,
    decisionDate: app.decisionDate ? app.decisionDate.toISOString() : null,
    approvedAmount: toFinancialNumber(app.approvedAmount) ?? null,
    approvedInterestRate: toFinancialNumber(app.approvedInterestRate) ?? null,
    approvedTenureMonths: app.approvedTenureMonths ?? null,
    rejectionReason: app.rejectionReason,
    canEdit: app.status === ApplicationStatus.DRAFT,
    canWithdraw: canApplicantWithdrawStatus(app.status),
    createdAt: app.createdAt.toISOString(),
    updatedAt: app.updatedAt.toISOString(),
    product: {
      id: app.product.id,
      productCode: app.product.productCode,
      name: app.product.name,
      description: app.product.description,
      minAmount: toRequiredFinancialNumber(app.product.minAmount, "minAmount"),
      maxAmount: toRequiredFinancialNumber(app.product.maxAmount, "maxAmount"),
      minTenureMonths: app.product.minTenureMonths,
      maxTenureMonths: app.product.maxTenureMonths,
      minInterestRate,
      maxInterestRate: toRequiredFinancialNumber(
        app.product.maxInterestRate,
        "maxInterestRate"
      ),
      processingFeePercentage: toRequiredFinancialNumber(
        app.product.processingFeePercentage,
        "processingFeePercentage"
      ),
      isActive: app.product.isActive,
      documentRequirements: (app.product.documentRequirements ?? []).map((r) => ({
        id: r.id,
        documentType: r.documentType,
        name: r.name,
        description: r.description,
        isMandatory: r.isMandatory,
        employmentType: r.employmentType || "ALL",
      })),
    },
    documents: app.documents
      .filter((d) => d.deletedAt === null)
      .map(serializeUploadedDocument),
    assessment: app.assessment
      ? (() => {
          const indicativeEmiValue =
            toFinancialNumber(app.assessment.indicativeEmi) ?? null;
          const resolvedFoir = resolvePersistedAssessmentFoir({
            storedFoir: app.assessment.foir,
            criteria: app.assessment.criteria,
            applicant: app.applicant ?? null,
            indicativeEmi: indicativeEmiValue,
          });
          return {
            id: app.assessment.id,
            status: app.assessment.status,
            requestedAmount: toRequiredFinancialNumber(
              app.assessment.requestedAmount,
              "requestedAmount"
            ),
            requestedTenureMonths: app.assessment.requestedTenureMonths,
            eligibleAmount: toFinancialNumber(app.assessment.eligibleAmount) ?? null,
            indicativeInterestRate:
              toFinancialNumber(app.assessment.indicativeInterestRate) ?? null,
            indicativeEmi: indicativeEmiValue,
            foir: resolvedFoir.existingFoirPercentage,
            existingFoirPercentage: resolvedFoir.existingFoirPercentage,
            totalFoirPercentage: resolvedFoir.totalFoirPercentage,
            summary: app.assessment.summary.replace(/^\[Risk Score:[^\]]+\]\s*/i, ""),
            disclaimer: app.assessment.disclaimer,
            createdAt: app.assessment.createdAt.toISOString(),
            criteria: app.assessment.criteria.map((c) => ({
              id: c.id,
              criterionName: c.criterionName,
              criterionCategory: c.criterionCategory,
              passed: c.passed,
              actualValue: c.actualValue,
              expectedValue: c.expectedValue,
              explanation: c.explanation,
              isMandatory: c.isMandatory,
            })),
          };
        })()
      : null,
    statusHistory: app.statusHistory.map((h) => ({
      id: h.id,
      fromStatus: h.fromStatus,
      toStatus: h.toStatus,
      changeReason: h.changeReason,
      createdAt: h.createdAt.toISOString(),
    })),
  };
}

export function formatEligibilityPreviewPayload(
  result: DeterministicAssessmentResponse
) {
  return {
    isPreview: true,
    isFormalApproval: false,
    status: result.status,
    loanProduct: result.loanProduct,
    financialMetrics: result.financialMetrics,
    criteria: result.criteria,
    reasons: result.reasons,
    nextSteps: result.nextSteps,
    requiresMoreInformation: result.requiresMoreInformation ?? false,
    missingInformation: result.missingInformation ?? [],
    optionalRuleFailures: result.optionalRuleFailures ?? [],
    disclaimer: result.disclaimer,
    evaluatedAt: result.evaluatedAt,
  };
}

/**
 * Maximum representable FOIR percentage in EligibilityAssessment.foir (Decimal(5, 2)).
 */
export const MAX_PERSISTABLE_FOIR_PERCENT = 999.99;

/**
 * @deprecated Use MAX_PERSISTABLE_FOIR_PERCENT. Kept for backward compatibility.
 */
export const MAX_PERSISTABLE_FOIR_RATIO = MAX_PERSISTABLE_FOIR_PERCENT;

/**
 * Canonical FOIR persistence helper: validates and rounds an existing FOIR percentage
 * (e.g., 8.33 for 8.33%, 0.40 for 0.40%) directly for Decimal(5, 2) storage [0, 999.99]
 * without dividing by 100 or silently clamping out-of-range values.
 */
export function parsePersistableFoirPercentage(
  existingFoirPercentage: number
): number | null {
  if (!Number.isFinite(existingFoirPercentage) || existingFoirPercentage < 0) {
    return null;
  }
  const roundedPercent = Number(existingFoirPercentage.toFixed(2));
  if (
    !Number.isFinite(roundedPercent) ||
    roundedPercent < 0 ||
    roundedPercent > MAX_PERSISTABLE_FOIR_PERCENT
  ) {
    return null;
  }
  return roundedPercent;
}

/**
 * Alias preserving compatibility with Phase 4C callers. Canonical persisted unit is percentage.
 */
export function parsePersistableFoirRatio(
  existingFoirPercentage: number
): number | null {
  return parsePersistableFoirPercentage(existingFoirPercentage);
}

function extractLeadingPercentage(text: string): number | null {
  const match = text.match(/(-?\d+(?:\.\d+)?)\s*%/);
  if (!match) return null;
  const val = Number(match[1]);
  return Number.isFinite(val) ? val : null;
}

export interface PersistedFoirResolutionInput {
  storedFoir: Prisma.Decimal | number | string | null | undefined;
  criteria?: Array<{ criterionName: string; actualValue: string }>;
  applicant?: {
    monthlyNetIncome?: Prisma.Decimal | number | string | null;
    existingMonthlyEmi?: Prisma.Decimal | number | string | null;
  } | null;
  indicativeEmi?: number | null;
}

export interface ResolvedPersistedFoir {
  existingFoirPercentage: number | null;
  totalFoirPercentage: number | null;
  isLegacyRatioRecord: boolean;
}

/**
 * Resolves persisted EligibilityAssessment.foir into canonical percentages while preserving
 * backward compatibility with pre-Phase 5B legacy ratio-formatted rows (e.g. 0.08 -> 8.33%).
 * Avoids blindly multiplying small canonical percentages (like 0.40%) by 100.
 */
export function resolvePersistedAssessmentFoir(
  input: PersistedFoirResolutionInput
): ResolvedPersistedFoir {
  const storedNum = toFinancialNumber(input.storedFoir) ?? null;

  let criteriaExistingPct: number | null = null;
  let criteriaTotalPct: number | null = null;

  if (Array.isArray(input.criteria)) {
    for (const c of input.criteria) {
      const lower = c.criterionName.toLowerCase();
      if (!lower.includes("foir")) continue;
      const pct = extractLeadingPercentage(c.actualValue);
      if (pct === null) continue;
      if (lower.includes("total")) {
        criteriaTotalPct = pct;
      } else {
        criteriaExistingPct = pct;
      }
    }
  }

  const incomeNum = toFinancialNumber(input.applicant?.monthlyNetIncome) ?? null;
  const existingEmiNum = toFinancialNumber(input.applicant?.existingMonthlyEmi) ?? null;
  const financialExistingPct =
    incomeNum !== null && incomeNum > 0 && existingEmiNum !== null && existingEmiNum >= 0
      ? calculateExistingFoir(existingEmiNum, incomeNum)
      : null;

  const referencePct = criteriaExistingPct ?? financialExistingPct;

  let existingFoirPercentage: number | null = null;
  let isLegacyRatioRecord = false;

  if (storedNum === null) {
    existingFoirPercentage = referencePct;
  } else if (referencePct !== null) {
    if (Math.abs(storedNum - referencePct) <= 0.02) {
      existingFoirPercentage = Number(storedNum.toFixed(2));
    } else if (
      storedNum <= 10 &&
      Math.abs(storedNum * 100 - referencePct) <= 1.0
    ) {
      isLegacyRatioRecord = true;
      // Prefer exact reference percentage (recovers lost sub-1% precision like 0.08 -> 8.33%)
      existingFoirPercentage = Number(referencePct.toFixed(2));
    } else {
      existingFoirPercentage = Number(storedNum.toFixed(2));
    }
  } else {
    existingFoirPercentage = Number(storedNum.toFixed(2));
  }

  let totalFoirPercentage: number | null = criteriaTotalPct;
  if (
    totalFoirPercentage === null &&
    incomeNum !== null &&
    incomeNum > 0 &&
    existingEmiNum !== null &&
    input.indicativeEmi !== null &&
    input.indicativeEmi !== undefined &&
    Number.isFinite(input.indicativeEmi)
  ) {
    totalFoirPercentage = calculateTotalFoir(
      existingEmiNum,
      input.indicativeEmi,
      incomeNum
    );
  }

  return {
    existingFoirPercentage,
    totalFoirPercentage,
    isLegacyRatioRecord,
  };
}
