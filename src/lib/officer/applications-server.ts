import {
  ApplicationStatus,
  DocumentVerificationStatus,
  Prisma,
  ReviewDecision,
  UserRole,
} from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { recordSessionAuditLog } from "@/lib/audit";
import { ApplicationServiceError } from "@/lib/applicant/applications-server";
import { SessionContext } from "@/lib/auth/types";
import { toFinancialNumber, toRequiredFinancialNumber } from "@/lib/financial";
import {
  getDocumentStorageProvider,
  IDocumentStorageProvider,
} from "@/services/storage";
import {
  canOfficerTransitionStatus,
  OfficerDocumentVerifyInput,
  OfficerQueueQueryInput,
  OfficerReviewCreateInput,
  OfficerTransitionInput,
  serializeOfficerApplicationDetail,
  serializeOfficerQueueItem,
} from "@/lib/officer/applications";

const OFFICER_DETAIL_INCLUDE = {
  applicant: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      phone: true,
      age: true,
      dateOfBirth: true,
      employmentType: true,
      employerName: true,
      workExperienceYears: true,
      monthlyNetIncome: true,
      existingMonthlyEmi: true,
      creditScore: true,
      city: true,
      state: true,
      pincode: true,
      residenceType: true,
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
    include: {
      verifiedBy: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
        },
      },
    },
  },
  assessment: {
    include: {
      criteria: {
        orderBy: { createdAt: "asc" as const },
      },
    },
  },
  reviews: {
    orderBy: { createdAt: "desc" as const },
    include: {
      officer: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          officerProfile: {
            select: {
              employeeCode: true,
              designation: true,
              department: true,
            },
          },
        },
      },
    },
  },
  statusHistory: {
    orderBy: { createdAt: "asc" as const },
    include: {
      changedBy: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          role: true,
        },
      },
    },
  },
} as const;

export interface ResolvedOfficerIdentity {
  userId: string;
  officerProfile: {
    id: string;
    employeeCode: string;
    department: string;
    branchCode: string | null;
    designation: string;
    approvalLimitAmount: number;
  };
}

/**
 * Authoritatively resolves an authenticated BANK_OFFICER and verifies an active OfficerProfile exists.
 */
export async function resolveAuthenticatedOfficer(
  context: SessionContext
): Promise<ResolvedOfficerIdentity> {
  if (context.user.role !== UserRole.BANK_OFFICER) {
    throw new ApplicationServiceError(
      403,
      "FORBIDDEN",
      "Only authorized bank officers can access this resource."
    );
  }

  if (context.officerProfile) {
    return {
      userId: context.user.id,
      officerProfile: context.officerProfile,
    };
  }

  const dbProfile = await prisma.officerProfile.findUnique({
    where: { userId: context.user.id },
  });

  if (!dbProfile) {
    throw new ApplicationServiceError(
      403,
      "OFFICER_PROFILE_MISSING",
      "Bank officer profile configuration is missing. Please contact your bank administrator."
    );
  }

  return {
    userId: context.user.id,
    officerProfile: {
      id: dbProfile.id,
      employeeCode: dbProfile.employeeCode,
      department: dbProfile.department,
      branchCode: dbProfile.branchCode,
      designation: dbProfile.designation,
      approvalLimitAmount: toRequiredFinancialNumber(
        dbProfile.approvalLimitAmount,
        "approvalLimitAmount"
      ),
    },
  };
}

function assertOfficerAssignmentAndVisibility(
  application: {
    id: string;
    status: ApplicationStatus;
    assignedOfficerId: string | null;
    isDeleted: boolean;
  } | null,
  officerUserId: string
): asserts application is {
  id: string;
  status: ApplicationStatus;
  assignedOfficerId: string;
  isDeleted: false;
} {
  if (!application || application.isDeleted) {
    throw new ApplicationServiceError(
      404,
      "APPLICATION_NOT_FOUND",
      "Loan application not found."
    );
  }

  if (application.status === ApplicationStatus.DRAFT) {
    throw new ApplicationServiceError(
      403,
      "FORBIDDEN",
      "Draft applications are not accessible to bank officers."
    );
  }

  if (!application.assignedOfficerId || application.assignedOfficerId !== officerUserId) {
    throw new ApplicationServiceError(
      403,
      "FORBIDDEN",
      "You are not assigned to this loan application."
    );
  }
}

