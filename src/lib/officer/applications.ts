import { z } from "zod";
import {
  ApplicationStatus,
  DocumentVerificationStatus,
  Prisma,
  ReviewDecision,
  ReviewRecommendation,
  ReviewStage,
} from "@/generated/prisma/client";
import {
  canTransitionApplicationStatus,
  resolveApplicantAge,
  resolvePersistedAssessmentFoir,
} from "@/lib/applicant/applications";
import { toFinancialNumber, toRequiredFinancialNumber } from "@/lib/financial";
import { calculateReducingBalanceEmi } from "@/services/eligibility/financial-math";
import {
  canOfficerReassessStatus,
  detectAssessmentStaleness,
  OFFICER_REASSESSABLE_STATUSES,
  OfficerFinancialVerificationSchema,
  OfficerReassessSchema,
  resolveEffectiveApplicantProfile,
  type OfficerFinancialVerificationInput,
  type OfficerReassessInput,
} from "@/lib/officer/reassessment";

export {
  canOfficerReassessStatus,
  detectAssessmentStaleness,
  OFFICER_REASSESSABLE_STATUSES,
  OfficerFinancialVerificationSchema,
  OfficerReassessSchema,
  resolveEffectiveApplicantProfile,
  type OfficerFinancialVerificationInput,
  type OfficerReassessInput,
};

/**
 * Application statuses an assigned Bank Officer may filter or view (strictly excludes DRAFT).
 */
export const OFFICER_VISIBLE_STATUSES = [
  ApplicationStatus.SUBMITTED,
  ApplicationStatus.UNDER_REVIEW,
  ApplicationStatus.DOCUMENTS_REQUIRED,
  ApplicationStatus.CONDITIONALLY_ELIGIBLE,
  ApplicationStatus.RECOMMENDED,
  ApplicationStatus.APPROVED,
  ApplicationStatus.REJECTED,
  ApplicationStatus.DISBURSED,
  ApplicationStatus.WITHDRAWN,
] as const;

export const OFFICER_TRANSITION_TARGET_STATUSES = [
  ApplicationStatus.UNDER_REVIEW,
  ApplicationStatus.DOCUMENTS_REQUIRED,
  ApplicationStatus.CONDITIONALLY_ELIGIBLE,
  ApplicationStatus.RECOMMENDED,
  ApplicationStatus.APPROVED,
  ApplicationStatus.REJECTED,
  ApplicationStatus.DISBURSED,
] as const;

export const OFFICER_ALLOWED_TRANSITIONS: Record<
  ApplicationStatus,
  readonly ApplicationStatus[]
