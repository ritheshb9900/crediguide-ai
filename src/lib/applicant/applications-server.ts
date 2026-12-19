import { NextResponse } from "next/server";
import {
  ApplicationStatus,
  DocumentVerificationStatus,
  Prisma,
} from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { requireApplicantOwnership } from "@/lib/auth/rbac";
import { SessionContext } from "@/lib/auth/types";
import { recordSessionAuditLog } from "@/lib/audit";
import {
  ACTIVE_APPLICATION_STATUSES,
  canApplicantWithdrawStatus,
  checkApplicationSubmissionReadiness,
  formatEligibilityPreviewPayload,
  generateApplicationNumber,
  parsePersistableFoirPercentage,
  serializeApplicantApplicationDetail,
  serializeUploadedDocument,
  toEngineApplicantProfile,
  validateLoanParametersAgainstProduct,
} from "@/lib/applicant/applications";
import {
  MAX_DOCUMENTS_PER_APPLICATION,
  mapDocumentTypeToCategory,
  isDocumentRequirementApplicable,
  validateDocumentFile,
} from "@/lib/applicant/documents";
import {
  getDataProvider,
  DocumentRequirementData,
  EligibilityRuleData,
  LoanProductData,
} from "@/services/data";
import { evaluateLoanEligibility } from "@/services/eligibility/engine";
import { toRequiredFinancialNumber } from "@/lib/financial";
import {
  getDocumentStorageProvider,
  IDocumentStorageProvider,
  StorageFileNotFoundError,
} from "@/services/storage";

export function toApplicationErrorResponse(
  error: unknown,
  logContext: string
): NextResponse {
  if (error instanceof ApplicationServiceError) {
    return NextResponse.json(
      {
        success: false,
        error: error.code,
        message: error.message,
        ...(error.details ? { details: error.details } : {}),
      },
      { status: error.status }
    );
  }

  if (error instanceof StorageFileNotFoundError) {
    return NextResponse.json(
      {
        success: false,
        error: "DOCUMENT_FILE_NOT_FOUND",
        message: "Document file could not be retrieved from storage.",
      },
      { status: 404 }
    );
  }

  console.error(`[${logContext}] Unexpected error:`, error);
  return NextResponse.json(
    {
      success: false,
      error: "INTERNAL_ERROR",
      message: "An unexpected error occurred while processing your application request.",
    },
    { status: 500 }
  );
}

export class ApplicationServiceError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "ApplicationServiceError";
  }
}

export const APPLICATION_DETAIL_INCLUDE = {
  applicant: {
    select: {
      monthlyNetIncome: true,
      existingMonthlyEmi: true,
    },
  },
  product: {
    include: {
      documentRequirements: {
        orderBy: { documentType: "asc" as const },
      },
    },
  },
  documents: {
    where: { deletedAt: null },
    orderBy: { uploadedAt: "asc" as const },
  },
  assessment: {
    include: {
      criteria: {
        orderBy: { createdAt: "asc" as const },
      },
    },
  },
  statusHistory: {
    orderBy: { createdAt: "asc" as const },
  },
} satisfies Prisma.LoanApplicationInclude;

/**
 * Resolves the authenticated Applicant record strictly from the verified server session.
 */
export async function resolveAuthenticatedApplicant(context: SessionContext) {
  const applicant = await prisma.applicant.findFirst({
    where: {
      OR: [
        { userId: context.user.id },
        ...(context.applicantId ? [{ id: context.applicantId }] : []),
      ],
    },
  });

  if (!applicant) {
    throw new ApplicationServiceError(
      404,
      "PROFILE_NOT_FOUND",
      "No applicant profile linked to this user account."
    );
  }

  return applicant;
}

/**
 * Builds an authoritative SessionContext guaranteed to carry the resolved applicantId
 * and enforces strict IDOR ownership via `requireApplicantOwnership()`.
 */
export function assertApplicantOwnsRecord(
  context: SessionContext,
  resolvedApplicantId: string,
  targetApplicantId: string
) {
  const effectiveContext: SessionContext = {
    ...context,
    applicantId: context.applicantId ?? resolvedApplicantId,
  };
  if (!requireApplicantOwnership(effectiveContext, targetApplicantId)) {
    throw new ApplicationServiceError(
      403,
      "FORBIDDEN",
      "Forbidden: You do not have access to this loan application."
    );
  }
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "P2002"
  );
}

function mapCriterionToRuleMeta(
  criterionName: string,
  rules: Array<{ id: string; ruleCode: string; category: string }>
): { ruleId: string | null; category: string } {
  const lower = criterionName.toLowerCase();
  let targetCode: string | null = null;
  let fallbackCategory = "POLICY_RULE";

  if (lower.includes("age")) {
    targetCode = "AGE_RANGE";
    fallbackCategory = "AGE";
  } else if (lower.includes("income")) {
    targetCode = "MIN_INCOME";
    fallbackCategory = "INCOME";
  } else if (lower.includes("foir")) {
    targetCode = "MAX_FOIR";
    fallbackCategory = "FOIR";
  } else if (lower.includes("tenure")) {
    targetCode = "TENURE_RANGE";
    fallbackCategory = "TENURE";
  } else if (lower.includes("employment")) {
    targetCode = "EMPLOYMENT_TYPE";
    fallbackCategory = "EMPLOYMENT";
  } else if (lower.includes("credit score")) {
    targetCode = "MIN_CREDIT_SCORE";
    fallbackCategory = "CREDIT_SCORE";
  } else if (lower.includes("requested loan amount") || lower.includes("product limit")) {
    // Product amount bounds are structural product limits, never MIN_CREDIT_SCORE
    return {
      ruleId: null,
      category: "LOAN_AMOUNT",
    };
  } else if (lower.includes("borrowing capacity") || lower.includes("repayment")) {
    // Capacity is derived mathematically from income, rate, tenure, and MAX_FOIR; never MIN_CREDIT_SCORE
    return {
      ruleId: null,
      category: "CAPACITY",
    };
  }

  const matched = targetCode
    ? rules.find((r) => r.ruleCode === targetCode)
    : undefined;

  return {
    ruleId: matched?.id ?? null,
    category: matched?.category ?? fallbackCategory,
  };
}

