import { z } from "zod";
import { ApplicationStatus } from "@/generated/prisma/enums";
import {
  EligibilityStatusEnum,
  EmploymentTypeEnum,
  MAX_STANDALONE_FINANCIAL_AMOUNT,
} from "@/types/domain";

const ProductCodeSchema = z
  .string()
  .trim()
  .min(2, "Product code must be at least 2 characters.")
  .max(64, "Product code must not exceed 64 characters.")
  .regex(/^[A-Za-z0-9_-]+$/, "Product code contains invalid characters.");

const EmploymentFilterSchema = z.enum(["SALARIED", "SELF_EMPLOYED", "ALL"]);

// ---------------------------------------------------------------------------
// Tool A: list_loan_products
// ---------------------------------------------------------------------------
export const ListLoanProductsInputSchema = z
  .object({
    employmentType: z.enum(["SALARIED", "SELF_EMPLOYED"]).optional(),
    requestedAmount: z
      .number()
      .finite("Requested loan amount must be a finite number.")
      .positive("Requested loan amount must be greater than zero.")
      .max(MAX_STANDALONE_FINANCIAL_AMOUNT)
      .optional(),
  })
  .strict();

export const ListLoanProductsOutputSchema = z
  .object({
    count: z.number().int().min(0),
    products: z.array(
      z
        .object({
          productCode: z.string(),
          name: z.string(),
          description: z.string(),
          minAmount: z.number(),
          maxAmount: z.number(),
          minTenureMonths: z.number().int(),
          maxTenureMonths: z.number().int(),
          minInterestRate: z.number(),
          maxInterestRate: z.number(),
          processingFeePercentage: z.number(),
          supportedEmploymentCategories: z.array(
            z.enum(["SALARIED", "SELF_EMPLOYED"])
          ),
        })
        .strict()
    ),
  })
  .strict();

// ---------------------------------------------------------------------------
// Tool B: get_product_details
// ---------------------------------------------------------------------------
export const GetProductDetailsInputSchema = z
  .object({
    productCode: ProductCodeSchema,
  })
  .strict();

export const GetProductDetailsOutputSchema = z
  .object({
    productCode: z.string(),
    name: z.string(),
    description: z.string(),
    minAmount: z.number(),
    maxAmount: z.number(),
    minTenureMonths: z.number().int(),
    maxTenureMonths: z.number().int(),
    minInterestRate: z.number(),
    maxInterestRate: z.number(),
    processingFeePercentage: z.number(),
    supportedEmploymentCategories: z.array(z.enum(["SALARIED", "SELF_EMPLOYED"])),
    policyCriteriaSummaries: z.array(
      z
        .object({
          name: z.string(),
          category: z.string(),
          description: z.string(),
          isMandatory: z.boolean(),
        })
        .strict()
    ),
  })
  .strict();

// ---------------------------------------------------------------------------
// Tool C: calculate_emi_estimate
// ---------------------------------------------------------------------------
export const CalculateEmiEstimateInputSchema = z
  .object({
    productCode: ProductCodeSchema.default("PL_STANDARD"),
    principalAmount: z
      .number()
      .finite("Principal amount must be a finite number.")
      .positive("Principal amount must be greater than zero.")
      .max(MAX_STANDALONE_FINANCIAL_AMOUNT),
    tenureMonths: z
      .number()
      .int("Tenure must be a whole number of months.")
      .min(1)
      .max(360),
    annualInterestRate: z
      .number()
      .finite("Annual interest rate must be a finite number.")
      .min(0)
      .max(100)
      .optional(),
  })
  .strict();

export const CalculateEmiEstimateOutputSchema = z
  .object({
    isValid: z.boolean(),
    isIndicativeEstimate: z.literal(true),
    productCode: z.string(),
    productName: z.string(),
    principalAmount: z.number(),
    interestRateUsed: z.number(),
    tenureMonths: z.number().int(),
    monthlyEmi: z.number(),
    totalInterest: z.number(),
    totalRepayment: z.number(),
    validationErrors: z.array(z.string()),
    disclaimer: z.string(),
  })
  .strict();

// ---------------------------------------------------------------------------
// Tool D: get_product_document_requirements
// ---------------------------------------------------------------------------
export const GetProductDocumentRequirementsInputSchema = z
  .object({
    productCode: ProductCodeSchema,
    employmentType: EmploymentFilterSchema.optional().default("ALL"),
  })
  .strict();

export const GetProductDocumentRequirementsOutputSchema = z
  .object({
    productCode: z.string(),
    productName: z.string(),
    employmentFilter: EmploymentFilterSchema,
    count: z.number().int().min(0),
    requirements: z.array(
      z
        .object({
          name: z.string(),
          documentType: z.string(),
          isMandatory: z.boolean(),
          employmentType: z.string(),
          description: z.string(),
        })
        .strict()
    ),
  })
  .strict();

// ---------------------------------------------------------------------------
// Tool E: explain_application_process
// ---------------------------------------------------------------------------
export const PROCESS_TOPICS = [
  "OVERVIEW",
  "DOCUMENTS",
  "ASSESSMENT",
  "UNDERWRITING_TIMELINE",
  "WITHDRAWAL_RESUBMISSION",
] as const;

export const ExplainApplicationProcessInputSchema = z
  .object({
    topic: z.enum(PROCESS_TOPICS).optional().default("OVERVIEW"),
  })
  .strict();