export async function getOfficerDashboardData(context: SessionContext) {
  const officer = await resolveAuthenticatedOfficer(context);

  const baseAssignedWhere: Prisma.LoanApplicationWhereInput = {
    assignedOfficerId: officer.userId,
    isDeleted: false,
    status: { not: ApplicationStatus.DRAFT },
  };

  const assignedApplications = await prisma.loanApplication.findMany({
    where: baseAssignedWhere,
    orderBy: { updatedAt: "desc" },
    include: {
      applicant: {
        select: {
          firstName: true,
          lastName: true,
          employmentType: true,
          creditScore: true,
          monthlyNetIncome: true,
          existingMonthlyEmi: true,
        },
      },
      product: {
        select: {
          id: true,
          productCode: true,
          name: true,
          minInterestRate: true,
        },
      },
      assessment: {
        select: {
          status: true,
          riskTier: true,
          foir: true,
          indicativeEmi: true,
          criteria: {
            select: {
              criterionName: true,
              actualValue: true,
            },
          },
        },
      },
      documents: {
        where: { deletedAt: null },
        select: {
          id: true,
          verificationStatus: true,
        },
      },
      _count: {
        select: { reviews: true },
      },
    },
  });

  const awaitingReviewStatuses = new Set<ApplicationStatus>([
    ApplicationStatus.SUBMITTED,
    ApplicationStatus.UNDER_REVIEW,
    ApplicationStatus.CONDITIONALLY_ELIGIBLE,
    ApplicationStatus.RECOMMENDED,
  ]);

  const totalAssigned = assignedApplications.length;
  const awaitingReviewCount = assignedApplications.filter((a) =>
    awaitingReviewStatuses.has(a.status)
  ).length;
  const needingDocumentVerification = assignedApplications.filter(
    (a) =>
      a.status !== ApplicationStatus.REJECTED &&
      a.status !== ApplicationStatus.WITHDRAWN &&
      a.status !== ApplicationStatus.DISBURSED &&
      (a.status === ApplicationStatus.DOCUMENTS_REQUIRED ||
        a.documents.some(
          (d) => d.verificationStatus === DocumentVerificationStatus.PENDING
        ))
  );

  const recentReviews = await prisma.applicationReview.findMany({
    where: {
      officerId: officer.userId,
      application: {
        assignedOfficerId: officer.userId,
        isDeleted: false,
        status: { not: ApplicationStatus.DRAFT },
      },
    },
    orderBy: { createdAt: "desc" },
    take: 5,
    include: {
      application: {
        select: {
          id: true,
          applicationNumber: true,
          status: true,
          requestedAmount: true,
          applicant: {
            select: { firstName: true, lastName: true },
          },
          product: {
            select: { name: true, productCode: true },
          },
        },
      },
    },
  });

  return {
    officer: {
      id: officer.userId,
      profileId: officer.officerProfile.id,
      firstName: context.user.firstName,
      lastName: context.user.lastName,
      email: context.user.email,
      employeeCode: officer.officerProfile.employeeCode,
      department: officer.officerProfile.department,
      branchCode: officer.officerProfile.branchCode,
      designation: officer.officerProfile.designation,
      approvalLimitAmount: officer.officerProfile.approvalLimitAmount,
    },
    summary: {
      totalAssigned,
      awaitingReview: awaitingReviewCount,
      pendingDocumentVerification: needingDocumentVerification.length,
      reviewedRecently: recentReviews.length,
    },
    pendingVerificationApplications: needingDocumentVerification
      .slice(0, 5)
      .map(serializeOfficerQueueItem),
    recentAssignedApplications: assignedApplications
      .slice(0, 5)
      .map(serializeOfficerQueueItem),
    recentlyReviewed: recentReviews.map((rev) => ({
      reviewId: rev.id,
      applicationId: rev.application.id,
      applicationNumber: rev.application.applicationNumber,
      applicationStatus: rev.application.status,
      requestedAmount: toRequiredFinancialNumber(
        rev.application.requestedAmount,
        "requestedAmount"
      ),
      applicantName: `${rev.application.applicant.firstName} ${rev.application.applicant.lastName}`.trim(),
      productName: rev.application.product.name,
      stage: rev.stage,
      recommendation: rev.recommendation,
      decision: rev.decision,
      createdAt: rev.createdAt.toISOString(),
    })),
  };
}