export async function createDraftApplication(params: {
  context: SessionContext;
  request?: Request;
  productCode?: string;
  productId?: string;
  requestedAmount: number;
  requestedTenureMonths: number;
  purpose?: string | null;
}) {
  const applicant = await resolveAuthenticatedApplicant(params.context);

  const product = params.productCode
    ? await prisma.loanProduct.findUnique({
        where: { productCode: params.productCode },
      })
    : await prisma.loanProduct.findUnique({
        where: { id: params.productId! },
      });

  if (!product) {
    throw new ApplicationServiceError(
      404,
      "PRODUCT_NOT_FOUND",
      "The selected loan product does not exist."
    );
  }

  if (!product.isActive) {
    throw new ApplicationServiceError(
      400,
      "PRODUCT_INACTIVE",
      "The selected loan product is currently inactive."
    );
  }

  const limitCheck = validateLoanParametersAgainstProduct({
    requestedAmount: params.requestedAmount,
    requestedTenureMonths: params.requestedTenureMonths,
    product,
  });
  if (!limitCheck.isValid) {
    throw new ApplicationServiceError(
      400,
      "VALIDATION_FAILED",
      limitCheck.message,
      { fieldErrors: limitCheck.errors }
    );
  }

  const maxAttempts = 5;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const applicationNumber = generateApplicationNumber();
    try {
      const created = await prisma.$transaction(async (tx) => {
        const app = await tx.loanApplication.create({
          data: {
            applicationNumber,
            applicantId: applicant.id,
            productId: product.id,
            requestedAmount: new Prisma.Decimal(params.requestedAmount.toFixed(2)),
            requestedTenureMonths: params.requestedTenureMonths,
            purpose: params.purpose ?? null,
            status: ApplicationStatus.DRAFT,
          },
          include: APPLICATION_DETAIL_INCLUDE,
        });

        await recordSessionAuditLog(
          params.context,
          params.request,
          {
            action: "APPLICATION_DRAFT_CREATED",
            entityType: "APPLICATION",
            entityId: app.id,
            details: {
              applicationNumber: app.applicationNumber,
              productCode: product.productCode,
              requestedAmount: params.requestedAmount,
              requestedTenureMonths: params.requestedTenureMonths,
            },
          },
          tx
        );

        return app;
      });

      return serializeApplicantApplicationDetail(created);
    } catch (error) {
      if (isUniqueConstraintError(error) && attempt < maxAttempts) {
        continue;
      }
      throw error;
    }
  }

  throw new ApplicationServiceError(
    500,
    "APPLICATION_NUMBER_COLLISION",
    "Failed to allocate a unique application reference number. Please retry."
  );
}

export async function getApplicantApplicationDetail(params: {
  context: SessionContext;
  applicationId: string;
}) {
  const applicant = await resolveAuthenticatedApplicant(params.context);

  const application = await prisma.loanApplication.findUnique({
    where: { id: params.applicationId },
    include: APPLICATION_DETAIL_INCLUDE,
  });

  if (!application || application.isDeleted) {
    throw new ApplicationServiceError(
      404,
      "APPLICATION_NOT_FOUND",
      "Loan application not found."
    );
  }

  assertApplicantOwnsRecord(
    params.context,
    applicant.id,
    application.applicantId
  );

  return serializeApplicantApplicationDetail(application);
}

export async function updateDraftApplication(params: {
  context: SessionContext;
  request?: Request;
  applicationId: string;
  productCode?: string;
  productId?: string;
  requestedAmount?: number;
  requestedTenureMonths?: number;
  purpose?: string | null;
}) {
  const applicant = await resolveAuthenticatedApplicant(params.context);

  const existing = await prisma.loanApplication.findUnique({
    where: { id: params.applicationId },
    include: {
      product: true,
      documents: {
        where: { deletedAt: null },
        include: { requirement: true },
      },
    },
  });

  if (!existing || existing.isDeleted) {
    throw new ApplicationServiceError(
      404,
      "APPLICATION_NOT_FOUND",
      "Loan application not found."
    );
  }

  assertApplicantOwnsRecord(params.context, applicant.id, existing.applicantId);

  if (existing.status !== ApplicationStatus.DRAFT) {
    throw new ApplicationServiceError(
      409,
      "APPLICATION_NOT_EDITABLE",
      `Applications in '${existing.status}' status cannot be modified.`
    );
  }

  let targetProduct = existing.product;
  if (params.productCode || params.productId) {
    const foundProduct = params.productCode
      ? await prisma.loanProduct.findUnique({
          where: { productCode: params.productCode },
        })
      : await prisma.loanProduct.findUnique({
          where: { id: params.productId! },
        });

    if (!foundProduct) {
      throw new ApplicationServiceError(
        404,
        "PRODUCT_NOT_FOUND",
        "The selected loan product does not exist."
      );
    }

    if (!foundProduct.isActive) {
      throw new ApplicationServiceError(
        400,
        "PRODUCT_INACTIVE",
        "The selected loan product is currently inactive."
      );
    }

    if (foundProduct.id !== existing.productId) {
      const hasMismatchedDocs = existing.documents.some(
        (doc) => doc.requirement && doc.requirement.productId !== foundProduct.id
      );
      if (hasMismatchedDocs) {
        throw new ApplicationServiceError(
          409,
          "PRODUCT_CHANGE_CONFLICT",
          "Please remove uploaded documents for the current product before switching loan products."
        );
      }
    }

    targetProduct = foundProduct;
  } else if (!targetProduct.isActive) {
    throw new ApplicationServiceError(
      409,
      "PRODUCT_INACTIVE",
      "The selected loan product is no longer active."
    );
  }

  const nextAmount =
    params.requestedAmount ??
    toRequiredFinancialNumber(existing.requestedAmount, "requestedAmount");
  const nextTenure =
    params.requestedTenureMonths ?? existing.requestedTenureMonths;

  const limitCheck = validateLoanParametersAgainstProduct({
    requestedAmount: nextAmount,
    requestedTenureMonths: nextTenure,
    product: targetProduct,
  });
  if (!limitCheck.isValid) {
    throw new ApplicationServiceError(
      400,
      "VALIDATION_FAILED",
      limitCheck.message,
      { fieldErrors: limitCheck.errors }
    );
  }

  const updated = await prisma.$transaction(async (tx) => {
    const app = await tx.loanApplication.update({
      where: { id: existing.id },
      data: {
        productId: targetProduct.id,
        requestedAmount: new Prisma.Decimal(nextAmount.toFixed(2)),
        requestedTenureMonths: nextTenure,
        ...(params.purpose !== undefined ? { purpose: params.purpose } : {}),
      },
      include: APPLICATION_DETAIL_INCLUDE,
    });

    await recordSessionAuditLog(
      params.context,
      params.request,
      {
        action: "APPLICATION_DRAFT_UPDATED",
        entityType: "APPLICATION",
        entityId: app.id,
        details: {
          applicationNumber: app.applicationNumber,
          productCode: targetProduct.productCode,
          requestedAmount: nextAmount,
          requestedTenureMonths: nextTenure,
        },
      },
      tx
    );

    return app;
  });

  return serializeApplicantApplicationDetail(updated);
}

