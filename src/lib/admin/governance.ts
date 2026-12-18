import { z } from "zod";
import {
  ApplicationStatus,
  Prisma,
  UserRole,
} from "@/generated/prisma/client";
import { toFinancialNumber, toRequiredFinancialNumber } from "@/lib/financial";
import { OptionalIndianPhoneSchema } from "@/lib/auth/validation";

export const MAX_ADMIN_MONETARY_AMOUNT = 100_000_000; // ₹10 Cr Decimal(14, 2) ceiling

/**
 * Statuses eligible for admin officer assignment / reassignment.
 * Excludes DRAFT (applicant-only) and terminal statuses (APPROVED, REJECTED, DISBURSED, WITHDRAWN).
 */
export const ADMIN_ASSIGNABLE_APPLICATION_STATUSES = [
  ApplicationStatus.SUBMITTED,
  ApplicationStatus.UNDER_REVIEW,
  ApplicationStatus.DOCUMENTS_REQUIRED,
  ApplicationStatus.CONDITIONALLY_ELIGIBLE,
  ApplicationStatus.RECOMMENDED,
] as const;

export const SUPPORTED_RULE_CODES = [
  "AGE_RANGE",
  "MIN_INCOME",
  "MAX_FOIR",
  "TENURE_RANGE",
  "EMPLOYMENT_TYPE",
  "MIN_CREDIT_SCORE",
] as const;

export type SupportedRuleCode = (typeof SUPPORTED_RULE_CODES)[number];

export const SUPPORTED_RULE_OPERATORS = [
  "BETWEEN",
  "GTE",
  "LTE",
  "IN",
] as const;

export type SupportedRuleOperator = (typeof SUPPORTED_RULE_OPERATORS)[number];

export const SUPPORTED_DOCUMENT_TYPES = [
  "IDENTITY_PROOF",
  "ADDRESS_PROOF",
  "INCOME_PROOF",
  "BANK_STATEMENT",
  "EMPLOYMENT_ID",
  "TAX_RETURN",
  "COLLATERAL_DEED",
  "OTHER",
] as const;

export const SUPPORTED_DOC_EMPLOYMENT_APPLICABILITY = [
  "ALL",
  "SALARIED",
  "SELF_EMPLOYED",
] as const;

const RULE_CONFIG_BY_CODE: Record<
  SupportedRuleCode,
  { category: string; operator: SupportedRuleOperator }
> = {
  AGE_RANGE: { category: "AGE", operator: "BETWEEN" },
  MIN_INCOME: { category: "INCOME", operator: "GTE" },
  MAX_FOIR: { category: "FOIR", operator: "LTE" },
  TENURE_RANGE: { category: "TENURE", operator: "BETWEEN" },
  EMPLOYMENT_TYPE: { category: "EMPLOYMENT", operator: "IN" },
  MIN_CREDIT_SCORE: { category: "CREDIT_SCORE", operator: "GTE" },
};

const optionalTrimmed = (maxLen: number) =>
  z.preprocess((val) => {
    if (val === undefined || val === null) return undefined;
    if (typeof val === "string") {
      const t = val.trim();
      return t === "" ? undefined : t;
    }
    return val;
  }, z.string().max(maxLen).optional());

const nullableTrimmed = (maxLen: number) =>
  z.preprocess((val) => {
    if (val === undefined) return undefined;
    if (val === null) return null;
    if (typeof val === "string") {
      const t = val.trim();
      return t === "" ? null : t;
    }
    return val;
  }, z.string().max(maxLen).nullable().optional());

/**
 * Validates eligibility ruleCode, operator, and thresholdValue formats against the
 * deterministic engine (`src/services/eligibility/engine.ts`).
 */