export const ExplainApplicationProcessOutputSchema = z
  .object({
    topic: z.enum(PROCESS_TOPICS),
    title: z.string(),
    summary: z.string(),
    stages: z.array(z.string()),
    disclaimer: z.string(),
  })
  .strict();

// ---------------------------------------------------------------------------
// Tool F: collect_assessment_parameters
// ---------------------------------------------------------------------------
export const CollectAssessmentParametersInputSchema = z
  .object({
    requestedAmount: z
      .number()
      .finite("Requested loan amount must be finite.")
      .positive("Requested loan amount must be greater than zero.")
      .max(MAX_STANDALONE_FINANCIAL_AMOUNT),
    monthlyNetIncome: z
      .number()
      .finite("Monthly net income must be finite.")
      .positive("Monthly net income must be greater than zero.")
      .max(MAX_STANDALONE_FINANCIAL_AMOUNT),
    existingMonthlyEmi: z
      .number()
      .finite("Existing monthly EMI must be finite.")
      .min(0, "Existing monthly EMI cannot be negative.")
      .max(MAX_STANDALONE_FINANCIAL_AMOUNT)
      .default(0),
    age: z
      .number()
      .int("Age must be a whole number of years.")
      .min(18, "Applicant must be at least 18 years old.")
      .max(75, "Age exceeds supported maximum."),
    requestedTenureMonths: z
      .number()
      .int("Tenure must be a whole number of months.")
      .min(1)
      .max(360),
    employmentType: EmploymentTypeEnum,
    creditScore: z.number().int().min(300).max(900).optional(),
    productCode: ProductCodeSchema.optional().default("PL_STANDARD"),
  })
  .strict();

export const CollectAssessmentParametersOutputSchema = z
  .object({
    persistedForApplicant: z.boolean(),
    productCode: z.string(),
    productName: z.string(),
    status: EligibilityStatusEnum,
    financialMetrics: z
      .object({
        monthlyIncome: z.number(),
        existingEmi: z.number(),
        requestedAmount: z.number(),
        requestedTenureMonths: z.number().int(),
        indicativeInterestRate: z.number(),
        proposedMonthlyEmi: z.number(),
        existingFoirPercentage: z.number(),
        totalFoirPercentage: z.number(),
        maxEligibleAmount: z.number(),
        availableMonthlyCapacity: z.number(),
      })
      .strict(),
    criteria: z.array(
      z
        .object({
          criterion: z.string(),
          applicantValue: z.string(),
          requiredValue: z.string(),
          status: z.enum(["PASS", "FAIL"]),
          explanation: z.string(),
          isMandatory: z.boolean(),
        })
        .strict()
    ),
    reasons: z.array(z.string()),
    nextSteps: z.array(z.string()),
    requiresMoreInformation: z.boolean(),
    missingInformation: z.array(z.string()),
    optionalRuleFailures: z.array(z.string()),
    disclaimer: z.string(),
    evaluatedAt: z.string(),
  })
  .strict();

// ---------------------------------------------------------------------------
// Tool G: get_my_application_statuses
// ---------------------------------------------------------------------------
export const GetMyApplicationStatusesInputSchema = z
  .object({
    limit: z
      .number()
      .int("Limit must be a whole integer.")
      .min(1, "Limit must be at least 1.")
      .max(10, "Limit must not exceed 10.")
      .optional()
      .default(5),
  })
  .strict();

export const GetMyApplicationStatusesOutputSchema = z
  .object({
    count: z.number().int().min(0),
    applications: z.array(
      z
        .object({
          applicationNumber: z.string(),
          productName: z.string(),
          productCode: z.string(),
          status: z.nativeEnum(ApplicationStatus),
          requestedAmount: z.number(),
          requestedTenureMonths: z.number().int(),
          submissionDate: z.string().nullable(),
          uploadedDocumentCount: z.number().int().min(0),
        })
        .strict()
    ),
  })
  .strict();

// ---------------------------------------------------------------------------
// Tool H: get_my_application_assessment_summary
// ---------------------------------------------------------------------------
export const GetMyApplicationAssessmentSummaryInputSchema = z
  .object({
    applicationNumber: z
      .string()
      .trim()
      .min(4, "Application number is required.")
      .max(40, "Application number is too long.")
      .regex(/^[A-Za-z0-9-]+$/, "Application number contains invalid characters."),
  })
  .strict();

export const GetMyApplicationAssessmentSummaryOutputSchema = z
  .object({
    applicationNumber: z.string(),
    applicationStatus: z.nativeEnum(ApplicationStatus),
    productName: z.string(),
    productCode: z.string(),
    hasAssessment: z.boolean(),
    assessment: z
      .object({
        status: z.string(),
        requestedAmount: z.number(),
        requestedTenureMonths: z.number().int(),
        eligibleAmount: z.number().nullable(),
        indicativeInterestRate: z.number().nullable(),
        indicativeEmi: z.number().nullable(),
        existingFoirPercentage: z.number().nullable(),
        totalFoirPercentage: z.number().nullable(),
        summary: z.string(),
        evaluatedAt: z.string(),
        criteria: z.array(
          z
            .object({
              criterionName: z.string(),
              criterionCategory: z.string(),
              passed: z.boolean(),
              actualValue: z.string(),
              expectedValue: z.string(),
              explanation: z.string(),
              isMandatory: z.boolean(),
            })
            .strict()
        ),
      })
      .strict()
      .nullable(),
    disclaimer: z.string(),
  })
  .strict();
