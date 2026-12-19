import {
  ApplicationStatus,
  Prisma,
  UserRole,
} from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { recordSessionAuditLog, sanitizeAuditDetails } from "@/lib/audit";
import { revokeAllUserSessions } from "@/lib/auth/session";
import { ApplicationServiceError } from "@/lib/applicant/applications-server";
import { SessionContext } from "@/lib/auth/types";
import { toRequiredFinancialNumber } from "@/lib/financial";
import {
  ADMIN_ASSIGNABLE_APPLICATION_STATUSES,
  AdminApplicationQueryInput,
  AdminAssignApplicationInput,
  AdminAuditLogQueryInput,
  AdminCreateDocumentRequirementInput,
  AdminCreateProductInput,
  AdminCreateRuleInput,
  AdminOfficerQueryInput,
  AdminOfficerUpdateInput,
  AdminUpdateDocumentRequirementInput,
  AdminUpdateProductInput,
  AdminUpdateRuleInput,
  serializeAdminApplicationSummary,
  serializeAdminProductSummary,
  SupportedRuleCode,
  SupportedRuleOperator,
  validateRuleConfiguration,
} from "@/lib/admin/governance";
import { detectPolicyRuleConflicts } from "@/services/eligibility/policy-rules";

const UNDER_REVIEW_STATUSES: readonly ApplicationStatus[] = [
  ApplicationStatus.UNDER_REVIEW,
  ApplicationStatus.DOCUMENTS_REQUIRED,
  ApplicationStatus.CONDITIONALLY_ELIGIBLE,
  ApplicationStatus.RECOMMENDED,
];

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "P2002"
  );
}

export async function getAdminDashboardData(context: SessionContext) {
  if (context.user.role !== UserRole.BANK_ADMIN) {
    throw new ApplicationServiceError(
      403,
      "FORBIDDEN",
      "Only authorized bank administrators can access this dashboard."
    );
  }

  // Execute sequentially to avoid saturating the PostgreSQL role connection limit (10)
  // with an 11-way parallel burst in development/E2E runs.
  const totalApplicants = await prisma.applicant.count();
  const totalApplications = await prisma.loanApplication.count({
    where: { isDeleted: false },
  });
  const awaitingAssignmentCount = await prisma.loanApplication.count({
    where: {
      isDeleted: false,
      assignedOfficerId: null,
      status: { in: [...ADMIN_ASSIGNABLE_APPLICATION_STATUSES] },
    },
  });
  const underReviewCount = await prisma.loanApplication.count({
    where: {
      isDeleted: false,
      status: { in: [...UNDER_REVIEW_STATUSES] },
    },
  });
  const approvedCount = await prisma.loanApplication.count({
    where: {
      isDeleted: false,
      status: { in: [ApplicationStatus.APPROVED, ApplicationStatus.DISBURSED] },
    },
  });
  const rejectedCount = await prisma.loanApplication.count({
    where: {
      isDeleted: false,
      status: ApplicationStatus.REJECTED,
    },
  });
  const activeOfficers = await prisma.user.count({
    where: { role: UserRole.BANK_OFFICER, isActive: true },
  });
  const allOfficers = await prisma.user.findMany({
    where: { role: UserRole.BANK_OFFICER },
    include: { officerProfile: true },
    orderBy: { createdAt: "desc" },
  });
  const workloadRows = await prisma.loanApplication.groupBy({
    by: ["assignedOfficerId"],
    where: {
      isDeleted: false,
      assignedOfficerId: { not: null },
      status: { in: [...ADMIN_ASSIGNABLE_APPLICATION_STATUSES] },
    },
    _count: { id: true },
  });
  const unassignedApplications = await prisma.loanApplication.findMany({
    where: {
      isDeleted: false,
      assignedOfficerId: null,
      status: { in: [...ADMIN_ASSIGNABLE_APPLICATION_STATUSES] },
    },
    orderBy: { submissionDate: "asc" },
    take: 6,
    include: {
      applicant: {
        select: { firstName: true, lastName: true, employmentType: true },
      },
      product: { select: { id: true, productCode: true, name: true } },
      assignedOfficer: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          isActive: true,
          officerProfile: {
            select: {
              employeeCode: true,
              department: true,
              designation: true,
              approvalLimitAmount: true,
            },
          },
        },
      },
    },
  });
  const recentAudits = await prisma.auditLog.findMany({
    where: {
      actorRole: { in: [UserRole.BANK_ADMIN, UserRole.BANK_OFFICER] },
    },
    orderBy: { timestamp: "desc" },
    take: 8,
  });

  const workloadMap = new Map<string, number>();
  for (const row of workloadRows) {
    if (row.assignedOfficerId) {
      workloadMap.set(row.assignedOfficerId, row._count.id);
    }
  }

  return {
    metrics: {
      totalApplicants,
      totalApplications,
      awaitingAssignment: awaitingAssignmentCount,
      underReview: underReviewCount,
      approvedApplications: approvedCount,
      rejectedApplications: rejectedCount,
      activeOfficers,
    },
    officerWorkloads: allOfficers.map((o) => ({
      userId: o.id,
      name: `${o.firstName} ${o.lastName}`.trim(),
      email: o.email,
      isActive: o.isActive,
      employeeCode: o.officerProfile?.employeeCode ?? "—",
      department: o.officerProfile?.department ?? "—",
      designation: o.officerProfile?.designation ?? "—",
      approvalLimitAmount: o.officerProfile
        ? toRequiredFinancialNumber(
            o.officerProfile.approvalLimitAmount,
            "approvalLimitAmount"
          )
        : 0,
      activeAssignedCount: workloadMap.get(o.id) ?? 0,
    })),
    unassignedQueuePreview: unassignedApplications.map(serializeAdminApplicationSummary),
    recentActivities: recentAudits.map((a) => ({
      id: a.id,
      actorEmail: a.actorEmail,
      actorRole: a.actorRole,
      action: a.action,
      entityType: a.entityType,
      entityId: a.entityId,
      timestamp: a.timestamp.toISOString(),
      details: sanitizeAuditDetails(a.details) ?? null,
    })),
  };
}