export async function previewApplicationEligibility(params: {
  context: SessionContext;
  applicationId: string;
}) {
  const applicant = await resolveAuthenticatedApplicant(params.context);

  const application = await prisma.loanApplication.findUnique({
    where: { id: params.applicationId },
    include: {
      product: true,
    },
  });

  if (!application || application.isDeleted) {
    throw new ApplicationServiceError(
      404,
      "APPLICATION_NOT_FOUND",
      "Loan application not found."
    );
  }

  assertApplicantOwnsRecord(
    params.context,
    applicant.id,
    application.applicantId
  );

  if (!application.product.isActive) {
    throw new ApplicationServiceError(
      409,
      "PRODUCT_INACTIVE",
      "This loan product is currently inactive."
    );
  }

  const engineProfile = toEngineApplicantProfile(applicant);
  if (
    engineProfile.age < 18 ||
    engineProfile.monthlyNetIncome <= 0 ||
    !applicant.employmentType ||
    applicant.employmentType === "UNSPECIFIED"
  ) {
    throw new ApplicationServiceError(
      400,
      "PROFILE_INCOMPLETE",
      "Please complete your age/date of birth, employment type, and monthly income in your profile before previewing eligibility."
    );
  }

  const dataProvider = getDataProvider();
  const [rules, documents]: [EligibilityRuleData[], DocumentRequirementData[]] =
    await Promise.all([
      dataProvider.getEligibilityRules(application.product.id),
      dataProvider.getDocumentRequirements(application.product.id),
    ]);

  const productData: LoanProductData = {
    id: application.product.id,
    productCode: application.product.productCode,
    name: application.product.name,
    description: application.product.description,
    minAmount: toRequiredFinancialNumber(
      application.product.minAmount,
      "minAmount"
    ),
    maxAmount: toRequiredFinancialNumber(
      application.product.maxAmount,
      "maxAmount"
    ),
    minTenureMonths: application.product.minTenureMonths,
    maxTenureMonths: application.product.maxTenureMonths,
    minInterestRate: toRequiredFinancialNumber(
      application.product.minInterestRate,
      "minInterestRate"
    ),
    maxInterestRate: toRequiredFinancialNumber(
      application.product.maxInterestRate,
      "maxInterestRate"
    ),
    processingFeePercentage: toRequiredFinancialNumber(
      application.product.processingFeePercentage,
      "processingFeePercentage"
    ),
    isActive: application.product.isActive,
  };

  const requestedAmount = toRequiredFinancialNumber(
    application.requestedAmount,
    "requestedAmount"
  );

  // Pure deterministic evaluation; NEVER persists formal assessment on preview
  const evaluation = evaluateLoanEligibility({
    applicant: engineProfile,
    requestedAmount,
    requestedTenureMonths: application.requestedTenureMonths,
    product: productData,
    rules,
    documents,
  });

  if (evaluation.policyConfigurationStatus?.isValid === false) {
    throw new ApplicationServiceError(
      409,
      "POLICY_CONFIGURATION_INVALID",
      evaluation.policyConfigurationStatus.errors.join(" "),
      { policyErrors: evaluation.policyConfigurationStatus.errors }
    );
  }

  return formatEligibilityPreviewPayload(evaluation);
}

