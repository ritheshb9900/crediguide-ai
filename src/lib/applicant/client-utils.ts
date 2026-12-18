import { calculateReducingBalanceEmi } from "@/services/eligibility/financial-math";

export interface ProductEmiBounds {
  minAmount: number;
  maxAmount: number;
  minInterestRate: number;
  maxInterestRate: number;
  minTenureMonths: number;
  maxTenureMonths: number;
}

export interface EmiEstimateInput {
  amount: number;
  annualRatePercent: number;
  tenureMonths: number;
  product: ProductEmiBounds;
}

export interface EmiEstimateResult {
  isValid: boolean;
  errors: {
    amount?: string;
    annualRatePercent?: string;
    tenureMonths?: string;
  };
  monthlyEmi: number;
  totalRepayment: number;
  totalInterestPayable: number;
}

/**
 * Pure browser-safe EMI estimator using the centralized reducing-balance formula.
 */
export function computeProductEmiEstimate(input: EmiEstimateInput): EmiEstimateResult {
  const errors: EmiEstimateResult["errors"] = {};
  const { amount, annualRatePercent, tenureMonths, product } = input;

  if (!Number.isFinite(amount) || amount <= 0) {
    errors.amount = "Loan amount must be greater than ₹0.";
  } else if (amount < product.minAmount || amount > product.maxAmount) {
    errors.amount = `Loan amount must be between ₹${product.minAmount.toLocaleString("en-IN")} and ₹${product.maxAmount.toLocaleString("en-IN")}.`;
  }

  if (!Number.isFinite(annualRatePercent) || annualRatePercent < 0) {
    errors.annualRatePercent = "Interest rate cannot be negative.";
  } else if (
    annualRatePercent < product.minInterestRate ||
    annualRatePercent > product.maxInterestRate
  ) {
    errors.annualRatePercent = `Interest rate must be between ${product.minInterestRate.toFixed(2)}% and ${product.maxInterestRate.toFixed(2)}%.`;
  }

  if (!Number.isFinite(tenureMonths) || !Number.isInteger(tenureMonths) || tenureMonths <= 0) {
    errors.tenureMonths = "Tenure must be a whole number of months greater than 0.";
  } else if (
    tenureMonths < product.minTenureMonths ||
    tenureMonths > product.maxTenureMonths
  ) {
    errors.tenureMonths = `Tenure must be between ${product.minTenureMonths} and ${product.maxTenureMonths} months.`;
  }

  if (Object.keys(errors).length > 0) {
    return {
      isValid: false,
      errors,
      monthlyEmi: 0,
      totalRepayment: 0,
      totalInterestPayable: 0,
    };
  }

  const monthlyEmi = calculateReducingBalanceEmi(
    amount,
    annualRatePercent,
    tenureMonths
  );
  const totalRepayment = Math.round(monthlyEmi * tenureMonths * 100) / 100;
  const totalInterestPayable = Math.max(
    0,
    Math.round((totalRepayment - amount) * 100) / 100
  );

  return {
    isValid: true,
    errors: {},
    monthlyEmi,
    totalRepayment,
    totalInterestPayable,
  };
}

/**
 * Pure browser-safe check for whether a document requirement applies to an applicant's employment type.
 */
export function isDocumentRequirementApplicable(
  requirementEmploymentType: string | null | undefined,
  applicantEmploymentType: string | null | undefined
): boolean {
  if (!requirementEmploymentType || requirementEmploymentType.trim().toUpperCase() === "ALL") {
    return true;
  }

  const reqEmp = requirementEmploymentType.trim().toUpperCase();
  const cleaned = (applicantEmploymentType || "")
    .trim()
    .toUpperCase()
    .replace(/[-_\s]+/g, "");

  if (cleaned.includes("SALARIED")) {
    return reqEmp === "SALARIED";
  }

  if (
    cleaned.includes("SELF") ||
    cleaned.includes("EMPLOYED") ||
    cleaned.includes("BUSINESS") ||
    cleaned.includes("PROFESSIONAL")
  ) {
    return reqEmp === "SELF_EMPLOYED" || reqEmp.includes("SELF");
  }

  // When profile employmentType is not selected yet, show all requirements
  return true;
}
