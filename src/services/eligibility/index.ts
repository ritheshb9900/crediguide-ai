import { UserRole } from "@/generated/prisma/enums";
import { parsePersistableFoirRatio } from "@/lib/applicant/applications";
import { SessionContext } from "@/lib/auth/types";
import { toRequiredFinancialNumber } from "@/lib/financial";
import { getDataProvider } from "@/services/data";
import {
  DeterministicAssessmentResponse,
  EligibilityAssessmentRequest,
  EligibilityAssessmentRequestSchema,
} from "@/types/domain";
import { evaluateLoanEligibility } from "./engine";

export class EligibilityServiceError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "EligibilityServiceError";
  }
}

export interface AssessLoanEligibilityOptions {
  /**
   * Verified server-side session context.
   * Standalone calculations NEVER trust caller-supplied email for DB ownership
   * and NEVER upsert or modify Applicant profile records.
   */
  sessionContext?: SessionContext | null;
  /**
   * When true and paired with an authenticated LOAN_APPLICANT sessionContext
   * carrying a real applicantId, persists an indicative EligibilityAssessment
   * record linked strictly to sessionContext.applicantId.
   */
  persistAssessment?: boolean;
  source?: string;
}

/**
 * Service that orchestrates deterministic loan eligibility evaluation:
 * 1. Validates financial and loan parameter bounds
 * 2. Resolves an active LoanProduct (rejecting missing or inactive products)
 * 3. Fetches active rules and document requirements from ILoanDataProvider
 * 4. Evaluates the applicant deterministically
 * 5. Enforces FOIR Decimal(5,2) bounds
 * 6. Optionally persists an EligibilityAssessment strictly for an authenticated LOAN_APPLICANT
 *    without ever mutating or upserting Applicant profile records
 */
