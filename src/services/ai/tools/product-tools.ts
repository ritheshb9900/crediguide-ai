import { z } from "zod";
import { getDataProvider } from "@/services/data";
import { LoanProductData } from "@/services/data/types";
import {
  extractEmploymentCategories,
  getApplicantProductCatalogue,
} from "@/lib/applicant/products";
import { isDocumentRequirementApplicable } from "@/lib/applicant/documents";
import { toRequiredFinancialNumber } from "@/lib/financial";
import {
  ExplainApplicationProcessInputSchema,
  ExplainApplicationProcessOutputSchema,
  GetProductDetailsInputSchema,
  GetProductDetailsOutputSchema,
  GetProductDocumentRequirementsInputSchema,
  GetProductDocumentRequirementsOutputSchema,
  ListLoanProductsInputSchema,
  ListLoanProductsOutputSchema,
} from "./schemas";
import { ToolExecutionError } from "./types";

const PROCESS_GUIDES: Record<
  z.infer<typeof ExplainApplicationProcessInputSchema>["topic"],
  { title: string; summary: string; stages: string[] }
> = {
  OVERVIEW: {
    title: "CrediGuide AI Loan Application Overview",
    summary:
      "Applications move from preliminary assessment and draft creation through document upload, formal submission, and human bank officer underwriting.",
    stages: [
      "1. Preliminary Check: Review products, estimate EMI, and check preliminary eligibility using the deterministic policy engine.",
      "2. Draft Creation: Create a DRAFT loan application linked to your chosen active loan product.",
      "3. Document Upload: Upload required KYC, income, and bank documents securely inside your applicant portal.",
      "4. Formal Submission: Submit the complete draft to run a formal snapshot eligibility assessment.",
      "5. Officer Verification & Decision: An assigned bank officer verifies documents and financials and issues a human lending decision.",
    ],
  },
  DOCUMENTS: {
    title: "Document Checklist & Verification Rules",
    summary:
      "Required documents depend on the selected loan product and your employment category. Documents must be uploaded directly inside the authenticated portal.",
    stages: [
      "1. Mandatory KYC and income/bank proofs must be attached before submitting a draft application.",
      "2. Accepted formats inside the portal are PDF, PNG, and JPEG up to 5 MB per file.",
      "3. Do not paste Aadhaar, PAN, bank account numbers, or raw document files in chat.",
      "4. Uploaded documents are verified by an assigned bank officer; rejected documents can be replaced via the document resubmission flow.",
    ],
  },
  ASSESSMENT: {
    title: "Preliminary vs Formal Eligibility Assessment",
    summary:
      "Both preliminary chat previews and formal submission assessments execute the same deterministic policy and FOIR calculations.",
    stages: [
      "1. Preliminary assessments evaluate EMI, existing FOIR, total proposed FOIR, age, income, tenure, employment type, credit score, and borrowing capacity.",
      "2. Product-specific mandatory rules must pass for ELIGIBLE status; missing optional/conditional data returns CONDITIONAL status.",
      "3. Formal submission freezes a historical assessment snapshot alongside the active product limits and policy rules at submission time.",
    ],
  },
  UNDERWRITING_TIMELINE: {
    title: "Underwriting & Verification Stages",
    summary:
      "Review duration depends on application completeness, document clarity, and officer review queues; CrediGuide AI does not promise fixed approval timelines.",
    stages: [
      "1. SUBMITTED: Application awaits assignment to a bank officer by an administrator.",
      "2. UNDER_REVIEW: Assigned bank officer reviews submitted details, documents, and assessment criteria.",
      "3. DOCUMENTS_REQUIRED (when requested): Applicant must upload replacement or additional documents before final review.",
      "4. Final Decision (APPROVED / REJECTED): Issued exclusively by authorized bank personnel after verification.",
    ],
  },
  WITHDRAWAL_RESUBMISSION: {
    title: "Withdrawing or Resubmitting an Application",
    summary:
      "Applicants can update drafts freely, withdraw non-terminal active applications, or upload replacement documents when requested by an officer.",
    stages: [
      "1. DRAFT applications can be edited or withdrawn directly from your applications page.",
      "2. SUBMITTED or UNDER_REVIEW applications may be withdrawn by the applicant before a final decision.",
      "3. If an application enters DOCUMENTS_REQUIRED, replace rejected or requested files and trigger document resubmission.",
      "4. Terminal states (APPROVED, REJECTED, DISBURSED, WITHDRAWN) cannot be withdrawn or altered.",
    ],
  },
};

const PROCESS_DISCLAIMER =
  "Informational workflow guide only. Preliminary checks do not guarantee approval, specific turnaround times, or final loan terms, which are determined exclusively by authorized bank personnel.";