export async function listOfficerAssignedApplications(
  context: SessionContext,
  query: OfficerQueueQueryInput
) {
  const officer = await resolveAuthenticatedOfficer(context);

  const andConditions: Prisma.LoanApplicationWhereInput[] = [
    { assignedOfficerId: officer.userId },
    { isDeleted: false },
    { status: { not: ApplicationStatus.DRAFT } },
  ];

  if (query.status) {
    andConditions.push({ status: query.status });
  }

  if (query.productCode) {
    andConditions.push({
      product: { productCode: query.productCode },
    });
  }

  if (query.search) {
    const term = query.search.trim();
    andConditions.push({
      OR: [
        { applicationNumber: { contains: term, mode: "insensitive" } },
        { applicant: { firstName: { contains: term, mode: "insensitive" } } },
        { applicant: { lastName: { contains: term, mode: "insensitive" } } },
        { applicant: { employerName: { contains: term, mode: "insensitive" } } },
        { product: { name: { contains: term, mode: "insensitive" } } },
      ],
    });
  }

  const where: Prisma.LoanApplicationWhereInput = { AND: andConditions };

  const orderBy: Prisma.LoanApplicationOrderByWithRelationInput =
    query.sortBy === "submissionDate"
      ? { submissionDate: query.sortOrder }
      : query.sortBy === "requestedAmount"
      ? { requestedAmount: query.sortOrder }
      : query.sortBy === "applicationNumber"
      ? { applicationNumber: query.sortOrder }
      : { updatedAt: query.sortOrder };

  const skip = (query.page - 1) * query.pageSize;

  const totalCount = await prisma.loanApplication.count({ where });
  const applications = await prisma.loanApplication.findMany({
    where,
    orderBy,
    skip,
    take: query.pageSize,
    include: {
      applicant: {
        select: {
          firstName: true,
          lastName: true,
          employmentType: true,
          creditScore: true,
          monthlyNetIncome: true,
          existingMonthlyEmi: true,
        },
      },
      product: {
        select: {
          id: true,
          productCode: true,
          name: true,
          minInterestRate: true,
        },
      },
      assessment: {
        select: {
          status: true,
          riskTier: true,
          foir: true,
          indicativeEmi: true,
          criteria: {
            select: {
              criterionName: true,
              actualValue: true,
            },
          },
        },
      },
      documents: {
        where: { deletedAt: null },
        select: {
          id: true,
          verificationStatus: true,
        },
      },
      _count: {
        select: { reviews: true },
      },
    },
  });

  const activeProducts = await prisma.loanProduct.findMany({
    select: { productCode: true, name: true },
    orderBy: { name: "asc" },
  });

  return {
    applications: applications.map(serializeOfficerQueueItem),
    pagination: {
      page: query.page,
      pageSize: query.pageSize,
      totalCount,
      totalPages: Math.max(1, Math.ceil(totalCount / query.pageSize)),
    },
    availableProducts: activeProducts,
    officerApprovalLimit: officer.officerProfile.approvalLimitAmount,
  };
}