export async function assessLoanEligibility(
  request: EligibilityAssessmentRequest,
  options: AssessLoanEligibilityOptions = {}
): Promise<DeterministicAssessmentResponse> {
  const parsedRequest = EligibilityAssessmentRequestSchema.safeParse(request);
  if (!parsedRequest.success) {
    throw new EligibilityServiceError(
      400,
      "VALIDATION_FAILED",
      "Input validation failed. Please verify applicant financial figures and loan parameters.",
      { fieldErrors: parsedRequest.error.flatten().fieldErrors }
    );
  }

  const validRequest = parsedRequest.data;
  const dataProvider = getDataProvider();

  // 1. Resolve Loan Product strictly (reject unknown or inactive products; never silently downgrade)
  let product = null;
  const requestedCode = validRequest.productCode?.trim();
  const requestedId = validRequest.productId?.trim();

  if (requestedCode) {
    product = await dataProvider.getLoanProductByCode(requestedCode);
    if (!product) {
      throw new EligibilityServiceError(
        404,
        "PRODUCT_NOT_FOUND",
        "Requested loan product was not found."
      );
    }
    if (!product.isActive) {
      throw new EligibilityServiceError(
        409,
        "PRODUCT_INACTIVE",
        "Requested loan product is currently inactive and cannot be evaluated."
      );
    }
  } else if (requestedId) {
    const activeProducts = await dataProvider.getLoanProducts();
    product = activeProducts.find((p) => p.id === requestedId && p.isActive) || null;
    if (!product) {
      throw new EligibilityServiceError(
        404,
        "PRODUCT_NOT_AVAILABLE",
        "Requested loan product was not found or is currently inactive."
      );
    }
  } else {
    const stdProduct = await dataProvider.getLoanProductByCode("PL_STANDARD");
    if (stdProduct && stdProduct.isActive) {
      product = stdProduct;
    } else {
      const activeProducts = await dataProvider.getLoanProducts();
      product = activeProducts.find((p) => p.isActive) || null;
    }

    if (!product) {
      throw new EligibilityServiceError(
        409,
        "PRODUCT_UNAVAILABLE",
        "No active loan product is currently available for eligibility evaluation."
      );
    }
  }

  // Ensure product financial numbers convert safely via Decimal boundary helpers
  const normalizedProduct = {
    ...product,
    minAmount: toRequiredFinancialNumber(product.minAmount, "minAmount"),
    maxAmount: toRequiredFinancialNumber(product.maxAmount, "maxAmount"),
    minInterestRate: toRequiredFinancialNumber(product.minInterestRate, "minInterestRate"),
    maxInterestRate: toRequiredFinancialNumber(product.maxInterestRate, "maxInterestRate"),
    processingFeePercentage: toRequiredFinancialNumber(
      product.processingFeePercentage,
      "processingFeePercentage"
    ),
  };

  // 2. Fetch Rules and Document Requirements through data provider abstraction
  const [rawRules, documents] = await Promise.all([
    dataProvider.getEligibilityRules(normalizedProduct.id),
    dataProvider.getDocumentRequirements(normalizedProduct.id),
  ]);
  const activeRules = rawRules.filter((r) => r.isActive);

  // 3. Execute Deterministic Evaluation Engine
  const evaluationResult = evaluateLoanEligibility({
    applicant: validRequest.applicant,
    requestedAmount: validRequest.requestedAmount,
    requestedTenureMonths: validRequest.requestedTenureMonths,
    product: normalizedProduct,
    rules: activeRules,
    documents,
  });

  // 4. Validate FOIR against persisted Decimal(5, 2) ceiling [0, 999.99]
  const foirRatio = parsePersistableFoirRatio(
    evaluationResult.financialMetrics.existingFoirPercentage
  );
  if (foirRatio === null) {
    throw new EligibilityServiceError(
      400,
      "FOIR_OUT_OF_RANGE",
      "Existing monthly EMI relative to monthly net income produces an unrepresentable FOIR ratio (exceeds 999.99)."
    );
  }

  // 5. Persist EligibilityAssessment ONLY for an authenticated LOAN_APPLICANT with a verified applicantId.
  // NEVER upsert/modify Applicant records and NEVER trust caller-supplied email for persistence ownership.
  const verifiedApplicantId =
    options.persistAssessment === true &&
    options.sessionContext &&
    options.sessionContext.user.role === UserRole.LOAN_APPLICANT &&
    typeof options.sessionContext.applicantId === "string" &&
    options.sessionContext.applicantId.trim().length > 0 &&
    !options.sessionContext.applicantId.startsWith("demo-app-")
      ? options.sessionContext.applicantId
      : null;

  if (verifiedApplicantId) {
    try {
      await dataProvider.saveAssessment({
        applicantId: verifiedApplicantId,
        productId: normalizedProduct.id,
        requestedAmount: validRequest.requestedAmount,
        requestedTenureMonths: validRequest.requestedTenureMonths,
        status: evaluationResult.status,
        eligibleAmount: evaluationResult.financialMetrics.maxEligibleAmount,
        indicativeInterestRate: evaluationResult.financialMetrics.indicativeInterestRate,
        indicativeEmi: evaluationResult.financialMetrics.proposedMonthlyEmi,
        foir: foirRatio,
        confidenceScore: 1.0,
        riskTier:
          evaluationResult.status === "ELIGIBLE"
            ? "LOW"
            : evaluationResult.status === "CONDITIONAL"
            ? "MODERATE"
            : "HIGH",
        summary: evaluationResult.reasons.join(" "),
        disclaimer: evaluationResult.disclaimer,
        source: options.source ?? "DETERMINISTIC_API",
        criteria: evaluationResult.criteria.map((c) => ({
          criterionName: c.criterion,
          criterionCategory: "POLICY_RULE",
          passed: c.status === "PASS",
          actualValue: c.applicantValue,
          expectedValue: c.requiredValue,
          explanation: c.explanation,
          isMandatory: Boolean(c.isMandatory),
        })),
      });
    } catch (err) {
      // Non-fatal logging: exploratory persistence failure must never break calculation output
      console.warn("Notice: Exploratory assessment persistence skipped:", err);
    }
  }

  return evaluationResult;
}

export * from "./engine";
export * from "./financial-math";
