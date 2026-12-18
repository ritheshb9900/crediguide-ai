import { NextResponse } from "next/server";
import { UserRole } from "@/generated/prisma/enums";
import { requireRole } from "@/lib/auth/rbac";
import { requireCsrf } from "@/lib/auth/csrf";
import { UpdateApplicationSchema } from "@/lib/applicant/applications";
import {
  getApplicantApplicationDetail,
  toApplicationErrorResponse,
  updateDraftApplication,
} from "@/lib/applicant/applications-server";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireRole(request, UserRole.LOAN_APPLICANT);
  if (!auth.authorized) {
    return auth.response;
  }

  try {
    const { id } = await context.params;
    const application = await getApplicantApplicationDetail({
      context: auth.context,
      applicationId: id,
    });

    return NextResponse.json({
      success: true,
      application,
    });
  } catch (error) {
    return toApplicationErrorResponse(error, "Applicant Application Detail GET");
  }
}

export async function PUT(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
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

    const parsed = UpdateApplicationSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: "VALIDATION_FAILED",
          message: "Application update validation failed.",
          details: parsed.error.flatten(),
        },
        { status: 400 }
      );
    }

    const { id } = await context.params;
    const application = await updateDraftApplication({
      context: auth.context,
      request,
      applicationId: id,
      productCode: parsed.data.productCode,
      productId: parsed.data.productId,
      requestedAmount: parsed.data.requestedAmount,
      requestedTenureMonths: parsed.data.requestedTenureMonths,
      purpose: parsed.data.purpose,
    });

    return NextResponse.json({
      success: true,
      message: "Draft application updated successfully.",
      application,
    });
  } catch (error) {
    return toApplicationErrorResponse(error, "Applicant Application Detail PUT");
  }
}
