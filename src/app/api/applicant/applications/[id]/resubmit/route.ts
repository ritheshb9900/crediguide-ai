import { NextResponse } from "next/server";
import { UserRole } from "@/generated/prisma/enums";
import { requireRole } from "@/lib/auth/rbac";
import { requireCsrf } from "@/lib/auth/csrf";
import {
  resubmitApplicationDocuments,
  toApplicationErrorResponse,
} from "@/lib/applicant/applications-server";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const csrfError = requireCsrf(request, { allowEmptyBody: true });
  if (csrfError) {
    return csrfError;
  }

  const auth = await requireRole(request, UserRole.LOAN_APPLICANT);
  if (!auth.authorized) {
    return auth.response;
  }

  try {
    const { id } = await context.params;
    const application = await resubmitApplicationDocuments({
      context: auth.context,
      request,
      applicationId: id,
    });

    return NextResponse.json({
      success: true,
      message: "Replacement documents submitted for bank review.",
      application,
    });
  } catch (error) {
    return toApplicationErrorResponse(error, "Application Documents Resubmit POST");
  }
}
