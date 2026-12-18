import { NextResponse } from "next/server";
import { UserRole } from "@/generated/prisma/enums";
import { prisma } from "@/lib/prisma";
import { requireRole } from "@/lib/auth/rbac";
import { requireCsrf } from "@/lib/auth/csrf";
import {
  CreateApplicationSchema,
  serializeApplicantApplicationSummary,
} from "@/lib/applicant/applications";
import {
  createDraftApplication,
  resolveAuthenticatedApplicant,
  toApplicationErrorResponse,
} from "@/lib/applicant/applications-server";

export async function GET(request: Request) {
  const auth = await requireRole(request, UserRole.LOAN_APPLICANT);
  if (!auth.authorized) {
    return auth.response;
  }

  try {
    const applicant = await resolveAuthenticatedApplicant(auth.context);

    const applications = await prisma.loanApplication.findMany({
      where: {
        applicantId: applicant.id,
        isDeleted: false,
      },
      include: {
        product: {
          select: {
            id: true,
            productCode: true,
            name: true,
            minInterestRate: true,
            maxInterestRate: true,
          },
        },
        _count: {
          select: {
            documents: {
              where: { deletedAt: null },
            },
          },
        },
      },
      orderBy: { updatedAt: "desc" },
    });

    return NextResponse.json({
      success: true,
      count: applications.length,
      applications: applications.map(serializeApplicantApplicationSummary),
    });
  } catch (error) {
    return toApplicationErrorResponse(error, "Applicant Applications GET");
  }
}

export async function POST(request: Request) {
  const csrfError = requireCsrf(request);
  if (csrfError) {
    return csrfError;
  }

  const auth = await requireRole(request, UserRole.LOAN_APPLICANT);
  if (!auth.authorized) {
    return auth.response;
  }

  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        {
          success: false,
          error: "INVALID_JSON",
          message: "Invalid JSON in request payload.",
        },
        { status: 400 }
      );
    }

    const parsed = CreateApplicationSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: "VALIDATION_FAILED",
          message: "Application validation failed. Please review your loan inputs.",
          details: parsed.error.flatten(),
        },
        { status: 400 }
      );
    }

    const application = await createDraftApplication({
      context: auth.context,
      request,
      productCode: parsed.data.productCode,
      productId: parsed.data.productId,
      requestedAmount: parsed.data.requestedAmount,
      requestedTenureMonths: parsed.data.requestedTenureMonths,
      purpose: parsed.data.purpose,
    });

    return NextResponse.json(
      {
        success: true,
        message: "Draft loan application created successfully.",
        application,
      },
      { status: 201 }
    );
  } catch (error) {
    return toApplicationErrorResponse(error, "Applicant Applications POST");
  }
}