export function validateRuleConfiguration(params: {
  ruleCode: SupportedRuleCode;
  operator: SupportedRuleOperator;
  thresholdValue: string;
}): { isValid: true; category: string } | { isValid: false; message: string } {
  const spec = RULE_CONFIG_BY_CODE[params.ruleCode];
  if (!spec) {
    return { isValid: false, message: `Unsupported ruleCode '${params.ruleCode}'.` };
  }

  if (params.operator !== spec.operator) {
    return {
      isValid: false,
      message: `Rule '${params.ruleCode}' must use operator '${spec.operator}'.`,
    };
  }

  const raw = params.thresholdValue.trim();
  if (!raw) {
    return { isValid: false, message: "Threshold value is required." };
  }

  switch (params.ruleCode) {
    case "AGE_RANGE": {
      const parts = raw.split(",").map((s) => s.trim());
      if (parts.length !== 2) {
        return {
          isValid: false,
          message: "AGE_RANGE threshold must be two whole numbers separated by a comma (e.g. '21,60').",
        };
      }
      const min = Number(parts[0]);
      const max = Number(parts[1]);
      if (!Number.isInteger(min) || !Number.isInteger(max) || min < 18 || max > 100 || min > max) {
        return {
          isValid: false,
          message: "AGE_RANGE threshold must satisfy 18 <= min <= max <= 100.",
        };
      }
      return { isValid: true, category: spec.category };
    }
    case "TENURE_RANGE": {
      const parts = raw.split(",").map((s) => s.trim());
      if (parts.length !== 2) {
        return {
          isValid: false,
          message: "TENURE_RANGE threshold must be 'minMonths,maxMonths' (e.g. '12,84').",
        };
      }
      const min = Number(parts[0]);
      const max = Number(parts[1]);
      if (!Number.isInteger(min) || !Number.isInteger(max) || min < 1 || max > 360 || min > max) {
        return {
          isValid: false,
          message: "TENURE_RANGE threshold must satisfy 1 <= min <= max <= 360 months.",
        };
      }
      return { isValid: true, category: spec.category };
    }
    case "MIN_INCOME": {
      const val = Number(raw);
      if (!Number.isFinite(val) || val < 0 || val > MAX_ADMIN_MONETARY_AMOUNT) {
        return {
          isValid: false,
          message: "MIN_INCOME threshold must be a finite non-negative amount.",
        };
      }
      return { isValid: true, category: spec.category };
    }
    case "MAX_FOIR": {
      const val = Number(raw);
      if (!Number.isFinite(val) || val <= 0 || val > 100) {
        return {
          isValid: false,
          message: "MAX_FOIR threshold must be between 0 and 100 percent.",
        };
      }
      return { isValid: true, category: spec.category };
    }
    case "MIN_CREDIT_SCORE": {
      const val = Number(raw);
      if (!Number.isInteger(val) || val < 300 || val > 900) {
        return {
          isValid: false,
          message: "MIN_CREDIT_SCORE threshold must be an integer between 300 and 900.",
        };
      }
      return { isValid: true, category: spec.category };
    }
    case "EMPLOYMENT_TYPE": {
      const tokens = raw
        .split(",")
        .map((t) => t.trim().toUpperCase().replace(/[-\s]+/g, "_"))
        .filter(Boolean);
      if (tokens.length === 0) {
        return {
          isValid: false,
          message: "EMPLOYMENT_TYPE threshold must include at least one employment token.",
        };
      }
      const allowedTokens = new Set(["SALARIED", "SELF_EMPLOYED", "BUSINESS", "PROFESSIONAL"]);
      for (const tok of tokens) {
        if (!allowedTokens.has(tok)) {
          return {
            isValid: false,
            message: `Unsupported employment token '${tok}'. Use SALARIED or SELF_EMPLOYED.`,
          };
        }
      }
      return { isValid: true, category: spec.category };
    }
  }
}

export const AdminOfficerQuerySchema = z
  .object({
    search: optionalTrimmed(100),
    department: optionalTrimmed(100),
    isActive: z
      .enum(["true", "false"])
      .optional()
      .transform((val) => (val === undefined ? undefined : val === "true")),
    page: z.coerce.number().int().min(1).max(1000).default(1),
    pageSize: z.coerce.number().int().min(1).max(50).default(10),
  })
  .strict();