export async function getOfficerApplicationDetail(
  context: SessionContext,
  applicationId: string
) {
  const officer = await resolveAuthenticatedOfficer(context);

  const application = await prisma.loanApplication.findUnique({
    where: { id: applicationId },
    include: OFFICER_DETAIL_INCLUDE,
  });

  assertOfficerAssignmentAndVisibility(application, officer.userId);

  return {
    application: serializeOfficerApplicationDetail(application),
    officer: {
      id: officer.userId,
      profileId: officer.officerProfile.id,
      employeeCode: officer.officerProfile.employeeCode,
      department: officer.officerProfile.department,
      branchCode: officer.officerProfile.branchCode,
      designation: officer.officerProfile.designation,
      approvalLimitAmount: officer.officerProfile.approvalLimitAmount,
    },
  };
}

export async function getOfficerApplicationDocumentContent(params: {
  context: SessionContext;
  request?: Request;
  applicationId: string;
  documentId: string;
  storageProvider?: IDocumentStorageProvider;
}) {
  const officer = await resolveAuthenticatedOfficer(params.context);

  const application = await prisma.loanApplication.findUnique({
    where: { id: params.applicationId },
    select: {
      id: true,
      applicationNumber: true,
      status: true,
      assignedOfficerId: true,
      isDeleted: true,
    },
  });

  assertOfficerAssignmentAndVisibility(application, officer.userId);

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
      "Uploaded document not found for this application."
    );
  }

  const storage = params.storageProvider ?? getDocumentStorageProvider();
  const buffer = await storage.read(document.storageKey);

  await recordSessionAuditLog(params.context, params.request, {
    action: "OFFICER_DOCUMENT_DOWNLOADED",
    entityType: "DOCUMENT",
    entityId: document.id,
    details: {
      applicationId: application.id,
      applicationNumber: application.applicationNumber,
      originalFileName: document.originalFileName,
      verificationStatus: document.verificationStatus,
    },
  });

  return {
    document: {
      id: document.id,
      originalFileName: document.originalFileName,
      mimeType: document.mimeType,
      fileSizeBytes: document.fileSizeBytes,
    },
    buffer,
  };
}

export async function verifyOfficerApplicationDocument(params: {
  context: SessionContext;
  request?: Request;
  applicationId: string;
  documentId: string;
  input: OfficerDocumentVerifyInput;
}) {
  const officer = await resolveAuthenticatedOfficer(params.context);

  const preCheck = await prisma.loanApplication.findUnique({
    where: { id: params.applicationId },
    select: {
      id: true,
      status: true,
      assignedOfficerId: true,
      isDeleted: true,
    },
  });

  assertOfficerAssignmentAndVisibility(preCheck, officer.userId);

  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`
      SELECT "id" FROM "loan_applications"
      WHERE "id" = ${params.applicationId}
      FOR UPDATE
    `;

    const application = await tx.loanApplication.findUnique({
      where: { id: params.applicationId },
      select: {
        id: true,
        applicationNumber: true,
        status: true,
        assignedOfficerId: true,
        isDeleted: true,
      },
    });

    assertOfficerAssignmentAndVisibility(application, officer.userId);

    const terminalStatuses: readonly ApplicationStatus[] = [
      ApplicationStatus.REJECTED,
      ApplicationStatus.DISBURSED,
      ApplicationStatus.WITHDRAWN,
    ];
    if (terminalStatuses.includes(application.status)) {
      throw new ApplicationServiceError(
        409,
        "APPLICATION_FINALIZED",
        `Documents cannot be verified or rejected when application status is '${application.status}'.`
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
        "Uploaded document not found for this application."
      );
    }

    const verifiedAt = new Date();
    const updatedDoc = await tx.uploadedDocument.update({
      where: { id: doc.id },
      data: {
        verificationStatus: params.input.decision,
        verifiedByUserId: officer.userId,
        rejectionReason:
          params.input.decision === DocumentVerificationStatus.REJECTED
            ? params.input.rejectionReason ?? null
            : null,
        verifiedAt,
      },
      include: {
        verifiedBy: {
          select: { id: true, firstName: true, lastName: true },
        },
      },
    });

    await recordSessionAuditLog(
      params.context,
      params.request,
      {
        action:
          params.input.decision === DocumentVerificationStatus.VERIFIED
            ? "DOCUMENT_VERIFIED"
            : "DOCUMENT_REJECTED",
        entityType: "DOCUMENT",
        entityId: updatedDoc.id,
        details: {
          applicationId: application.id,
          applicationNumber: application.applicationNumber,
          originalFileName: updatedDoc.originalFileName,
          previousStatus: doc.verificationStatus,
          newStatus: updatedDoc.verificationStatus,
          rejectionReason: updatedDoc.rejectionReason,
        },
      },
      tx
    );

    const refreshed = await tx.loanApplication.findUniqueOrThrow({
      where: { id: application.id },
      include: OFFICER_DETAIL_INCLUDE,
    });

    return {
      document: {
        id: updatedDoc.id,
        verificationStatus: updatedDoc.verificationStatus,
        rejectionReason: updatedDoc.rejectionReason,
        verifiedAt: updatedDoc.verifiedAt?.toISOString() ?? null,
      },
      application: serializeOfficerApplicationDetail(refreshed),
    };
  });
}

