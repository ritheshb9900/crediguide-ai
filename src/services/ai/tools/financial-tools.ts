import { z } from "zod";
import { UserRole } from "@/generated/prisma/enums";
import { computeProductEmiEstimate } from "@/lib/applicant/client-utils";
import { assessLoanEligibility, EligibilityServiceError } from "@/services/eligibility";
import { EmploymentType } from "@/types/domain";
import { resolveActiveProductForTool } from "./product-tools";
import {
  CalculateEmiEstimateInputSchema,
  CalculateEmiEstimateOutputSchema,
  CollectAssessmentParametersInputSchema,
  CollectAssessmentParametersOutputSchema,
} from "./schemas";
import { ToolExecutionContext, ToolExecutionError } from "./types";

const EMI_DISCLAIMER =
  "Indicative EMI estimate calculated using the reducing-balance formula at the specified/product minimum rate. An EMI estimate does not constitute eligibility qualification or loan approval.";

export async function executeCalculateEmiEstimate(
  input: z.infer<typeof CalculateEmiEstimateInputSchema>
): Promise<z.infer<typeof CalculateEmiEstimateOutputSchema>> {
  const product = await resolveActiveProductForTool(input.productCode);
  const interestRateUsed = input.annualInterestRate ?? product.minInterestRate;

  const estimate = computeProductEmiEstimate({
    amount: input.principalAmount,
    annualRatePercent: interestRateUsed,
    tenureMonths: input.tenureMonths,
    product: {
      minAmount: product.minAmount,
      maxAmount: product.maxAmount,
      minInterestRate: product.minInterestRate,
      maxInterestRate: product.maxInterestRate,
      minTenureMonths: product.minTenureMonths,
      maxTenureMonths: product.maxTenureMonths,
    },
  });

  if (!estimate.isValid) {
    const messages = Object.values(estimate.errors).filter(
      (msg): msg is string => typeof msg === "string" && msg.length > 0
    );
    throw new ToolExecutionError(
      400,
      "VALIDATION_FAILED",
      messages.join(" ") || "Loan parameters fall outside active product limits.",
      { fieldErrors: estimate.errors }
    );
  }

  return {
    isValid: true,
    isIndicativeEstimate: true,
    productCode: product.productCode,
    productName: product.name,
    principalAmount: input.principalAmount,
    interestRateUsed,
    tenureMonths: input.tenureMonths,
    monthlyEmi: estimate.monthlyEmi,
    totalInterest: estimate.totalInterestPayable,
    totalRepayment: estimate.totalRepayment,
    validationErrors: [],
    disclaimer: EMI_DISCLAIMER,
  };
}

export async function executeCollectAssessmentParameters(
  input: z.infer<typeof CollectAssessmentParametersInputSchema>,
  context: ToolExecutionContext
): Promise<z.infer<typeof CollectAssessmentParametersOutputSchema>> {
  const verifiedApplicantSession =
    context.isAuthenticated &&
    context.userRole === UserRole.LOAN_APPLICANT &&
    context.sessionContext &&
    typeof context.applicantId === "string" &&
    context.applicantId.trim().length > 0
      ? context.sessionContext
      : null;

  try {
    const assessment = await assessLoanEligibility(
      {
        applicant: {
          firstName: "Applicant",
          lastName: "Preview",
          email: "applicant@preview.invalid",
          phone: "9876543210",
          age: input.age,
          employmentType: input.employmentType as EmploymentType,
          employerName: "Not Disclosed",
          monthlyNetIncome: input.monthlyNetIncome,
          existingMonthlyEmi: input.existingMonthlyEmi,
          creditScore: input.creditScore,
        },
        requestedAmount: input.requestedAmount,
        requestedTenureMonths: input.requestedTenureMonths,
        productCode: input.productCode,
      },
      {
        sessionContext: verifiedApplicantSession,
        persistAssessment: Boolean(verifiedApplicantSession),
        source: "CHATBOT",
      }
    );

    // Notify server-side orchestrator with applicant-safe full assessment (riskAssessment stripped)
    // so UI result cards never trigger a second duplicate DB write.
    if (context.onAssessmentComputed) {
      const safeAssessmentForUi = { ...assessment };
      delete safeAssessmentForUi.riskAssessment;
      context.onAssessmentComputed(safeAssessmentForUi);
    }

    // Strictly sanitize output: omit riskAssessment (officer-only), internal product IDs, and applicant PII
    return {
      persistedForApplicant: Boolean(verifiedApplicantSession),
      productCode: assessment.loanProduct.productCode,
      productName: assessment.loanProduct.name,
      status: assessment.status,
      financialMetrics: {
        monthlyIncome: assessment.financialMetrics.monthlyIncome,
        existingEmi: assessment.financialMetrics.existingEmi,
        requestedAmount: assessment.financialMetrics.requestedAmount,
        requestedTenureMonths: assessment.financialMetrics.requestedTenureMonths,
        indicativeInterestRate: assessment.financialMetrics.indicativeInterestRate,
        proposedMonthlyEmi: assessment.financialMetrics.proposedMonthlyEmi,
        existingFoirPercentage: assessment.financialMetrics.existingFoirPercentage,
        totalFoirPercentage: assessment.financialMetrics.totalFoirPercentage,
        maxEligibleAmount: assessment.financialMetrics.maxEligibleAmount,
        availableMonthlyCapacity:
          assessment.financialMetrics.availableMonthlyCapacity,
      },
      criteria: assessment.criteria.map((c) => ({
        criterion: c.criterion,
        applicantValue: c.applicantValue,
        requiredValue: c.requiredValue,
        status: c.status,
        explanation: c.explanation,
        isMandatory: Boolean(c.isMandatory),
      })),
      reasons: assessment.reasons,
      nextSteps: assessment.nextSteps,
      requiresMoreInformation: Boolean(assessment.requiresMoreInformation),
      missingInformation: assessment.missingInformation ?? [],
      optionalRuleFailures: assessment.optionalRuleFailures ?? [],
      disclaimer: assessment.disclaimer,
      evaluatedAt: assessment.evaluatedAt,
    };
  } catch (err) {
    if (err instanceof EligibilityServiceError) {
      const code =
        err.code === "PRODUCT_NOT_FOUND" ||
        err.code === "PRODUCT_INACTIVE" ||
        err.code === "POLICY_CONFIGURATION_INVALID" ||
        err.code === "FOIR_OUT_OF_RANGE" ||
        err.code === "VALIDATION_FAILED"
          ? err.code
          : "VALIDATION_FAILED";
      throw new ToolExecutionError(err.status, code, err.message);
    }
    throw err;
  }
}