> = {
  [ApplicationStatus.DRAFT]: [],
  [ApplicationStatus.SUBMITTED]: [
    ApplicationStatus.UNDER_REVIEW,
    ApplicationStatus.DOCUMENTS_REQUIRED,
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
    ApplicationStatus.REJECTED,
  ],
  [ApplicationStatus.CONDITIONALLY_ELIGIBLE]: [
    ApplicationStatus.RECOMMENDED,
    ApplicationStatus.APPROVED,
    ApplicationStatus.REJECTED,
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

/**
 * Checks whether a Bank Officer may perform the requested status transition.
 */
export function canOfficerTransitionStatus(
  fromStatus: ApplicationStatus,
  toStatus: ApplicationStatus
): boolean {
  if (fromStatus === ApplicationStatus.DRAFT) {
    return false;
  }
  const officerTargets = OFFICER_ALLOWED_TRANSITIONS[fromStatus];
  return (
    Array.isArray(officerTargets) &&
    officerTargets.includes(toStatus) &&
    canTransitionApplicationStatus(fromStatus, toStatus)
  );
}

const optionalTrimmedString = (maxLen: number) =>
  z.preprocess((val) => {
    if (val === undefined || val === null) return undefined;
    if (typeof val === "string") {
      const trimmed = val.trim();
      return trimmed === "" ? undefined : trimmed;
    }
    return val;
  }, z.string().max(maxLen).optional());

const nullableTrimmedString = (maxLen: number) =>
  z.preprocess((val) => {
    if (val === undefined) return undefined;
    if (val === null) return null;
    if (typeof val === "string") {
      const trimmed = val.trim();
      return trimmed === "" ? null : trimmed;
    }
    return val;
  }, z.string().max(maxLen).nullable().optional());

export const OfficerQueueQuerySchema = z
  .object({
    search: optionalTrimmedString(100),
    status: z.enum(OFFICER_VISIBLE_STATUSES).optional(),
    productCode: optionalTrimmedString(64),
    sortBy: z
      .enum([
        "updatedAt",
        "submissionDate",
        "requestedAmount",
        "applicationNumber",
      ])
      .default("updatedAt"),
    sortOrder: z.enum(["asc", "desc"]).default("desc"),
    page: z.coerce
      .number()
      .int("Page must be a whole number.")
      .min(1, "Page must be at least 1.")
      .max(1000)
      .default(1),
    pageSize: z.coerce
      .number()
      .int("Page size must be a whole number.")
      .min(1, "Page size must be at least 1.")
      .max(50, "Page size cannot exceed 50.")
      .default(10),
  })
  .strict();

export type OfficerQueueQueryInput = z.infer<typeof OfficerQueueQuerySchema>;

export const OfficerDocumentVerifySchema = z
  .object({
    decision: z.enum([
      DocumentVerificationStatus.VERIFIED,
      DocumentVerificationStatus.REJECTED,
    ]),
    rejectionReason: nullableTrimmedString(500),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.decision === DocumentVerificationStatus.REJECTED) {
      if (!data.rejectionReason || data.rejectionReason.length < 5) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["rejectionReason"],
          message:
            "A clear rejection reason (at least 5 characters) is required when rejecting a document.",
        });
      }
    } else if (data.rejectionReason) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["rejectionReason"],
        message: "Rejection reason must not be provided when verifying a document.",
      });
    }
  });

export type OfficerDocumentVerifyInput = z.infer<
  typeof OfficerDocumentVerifySchema
>;

export const OfficerReviewCreateSchema = z
  .object({
    stage: z.nativeEnum(ReviewStage),
    recommendation: z.nativeEnum(ReviewRecommendation),
    decision: z.nativeEnum(ReviewDecision).default(ReviewDecision.PENDING),
    recommendedAmount: z
      .number()
      .finite("Recommended amount must be finite.")
      .positive("Recommended amount must be positive.")
      .max(100000000, "Recommended amount exceeds maximum ceiling.")
      .nullable()
      .optional(),
    recommendedRate: z
      .number()
      .finite("Recommended interest rate must be finite.")
      .min(0, "Interest rate cannot be negative.")
      .max(100, "Interest rate cannot exceed 100%.")
      .nullable()
      .optional(),
    recommendedTenure: z
      .number()
      .int("Recommended tenure must be a whole number of months.")
      .min(1, "Recommended tenure must be at least 1 month.")
      .max(360, "Recommended tenure cannot exceed 360 months.")
      .nullable()
      .optional(),
    reviewNotes: z
      .string()
      .trim()
      .min(5, "Internal review notes must be at least 5 characters.")
      .max(4000, "Internal review notes cannot exceed 4000 characters."),
    conditions: nullableTrimmedString(2000),
  })
  .strict();

export type OfficerReviewCreateInput = z.infer<typeof OfficerReviewCreateSchema>;

export const OfficerTransitionSchema = z
  .object({
    toStatus: z.enum(OFFICER_TRANSITION_TARGET_STATUSES),
    changeReason: z
      .string()
      .trim()
      .min(5, "Change reason must be at least 5 characters.")
      .max(500, "Change reason cannot exceed 500 characters."),
    rejectionReason: nullableTrimmedString(1000),
    approvedAmount: z
      .number()
      .finite("Approved amount must be finite.")
      .positive("Approved amount must be greater than zero.")
      .max(100000000, "Approved amount exceeds ceiling.")
      .nullable()
      .optional(),
    approvedInterestRate: z
      .number()
      .finite("Approved interest rate must be finite.")
      .min(0, "Approved interest rate cannot be negative.")
      .max(100, "Approved interest rate cannot exceed 100%.")
      .nullable()
      .optional(),
    approvedTenureMonths: z
      .number()
      .int("Approved tenure must be a whole number of months.")
      .min(1, "Approved tenure must be at least 1 month.")
      .max(360, "Approved tenure cannot exceed 360 months.")
      .nullable()
      .optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.toStatus === ApplicationStatus.REJECTED) {
      if (!data.rejectionReason || data.rejectionReason.length < 5) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["rejectionReason"],
          message:
            "A meaningful rejection reason (at least 5 characters) is required when rejecting an application.",
        });
      }
    }
  });