export async function createOfficerApplicationReview(params: {
  context: SessionContext;
  request?: Request;
  applicationId: string;
  input: OfficerReviewCreateInput;
}) {
  const officer = await resolveAuthenticatedOfficer(params.context);

  const preCheck = await prisma.loanApplication.findUnique({
    where: { id: params.applicationId },
    select: {
      id: true,
      status: true,
      assignedOfficerId: true,
      isDeleted: true,
    },
  });

  assertOfficerAssignmentAndVisibility(preCheck, officer.userId);

  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`
      SELECT "id" FROM "loan_applications"
      WHERE "id" = ${params.applicationId}
      FOR UPDATE
    `;

    const application = await tx.loanApplication.findUnique({
      where: { id: params.applicationId },
      include: {
        product: true,
      },
    });

    assertOfficerAssignmentAndVisibility(application, officer.userId);

    const closedStatuses: readonly ApplicationStatus[] = [
      ApplicationStatus.DISBURSED,
      ApplicationStatus.WITHDRAWN,
      ApplicationStatus.REJECTED,
    ];
    if (closedStatuses.includes(application.status)) {
      throw new ApplicationServiceError(
        409,
        "APPLICATION_FINALIZED",
        `Reviews cannot be added after an application reaches '${application.status}'.`
      );
    }

    const requestedAmount = toRequiredFinancialNumber(
      application.requestedAmount,
      "requestedAmount"
    );

    if (params.input.decision === ReviewDecision.APPROVED) {
      const effectiveAmount = params.input.recommendedAmount ?? requestedAmount;
      if (effectiveAmount > officer.officerProfile.approvalLimitAmount) {
        throw new ApplicationServiceError(
          403,
          "APPROVAL_LIMIT_EXCEEDED",
          `Review approval amount (₹${effectiveAmount.toLocaleString("en-IN")}) exceeds your authorized approval limit (₹${officer.officerProfile.approvalLimitAmount.toLocaleString("en-IN")}). Use a recommendation for escalation instead.`
        );
      }
    }

    const minAmount = toRequiredFinancialNumber(
      application.product.minAmount,
      "minAmount"
    );
    const maxAmount = toRequiredFinancialNumber(
      application.product.maxAmount,
      "maxAmount"
    );

    if (
      params.input.recommendedAmount !== undefined &&
      params.input.recommendedAmount !== null &&
      (params.input.recommendedAmount < minAmount ||
        params.input.recommendedAmount > maxAmount)
    ) {
      throw new ApplicationServiceError(
        400,
        "VALIDATION_FAILED",
        `Recommended amount must be between ₹${minAmount.toLocaleString("en-IN")} and ₹${maxAmount.toLocaleString("en-IN")} for this loan product.`
      );
    }

    if (
      params.input.recommendedTenure !== undefined &&
      params.input.recommendedTenure !== null &&
      (params.input.recommendedTenure < application.product.minTenureMonths ||
        params.input.recommendedTenure > application.product.maxTenureMonths)
    ) {
      throw new ApplicationServiceError(
        400,
        "VALIDATION_FAILED",
        `Recommended tenure must be between ${application.product.minTenureMonths} and ${application.product.maxTenureMonths} months for this loan product.`
      );
    }

    const createdReview = await tx.applicationReview.create({
      data: {
        applicationId: application.id,
        officerId: officer.userId,
        stage: params.input.stage,
        recommendation: params.input.recommendation,
        decision: params.input.decision,
        recommendedAmount:
          params.input.recommendedAmount !== undefined &&
          params.input.recommendedAmount !== null
            ? new Prisma.Decimal(params.input.recommendedAmount.toFixed(2))
            : null,
        recommendedRate:
          params.input.recommendedRate !== undefined &&
          params.input.recommendedRate !== null
            ? new Prisma.Decimal(params.input.recommendedRate.toFixed(2))
            : null,
        recommendedTenure: params.input.recommendedTenure ?? null,
        reviewNotes: params.input.reviewNotes,
        conditions: params.input.conditions ?? null,
      },
    });

    await recordSessionAuditLog(
      params.context,
      params.request,
      {
        action: "OFFICER_REVIEW_RECORDED",
        entityType: "REVIEW",
        entityId: createdReview.id,
        details: {
          applicationId: application.id,
          applicationNumber: application.applicationNumber,
          stage: createdReview.stage,
          recommendation: createdReview.recommendation,
          decision: createdReview.decision,
          recommendedAmount: toFinancialNumber(createdReview.recommendedAmount) ?? null,
        },
      },
      tx
    );

    const refreshed = await tx.loanApplication.findUniqueOrThrow({
      where: { id: application.id },
      include: OFFICER_DETAIL_INCLUDE,
    });

    return {
      reviewId: createdReview.id,
      application: serializeOfficerApplicationDetail(refreshed),
    };
  });
}