export async function listBankOfficersForAdmin(
  context: SessionContext,
  query: AdminOfficerQueryInput
) {
  if (context.user.role !== UserRole.BANK_ADMIN) {
    throw new ApplicationServiceError(403, "FORBIDDEN", "Admin access required.");
  }

  const andConditions: Prisma.UserWhereInput[] = [
    { role: UserRole.BANK_OFFICER },
  ];

  if (query.isActive !== undefined) {
    andConditions.push({ isActive: query.isActive });
  }

  if (query.department) {
    andConditions.push({
      officerProfile: {
        is: {
          department: { contains: query.department, mode: "insensitive" },
        },
      },
    });
  }

  if (query.search) {
    const term = query.search.trim();
    andConditions.push({
      OR: [
        { firstName: { contains: term, mode: "insensitive" } },
        { lastName: { contains: term, mode: "insensitive" } },
        { email: { contains: term, mode: "insensitive" } },
        {
          officerProfile: {
            is: {
              employeeCode: { contains: term, mode: "insensitive" },
            },
          },
        },
      ],
    });
  }

  const where: Prisma.UserWhereInput = { AND: andConditions };
  const skip = (query.page - 1) * query.pageSize;

  const [totalCount, officers, workloadRows] = await Promise.all([
    prisma.user.count({ where }),
    prisma.user.findMany({
      where,
      include: { officerProfile: true },
      orderBy: [{ isActive: "desc" }, { createdAt: "desc" }],
      skip,
      take: query.pageSize,
    }),
    prisma.loanApplication.groupBy({
      by: ["assignedOfficerId"],
      where: {
        isDeleted: false,
        assignedOfficerId: { not: null },
        status: { in: [...ADMIN_ASSIGNABLE_APPLICATION_STATUSES] },
      },
      _count: { id: true },
    }),
  ]);

  const workloadMap = new Map<string, number>();
  for (const row of workloadRows) {
    if (row.assignedOfficerId) {
      workloadMap.set(row.assignedOfficerId, row._count.id);
    }
  }

  return {
    officers: officers.map((o) => ({
      userId: o.id,
      profileId: o.officerProfile?.id ?? null,
      firstName: o.firstName,
      lastName: o.lastName,
      email: o.email,
      phone: o.phone,
      isActive: o.isActive,
      isEmailVerified: o.isEmailVerified,
      employeeCode: o.officerProfile?.employeeCode ?? null,
      department: o.officerProfile?.department ?? null,
      branchCode: o.officerProfile?.branchCode ?? null,
      designation: o.officerProfile?.designation ?? null,
      approvalLimitAmount: o.officerProfile
        ? toRequiredFinancialNumber(
            o.officerProfile.approvalLimitAmount,
            "approvalLimitAmount"
          )
        : 0,
      activeAssignedCount: workloadMap.get(o.id) ?? 0,
      createdAt: o.createdAt.toISOString(),
      updatedAt: o.updatedAt.toISOString(),
    })),
    pagination: {
      page: query.page,
      pageSize: query.pageSize,
      totalCount,
      totalPages: Math.max(1, Math.ceil(totalCount / query.pageSize)),
    },
  };
}

export async function updateBankOfficerByAdmin(params: {
  context: SessionContext;
  request?: Request;
  officerUserId: string;
  input: AdminOfficerUpdateInput;
}) {
  if (params.context.user.role !== UserRole.BANK_ADMIN) {
    throw new ApplicationServiceError(403, "FORBIDDEN", "Admin access required.");
  }

  if (params.officerUserId === params.context.user.id) {
    throw new ApplicationServiceError(
      403,
      "SELF_MODIFICATION_FORBIDDEN",
      "Administrators cannot modify or deactivate their own account through officer management."
    );
  }

  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`
      SELECT "id" FROM "users"
      WHERE "id" = ${params.officerUserId}
      FOR UPDATE
    `;

    const existing = await tx.user.findUnique({
      where: { id: params.officerUserId },
      include: { officerProfile: true },
    });

    if (!existing) {
      throw new ApplicationServiceError(
        404,
        "OFFICER_NOT_FOUND",
        "Bank officer account not found."
      );
    }

    if (existing.role !== UserRole.BANK_OFFICER || !existing.officerProfile) {
      throw new ApplicationServiceError(
        403,
        "FORBIDDEN_TARGET_ROLE",
        "Target user is not a managed Bank Officer."
      );
    }

    const userUpdateData: Prisma.UserUpdateInput = {};
    if (params.input.firstName !== undefined) {
      userUpdateData.firstName = params.input.firstName;
    }
    if (params.input.lastName !== undefined) {
      userUpdateData.lastName = params.input.lastName;
    }
    if (params.input.phone !== undefined) {
      userUpdateData.phone = params.input.phone === "" ? null : params.input.phone;
    }
    if (params.input.isActive !== undefined) {
      userUpdateData.isActive = params.input.isActive;
    }

    const profileUpdateData: Prisma.OfficerProfileUpdateInput = {};
    if (params.input.department !== undefined) {
      profileUpdateData.department = params.input.department;
    }
    if (params.input.branchCode !== undefined) {
      profileUpdateData.branchCode = params.input.branchCode;
    }
    if (params.input.designation !== undefined) {
      profileUpdateData.designation = params.input.designation;
    }
    if (params.input.approvalLimitAmount !== undefined) {
      profileUpdateData.approvalLimitAmount = new Prisma.Decimal(
        params.input.approvalLimitAmount.toFixed(2)
      );
    }

    const updatedUser =
      Object.keys(userUpdateData).length > 0
        ? await tx.user.update({
            where: { id: existing.id },
            data: userUpdateData,
          })
        : existing;

    const updatedProfile =
      Object.keys(profileUpdateData).length > 0
        ? await tx.officerProfile.update({
            where: { id: existing.officerProfile.id },
            data: profileUpdateData,
          })
        : existing.officerProfile;

    let revokedSessionsCount = 0;
    const isDeactivation =
      existing.isActive === true && params.input.isActive === false;
    const isReactivation =
      existing.isActive === false && params.input.isActive === true;

    if (isDeactivation) {
      revokedSessionsCount = await revokeAllUserSessions(existing.id, tx);
    }

    const action = isDeactivation
      ? "OFFICER_DEACTIVATED"
      : isReactivation
      ? "OFFICER_REACTIVATED"
      : "OFFICER_PROFILE_UPDATED";

    await recordSessionAuditLog(
      params.context,
      params.request,
      {
        action,
        entityType: "USER",
        entityId: existing.id,
        details: {
          employeeCode: updatedProfile.employeeCode,
          previousActiveState: existing.isActive,
          newActiveState: updatedUser.isActive,
          previousApprovalLimit: toRequiredFinancialNumber(
            existing.officerProfile.approvalLimitAmount,
            "approvalLimitAmount"
          ),
          newApprovalLimit: toRequiredFinancialNumber(
            updatedProfile.approvalLimitAmount,
            "approvalLimitAmount"
          ),
          department: updatedProfile.department,
          designation: updatedProfile.designation,
          revokedSessionsCount,
        },
      },
      tx
    );

    const activeAssignedCount = await tx.loanApplication.count({
      where: {
        assignedOfficerId: existing.id,
        isDeleted: false,
        status: { in: [...ADMIN_ASSIGNABLE_APPLICATION_STATUSES] },
      },
    });

    return {
      userId: updatedUser.id,
      profileId: updatedProfile.id,
      firstName: updatedUser.firstName,
      lastName: updatedUser.lastName,
      email: updatedUser.email,
      phone: updatedUser.phone,
      isActive: updatedUser.isActive,
      isEmailVerified: updatedUser.isEmailVerified,
      employeeCode: updatedProfile.employeeCode,
      department: updatedProfile.department,
      branchCode: updatedProfile.branchCode,
      designation: updatedProfile.designation,
      approvalLimitAmount: toRequiredFinancialNumber(
        updatedProfile.approvalLimitAmount,
        "approvalLimitAmount"
      ),
      activeAssignedCount,
      revokedSessionsCount,
    };
  });
}