export async function submitLoanApplication(params: {
  context: SessionContext;
  request?: Request;
  applicationId: string;
  /** Optional internal hook for transaction rollback testing */
  onBeforeCommit?: (tx: Prisma.TransactionClient) => Promise<void>;
}) {
  const applicantIdentity = await resolveAuthenticatedApplicant(params.context);

  const preCheckApp = await prisma.loanApplication.findUnique({
    where: { id: params.applicationId },
    select: {
      id: true,
      applicantId: true,
      isDeleted: true,
    },
  });

  if (!preCheckApp || preCheckApp.isDeleted) {
    throw new ApplicationServiceError(
      404,
      "APPLICATION_NOT_FOUND",
      "Loan application not found."
    );
  }

  assertApplicantOwnsRecord(
    params.context,
    applicantIdentity.id,
    preCheckApp.applicantId
  );

  const result = await prisma.$transaction(async (tx) => {
    // 1. Serialize concurrent submissions for the same applicant using PostgreSQL row lock
    await tx.$queryRaw`
      SELECT "id" FROM "applicants"
      WHERE "id" = ${applicantIdentity.id}
      FOR UPDATE
    `;

    // 2. Lock and re-fetch authoritative application state
    const application = await tx.loanApplication.findUnique({
      where: { id: params.applicationId },
      include: {
        applicant: true,
        product: {
          include: {
            rules: {
              where: { isActive: true },
              orderBy: { weight: "desc" },
            },
            documentRequirements: true,
          },
        },
        documents: {
          where: { deletedAt: null },
        },
      },
    });

    if (!application || application.isDeleted) {
      throw new ApplicationServiceError(
        404,
        "APPLICATION_NOT_FOUND",
        "Loan application not found."
      );
    }

    if (application.status !== ApplicationStatus.DRAFT) {
      throw new ApplicationServiceError(
        409,
        "INVALID_APPLICATION_STATUS",
        `Application cannot be submitted because its current status is '${application.status}'.`
      );
    }

    if (!application.product.isActive) {
      throw new ApplicationServiceError(
        409,
        "PRODUCT_INACTIVE",
        "This loan product is no longer active and cannot accept new submissions."
      );
    }

    // 3. Check for duplicate active application for the same applicant & product
    const duplicateActive = await tx.loanApplication.findFirst({
      where: {
        applicantId: application.applicantId,
        productId: application.productId,
        id: { not: application.id },
        isDeleted: false,
        status: { in: [...ACTIVE_APPLICATION_STATUSES] },
      },
      select: {
        id: true,
        applicationNumber: true,
        status: true,
      },
    });

    if (duplicateActive) {
      throw new ApplicationServiceError(
        409,
        "DUPLICATE_ACTIVE_APPLICATION",
        `You already have an active application (${duplicateActive.applicationNumber}) for this loan product.`
      );
    }

    const requestedAmount = toRequiredFinancialNumber(
      application.requestedAmount,
      "requestedAmount"
    );

    // 4. Validate profile completeness, product limits, and mandatory documents
    const readiness = checkApplicationSubmissionReadiness({
      applicant: application.applicant,
      product: application.product,
      requestedAmount,
      requestedTenureMonths: application.requestedTenureMonths,
      documentRequirements: application.product.documentRequirements,
      activeDocuments: application.documents,
    });

    if (readiness.missingProfileFields.length > 0) {
      throw new ApplicationServiceError(
        400,
        "PROFILE_INCOMPLETE",
        `Please complete your applicant profile before submitting: ${readiness.missingProfileFields.join(", ")}.`,
        { missingProfileFields: readiness.missingProfileFields }
      );
    }

    if (
      readiness.parameterErrors.requestedAmount ||
      readiness.parameterErrors.requestedTenureMonths
    ) {
      throw new ApplicationServiceError(
        400,
        "VALIDATION_FAILED",
        readiness.parameterErrors.requestedAmount ||
          readiness.parameterErrors.requestedTenureMonths ||
          "Loan amount or tenure is outside product bounds.",
        { fieldErrors: readiness.parameterErrors }
      );
    }

    if (readiness.missingDocuments.length > 0) {
      throw new ApplicationServiceError(
        400,
        "DOCUMENTS_INCOMPLETE",
        `Please upload all mandatory documents before submitting: ${readiness.missingDocuments.map((d) => d.name).join(", ")}.`,
        { missingDocuments: readiness.missingDocuments }
      );
    }

    // 5. Execute deterministic eligibility engine
    const productData: LoanProductData = {
      id: application.product.id,
      productCode: application.product.productCode,
      name: application.product.name,
      description: application.product.description,
      minAmount: toRequiredFinancialNumber(
        application.product.minAmount,
        "minAmount"
      ),
      maxAmount: toRequiredFinancialNumber(
        application.product.maxAmount,
        "maxAmount"
      ),
      minTenureMonths: application.product.minTenureMonths,
      maxTenureMonths: application.product.maxTenureMonths,
      minInterestRate: toRequiredFinancialNumber(
        application.product.minInterestRate,
        "minInterestRate"
      ),
      maxInterestRate: toRequiredFinancialNumber(
        application.product.maxInterestRate,
        "maxInterestRate"
      ),
      processingFeePercentage: toRequiredFinancialNumber(
        application.product.processingFeePercentage,
        "processingFeePercentage"
      ),
      isActive: application.product.isActive,
    };

    const rulesData: EligibilityRuleData[] = application.product.rules.map((r) => ({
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

    const docsData: DocumentRequirementData[] =
      application.product.documentRequirements.map((d) => ({
        id: d.id,
        productId: d.productId,
        documentType: d.documentType,
        name: d.name,
        description: d.description,
        isMandatory: d.isMandatory,
        employmentType: d.employmentType,
      }));

    const evaluation = evaluateLoanEligibility({
      applicant: toEngineApplicantProfile(application.applicant),
      requestedAmount,
      requestedTenureMonths: application.requestedTenureMonths,
      product: productData,
      rules: rulesData,
      documents: docsData,
    });

    if (evaluation.policyConfigurationStatus?.isValid === false) {
      throw new ApplicationServiceError(
        409,
        "POLICY_CONFIGURATION_INVALID",
        evaluation.policyConfigurationStatus.errors.join(" "),
        { policyErrors: evaluation.policyConfigurationStatus.errors }
      );
    }

    const foirPercent = parsePersistableFoirPercentage(
      evaluation.financialMetrics.existingFoirPercentage
    );
    if (foirPercent === null) {
      throw new ApplicationServiceError(
        400,
        "FOIR_OUT_OF_RANGE",
        "Your existing monthly EMI relative to monthly net income produces an unrepresentable FOIR percentage (exceeds 999.99%). Please verify your borrower profile income and EMI amounts before submitting."
      );
    }
    const riskTier =
      evaluation.riskAssessment?.tier ??
      (evaluation.status === "ELIGIBLE"
        ? "LOW"
        : evaluation.status === "CONDITIONAL"
        ? "MODERATE"
        : "HIGH");
    const confidenceScore = evaluation.riskAssessment?.confidenceScore ?? 1.0;
    const riskScorePrefix = evaluation.riskAssessment
      ? `[Risk Score: ${evaluation.riskAssessment.score}/100 • Tier: ${riskTier}] `
      : "";

    // 6. Persist EligibilityAssessment & AssessmentCriterion records
    const persistedAssessment = await tx.eligibilityAssessment.create({
      data: {
        applicantId: application.applicantId,
        productId: application.productId,
        applicationId: application.id,
        requestedAmount: new Prisma.Decimal(requestedAmount.toFixed(2)),
        requestedTenureMonths: application.requestedTenureMonths,
        status: evaluation.status,
        eligibleAmount: new Prisma.Decimal(
          evaluation.financialMetrics.maxEligibleAmount.toFixed(2)
        ),
        indicativeInterestRate: new Prisma.Decimal(
          evaluation.financialMetrics.indicativeInterestRate.toFixed(2)
        ),
        indicativeEmi: new Prisma.Decimal(
          evaluation.financialMetrics.proposedMonthlyEmi.toFixed(2)
        ),
        foir: new Prisma.Decimal(foirPercent.toFixed(2)),
        confidenceScore,
        riskTier,
        summary: `${riskScorePrefix}${evaluation.reasons.join(" ")}`,
        disclaimer: evaluation.disclaimer,
        source: "PORTAL",
        criteria: {
          create: evaluation.criteria.map((c) => {
            const ruleMeta = mapCriterionToRuleMeta(
              c.criterion,
              application.product.rules
            );
            return {
              ruleId: c.ruleId ?? ruleMeta.ruleId,
              criterionName: c.criterion,
              criterionCategory: c.category ?? ruleMeta.category,
              passed: c.status === "PASS",
              actualValue: c.applicantValue,
              expectedValue: c.requiredValue,
              explanation: c.explanation,
              isMandatory: Boolean(c.isMandatory),
            };
          }),
        },
      },
    });

    // 7. Atomically link assessment and transition DRAFT -> SUBMITTED
    const submittedAt = new Date();
    const updatedCount = await tx.loanApplication.updateMany({
      where: {
        id: application.id,
        status: ApplicationStatus.DRAFT,
        isDeleted: false,
      },
      data: {
        assessmentId: persistedAssessment.id,
        status: ApplicationStatus.SUBMITTED,
        submissionDate: submittedAt,
      },
    });

    if (updatedCount.count !== 1) {
      throw new ApplicationServiceError(
        409,
        "CONCURRENT_SUBMISSION_CONFLICT",
        "Application state changed concurrently during submission."
      );
    }

    // 8. Record ApplicationStatusHistory (genuine DRAFT -> SUBMITTED transition)
    await tx.applicationStatusHistory.create({
      data: {
        applicationId: application.id,
        fromStatus: ApplicationStatus.DRAFT,
        toStatus: ApplicationStatus.SUBMITTED,
        changedById: params.context.user.id,
        changeReason: "Application formally submitted by applicant",
        metadata: {
          assessmentId: persistedAssessment.id,
          assessmentStatus: evaluation.status,
        },
      },
    });

    // 9. Record AuditLog
    await recordSessionAuditLog(
      params.context,
      params.request,
      {
        action: "APPLICATION_SUBMITTED",
        entityType: "APPLICATION",
        entityId: application.id,
        details: {
          applicationNumber: application.applicationNumber,
          productCode: application.product.productCode,
          requestedAmount,
          requestedTenureMonths: application.requestedTenureMonths,
          assessmentId: persistedAssessment.id,
          assessmentStatus: evaluation.status,
          riskScore: evaluation.riskAssessment?.score ?? null,
          riskTier,
          confidenceScore,
          documentCount: application.documents.length,
          evaluatedPolicySnapshot: evaluation.criteria
            .filter((c) => c.ruleId && c.ruleCode && (c.weight ?? 0) >= 0 && c.category !== "FOIR_TOTAL")
            .map((c) => ({
              ruleId: c.ruleId,
              ruleCode: c.ruleCode,
              operator: c.operator ?? null,
              thresholdValue: c.thresholdValue ?? null,
              weight: c.weight ?? 0,
              isMandatory: Boolean(c.isMandatory),
              passed: c.status === "PASS",
            })),
        },
      },
      tx
    );

    if (params.onBeforeCommit) {
      await params.onBeforeCommit(tx);
    }

    const finalApp = await tx.loanApplication.findUniqueOrThrow({
      where: { id: application.id },
      include: APPLICATION_DETAIL_INCLUDE,
    });

    return serializeApplicantApplicationDetail(finalApp);
  });

  return result;
}

export async function withdrawLoanApplication(params: {
  context: SessionContext;
  request?: Request;
  applicationId: string;
  reason?: string | null;
}) {
  const applicantIdentity = await resolveAuthenticatedApplicant(params.context);

  const preCheck = await prisma.loanApplication.findUnique({
    where: { id: params.applicationId },
    select: { id: true, applicantId: true, isDeleted: true },
  });

  if (!preCheck || preCheck.isDeleted) {
    throw new ApplicationServiceError(
      404,
      "APPLICATION_NOT_FOUND",
      "Loan application not found."
    );
  }

  assertApplicantOwnsRecord(
    params.context,
    applicantIdentity.id,
    preCheck.applicantId
  );

  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`
      SELECT "id" FROM "loan_applications"
      WHERE "id" = ${params.applicationId}
      FOR UPDATE
    `;

    const application = await tx.loanApplication.findUnique({
      where: { id: params.applicationId },
      include: { product: { select: { productCode: true } } },
    });

    if (!application || application.isDeleted) {
      throw new ApplicationServiceError(
        404,
        "APPLICATION_NOT_FOUND",
        "Loan application not found."
      );
    }

    if (!canApplicantWithdrawStatus(application.status)) {
      throw new ApplicationServiceError(
        409,
        "INVALID_STATE_TRANSITION",
        `Applications in '${application.status}' status cannot be withdrawn.`
      );
    }

    const previousStatus = application.status;

    await tx.loanApplication.update({
      where: { id: application.id },
      data: {
        status: ApplicationStatus.WITHDRAWN,
      },
    });

    await tx.applicationStatusHistory.create({
      data: {
        applicationId: application.id,
        fromStatus: previousStatus,
        toStatus: ApplicationStatus.WITHDRAWN,
        changedById: params.context.user.id,
        changeReason: params.reason || "Application withdrawn by applicant",
      },
    });

    await recordSessionAuditLog(
      params.context,
      params.request,
      {
        action: "APPLICATION_WITHDRAWN",
        entityType: "APPLICATION",
        entityId: application.id,
        details: {
          applicationNumber: application.applicationNumber,
          productCode: application.product.productCode,
          fromStatus: previousStatus,
          toStatus: ApplicationStatus.WITHDRAWN,
        },
      },
      tx
    );

    const updated = await tx.loanApplication.findUniqueOrThrow({
      where: { id: application.id },
      include: APPLICATION_DETAIL_INCLUDE,
    });

    return serializeApplicantApplicationDetail(updated);
  });
}

export async function uploadApplicationDocument(params: {
  context: SessionContext;
  request?: Request;
  applicationId: string;
  requirementId: string;
  fileBuffer: Buffer;
  originalFileName?: string | null;
  declaredMimeType?: string | null;
  storageProvider?: IDocumentStorageProvider;
  /** Optional internal hook for testing storage cleanup on DB transaction failure */
  onBeforeDbCommit?: (tx: Prisma.TransactionClient) => Promise<void>;
}) {
  const applicantIdentity = await resolveAuthenticatedApplicant(params.context);

  const application = await prisma.loanApplication.findUnique({
    where: { id: params.applicationId },
    include: {
      applicant: { select: { id: true, employmentType: true } },
      product: { select: { id: true, productCode: true } },
    },
  });

  if (!application || application.isDeleted) {
    throw new ApplicationServiceError(
      404,
      "APPLICATION_NOT_FOUND",
      "Loan application not found."
    );
  }

  assertApplicantOwnsRecord(
    params.context,
    applicantIdentity.id,
    application.applicantId
  );

  if (
    application.status !== ApplicationStatus.DRAFT &&
    application.status !== ApplicationStatus.DOCUMENTS_REQUIRED
  ) {
    throw new ApplicationServiceError(
      409,
      "APPLICATION_NOT_EDITABLE",
      "Documents can only be uploaded while the application is in DRAFT or DOCUMENTS_REQUIRED status."
    );
  }

  if (!params.requirementId || !params.requirementId.trim()) {
    throw new ApplicationServiceError(
      400,
      "VALIDATION_FAILED",
      "Document requirementId is required."
    );
  }

  const requirement = await prisma.documentRequirement.findUnique({
    where: { id: params.requirementId.trim() },
  });

  if (!requirement || requirement.productId !== application.productId) {
    throw new ApplicationServiceError(
      400,
      "INVALID_REQUIREMENT",
      "Document requirement does not belong to the selected loan product."
    );
  }

  if (
    !isDocumentRequirementApplicable(
      requirement.employmentType,
      application.applicant.employmentType
    )
  ) {
    throw new ApplicationServiceError(
      400,
      "REQUIREMENT_NOT_APPLICABLE",
      "This document requirement does not apply to your employment category."
    );
  }

  const validation = validateDocumentFile({
    buffer: params.fileBuffer,
    originalFileName: params.originalFileName,
    declaredMimeType: params.declaredMimeType,
  });

  if (!validation.isValid) {
    throw new ApplicationServiceError(
      validation.status,
      validation.code,
      validation.message
    );
  }

  const storage = params.storageProvider ?? getDocumentStorageProvider();
  const storageKey = storage.generateStorageKey(validation.extension);

  await storage.save(storageKey, params.fileBuffer);

  try {
    const createdDoc = await prisma.$transaction(async (tx) => {
      // Lock application row to serialize concurrent uploads and enforce exact limits
      await tx.$queryRaw`
        SELECT "id" FROM "loan_applications"
        WHERE "id" = ${application.id}
        FOR UPDATE
      `;

      const currentApp = await tx.loanApplication.findUnique({
        where: { id: application.id },
        select: { status: true, isDeleted: true },
      });

      if (!currentApp || currentApp.isDeleted) {
        throw new ApplicationServiceError(
          404,
          "APPLICATION_NOT_FOUND",
          "Loan application not found."
        );
      }

      if (
        currentApp.status !== ApplicationStatus.DRAFT &&
        currentApp.status !== ApplicationStatus.DOCUMENTS_REQUIRED
      ) {
        throw new ApplicationServiceError(
          409,
          "APPLICATION_NOT_EDITABLE",
          "Documents can only be uploaded while the application is in DRAFT or DOCUMENTS_REQUIRED status."
        );
      }

      const activeDocs = await tx.uploadedDocument.findMany({
        where: {
          applicationId: application.id,
          deletedAt: null,
        },
        select: {
          id: true,
          fileHash: true,
          requirementId: true,
        },
      });

      if (activeDocs.length >= MAX_DOCUMENTS_PER_APPLICATION) {
        throw new ApplicationServiceError(
          400,
          "MAX_DOCUMENTS_EXCEEDED",
          `Maximum of ${MAX_DOCUMENTS_PER_APPLICATION} active documents allowed per application.`
        );
      }

      const isDuplicateFile = activeDocs.some(
        (d) => d.fileHash === validation.fileHash
      );
      if (isDuplicateFile) {
        throw new ApplicationServiceError(
          409,
          "DUPLICATE_DOCUMENT",
          "This exact file has already been uploaded to this application."
        );
      }

      const doc = await tx.uploadedDocument.create({
        data: {
          applicationId: application.id,
          requirementId: requirement.id,
          category: mapDocumentTypeToCategory(requirement.documentType),
          storageKey,
          originalFileName: validation.sanitizedFileName,
          mimeType: validation.mimeType,
          fileSizeBytes: validation.fileSizeBytes,
          fileHash: validation.fileHash,
          verificationStatus: DocumentVerificationStatus.PENDING,
        },
      });

      await recordSessionAuditLog(
        params.context,
        params.request,
        {
          action: "DOCUMENT_UPLOADED",
          entityType: "DOCUMENT",
          entityId: doc.id,
          details: {
            applicationId: application.id,
            applicationNumber: application.applicationNumber,
            requirementId: requirement.id,
            originalFileName: validation.sanitizedFileName,
            mimeType: validation.mimeType,
            fileSizeBytes: validation.fileSizeBytes,
            fileHash: validation.fileHash,
          },
        },
        tx
      );

      if (params.onBeforeDbCommit) {
        await params.onBeforeDbCommit(tx);
      }

      return doc;
    });

    return serializeUploadedDocument(createdDoc);
  } catch (error) {
    // Clean up ONLY the storage object owned by this failed upload operation
    await storage.delete(storageKey).catch(() => {});
    throw error;
  }
}

export async function getApplicationDocumentContent(params: {
  context: SessionContext;
  applicationId: string;
  documentId: string;
  storageProvider?: IDocumentStorageProvider;
}) {
  const applicantIdentity = await resolveAuthenticatedApplicant(params.context);

  const application = await prisma.loanApplication.findUnique({
    where: { id: params.applicationId },
    select: { id: true, applicantId: true, isDeleted: true },
  });

  if (!application || application.isDeleted) {
    throw new ApplicationServiceError(
      404,
      "APPLICATION_NOT_FOUND",
      "Loan application not found."
    );
  }

  assertApplicantOwnsRecord(
    params.context,
    applicantIdentity.id,
    application.applicantId
  );

  const document = await prisma.uploadedDocument.findFirst({
    where: {
      id: params.documentId,
      applicationId: application.id,
      deletedAt: null,
    },
  });

  if (!document) {
    throw new ApplicationServiceError(
      404,
      "DOCUMENT_NOT_FOUND",
      "Uploaded document not found."
    );
  }

  const storage = params.storageProvider ?? getDocumentStorageProvider();
  const buffer = await storage.read(document.storageKey);

  return {
    document: serializeUploadedDocument(document),
    buffer,
  };
}

export async function softDeleteApplicationDocument(params: {
  context: SessionContext;
  request?: Request;
  applicationId: string;
  documentId: string;
  storageProvider?: IDocumentStorageProvider;
}) {
  const applicantIdentity = await resolveAuthenticatedApplicant(params.context);

  const application = await prisma.loanApplication.findUnique({
    where: { id: params.applicationId },
    select: {
      id: true,
      applicationNumber: true,
      applicantId: true,
      status: true,
      isDeleted: true,
    },
  });

  if (!application || application.isDeleted) {
    throw new ApplicationServiceError(
      404,
      "APPLICATION_NOT_FOUND",
      "Loan application not found."
    );
  }

  assertApplicantOwnsRecord(
    params.context,
    applicantIdentity.id,
    application.applicantId
  );

  if (
    application.status !== ApplicationStatus.DRAFT &&
    application.status !== ApplicationStatus.DOCUMENTS_REQUIRED
  ) {
    throw new ApplicationServiceError(
      409,
      "APPLICATION_NOT_EDITABLE",
      "Documents can only be deleted while the application is in DRAFT or DOCUMENTS_REQUIRED status."
    );
  }

  const deletedDoc = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`
      SELECT "id" FROM "loan_applications"
      WHERE "id" = ${application.id}
      FOR UPDATE
    `;

    const currentApp = await tx.loanApplication.findUnique({
      where: { id: application.id },
      select: { status: true, isDeleted: true },
    });

    if (!currentApp || currentApp.isDeleted) {
      throw new ApplicationServiceError(
        404,
        "APPLICATION_NOT_FOUND",
        "Loan application not found."
      );
    }

    if (
      currentApp.status !== ApplicationStatus.DRAFT &&
      currentApp.status !== ApplicationStatus.DOCUMENTS_REQUIRED
    ) {
      throw new ApplicationServiceError(
        409,
        "APPLICATION_NOT_EDITABLE",
        "Documents can only be deleted while the application is in DRAFT or DOCUMENTS_REQUIRED status."
      );
    }

    const doc = await tx.uploadedDocument.findFirst({
      where: {
        id: params.documentId,
        applicationId: application.id,
        deletedAt: null,
      },
    });

    if (!doc) {
      throw new ApplicationServiceError(
        404,
        "DOCUMENT_NOT_FOUND",
        "Uploaded document not found."
      );
    }

    if (
      currentApp.status === ApplicationStatus.DOCUMENTS_REQUIRED &&
      doc.verificationStatus !== DocumentVerificationStatus.PENDING &&
      doc.verificationStatus !== DocumentVerificationStatus.REJECTED
    ) {
      throw new ApplicationServiceError(
        409,
        "DOCUMENT_VERIFIED",
        "Verified documents cannot be removed after officer review. Upload a replacement document if requested."
      );
    }

    const updated = await tx.uploadedDocument.update({
      where: { id: doc.id },
      data: { deletedAt: new Date() },
    });

    await recordSessionAuditLog(
      params.context,
      params.request,
      {
        action: "DOCUMENT_DELETED",
        entityType: "DOCUMENT",
        entityId: doc.id,
        details: {
          applicationId: application.id,
          applicationNumber: application.applicationNumber,
          originalFileName: doc.originalFileName,
          fileHash: doc.fileHash,
        },
      },
      tx
    );

    return updated;
  });

  // Remove only this specific soft-deleted draft's file from private disk storage
  const storage = params.storageProvider ?? getDocumentStorageProvider();
  await storage.delete(deletedDoc.storageKey).catch(() => {});

  return serializeUploadedDocument(deletedDoc);
}