export async function transitionOfficerApplicationStatus(params: {
  context: SessionContext;
  request?: Request;
  applicationId: string;
  input: OfficerTransitionInput;
  /** Optional hook for deterministic concurrency/rollback tests */
  onBeforeCommit?: (tx: Prisma.TransactionClient) => Promise<void>;
}) {
  const officer = await resolveAuthenticatedOfficer(params.context);

  const preCheck = await prisma.loanApplication.findUnique({
    where: { id: params.applicationId },
    select: {
      id: true,
      status: true,
      assignedOfficerId: true,
      isDeleted: true,
    },
  });

  assertOfficerAssignmentAndVisibility(preCheck, officer.userId);

  return prisma.$transaction(async (tx) => {
    // 1. Lock LoanApplication row to serialize concurrent state transitions (e.g. withdraw vs transition)
    await tx.$queryRaw`
      SELECT "id" FROM "loan_applications"
      WHERE "id" = ${params.applicationId}
      FOR UPDATE
    `;

    // 2. Re-read authoritative state inside lock
    const application = await tx.loanApplication.findUnique({
      where: { id: params.applicationId },
      include: {
        product: true,
        assessment: {
          select: { indicativeInterestRate: true },
        },
      },
    });

    assertOfficerAssignmentAndVisibility(application, officer.userId);

    const fromStatus = application.status;
    const toStatus = params.input.toStatus;

    if (!canOfficerTransitionStatus(fromStatus, toStatus)) {
      throw new ApplicationServiceError(
        409,
        "INVALID_STATE_TRANSITION",
        `Application cannot transition from '${fromStatus}' to '${toStatus}'.`
      );
    }

    const requestedAmount = toRequiredFinancialNumber(
      application.requestedAmount,
      "requestedAmount"
    );
    const minAmount = toRequiredFinancialNumber(
      application.product.minAmount,
      "minAmount"
    );
    const maxAmount = toRequiredFinancialNumber(
      application.product.maxAmount,
      "maxAmount"
    );
    const minRate = toRequiredFinancialNumber(
      application.product.minInterestRate,
      "minInterestRate"
    );
    const maxRate = toRequiredFinancialNumber(
      application.product.maxInterestRate,
      "maxInterestRate"
    );

    const updateData: Prisma.LoanApplicationUpdateManyMutationInput = {
      status: toStatus,
    };

    if (toStatus === ApplicationStatus.APPROVED) {
      const effectiveAmount = params.input.approvedAmount ?? requestedAmount;
      const effectiveRate =
        params.input.approvedInterestRate ??
        toFinancialNumber(application.assessment?.indicativeInterestRate) ??
        minRate;
      const effectiveTenure =
        params.input.approvedTenureMonths ?? application.requestedTenureMonths;

      if (effectiveAmount < minAmount || effectiveAmount > maxAmount) {
        throw new ApplicationServiceError(
          400,
          "VALIDATION_FAILED",
          `Approved amount must be within product limits (₹${minAmount.toLocaleString("en-IN")} to ₹${maxAmount.toLocaleString("en-IN")}).`
        );
      }

      if (effectiveRate < minRate || effectiveRate > maxRate) {
        throw new ApplicationServiceError(
          400,
          "VALIDATION_FAILED",
          `Approved interest rate must be within product bounds (${minRate}% to ${maxRate}%).`
        );
      }

      if (
        effectiveTenure < application.product.minTenureMonths ||
        effectiveTenure > application.product.maxTenureMonths
      ) {
        throw new ApplicationServiceError(
          400,
          "VALIDATION_FAILED",
          `Approved tenure must be between ${application.product.minTenureMonths} and ${application.product.maxTenureMonths} months.`
        );
      }

      if (effectiveAmount > officer.officerProfile.approvalLimitAmount) {
        throw new ApplicationServiceError(
          403,
          "APPROVAL_LIMIT_EXCEEDED",
          `Approval amount (₹${effectiveAmount.toLocaleString("en-IN")}) exceeds your authorized approval limit (₹${officer.officerProfile.approvalLimitAmount.toLocaleString("en-IN")}). Transition to RECOMMENDED to escalate for higher authority.`
        );
      }

      updateData.approvedAmount = new Prisma.Decimal(effectiveAmount.toFixed(2));
      updateData.approvedInterestRate = new Prisma.Decimal(effectiveRate.toFixed(2));
      updateData.approvedTenureMonths = effectiveTenure;
      updateData.decisionDate = new Date();
      updateData.rejectionReason = null;
    } else if (toStatus === ApplicationStatus.REJECTED) {
      updateData.rejectionReason = params.input.rejectionReason ?? null;
      updateData.decisionDate = new Date();
    }

    // 3. Defense-in-depth guarded update
    const updatedCount = await tx.loanApplication.updateMany({
      where: {
        id: application.id,
        status: fromStatus,
        assignedOfficerId: officer.userId,
        isDeleted: false,
      },
      data: updateData,
    });

    if (updatedCount.count !== 1) {
      throw new ApplicationServiceError(
        409,
        "INVALID_STATE_TRANSITION",
        "Application state changed concurrently during update."
      );
    }

    await tx.applicationStatusHistory.create({
      data: {
        applicationId: application.id,
        fromStatus,
        toStatus,
        changedById: officer.userId,
        changeReason: params.input.changeReason,
        metadata: {
          applicationNumber: application.applicationNumber,
          officerEmployeeCode: officer.officerProfile.employeeCode,
          approvedAmount:
            toStatus === ApplicationStatus.APPROVED
              ? params.input.approvedAmount ?? requestedAmount
              : null,
        },
      },
    });

    await recordSessionAuditLog(
      params.context,
      params.request,
      {
        action: `APPLICATION_TRANSITION_${toStatus}`,
        entityType: "APPLICATION",
        entityId: application.id,
        details: {
          applicationNumber: application.applicationNumber,
          fromStatus,
          toStatus,
          changeReason: params.input.changeReason,
          officerEmployeeCode: officer.officerProfile.employeeCode,
        },
      },
      tx
    );

    if (params.onBeforeCommit) {
      await params.onBeforeCommit(tx);
    }

    const refreshed = await tx.loanApplication.findUniqueOrThrow({
      where: { id: application.id },
      include: OFFICER_DETAIL_INCLUDE,
    });

    return serializeOfficerApplicationDetail(refreshed);
  });
}