export type OfficerTransitionInput = z.infer<typeof OfficerTransitionSchema>;

function extractRiskScoreFromSummary(summary: string | null | undefined): number | null {
  if (!summary) return null;
  const match = summary.match(/^\[Risk Score:\s*(\d+)\s*\/\s*100\b/i);
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : null;
}

function stripRiskScorePrefix(summary: string): string {
  return summary.replace(/^\[Risk Score:[^\]]+\]\s*/i, "");
}

export interface OfficerQueueRecord {
  id: string;
  applicationNumber: string;
  status: ApplicationStatus;
  requestedAmount: Prisma.Decimal;
  requestedTenureMonths: number;
  purpose: string | null;
  submissionDate: Date | null;
  updatedAt: Date;
  createdAt: Date;
  applicant: {
    firstName: string;
    lastName: string;
    employmentType: string;
    creditScore: number | null;
    monthlyNetIncome: Prisma.Decimal;
    existingMonthlyEmi?: Prisma.Decimal;
  };
  product: {
    id: string;
    productCode: string;
    name: string;
    minInterestRate: Prisma.Decimal;
  };
  assessment: {
    status: string;
    riskTier: string | null;
    foir: Prisma.Decimal | null;
    indicativeEmi?: Prisma.Decimal | null;
    criteria?: Array<{
      criterionName: string;
      actualValue: string;
    }>;
  } | null;
  documents: Array<{
    id: string;
    verificationStatus: DocumentVerificationStatus;
  }>;
  _count: {
    reviews: number;
  };
}

export function serializeOfficerQueueItem(app: OfficerQueueRecord) {
  const requestedAmount = toRequiredFinancialNumber(
    app.requestedAmount,
    "requestedAmount"
  );
  const pendingDocumentCount = app.documents.filter(
    (d) => d.verificationStatus === DocumentVerificationStatus.PENDING
  ).length;
  const rejectedDocumentCount = app.documents.filter(
    (d) => d.verificationStatus === DocumentVerificationStatus.REJECTED
  ).length;
  const verifiedDocumentCount = app.documents.filter(
    (d) => d.verificationStatus === DocumentVerificationStatus.VERIFIED
  ).length;

  return {
    id: app.id,
    applicationNumber: app.applicationNumber,
    status: app.status,
    requestedAmount,
    requestedTenureMonths: app.requestedTenureMonths,
    purpose: app.purpose,
    submissionDate: app.submissionDate ? app.submissionDate.toISOString() : null,
    updatedAt: app.updatedAt.toISOString(),
    createdAt: app.createdAt.toISOString(),
    applicant: {
      fullName: `${app.applicant.firstName} ${app.applicant.lastName}`.trim(),
      employmentType: app.applicant.employmentType,
      creditScore: app.applicant.creditScore,
      monthlyNetIncome: toRequiredFinancialNumber(
        app.applicant.monthlyNetIncome,
        "monthlyNetIncome"
      ),
    },
    product: {
      id: app.product.id,
      productCode: app.product.productCode,
      name: app.product.name,
    },
    assessmentSummary: app.assessment
      ? (() => {
          const resolvedFoir = resolvePersistedAssessmentFoir({
            storedFoir: app.assessment.foir,
            criteria: app.assessment.criteria,
            applicant: app.applicant,
            indicativeEmi: toFinancialNumber(app.assessment.indicativeEmi) ?? null,
          });
          return {
            status: app.assessment.status,
            riskTier: app.assessment.riskTier,
            riskScore: extractRiskScoreFromSummary(
              (app.assessment as { summary?: string }).summary
            ),
            foir: resolvedFoir.existingFoirPercentage,
            existingFoirPercentage: resolvedFoir.existingFoirPercentage,
            totalFoirPercentage: resolvedFoir.totalFoirPercentage,
          };
        })()
      : null,
    documentSummary: {
      total: app.documents.length,
      pending: pendingDocumentCount,
      verified: verifiedDocumentCount,
      rejected: rejectedDocumentCount,
    },
    reviewCount: app._count.reviews,
  };
}