export type AdminOfficerQueryInput = z.infer<typeof AdminOfficerQuerySchema>;

/**
 * Strict schema for updating permitted Bank Officer attributes.
 * Rejects role, email, employeeCode, passwordHash, or userId escalation.
 */
export const AdminOfficerUpdateSchema = z
  .object({
    firstName: z.string().trim().min(2).max(50).optional(),
    lastName: z.string().trim().min(1).max(50).optional(),
    phone: OptionalIndianPhoneSchema,
    department: z.string().trim().min(2).max(100).optional(),
    branchCode: nullableTrimmed(20),
    designation: z.string().trim().min(2).max(100).optional(),
    approvalLimitAmount: z
      .number()
      .finite("Approval limit must be a finite number.")
      .positive("Approval limit must be greater than zero.")
      .max(MAX_ADMIN_MONETARY_AMOUNT, "Approval limit exceeds permitted ceiling.")
      .optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one updatable officer field must be provided.",
  });

export type AdminOfficerUpdateInput = z.infer<typeof AdminOfficerUpdateSchema>;

export const AdminApplicationQuerySchema = z
  .object({
    assignment: z.enum(["all", "unassigned", "assigned"]).default("all"),
    status: z.nativeEnum(ApplicationStatus).optional(),
    productCode: optionalTrimmed(64),
    assignedOfficerId: optionalTrimmed(64),
    search: optionalTrimmed(100),
    page: z.coerce.number().int().min(1).max(1000).default(1),
    pageSize: z.coerce.number().int().min(1).max(50).default(10),
  })
  .strict();

export type AdminApplicationQueryInput = z.infer<typeof AdminApplicationQuerySchema>;

export const AdminAssignApplicationSchema = z
  .object({
    officerUserId: z.string().trim().min(1, "Target bank officer ID is required.").max(100),
    expectedAssignedOfficerId: nullableTrimmed(100),
    reason: z
      .string()
      .trim()
      .min(5, "Assignment reason must be at least 5 characters.")
      .max(500, "Assignment reason must not exceed 500 characters."),
  })
  .strict();

export type AdminAssignApplicationInput = z.infer<typeof AdminAssignApplicationSchema>;

const productBaseFields = {
  name: z.string().trim().min(3, "Product name is too short.").max(120),
  description: z.string().trim().min(10, "Product description must be at least 10 characters.").max(1000),
  minAmount: z
    .number()
    .finite()
    .positive("Minimum amount must be greater than zero.")
    .max(MAX_ADMIN_MONETARY_AMOUNT),
  maxAmount: z
    .number()
    .finite()
    .positive("Maximum amount must be greater than zero.")
    .max(MAX_ADMIN_MONETARY_AMOUNT),
  minTenureMonths: z.number().int().min(1, "Minimum tenure must be at least 1 month.").max(360),
  maxTenureMonths: z.number().int().min(1).max(360),
  minInterestRate: z.number().finite().min(0).max(100),
  maxInterestRate: z.number().finite().min(0).max(100),
  processingFeePercentage: z.number().finite().min(0).max(25).default(1.0),
  isActive: z.boolean().default(true),
};

export const AdminCreateProductSchema = z
  .object({
    productCode: z
      .string()
      .trim()
      .toUpperCase()
      .regex(
        /^[A-Z0-9_]{3,50}$/,
        "Product code must be 3-50 uppercase alphanumeric or underscore characters."
      ),
    ...productBaseFields,
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.maxAmount < data.minAmount) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["maxAmount"],
        message: "Maximum loan amount must be greater than or equal to minimum amount.",
      });
    }
    if (data.maxTenureMonths < data.minTenureMonths) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["maxTenureMonths"],
        message: "Maximum tenure must be greater than or equal to minimum tenure.",
      });
    }
    if (data.maxInterestRate < data.minInterestRate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["maxInterestRate"],
        message: "Maximum interest rate must be greater than or equal to minimum interest rate.",
      });
    }
  });