/**
 * Transitions an application in DOCUMENTS_REQUIRED back to SUBMITTED once all
 * mandatory document requirements have valid PENDING or VERIFIED files.
 */
export async function resubmitApplicationDocuments(params: {
  context: SessionContext;
  request?: Request;
  applicationId: string;
}) {
  const applicantIdentity = await resolveAuthenticatedApplicant(params.context);

  const preCheck = await prisma.loanApplication.findUnique({
    where: { id: params.applicationId },
    select: { id: true, applicantId: true, isDeleted: true },
  });

  if (!preCheck || preCheck.isDeleted) {
    throw new ApplicationServiceError(
      404,
      "APPLICATION_NOT_FOUND",
      "Loan application not found."
    );
  }

  assertApplicantOwnsRecord(
    params.context,
    applicantIdentity.id,
    preCheck.applicantId
  );

  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`
      SELECT "id" FROM "loan_applications"
      WHERE "id" = ${params.applicationId}
      FOR UPDATE
    `;

    const application = await tx.loanApplication.findUnique({
      where: { id: params.applicationId },
      include: {
        applicant: { select: { id: true, employmentType: true } },
        product: {
          include: {
            documentRequirements: true,
          },
        },
        documents: {
          where: { deletedAt: null },
        },
      },
    });

    if (!application || application.isDeleted) {
      throw new ApplicationServiceError(
        404,
        "APPLICATION_NOT_FOUND",
        "Loan application not found."
      );
    }

    if (application.status !== ApplicationStatus.DOCUMENTS_REQUIRED) {
      throw new ApplicationServiceError(
        409,
        "INVALID_APPLICATION_STATUS",
        `Replacement document resubmission is only permitted when status is DOCUMENTS_REQUIRED (current status: '${application.status}').`
      );
    }

    // Only PENDING or VERIFIED documents satisfy mandatory requirements after officer rejection
    const usableDocuments = application.documents.filter(
      (doc) =>
        doc.verificationStatus === DocumentVerificationStatus.PENDING ||
        doc.verificationStatus === DocumentVerificationStatus.VERIFIED
    );

    const usableReqIds = new Set(
      usableDocuments
        .filter((d) => Boolean(d.requirementId))
        .map((d) => d.requirementId as string)
    );

    const missingRequirements = application.product.documentRequirements.filter(
      (req) =>
        req.isMandatory &&
        isDocumentRequirementApplicable(
          req.employmentType,
          application.applicant.employmentType
        ) &&
        !usableReqIds.has(req.id)
    );

    if (missingRequirements.length > 0) {
      throw new ApplicationServiceError(
        400,
        "DOCUMENTS_INCOMPLETE",
        `Please upload valid replacement documents for: ${missingRequirements.map((r) => r.name).join(", ")}.`,
        {
          missingDocuments: missingRequirements.map((r) => ({
            id: r.id,
            name: r.name,
            documentType: r.documentType,
          })),
        }
      );
    }

    const updatedCount = await tx.loanApplication.updateMany({
      where: {
        id: application.id,
        status: ApplicationStatus.DOCUMENTS_REQUIRED,
        isDeleted: false,
      },
      data: {
        status: ApplicationStatus.SUBMITTED,
      },
    });

    if (updatedCount.count !== 1) {
      throw new ApplicationServiceError(
        409,
        "INVALID_APPLICATION_STATUS",
        "Application status changed concurrently before document resubmission completed."
      );
    }

    await tx.applicationStatusHistory.create({
      data: {
        applicationId: application.id,
        fromStatus: ApplicationStatus.DOCUMENTS_REQUIRED,
        toStatus: ApplicationStatus.SUBMITTED,
        changedById: params.context.user.id,
        changeReason: "Replacement documents uploaded and resubmitted by applicant",
        metadata: {
          applicationNumber: application.applicationNumber,
          activeUsableDocumentCount: usableDocuments.length,
        },
      },
    });

    await recordSessionAuditLog(
      params.context,
      params.request,
      {
        action: "APPLICATION_DOCUMENTS_RESUBMITTED",
        entityType: "APPLICATION",
        entityId: application.id,
        details: {
          applicationNumber: application.applicationNumber,
          fromStatus: ApplicationStatus.DOCUMENTS_REQUIRED,
          toStatus: ApplicationStatus.SUBMITTED,
          usableDocumentCount: usableDocuments.length,
        },
      },
      tx
    );

    const refreshed = await tx.loanApplication.findUniqueOrThrow({
      where: { id: application.id },
      include: APPLICATION_DETAIL_INCLUDE,
    });

    return serializeApplicantApplicationDetail(refreshed);
  });
}