export interface OfficerVerificationRecord {
  id: string;
  applicationId: string;
  verifiedByUserId: string;
  verifiedMonthlyNetIncome: Prisma.Decimal | null;
  verifiedExistingMonthlyEmi: Prisma.Decimal | null;
  verifiedCreditScore: number | null;
  verifiedEmploymentType: string | null;
  verifiedEmployerName: string | null;
  verifiedWorkExperienceYears: number | null;
  verificationReason: string;
  isActive: boolean;
  verifiedAt: Date;
  verifiedBy: {
    id: string;
    firstName: string;
    lastName: string;
    officerProfile: {
      employeeCode: string;
      designation: string;
      department: string;
    } | null;
  };
}

export interface OfficerAssessmentRecord {
  id: string;
  applicationId?: string | null;
  triggeredByUserId?: string | null;
  reassessmentReason?: string | null;
  financialVerificationId?: string | null;
  status: string;
  requestedAmount: Prisma.Decimal;
  requestedTenureMonths: number;
  eligibleAmount: Prisma.Decimal | null;
  indicativeInterestRate: Prisma.Decimal | null;
  indicativeEmi: Prisma.Decimal | null;
  foir: Prisma.Decimal | null;
  confidenceScore: number | null;
  riskTier: string | null;
  summary: string;
  disclaimer: string;
  source: string;
  createdAt: Date;
  triggeredBy?: {
    id: string;
    firstName: string;
    lastName: string;
    officerProfile: {
      employeeCode: string;
      designation: string;
      department: string;
    } | null;
  } | null;
  criteria: Array<{
    id: string;
    ruleId?: string | null;
    criterionName: string;
    criterionCategory: string;
    passed: boolean;
    actualValue: string;
    expectedValue: string;
    explanation: string;
    isMandatory: boolean;
  }>;
}

function serializeOfficerVerification(v: OfficerVerificationRecord) {
  return {
    id: v.id,
    verifiedMonthlyNetIncome: toFinancialNumber(v.verifiedMonthlyNetIncome) ?? null,
    verifiedExistingMonthlyEmi: toFinancialNumber(v.verifiedExistingMonthlyEmi) ?? null,
    verifiedCreditScore: v.verifiedCreditScore ?? null,
    verifiedEmploymentType: v.verifiedEmploymentType ?? null,
    verifiedEmployerName: v.verifiedEmployerName ?? null,
    verifiedWorkExperienceYears: v.verifiedWorkExperienceYears ?? null,
    verificationReason: v.verificationReason,
    isActive: v.isActive,
    verifiedAt: v.verifiedAt.toISOString(),
    verifiedBy: {
      id: v.verifiedBy.id,
      name: `${v.verifiedBy.firstName} ${v.verifiedBy.lastName}`.trim(),
      employeeCode: v.verifiedBy.officerProfile?.employeeCode ?? null,
      designation: v.verifiedBy.officerProfile?.designation ?? null,
      department: v.verifiedBy.officerProfile?.department ?? null,
    },
  };
}