export type AdminCreateProductInput = z.infer<typeof AdminCreateProductSchema>;

export const AdminUpdateProductSchema = z
  .object({
    name: productBaseFields.name.optional(),
    description: productBaseFields.description.optional(),
    minAmount: productBaseFields.minAmount.optional(),
    maxAmount: productBaseFields.maxAmount.optional(),
    minTenureMonths: productBaseFields.minTenureMonths.optional(),
    maxTenureMonths: productBaseFields.maxTenureMonths.optional(),
    minInterestRate: productBaseFields.minInterestRate.optional(),
    maxInterestRate: productBaseFields.maxInterestRate.optional(),
    processingFeePercentage: productBaseFields.processingFeePercentage.optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one product field must be provided for update.",
  });

export type AdminUpdateProductInput = z.infer<typeof AdminUpdateProductSchema>;

export const AdminCreateRuleSchema = z
  .object({
    ruleCode: z.enum(SUPPORTED_RULE_CODES),
    name: z.string().trim().min(3).max(120),
    description: z.string().trim().min(5).max(500),
    operator: z.enum(SUPPORTED_RULE_OPERATORS),
    thresholdValue: z.string().trim().min(1).max(200),
    weight: z.number().int().min(1).max(100).default(15),
    isMandatory: z.boolean().default(true),
    errorMessage: z.string().trim().min(5).max(500),
    isActive: z.boolean().default(true),
  })
  .strict()
  .superRefine((data, ctx) => {
    const check = validateRuleConfiguration({
      ruleCode: data.ruleCode,
      operator: data.operator,
      thresholdValue: data.thresholdValue,
    });
    if (!check.isValid) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["thresholdValue"],
        message: check.message,
      });
    }
  });

export type AdminCreateRuleInput = z.infer<typeof AdminCreateRuleSchema>;

export const AdminUpdateRuleSchema = z
  .object({
    name: z.string().trim().min(3).max(120).optional(),
    description: z.string().trim().min(5).max(500).optional(),
    operator: z.enum(SUPPORTED_RULE_OPERATORS).optional(),
    thresholdValue: z.string().trim().min(1).max(200).optional(),
    weight: z.number().int().min(1).max(100).optional(),
    isMandatory: z.boolean().optional(),
    errorMessage: z.string().trim().min(5).max(500).optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one eligibility rule field must be provided for update.",
  });

export type AdminUpdateRuleInput = z.infer<typeof AdminUpdateRuleSchema>;

export const AdminCreateDocumentRequirementSchema = z
  .object({
    documentType: z.enum(SUPPORTED_DOCUMENT_TYPES),
    name: z.string().trim().min(3).max(150),
    description: z.string().trim().min(5).max(500),
    isMandatory: z.boolean().default(true),
    employmentType: z.enum(SUPPORTED_DOC_EMPLOYMENT_APPLICABILITY).default("ALL"),
  })
  .strict();

export type AdminCreateDocumentRequirementInput = z.infer<
  typeof AdminCreateDocumentRequirementSchema
>;

export const AdminUpdateDocumentRequirementSchema = z
  .object({
    documentType: z.enum(SUPPORTED_DOCUMENT_TYPES).optional(),
    name: z.string().trim().min(3).max(150).optional(),
    description: z.string().trim().min(5).max(500).optional(),
    isMandatory: z.boolean().optional(),
    employmentType: z.enum(SUPPORTED_DOC_EMPLOYMENT_APPLICABILITY).optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one document requirement field must be provided.",
  });

export type AdminUpdateDocumentRequirementInput = z.infer<
  typeof AdminUpdateDocumentRequirementSchema
>;