export async function listApplicationsForAdmin(
  context: SessionContext,
  query: AdminApplicationQueryInput
) {
  if (context.user.role !== UserRole.BANK_ADMIN) {
    throw new ApplicationServiceError(403, "FORBIDDEN", "Admin access required.");
  }

  const andConditions: Prisma.LoanApplicationWhereInput[] = [{ isDeleted: false }];

  if (query.assignment === "unassigned") {
    andConditions.push({ assignedOfficerId: null });
    andConditions.push({
      status: { in: [...ADMIN_ASSIGNABLE_APPLICATION_STATUSES] },
    });
  } else if (query.assignment === "assigned") {
    andConditions.push({ assignedOfficerId: { not: null } });
  }

  if (query.status) {
    andConditions.push({ status: query.status });
  } else if (query.assignment === "all") {
    // Default queue highlights active submitted workflow over unsubmitted drafts unless explicitly requested
    andConditions.push({ status: { not: ApplicationStatus.DRAFT } });
  }

  if (query.productCode) {
    andConditions.push({ product: { productCode: query.productCode } });
  }

  if (query.assignedOfficerId) {
    andConditions.push({ assignedOfficerId: query.assignedOfficerId });
  }

  if (query.search) {
    const term = query.search.trim();
    andConditions.push({
      OR: [
        { applicationNumber: { contains: term, mode: "insensitive" } },
        { applicant: { firstName: { contains: term, mode: "insensitive" } } },
        { applicant: { lastName: { contains: term, mode: "insensitive" } } },
        { product: { name: { contains: term, mode: "insensitive" } } },
      ],
    });
  }

  const where: Prisma.LoanApplicationWhereInput = { AND: andConditions };
  const skip = (query.page - 1) * query.pageSize;

  const [totalCount, applications, activeOfficers, workloadRows, products] =
    await Promise.all([
      prisma.loanApplication.count({ where }),
      prisma.loanApplication.findMany({
        where,
        orderBy: [{ submissionDate: "desc" }, { updatedAt: "desc" }],
        skip,
        take: query.pageSize,
        include: {
          applicant: {
            select: { firstName: true, lastName: true, employmentType: true },
          },
          product: { select: { id: true, productCode: true, name: true } },
          assignedOfficer: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
              isActive: true,
              officerProfile: {
                select: {
                  employeeCode: true,
                  department: true,
                  designation: true,
                  approvalLimitAmount: true,
                },
              },
            },
          },
        },
      }),
      prisma.user.findMany({
        where: { role: UserRole.BANK_OFFICER, isActive: true },
        include: { officerProfile: true },
        orderBy: { firstName: "asc" },
      }),
      prisma.loanApplication.groupBy({
        by: ["assignedOfficerId"],
        where: {
          isDeleted: false,
          assignedOfficerId: { not: null },
          status: { in: [...ADMIN_ASSIGNABLE_APPLICATION_STATUSES] },
        },
        _count: { id: true },
      }),
      prisma.loanProduct.findMany({
        select: { productCode: true, name: true, isActive: true },
        orderBy: { name: "asc" },
      }),
    ]);

  const workloadMap = new Map<string, number>();
  for (const r of workloadRows) {
    if (r.assignedOfficerId) workloadMap.set(r.assignedOfficerId, r._count.id);
  }

  return {
    applications: applications.map(serializeAdminApplicationSummary),
    pagination: {
      page: query.page,
      pageSize: query.pageSize,
      totalCount,
      totalPages: Math.max(1, Math.ceil(totalCount / query.pageSize)),
    },
    availableOfficers: activeOfficers
      .filter((o) => Boolean(o.officerProfile))
      .map((o) => ({
        userId: o.id,
        name: `${o.firstName} ${o.lastName}`.trim(),
        email: o.email,
        employeeCode: o.officerProfile!.employeeCode,
        department: o.officerProfile!.department,
        designation: o.officerProfile!.designation,
        approvalLimitAmount: toRequiredFinancialNumber(
          o.officerProfile!.approvalLimitAmount,
          "approvalLimitAmount"
        ),
        activeAssignedCount: workloadMap.get(o.id) ?? 0,
      })),
    availableProducts: products,
  };
}