function serializeOfficerAssessment(
  a: OfficerAssessmentRecord,
  latestAssessmentId: string | null,
  fallbackApplicant: {
    monthlyNetIncome: Prisma.Decimal;
    existingMonthlyEmi: Prisma.Decimal;
  }
) {
  const indicativeEmiValue = toFinancialNumber(a.indicativeEmi) ?? null;
  const resolvedFoir = resolvePersistedAssessmentFoir({
    storedFoir: a.foir,
    criteria: a.criteria,
    applicant: fallbackApplicant,
    indicativeEmi: indicativeEmiValue,
  });

  return {
    id: a.id,
    isLatest: latestAssessmentId !== null && a.id === latestAssessmentId,
    status: a.status,
    requestedAmount: toRequiredFinancialNumber(a.requestedAmount, "requestedAmount"),
    requestedTenureMonths: a.requestedTenureMonths,
    eligibleAmount: toFinancialNumber(a.eligibleAmount) ?? null,
    indicativeInterestRate: toFinancialNumber(a.indicativeInterestRate) ?? null,
    indicativeEmi: indicativeEmiValue,
    foir: resolvedFoir.existingFoirPercentage,
    existingFoirPercentage: resolvedFoir.existingFoirPercentage,
    totalFoirPercentage: resolvedFoir.totalFoirPercentage,
    confidenceScore: a.confidenceScore,
    riskTier: a.riskTier,
    riskScore: extractRiskScoreFromSummary(a.summary),
    summary: stripRiskScorePrefix(a.summary),
    disclaimer: a.disclaimer,
    source: a.source,
    reassessmentReason: a.reassessmentReason ?? null,
    financialVerificationId: a.financialVerificationId ?? null,
    triggeredBy: a.triggeredBy
      ? {
          id: a.triggeredBy.id,
          name: `${a.triggeredBy.firstName} ${a.triggeredBy.lastName}`.trim(),
          employeeCode: a.triggeredBy.officerProfile?.employeeCode ?? null,
          designation: a.triggeredBy.officerProfile?.designation ?? null,
          department: a.triggeredBy.officerProfile?.department ?? null,
        }
      : null,
    createdAt: a.createdAt.toISOString(),
    criteria: a.criteria.map((c) => ({
      id: c.id,
      ruleId: c.ruleId ?? null,
      criterionName: c.criterionName,
      criterionCategory: c.criterionCategory,
      passed: c.passed,
      actualValue: c.actualValue,
      expectedValue: c.expectedValue,
      explanation: c.explanation,
      isMandatory: c.isMandatory,
    })),
  };
}

