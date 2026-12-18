import { NextResponse } from "next/server";
import { UserRole } from "@/generated/prisma/enums";
import { requireRole } from "@/lib/auth/rbac";
import { toRequiredFinancialNumber } from "@/lib/financial";
import {
  ILoanDataProvider,
  LoanProductData,
  EligibilityRuleData,
  DocumentRequirementData,
} from "@/services/data/types";
export {
  computeProductEmiEstimate,
  type EmiEstimateInput,
  type EmiEstimateResult,
  type ProductEmiBounds,
} from "@/lib/applicant/client-utils";

export type SupportedEmploymentCategory = "SALARIED" | "SELF_EMPLOYED";

export interface CatalogueEligibilityRule {
  id: string;
  ruleCode: string;
  name: string;
  description: string;
  category: string;
  operator: string;
  thresholdValue: string;
  isMandatory: boolean;
}

export interface CatalogueDocumentRequirement {
  id: string;
  documentType: string;
  name: string;
  description: string;
  isMandatory: boolean;
  employmentType: string;
}

export interface CatalogueProduct {
  id: string;
  productCode: string;
  name: string;
  description: string;
  minAmount: number;
  maxAmount: number;
  minTenureMonths: number;
  maxTenureMonths: number;
  minInterestRate: number;
  maxInterestRate: number;
  processingFeePercentage: number;
  isActive: boolean;
  employmentCategories: SupportedEmploymentCategory[];
  eligibilityRules: CatalogueEligibilityRule[];
  documentRequirements: CatalogueDocumentRequirement[];
}

export interface ProductCatalogueFilter {
  employmentType?: string;
  amount?: number;
}

/**
 * Derives supported employment categories from a product's active EMPLOYMENT_TYPE rule.
 */
export function extractEmploymentCategories(
  rules: EligibilityRuleData[]
): SupportedEmploymentCategory[] {
  const empRule = rules.find(
    (r) => r.isActive && r.ruleCode === "EMPLOYMENT_TYPE"
  );
  if (!empRule || !empRule.thresholdValue) {
    return ["SALARIED", "SELF_EMPLOYED"];
  }

  const tokens = empRule.thresholdValue
    .split(",")
    .map((t) => t.trim().toUpperCase().replace(/[-\s]+/g, "_"));

  const categories = new Set<SupportedEmploymentCategory>();
  for (const token of tokens) {
    if (token.includes("SALARIED")) {
      categories.add("SALARIED");
    }
    if (token.includes("SELF") || token.includes("BUSINESS") || token.includes("PROFESSIONAL")) {
      categories.add("SELF_EMPLOYED");
    }
  }

  return categories.size > 0
    ? Array.from(categories)
    : ["SALARIED", "SELF_EMPLOYED"];
}

function serializeProduct(
  product: LoanProductData,
  rules: EligibilityRuleData[],
  documents: DocumentRequirementData[]
): CatalogueProduct {
  const activeRules = rules.filter((r) => r.isActive);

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
    employmentCategories: extractEmploymentCategories(activeRules),
    eligibilityRules: activeRules.map((r) => ({
      id: r.id,
      ruleCode: r.ruleCode,
      name: r.name,
      description: r.description,
      category: r.category,
      operator: r.operator,
      thresholdValue: r.thresholdValue,
      isMandatory: r.isMandatory,
    })),
    documentRequirements: documents.map((d) => ({
      id: d.id,
      documentType: d.documentType,
      name: d.name,
      description: d.description,
      isMandatory: d.isMandatory,
      employmentType: d.employmentType || "ALL",
    })),
  };
}

/**
 * Fetches and aggregates active loan products along with their eligibility rules
 * and document requirements using the configured ILoanDataProvider.
 */
export async function getApplicantProductCatalogue(
  dataProvider: ILoanDataProvider,
  filters?: ProductCatalogueFilter
): Promise<CatalogueProduct[]> {
  const rawProducts = await dataProvider.getLoanProducts();
  const activeProducts = rawProducts.filter((p) => p.isActive);

  const hydrated = await Promise.all(
    activeProducts.map(async (product) => {
      const [rules, documents] = await Promise.all([
        dataProvider.getEligibilityRules(product.id),
        dataProvider.getDocumentRequirements(product.id),
      ]);
      return serializeProduct(product, rules, documents);
    })
  );

  let filtered = hydrated;

  if (filters?.employmentType && filters.employmentType !== "ALL") {
    const normalizedFilter = filters.employmentType.toUpperCase();
    const targetCategory: SupportedEmploymentCategory | null =
      normalizedFilter.includes("SALARIED")
        ? "SALARIED"
        : normalizedFilter.includes("SELF")
        ? "SELF_EMPLOYED"
        : null;

    if (targetCategory) {
      filtered = filtered.filter((p) =>
        p.employmentCategories.includes(targetCategory)
      );
    }
  }

  if (filters?.amount !== undefined && Number.isFinite(filters.amount) && filters.amount > 0) {
    const requested = filters.amount;
    filtered = filtered.filter(
      (p) => p.minAmount <= requested && p.maxAmount >= requested
    );
  }

  return filtered;
}

/**
 * Shared HTTP request handler for GET /api/applicant/products.
 * Extracted into src/lib/applicant/products.ts to support direct dependency-injected
 * testing of provider outages (503) while keeping Next.js route exports standard.
 */
export async function createProductsCatalogueResponse(
  request: Request,
  dataProvider: ILoanDataProvider
): Promise<NextResponse> {
  const auth = await requireRole(request, UserRole.LOAN_APPLICANT);
  if (!auth.authorized) {
    return auth.response;
  }

  try {
    const url = new URL(request.url);
    const employmentTypeParam = url.searchParams.get("employmentType")?.trim() || undefined;
    const rawAmountParam = url.searchParams.get("amount");

    let parsedAmount: number | undefined;
    if (rawAmountParam !== null && rawAmountParam.trim() !== "") {
      const candidate = Number(rawAmountParam.trim());
      if (!Number.isFinite(candidate) || candidate <= 0) {
        return NextResponse.json(
          {
            success: false,
            error: "VALIDATION_FAILED",
            message: "Amount filter must be a positive finite number.",
          },
          { status: 400 }
        );
      }
      parsedAmount = candidate;
    }

    const products = await getApplicantProductCatalogue(dataProvider, {
      employmentType: employmentTypeParam,
      amount: parsedAmount,
    });

    return NextResponse.json({
      success: true,
      count: products.length,
      products,
    });
  } catch (error) {
    console.error("[Applicant Products API] Error loading loan catalogue:", error);
    return NextResponse.json(
      {
        success: false,
        error: "CATALOGUE_UNAVAILABLE",
        message: "Loan product catalogue is temporarily unavailable. Please try again later.",
      },
      { status: 503 }
    );
  }
}