export const AdminAuditLogQuerySchema = z
  .object({
    action: optionalTrimmed(100),
    entityType: optionalTrimmed(64),
    actorRole: z.nativeEnum(UserRole).optional(),
    fromDate: optionalTrimmed(40),
    toDate: optionalTrimmed(40),
    page: z.coerce.number().int().min(1).max(1000).default(1),
    pageSize: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();

export type AdminAuditLogQueryInput = z.infer<typeof AdminAuditLogQuerySchema>;

export function serializeAdminProductSummary(product: {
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
  createdAt: Date;
  updatedAt: Date;
  _count?: {
    rules: number;
    documentRequirements: number;
    applications: number;
    assessments: number;
  };
}) {
  return {
    id: product.id,
    productCode: product.productCode,
    name: product.name,
    description: product.description,
    minAmount: toRequiredFinancialNumber(product.minAmount, "minAmount"),
    maxAmount: toRequiredFinancialNumber(product.maxAmount, "maxAmount"),
    minTenureMonths: product.minTenureMonths,
    maxTenureMonths: product.maxTenureMonths,
    minInterestRate: toRequiredFinancialNumber(product.minInterestRate, "minInterestRate"),
    maxInterestRate: toRequiredFinancialNumber(product.maxInterestRate, "maxInterestRate"),
    processingFeePercentage: toRequiredFinancialNumber(
      product.processingFeePercentage,
      "processingFeePercentage"
    ),
    isActive: product.isActive,
    createdAt: product.createdAt.toISOString(),
    updatedAt: product.updatedAt.toISOString(),
    counts: product._count
      ? {
          rules: product._count.rules,
          documentRequirements: product._count.documentRequirements,
          applications: product._count.applications,
          assessments: product._count.assessments,
        }
      : undefined,
  };
}

export function serializeAdminApplicationSummary(app: {
  id: string;
  applicationNumber: string;
  status: ApplicationStatus;
  requestedAmount: Prisma.Decimal;
  requestedTenureMonths: number;
  submissionDate: Date | null;
  updatedAt: Date;
  assignedOfficerId: string | null;
  applicant: {
    firstName: string;
    lastName: string;
    employmentType: string;
  };
  product: {
    id: string;
    productCode: string;
    name: string;
  };
  assignedOfficer: {
    id: string;
    firstName: string;
    lastName: string;
    email: string;
    isActive: boolean;
    officerProfile: {
      employeeCode: string;
      department: string;
      designation: string;
      approvalLimitAmount: Prisma.Decimal;
    } | null;
  } | null;
}) {
  return {
    id: app.id,
    applicationNumber: app.applicationNumber,
    status: app.status,
    requestedAmount: toRequiredFinancialNumber(app.requestedAmount, "requestedAmount"),
    requestedTenureMonths: app.requestedTenureMonths,
    submissionDate: app.submissionDate ? app.submissionDate.toISOString() : null,
    updatedAt: app.updatedAt.toISOString(),
    assignedOfficerId: app.assignedOfficerId,
    applicant: {
      fullName: `${app.applicant.firstName} ${app.applicant.lastName}`.trim(),
      employmentType: app.applicant.employmentType,
    },
    product: {
      id: app.product.id,
      productCode: app.product.productCode,
      name: app.product.name,
    },
    assignedOfficer: app.assignedOfficer
      ? {
          userId: app.assignedOfficer.id,
          name: `${app.assignedOfficer.firstName} ${app.assignedOfficer.lastName}`.trim(),
          email: app.assignedOfficer.email,
          isActive: app.assignedOfficer.isActive,
          employeeCode: app.assignedOfficer.officerProfile?.employeeCode ?? null,
          department: app.assignedOfficer.officerProfile?.department ?? null,
          designation: app.assignedOfficer.officerProfile?.designation ?? null,
          approvalLimitAmount:
            toFinancialNumber(app.assignedOfficer.officerProfile?.approvalLimitAmount) ?? null,
        }
      : null,
  };
}