export async function assignApplicationToOfficer(params: {
  context: SessionContext;
  request?: Request;
  applicationId: string;
  input: AdminAssignApplicationInput;
  onBeforeCommit?: (tx: Prisma.TransactionClient) => Promise<void>;
}) {
  if (params.context.user.role !== UserRole.BANK_ADMIN) {
    throw new ApplicationServiceError(403, "FORBIDDEN", "Admin access required.");
  }

  return prisma.$transaction(async (tx) => {
    // 1. Lock application row to serialize concurrent assignments
    await tx.$queryRaw`
      SELECT "id" FROM "loan_applications"
      WHERE "id" = ${params.applicationId}
      FOR UPDATE
    `;

    // 2. Lock target officer row to guard against concurrent deactivation
    await tx.$queryRaw`
      SELECT "id" FROM "users"
      WHERE "id" = ${params.input.officerUserId}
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

    if (!application || application.isDeleted) {
      throw new ApplicationServiceError(
        404,
        "APPLICATION_NOT_FOUND",
        "Loan application not found."
      );
    }

    const assignableSet = new Set<ApplicationStatus>(
      ADMIN_ASSIGNABLE_APPLICATION_STATUSES
    );
    if (!assignableSet.has(application.status)) {
      throw new ApplicationServiceError(
        409,
        "APPLICATION_NOT_ASSIGNABLE",
        `Applications in '${application.status}' status cannot be assigned or reassigned.`
      );
    }

    if (
      params.input.expectedAssignedOfficerId !== undefined &&
      application.assignedOfficerId !== params.input.expectedAssignedOfficerId
    ) {
      throw new ApplicationServiceError(
        409,
        "ASSIGNMENT_CONFLICT",
        "Application assignment was updated concurrently by another administrator. Refresh and retry."
      );
    }

    const targetOfficer = await tx.user.findUnique({
      where: { id: params.input.officerUserId },
      include: { officerProfile: true },
    });

    if (!targetOfficer) {
      throw new ApplicationServiceError(
        404,
        "OFFICER_NOT_FOUND",
        "Target bank officer account not found."
      );
    }

    if (
      targetOfficer.role !== UserRole.BANK_OFFICER ||
      !targetOfficer.officerProfile
    ) {
      throw new ApplicationServiceError(
        400,
        "INVALID_TARGET_OFFICER",
        "Applications may only be assigned to valid Bank Officer accounts with an OfficerProfile."
      );
    }

    if (!targetOfficer.isActive) {
      throw new ApplicationServiceError(
        409,
        "INACTIVE_OFFICER",
        "Cannot assign application to a deactivated bank officer."
      );
    }

    const previousOfficerId = application.assignedOfficerId;
    if (previousOfficerId === targetOfficer.id) {
      throw new ApplicationServiceError(
        409,
        "ALREADY_ASSIGNED",
        `Application ${application.applicationNumber} is already assigned to ${targetOfficer.officerProfile.employeeCode}.`
      );
    }

    await tx.loanApplication.update({
      where: { id: application.id },
      data: {
        assignedOfficerId: targetOfficer.id,
      },
    });

    const isReassignment = Boolean(previousOfficerId);
    await recordSessionAuditLog(
      params.context,
      params.request,
      {
        action: isReassignment
          ? "APPLICATION_REASSIGNED"
          : "APPLICATION_ASSIGNED",
        entityType: "APPLICATION",
        entityId: application.id,
        details: {
          applicationNumber: application.applicationNumber,
          status: application.status,
          previousOfficerId: previousOfficerId ?? null,
          newOfficerId: targetOfficer.id,
          newOfficerEmployeeCode: targetOfficer.officerProfile.employeeCode,
          reason: params.input.reason,
        },
      },
      tx
    );

    if (params.onBeforeCommit) {
      await params.onBeforeCommit(tx);
    }

    const updated = await tx.loanApplication.findUniqueOrThrow({
      where: { id: application.id },
      include: {
        applicant: {
          select: { firstName: true, lastName: true, employmentType: true },
        },
        product: { select: { id: true, productCode: true, name: true } },
        assignedOfficer: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            isActive: true,
            officerProfile: {
              select: {
                employeeCode: true,
                department: true,
                designation: true,
                approvalLimitAmount: true,
              },
            },
          },
        },
      },
    });

    return serializeAdminApplicationSummary(updated);
  });
}

export async function listProductsForAdmin(context: SessionContext) {
  if (context.user.role !== UserRole.BANK_ADMIN) {
    throw new ApplicationServiceError(403, "FORBIDDEN", "Admin access required.");
  }

  const products = await prisma.loanProduct.findMany({
    orderBy: [{ isActive: "desc" }, { minAmount: "asc" }],
    include: {
      _count: {
        select: {
          rules: true,
          documentRequirements: true,
          applications: true,
          assessments: true,
        },
      },
    },
  });

  return products.map(serializeAdminProductSummary);
}

export async function getProductDetailForAdmin(
  context: SessionContext,
  productId: string
) {
  if (context.user.role !== UserRole.BANK_ADMIN) {
    throw new ApplicationServiceError(403, "FORBIDDEN", "Admin access required.");
  }

  const product = await prisma.loanProduct.findUnique({
    where: { id: productId },
    include: {
      rules: {
        orderBy: [{ isActive: "desc" }, { weight: "desc" }, { ruleCode: "asc" }],
      },
      documentRequirements: {
        orderBy: [{ documentType: "asc" }, { name: "asc" }],
        include: {
          _count: { select: { uploadedDocuments: true } },
        },
      },
      _count: {
        select: {
          rules: true,
          documentRequirements: true,
          applications: true,
          assessments: true,
        },
      },
    },
  });

  if (!product) {
    throw new ApplicationServiceError(
      404,
      "PRODUCT_NOT_FOUND",
      "Loan product not found."
    );
  }

  const policyAnalysis = detectPolicyRuleConflicts(
    product.rules.map((r) => ({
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
    }))
  );
  const totalActiveWeight = product.rules
    .filter((r) => r.isActive)
    .reduce((acc, r) => acc + r.weight, 0);

  return {
    product: serializeAdminProductSummary(product),
    policyHealth: {
      isValid: policyAnalysis.isValid,
      errors: policyAnalysis.errors,
      duplicateRuleCodes: policyAnalysis.duplicateRuleCodes,
      activeRuleCount: policyAnalysis.activeRules.length,
      totalActiveWeight,
    },
    rules: product.rules.map((r) => ({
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
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    })),
    documentRequirements: product.documentRequirements.map((d) => ({
      id: d.id,
      productId: d.productId,
      documentType: d.documentType,
      name: d.name,
      description: d.description,
      isMandatory: d.isMandatory,
      employmentType: d.employmentType ?? "ALL",
      uploadedDocumentCount: d._count.uploadedDocuments,
      createdAt: d.createdAt.toISOString(),
      updatedAt: d.updatedAt.toISOString(),
    })),
  };
}

export async function createLoanProductByAdmin(params: {
  context: SessionContext;
  request?: Request;
  input: AdminCreateProductInput;
}) {
  if (params.context.user.role !== UserRole.BANK_ADMIN) {
    throw new ApplicationServiceError(403, "FORBIDDEN", "Admin access required.");
  }

  try {
    const created = await prisma.$transaction(async (tx) => {
      const existingCode = await tx.loanProduct.findUnique({
        where: { productCode: params.input.productCode },
        select: { id: true },
      });
      if (existingCode) {
        throw new ApplicationServiceError(
          409,
          "PRODUCT_CODE_EXISTS",
          `A loan product with code '${params.input.productCode}' already exists.`
        );
      }

      const product = await tx.loanProduct.create({
        data: {
          productCode: params.input.productCode,
          name: params.input.name,
          description: params.input.description,
          minAmount: new Prisma.Decimal(params.input.minAmount.toFixed(2)),
          maxAmount: new Prisma.Decimal(params.input.maxAmount.toFixed(2)),
          minTenureMonths: params.input.minTenureMonths,
          maxTenureMonths: params.input.maxTenureMonths,
          minInterestRate: new Prisma.Decimal(params.input.minInterestRate.toFixed(2)),
          maxInterestRate: new Prisma.Decimal(params.input.maxInterestRate.toFixed(2)),
          processingFeePercentage: new Prisma.Decimal(
            params.input.processingFeePercentage.toFixed(2)
          ),
          isActive: params.input.isActive,
        },
        include: {
          _count: {
            select: {
              rules: true,
              documentRequirements: true,
              applications: true,
              assessments: true,
            },
          },
        },
      });

      await recordSessionAuditLog(
        params.context,
        params.request,
        {
          action: "LOAN_PRODUCT_CREATED",
          entityType: "PRODUCT",
          entityId: product.id,
          details: {
            productCode: product.productCode,
            name: product.name,
            minAmount: params.input.minAmount,
            maxAmount: params.input.maxAmount,
            isActive: product.isActive,
          },
        },
        tx
      );

      return product;
    });

    return serializeAdminProductSummary(created);
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new ApplicationServiceError(
        409,
        "PRODUCT_CODE_EXISTS",
        `A loan product with code '${params.input.productCode}' already exists.`
      );
    }
    throw error;
  }
}

export async function updateLoanProductByAdmin(params: {
  context: SessionContext;
  request?: Request;
  productId: string;
  input: AdminUpdateProductInput;
}) {
  if (params.context.user.role !== UserRole.BANK_ADMIN) {
    throw new ApplicationServiceError(403, "FORBIDDEN", "Admin access required.");
  }

  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`
      SELECT "id" FROM "loan_products"
      WHERE "id" = ${params.productId}
      FOR UPDATE
    `;

    const existing = await tx.loanProduct.findUnique({
      where: { id: params.productId },
    });

    if (!existing) {
      throw new ApplicationServiceError(
        404,
        "PRODUCT_NOT_FOUND",
        "Loan product not found."
      );
    }

    const nextMinAmount =
      params.input.minAmount ??
      toRequiredFinancialNumber(existing.minAmount, "minAmount");
    const nextMaxAmount =
      params.input.maxAmount ??
      toRequiredFinancialNumber(existing.maxAmount, "maxAmount");
    const nextMinTenure = params.input.minTenureMonths ?? existing.minTenureMonths;
    const nextMaxTenure = params.input.maxTenureMonths ?? existing.maxTenureMonths;
    const nextMinRate =
      params.input.minInterestRate ??
      toRequiredFinancialNumber(existing.minInterestRate, "minInterestRate");
    const nextMaxRate =
      params.input.maxInterestRate ??
      toRequiredFinancialNumber(existing.maxInterestRate, "maxInterestRate");

    if (nextMaxAmount < nextMinAmount) {
      throw new ApplicationServiceError(
        400,
        "VALIDATION_FAILED",
        "Maximum loan amount must be greater than or equal to minimum amount."
      );
    }
    if (nextMaxTenure < nextMinTenure) {
      throw new ApplicationServiceError(
        400,
        "VALIDATION_FAILED",
        "Maximum tenure must be greater than or equal to minimum tenure."
      );
    }
    if (nextMaxRate < nextMinRate) {
      throw new ApplicationServiceError(
        400,
        "VALIDATION_FAILED",
        "Maximum interest rate must be greater than or equal to minimum rate."
      );
    }

    if (existing.isActive && params.input.isActive === false) {
      const otherActiveCount = await tx.loanProduct.count({
        where: { isActive: true, id: { not: existing.id } },
      });
      if (otherActiveCount === 0) {
        throw new ApplicationServiceError(
          409,
          "LAST_ACTIVE_PRODUCT",
          "Cannot deactivate the final active loan product in the catalogue."
        );
      }
    }

    const updated = await tx.loanProduct.update({
      where: { id: existing.id },
      data: {
        ...(params.input.name !== undefined ? { name: params.input.name } : {}),
        ...(params.input.description !== undefined
          ? { description: params.input.description }
          : {}),
        ...(params.input.minAmount !== undefined
          ? { minAmount: new Prisma.Decimal(params.input.minAmount.toFixed(2)) }
          : {}),
        ...(params.input.maxAmount !== undefined
          ? { maxAmount: new Prisma.Decimal(params.input.maxAmount.toFixed(2)) }
          : {}),
        ...(params.input.minTenureMonths !== undefined
          ? { minTenureMonths: params.input.minTenureMonths }
          : {}),
        ...(params.input.maxTenureMonths !== undefined
          ? { maxTenureMonths: params.input.maxTenureMonths }
          : {}),
        ...(params.input.minInterestRate !== undefined
          ? { minInterestRate: new Prisma.Decimal(params.input.minInterestRate.toFixed(2)) }
          : {}),
        ...(params.input.maxInterestRate !== undefined
          ? { maxInterestRate: new Prisma.Decimal(params.input.maxInterestRate.toFixed(2)) }
          : {}),
        ...(params.input.processingFeePercentage !== undefined
          ? {
              processingFeePercentage: new Prisma.Decimal(
                params.input.processingFeePercentage.toFixed(2)
              ),
            }
          : {}),
        ...(params.input.isActive !== undefined
          ? { isActive: params.input.isActive }
          : {}),
      },
      include: {
        _count: {
          select: {
            rules: true,
            documentRequirements: true,
            applications: true,
            assessments: true,
          },
        },
      },
    });

    await recordSessionAuditLog(
      params.context,
      params.request,
      {
        action:
          existing.isActive && params.input.isActive === false
            ? "LOAN_PRODUCT_DEACTIVATED"
            : !existing.isActive && params.input.isActive === true
            ? "LOAN_PRODUCT_ACTIVATED"
            : "LOAN_PRODUCT_UPDATED",
        entityType: "PRODUCT",
        entityId: updated.id,
        details: {
          productCode: updated.productCode,
          previous: {
            isActive: existing.isActive,
            minAmount: toRequiredFinancialNumber(existing.minAmount, "minAmount"),
            maxAmount: toRequiredFinancialNumber(existing.maxAmount, "maxAmount"),
            minInterestRate: toRequiredFinancialNumber(existing.minInterestRate, "minInterestRate"),
            maxInterestRate: toRequiredFinancialNumber(existing.maxInterestRate, "maxInterestRate"),
          },
          updated: {
            isActive: updated.isActive,
            minAmount: nextMinAmount,
            maxAmount: nextMaxAmount,
            minInterestRate: nextMinRate,
            maxInterestRate: nextMaxRate,
          },
        },
      },
      tx
    );

    return serializeAdminProductSummary(updated);
  });
}

export async function createEligibilityRuleByAdmin(params: {
  context: SessionContext;
  request?: Request;
  productId: string;
  input: AdminCreateRuleInput;
}) {
  if (params.context.user.role !== UserRole.BANK_ADMIN) {
    throw new ApplicationServiceError(403, "FORBIDDEN", "Admin access required.");
  }

  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`
      SELECT "id" FROM "loan_products"
      WHERE "id" = ${params.productId}
      FOR UPDATE
    `;

    const product = await tx.loanProduct.findUnique({
      where: { id: params.productId },
      select: { id: true, productCode: true },
    });
    if (!product) {
      throw new ApplicationServiceError(
        404,
        "PRODUCT_NOT_FOUND",
        "Loan product not found."
      );
    }

    const validation = validateRuleConfiguration({
      ruleCode: params.input.ruleCode,
      operator: params.input.operator,
      thresholdValue: params.input.thresholdValue,
    });
    if (!validation.isValid) {
      throw new ApplicationServiceError(
        400,
        "VALIDATION_FAILED",
        validation.message
      );
    }

    if (params.input.isActive !== false) {
      const conflictingRule = await tx.eligibilityRule.findFirst({
        where: {
          productId: product.id,
          ruleCode: params.input.ruleCode,
          isActive: true,
        },
        select: { id: true, name: true },
      });
      if (conflictingRule) {
        throw new ApplicationServiceError(
          409,
          "DUPLICATE_ACTIVE_RULE",
          `An active ${params.input.ruleCode} rule ('${conflictingRule.name}') already exists for this product. Deactivate or edit the existing rule instead.`
        );
      }
    }

    const rule = await tx.eligibilityRule.create({
      data: {
        productId: product.id,
        ruleCode: params.input.ruleCode,
        name: params.input.name,
        description: params.input.description,
        category: validation.category,
        operator: params.input.operator,
        thresholdValue: params.input.thresholdValue,
        weight: params.input.weight,
        isMandatory: params.input.isMandatory,
        errorMessage: params.input.errorMessage,
        isActive: params.input.isActive,
      },
    });

    await recordSessionAuditLog(
      params.context,
      params.request,
      {
        action: "ELIGIBILITY_RULE_CREATED",
        entityType: "RULE",
        entityId: rule.id,
        details: {
          productId: product.id,
          productCode: product.productCode,
          ruleCode: rule.ruleCode,
          operator: rule.operator,
          thresholdValue: rule.thresholdValue,
          weight: rule.weight,
          isMandatory: rule.isMandatory,
          isActive: rule.isActive,
        },
      },
      tx
    );

    return {
      id: rule.id,
      productId: rule.productId,
      ruleCode: rule.ruleCode,
      name: rule.name,
      description: rule.description,
      category: rule.category,
      operator: rule.operator,
      thresholdValue: rule.thresholdValue,
      weight: rule.weight,
      isMandatory: rule.isMandatory,
      errorMessage: rule.errorMessage,
      isActive: rule.isActive,
      createdAt: rule.createdAt.toISOString(),
      updatedAt: rule.updatedAt.toISOString(),
    };
  });
}

export async function updateEligibilityRuleByAdmin(params: {
  context: SessionContext;
  request?: Request;
  ruleId: string;
  input: AdminUpdateRuleInput;
}) {
  if (params.context.user.role !== UserRole.BANK_ADMIN) {
    throw new ApplicationServiceError(403, "FORBIDDEN", "Admin access required.");
  }

  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`
      SELECT lp."id"
      FROM "loan_products" lp
      INNER JOIN "eligibility_rules" er ON er."productId" = lp."id"
      WHERE er."id" = ${params.ruleId}
      FOR UPDATE OF lp
    `;

    await tx.$queryRaw`
      SELECT "id" FROM "eligibility_rules"
      WHERE "id" = ${params.ruleId}
      FOR UPDATE
    `;

    const existing = await tx.eligibilityRule.findUnique({
      where: { id: params.ruleId },
      include: { product: { select: { productCode: true } } },
    });

    if (!existing) {
      throw new ApplicationServiceError(
        404,
        "RULE_NOT_FOUND",
        "Eligibility rule not found."
      );
    }

    const nextOperator = (params.input.operator ??
      existing.operator) as SupportedRuleOperator;
    const nextThreshold =
      params.input.thresholdValue ?? existing.thresholdValue;
    const nextIsActive = params.input.isActive ?? existing.isActive;

    const validation = validateRuleConfiguration({
      ruleCode: existing.ruleCode as SupportedRuleCode,
      operator: nextOperator,
      thresholdValue: nextThreshold,
    });
    if (!validation.isValid) {
      throw new ApplicationServiceError(
        400,
        "VALIDATION_FAILED",
        validation.message
      );
    }

    if (nextIsActive) {
      const conflictingRule = await tx.eligibilityRule.findFirst({
        where: {
          productId: existing.productId,
          ruleCode: existing.ruleCode,
          isActive: true,
          id: { not: existing.id },
        },
        select: { id: true, name: true },
      });
      if (conflictingRule) {
        throw new ApplicationServiceError(
          409,
          "DUPLICATE_ACTIVE_RULE",
          `Cannot keep or activate ${existing.ruleCode} while another active rule ('${conflictingRule.name}') exists for this product.`
        );
      }
    }

    if (existing.isActive && params.input.isActive === false) {
      const otherActiveRules = await tx.eligibilityRule.count({
        where: {
          productId: existing.productId,
          isActive: true,
          id: { not: existing.id },
        },
      });
      if (otherActiveRules === 0) {
        throw new ApplicationServiceError(
          409,
          "LAST_ACTIVE_RULE",
          "Cannot deactivate the final active eligibility rule for this loan product."
        );
      }
    }

    const updated = await tx.eligibilityRule.update({
      where: { id: existing.id },
      data: {
        ...(params.input.name !== undefined ? { name: params.input.name } : {}),
        ...(params.input.description !== undefined
          ? { description: params.input.description }
          : {}),
        ...(params.input.operator !== undefined
          ? { operator: params.input.operator }
          : {}),
        ...(params.input.thresholdValue !== undefined
          ? { thresholdValue: params.input.thresholdValue }
          : {}),
        ...(params.input.weight !== undefined ? { weight: params.input.weight } : {}),
        ...(params.input.isMandatory !== undefined
          ? { isMandatory: params.input.isMandatory }
          : {}),
        ...(params.input.errorMessage !== undefined
          ? { errorMessage: params.input.errorMessage }
          : {}),
        ...(params.input.isActive !== undefined
          ? { isActive: params.input.isActive }
          : {}),
      },
    });

    await recordSessionAuditLog(
      params.context,
      params.request,
      {
        action:
          existing.isActive && params.input.isActive === false
            ? "ELIGIBILITY_RULE_DEACTIVATED"
            : !existing.isActive && params.input.isActive === true
            ? "ELIGIBILITY_RULE_ACTIVATED"
            : "ELIGIBILITY_RULE_UPDATED",
        entityType: "RULE",
        entityId: updated.id,
        details: {
          productId: updated.productId,
          productCode: existing.product.productCode,
          ruleCode: updated.ruleCode,
          previous: {
            operator: existing.operator,
            thresholdValue: existing.thresholdValue,
            weight: existing.weight,
            isMandatory: existing.isMandatory,
            isActive: existing.isActive,
          },
          updated: {
            operator: updated.operator,
            thresholdValue: updated.thresholdValue,
            weight: updated.weight,
            isMandatory: updated.isMandatory,
            isActive: updated.isActive,
          },
        },
      },
      tx
    );

    return {
      id: updated.id,
      productId: updated.productId,
      ruleCode: updated.ruleCode,
      name: updated.name,
      description: updated.description,
      category: updated.category,
      operator: updated.operator,
      thresholdValue: updated.thresholdValue,
      weight: updated.weight,
      isMandatory: updated.isMandatory,
      errorMessage: updated.errorMessage,
      isActive: updated.isActive,
      createdAt: updated.createdAt.toISOString(),
      updatedAt: updated.updatedAt.toISOString(),
    };
  });
}

export async function createDocumentRequirementByAdmin(params: {
  context: SessionContext;
  request?: Request;
  productId: string;
  input: AdminCreateDocumentRequirementInput;
}) {
  if (params.context.user.role !== UserRole.BANK_ADMIN) {
    throw new ApplicationServiceError(403, "FORBIDDEN", "Admin access required.");
  }

  return prisma.$transaction(async (tx) => {
    const product = await tx.loanProduct.findUnique({
      where: { id: params.productId },
      select: { id: true, productCode: true },
    });
    if (!product) {
      throw new ApplicationServiceError(
        404,
        "PRODUCT_NOT_FOUND",
        "Loan product not found."
      );
    }

    const req = await tx.documentRequirement.create({
      data: {
        productId: product.id,
        documentType: params.input.documentType,
        name: params.input.name,
        description: params.input.description,
        isMandatory: params.input.isMandatory,
        employmentType: params.input.employmentType,
      },
    });

    await recordSessionAuditLog(
      params.context,
      params.request,
      {
        action: "DOCUMENT_REQUIREMENT_CREATED",
        entityType: "DOCUMENT_REQUIREMENT",
        entityId: req.id,
        details: {
          productId: product.id,
          productCode: product.productCode,
          documentType: req.documentType,
          name: req.name,
          isMandatory: req.isMandatory,
          employmentType: req.employmentType,
        },
      },
      tx
    );

    return {
      id: req.id,
      productId: req.productId,
      documentType: req.documentType,
      name: req.name,
      description: req.description,
      isMandatory: req.isMandatory,
      employmentType: req.employmentType ?? "ALL",
      uploadedDocumentCount: 0,
      createdAt: req.createdAt.toISOString(),
      updatedAt: req.updatedAt.toISOString(),
    };
  });
}

export async function updateDocumentRequirementByAdmin(params: {
  context: SessionContext;
  request?: Request;
  requirementId: string;
  input: AdminUpdateDocumentRequirementInput;
}) {
  if (params.context.user.role !== UserRole.BANK_ADMIN) {
    throw new ApplicationServiceError(403, "FORBIDDEN", "Admin access required.");
  }

  return prisma.$transaction(async (tx) => {
    const existing = await tx.documentRequirement.findUnique({
      where: { id: params.requirementId },
      include: {
        product: { select: { productCode: true } },
        _count: { select: { uploadedDocuments: true } },
      },
    });

    if (!existing) {
      throw new ApplicationServiceError(
        404,
        "REQUIREMENT_NOT_FOUND",
        "Document requirement not found."
      );
    }

    const updated = await tx.documentRequirement.update({
      where: { id: existing.id },
      data: {
        ...(params.input.documentType !== undefined
          ? { documentType: params.input.documentType }
          : {}),
        ...(params.input.name !== undefined ? { name: params.input.name } : {}),
        ...(params.input.description !== undefined
          ? { description: params.input.description }
          : {}),
        ...(params.input.isMandatory !== undefined
          ? { isMandatory: params.input.isMandatory }
          : {}),
        ...(params.input.employmentType !== undefined
          ? { employmentType: params.input.employmentType }
          : {}),
      },
    });

    await recordSessionAuditLog(
      params.context,
      params.request,
      {
        action: "DOCUMENT_REQUIREMENT_UPDATED",
        entityType: "DOCUMENT_REQUIREMENT",
        entityId: updated.id,
        details: {
          productId: updated.productId,
          productCode: existing.product.productCode,
          previous: {
            documentType: existing.documentType,
            name: existing.name,
            isMandatory: existing.isMandatory,
            employmentType: existing.employmentType,
          },
          updated: {
            documentType: updated.documentType,
            name: updated.name,
            isMandatory: updated.isMandatory,
            employmentType: updated.employmentType,
          },
        },
      },
      tx
    );

    return {
      id: updated.id,
      productId: updated.productId,
      documentType: updated.documentType,
      name: updated.name,
      description: updated.description,
      isMandatory: updated.isMandatory,
      employmentType: updated.employmentType ?? "ALL",
      uploadedDocumentCount: existing._count.uploadedDocuments,
      createdAt: updated.createdAt.toISOString(),
      updatedAt: updated.updatedAt.toISOString(),
    };
  });
}

export async function deleteDocumentRequirementByAdmin(params: {
  context: SessionContext;
  request?: Request;
  requirementId: string;
}) {
  if (params.context.user.role !== UserRole.BANK_ADMIN) {
    throw new ApplicationServiceError(403, "FORBIDDEN", "Admin access required.");
  }

  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`
      SELECT "id" FROM "document_requirements"
      WHERE "id" = ${params.requirementId}
      FOR UPDATE
    `;

    const existing = await tx.documentRequirement.findUnique({
      where: { id: params.requirementId },
      include: { product: { select: { productCode: true } } },
    });

    if (!existing) {
      throw new ApplicationServiceError(
        404,
        "REQUIREMENT_NOT_FOUND",
        "Document requirement not found."
      );
    }

    const referencingCount = await tx.uploadedDocument.count({
      where: { requirementId: existing.id },
    });

    if (referencingCount > 0) {
      throw new ApplicationServiceError(
        409,
        "REQUIREMENT_IN_USE",
        `Cannot delete document requirement '${existing.name}' because ${referencingCount} uploaded document record(s) reference it.`
      );
    }

    await tx.documentRequirement.delete({
      where: { id: existing.id },
    });

    await recordSessionAuditLog(
      params.context,
      params.request,
      {
        action: "DOCUMENT_REQUIREMENT_DELETED",
        entityType: "DOCUMENT_REQUIREMENT",
        entityId: existing.id,
        details: {
          productId: existing.productId,
          productCode: existing.product.productCode,
          documentType: existing.documentType,
          name: existing.name,
        },
      },
      tx
    );

    return {
      deletedId: existing.id,
    };
  });
}

export async function listAuditLogsForAdmin(
  context: SessionContext,
  query: AdminAuditLogQueryInput
) {
  if (context.user.role !== UserRole.BANK_ADMIN) {
    throw new ApplicationServiceError(403, "FORBIDDEN", "Admin access required.");
  }

  const andConditions: Prisma.AuditLogWhereInput[] = [];

  if (query.action) {
    andConditions.push({
      action: { contains: query.action, mode: "insensitive" },
    });
  }

  if (query.entityType) {
    andConditions.push({
      entityType: { equals: query.entityType, mode: "insensitive" },
    });
  }

  if (query.actorRole) {
    andConditions.push({ actorRole: query.actorRole });
  }

  if (query.fromDate || query.toDate) {
    const timestampFilter: Prisma.DateTimeFilter = {};
    if (query.fromDate) {
      const parsedFrom = new Date(query.fromDate);
      if (Number.isNaN(parsedFrom.getTime())) {
        throw new ApplicationServiceError(
          400,
          "VALIDATION_FAILED",
          "Invalid fromDate timestamp filter."
        );
      }
      timestampFilter.gte = parsedFrom;
    }
    if (query.toDate) {
      const parsedTo = new Date(query.toDate);
      if (Number.isNaN(parsedTo.getTime())) {
        throw new ApplicationServiceError(
          400,
          "VALIDATION_FAILED",
          "Invalid toDate timestamp filter."
        );
      }
      timestampFilter.lte = parsedTo;
    }
    andConditions.push({ timestamp: timestampFilter });
  }

  const where: Prisma.AuditLogWhereInput =
    andConditions.length > 0 ? { AND: andConditions } : {};
  const skip = (query.page - 1) * query.pageSize;

  const [totalCount, logs] = await Promise.all([
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({
      where,
      orderBy: { timestamp: "desc" },
      skip,
      take: query.pageSize,
    }),
  ]);

  return {
    logs: logs.map((l) => ({
      id: l.id,
      actorId: l.actorId,
      actorEmail: l.actorEmail,
      actorRole: l.actorRole,
      action: l.action,
      entityType: l.entityType,
      entityId: l.entityId,
      ipAddress: l.ipAddress,
      userAgent: l.userAgent,
      details: sanitizeAuditDetails(l.details) ?? null,
      timestamp: l.timestamp.toISOString(),
    })),
    pagination: {
      page: query.page,
      pageSize: query.pageSize,
      totalCount,
      totalPages: Math.max(1, Math.ceil(totalCount / query.pageSize)),
    },
  };
}