export interface OfficerDetailRecord {
  id: string;
  applicationNumber: string;
  status: ApplicationStatus;
  assessmentId: string | null;
  activeVerificationId?: string | null;
  requestedAmount: Prisma.Decimal;
  requestedTenureMonths: number;
  purpose: string | null;
  submissionDate: Date | null;
  decisionDate: Date | null;
  approvedAmount: Prisma.Decimal | null;
  approvedInterestRate: Prisma.Decimal | null;
  approvedTenureMonths: number | null;
  rejectionReason: string | null;
  createdAt: Date;
  updatedAt: Date;
  applicant: {
    id: string;
    firstName: string;
    lastName: string;
    email: string;
    phone: string | null;
    age: number | null;
    dateOfBirth: Date | null;
    employmentType: string;
    employerName: string | null;
    workExperienceYears: number | null;
    monthlyNetIncome: Prisma.Decimal;
    existingMonthlyEmi: Prisma.Decimal;
    creditScore: number | null;
    city: string | null;
    state: string | null;
    pincode: string | null;
    residenceType: string | null;
  };
  product: {
    id: string;
    productCode: string;
    name: string;
    description: string;
    minAmount: Prisma.Decimal;
    maxAmount: Prisma.Decimal;
    minTenureMonths: number;
    maxTenureMonths: number;
    minInterestRate: Prisma.Decimal;
    maxInterestRate: Prisma.Decimal;
    processingFeePercentage: Prisma.Decimal;
    isActive: boolean;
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
    documentRequirements: Array<{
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
    verificationStatus: DocumentVerificationStatus;
    verifiedByUserId: string | null;
    rejectionReason: string | null;
    verifiedAt: Date | null;
    uploadedAt: Date;
    verifiedBy?: {
      id: string;
      firstName: string;
      lastName: string;
    } | null;
  }>;
  assessment: OfficerAssessmentRecord | null;
  assessments?: OfficerAssessmentRecord[];
  activeVerification?: OfficerVerificationRecord | null;
  financialVerifications?: OfficerVerificationRecord[];
  reviews: Array<{
    id: string;
    stage: ReviewStage;
    recommendation: ReviewRecommendation;
    decision: ReviewDecision;
    recommendedAmount: Prisma.Decimal | null;
    recommendedRate: Prisma.Decimal | null;
    recommendedTenure: number | null;
    reviewNotes: string;
    conditions: string | null;
    createdAt: Date;
    officer: {
      id: string;
      firstName: string;
      lastName: string;
      officerProfile: {
        employeeCode: string;
        designation: string;
        department: string;
      } | null;
    };
  }>;
  statusHistory: Array<{
    id: string;
    fromStatus: ApplicationStatus;
    toStatus: ApplicationStatus;
    changeReason: string | null;
    createdAt: Date;
    changedBy: {
      id: string;
      firstName: string;
      lastName: string;
      role: string;
    } | null;
  }>;
}

/**
 * Serializes full underwriting dossier for the assigned Bank Officer.
 * Strictly strips private storageKey, password hashes, session tokens, and auditLogs.
 */
export function serializeOfficerApplicationDetail(app: OfficerDetailRecord) {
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
  const resolvedAge = resolveApplicantAge({
    age: app.applicant.age,
    dateOfBirth: app.applicant.dateOfBirth,
  });

  const allowedTransitions = (OFFICER_ALLOWED_TRANSITIONS[app.status] ?? []).filter(
    (target) => canOfficerTransitionStatus(app.status, target)
  );
  const verificationHistory = app.financialVerifications ?? [];
  const activeVerification =
    app.activeVerification ??
    verificationHistory.find((v) => v.isActive) ??
    null;
  const serializedActiveVerification = activeVerification
    ? serializeOfficerVerification(activeVerification)
    : null;
  const staleness = detectAssessmentStaleness({
    latestAssessment: app.assessment
      ? {
          id: app.assessment.id,
          requestedAmount: app.assessment.requestedAmount,
          requestedTenureMonths: app.assessment.requestedTenureMonths,
          indicativeInterestRate: app.assessment.indicativeInterestRate,
          financialVerificationId: app.assessment.financialVerificationId ?? null,
          createdAt: app.assessment.createdAt,
          criteria: app.assessment.criteria.map((c) => ({
            ruleId: c.ruleId ?? null,
            criterionName: c.criterionName,
            criterionCategory: c.criterionCategory,
            actualValue: c.actualValue,
            expectedValue: c.expectedValue,
            isMandatory: c.isMandatory,
          })),
        }
      : null,
    applicant: app.applicant,
    activeVerification,
    applicationRequestedAmount: app.requestedAmount,
    applicationRequestedTenureMonths: app.requestedTenureMonths,
    product: app.product,
  });
  const canOperateReassessment = canOfficerReassessStatus(app.status);

  const assessmentHistorySource =
    app.assessments && app.assessments.length > 0
      ? app.assessments
      : app.assessment
      ? [app.assessment]
      : [];

  return {
    id: app.id,
    applicationNumber: app.applicationNumber,
    status: app.status,
    assessmentId: app.assessmentId,
    activeVerificationId: app.activeVerificationId ?? activeVerification?.id ?? null,
    canVerifyFinancials: canOperateReassessment,
    canReassess: canOperateReassessment,
    staleness,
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
    allowedTransitions,
    createdAt: app.createdAt.toISOString(),
    updatedAt: app.updatedAt.toISOString(),
    applicant: {
      id: app.applicant.id,
      firstName: app.applicant.firstName,
      lastName: app.applicant.lastName,
      fullName: `${app.applicant.firstName} ${app.applicant.lastName}`.trim(),
      email: app.applicant.email,
      phone: app.applicant.phone,
      age: resolvedAge,
      employmentType: app.applicant.employmentType,
      employerName: app.applicant.employerName,
      workExperienceYears: app.applicant.workExperienceYears,
      monthlyNetIncome: toRequiredFinancialNumber(
        app.applicant.monthlyNetIncome,
        "monthlyNetIncome"
      ),
      existingMonthlyEmi: toRequiredFinancialNumber(
        app.applicant.existingMonthlyEmi,
        "existingMonthlyEmi"
      ),
      creditScore: app.applicant.creditScore,
      city: app.applicant.city,
      state: app.applicant.state,
      pincode: app.applicant.pincode,
      residenceType: app.applicant.residenceType,
    },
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
      documentRequirements: app.product.documentRequirements.map((r) => ({
        id: r.id,
        documentType: r.documentType,
        name: r.name,
        description: r.description,
        isMandatory: r.isMandatory,
        employmentType: r.employmentType || "ALL",
      })),
    },
    // Strictly omits storageKey
    documents: app.documents.map((doc) => ({
      id: doc.id,
      requirementId: doc.requirementId,
      category: doc.category,
      originalFileName: doc.originalFileName,
      mimeType: doc.mimeType,
      fileSizeBytes: doc.fileSizeBytes,
      fileHash: doc.fileHash,
      verificationStatus: doc.verificationStatus,
      verifiedByUserId: doc.verifiedByUserId,
      verifiedByName: doc.verifiedBy
        ? `${doc.verifiedBy.firstName} ${doc.verifiedBy.lastName}`.trim()
        : null,
      rejectionReason: doc.rejectionReason,
      verifiedAt: doc.verifiedAt ? doc.verifiedAt.toISOString() : null,
      uploadedAt: doc.uploadedAt.toISOString(),
    })),
    assessment: app.assessment
      ? (() => {
          const currentVer = app.assessment.financialVerificationId
            ? verificationHistory.find(
                (v) => v.id === app.assessment?.financialVerificationId
              )
            : undefined;
          return serializeOfficerAssessment(
            app.assessment,
            app.assessment.id,
            {
              monthlyNetIncome:
                currentVer?.verifiedMonthlyNetIncome ??
                app.applicant.monthlyNetIncome,
              existingMonthlyEmi:
                currentVer?.verifiedExistingMonthlyEmi ??
                app.applicant.existingMonthlyEmi,
            }
          );
        })()
      : null,
    assessments: assessmentHistorySource.map((hist) => {
      const matchedVer = hist.financialVerificationId
        ? verificationHistory.find((v) => v.id === hist.financialVerificationId)
        : undefined;
      const foirFallback = {
        monthlyNetIncome:
          matchedVer?.verifiedMonthlyNetIncome ?? app.applicant.monthlyNetIncome,
        existingMonthlyEmi:
          matchedVer?.verifiedExistingMonthlyEmi ??
          app.applicant.existingMonthlyEmi,
      };
      return serializeOfficerAssessment(hist, app.assessmentId, foirFallback);
    }),
    activeVerification: serializedActiveVerification,
    financialVerifications: verificationHistory.map(serializeOfficerVerification),
    reviews: app.reviews.map((rev) => ({
      id: rev.id,
      stage: rev.stage,
      recommendation: rev.recommendation,
      decision: rev.decision,
      recommendedAmount: toFinancialNumber(rev.recommendedAmount) ?? null,
      recommendedRate: toFinancialNumber(rev.recommendedRate) ?? null,
      recommendedTenure: rev.recommendedTenure ?? null,
      reviewNotes: rev.reviewNotes,
      conditions: rev.conditions,
      createdAt: rev.createdAt.toISOString(),
      officer: {
        id: rev.officer.id,
        name: `${rev.officer.firstName} ${rev.officer.lastName}`.trim(),
        employeeCode: rev.officer.officerProfile?.employeeCode ?? null,
        designation: rev.officer.officerProfile?.designation ?? null,
        department: rev.officer.officerProfile?.department ?? null,
      },
    })),
    statusHistory: app.statusHistory.map((h) => ({
      id: h.id,
      fromStatus: h.fromStatus,
      toStatus: h.toStatus,
      changeReason: h.changeReason,
      createdAt: h.createdAt.toISOString(),
      changedBy: h.changedBy
        ? {
            id: h.changedBy.id,
            name: `${h.changedBy.firstName} ${h.changedBy.lastName}`.trim(),
            role: h.changedBy.role,
          }
        : null,
    })),
  };
}