/**
 * Shared server helper to fetch an active loan product with normalized Decimal numbers,
 * failing explicitly on missing or inactive products.
 */
export async function resolveActiveProductForTool(
  productCode: string
): Promise<LoanProductData> {
  const dataProvider = getDataProvider();
  const rawProduct = await dataProvider.getLoanProductByCode(productCode);

  if (!rawProduct) {
    throw new ToolExecutionError(
      404,
      "PRODUCT_NOT_FOUND",
      `Loan product '${productCode}' was not found.`
    );
  }

  if (!rawProduct.isActive) {
    throw new ToolExecutionError(
      409,
      "PRODUCT_INACTIVE",
      `Loan product '${productCode}' is currently inactive and unavailable.`
    );
  }

  return {
    ...rawProduct,
    minAmount: toRequiredFinancialNumber(rawProduct.minAmount, "minAmount"),
    maxAmount: toRequiredFinancialNumber(rawProduct.maxAmount, "maxAmount"),
    minInterestRate: toRequiredFinancialNumber(
      rawProduct.minInterestRate,
      "minInterestRate"
    ),
    maxInterestRate: toRequiredFinancialNumber(
      rawProduct.maxInterestRate,
      "maxInterestRate"
    ),
    processingFeePercentage: toRequiredFinancialNumber(
      rawProduct.processingFeePercentage,
      "processingFeePercentage"
    ),
  };
}

export async function executeListLoanProducts(
  input: z.infer<typeof ListLoanProductsInputSchema>
): Promise<z.infer<typeof ListLoanProductsOutputSchema>> {
  const dataProvider = getDataProvider();
  const catalogue = await getApplicantProductCatalogue(dataProvider, {
    employmentType: input.employmentType,
    amount: input.requestedAmount,
  });

  return {
    count: catalogue.length,
    products: catalogue.map((p) => ({
      productCode: p.productCode,
      name: p.name,
      description: p.description,
      minAmount: p.minAmount,
      maxAmount: p.maxAmount,
      minTenureMonths: p.minTenureMonths,
      maxTenureMonths: p.maxTenureMonths,
      minInterestRate: p.minInterestRate,
      maxInterestRate: p.maxInterestRate,
      processingFeePercentage: p.processingFeePercentage,
      supportedEmploymentCategories: p.employmentCategories,
    })),
  };
}

export async function executeGetProductDetails(
  input: z.infer<typeof GetProductDetailsInputSchema>
): Promise<z.infer<typeof GetProductDetailsOutputSchema>> {
  const product = await resolveActiveProductForTool(input.productCode);
  const dataProvider = getDataProvider();
  const rules = (await dataProvider.getEligibilityRules(product.id)).filter(
    (r) => r.isActive
  );

  return {
    productCode: product.productCode,
    name: product.name,
    description: product.description,
    minAmount: product.minAmount,
    maxAmount: product.maxAmount,
    minTenureMonths: product.minTenureMonths,
    maxTenureMonths: product.maxTenureMonths,
    minInterestRate: product.minInterestRate,
    maxInterestRate: product.maxInterestRate,
    processingFeePercentage: product.processingFeePercentage,
    supportedEmploymentCategories: extractEmploymentCategories(rules),
    policyCriteriaSummaries: rules.map((r) => ({
      name: r.name,
      category: r.category,
      description: r.description,
      isMandatory: r.isMandatory,
    })),
  };
}

export async function executeGetProductDocumentRequirements(
  input: z.infer<typeof GetProductDocumentRequirementsInputSchema>
): Promise<z.infer<typeof GetProductDocumentRequirementsOutputSchema>> {
  const product = await resolveActiveProductForTool(input.productCode);
  const dataProvider = getDataProvider();
  const requirements = await dataProvider.getDocumentRequirements(product.id);

  const filtered =
    input.employmentType === "ALL"
      ? requirements
      : requirements.filter((req) =>
          isDocumentRequirementApplicable(req.employmentType, input.employmentType)
        );

  return {
    productCode: product.productCode,
    productName: product.name,
    employmentFilter: input.employmentType,
    count: filtered.length,
    requirements: filtered.map((req) => ({
      name: req.name,
      documentType: req.documentType,
      isMandatory: req.isMandatory,
      employmentType: req.employmentType || "ALL",
      description: req.description,
    })),
  };
}

export async function executeExplainApplicationProcess(
  input: z.infer<typeof ExplainApplicationProcessInputSchema>
): Promise<z.infer<typeof ExplainApplicationProcessOutputSchema>> {
  const guide = PROCESS_GUIDES[input.topic];
  return {
    topic: input.topic,
    title: guide.title,
    summary: guide.summary,
    stages: [...guide.stages],
    disclaimer: PROCESS_DISCLAIMER,
  };
}
