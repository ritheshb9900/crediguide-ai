import { NextResponse } from "next/server";
import { UserRole } from "@/generated/prisma/enums";
import { requireRole } from "@/lib/auth/rbac";
import { requireCsrf } from "@/lib/auth/csrf";
import { toApplicationErrorResponse } from "@/lib/applicant/applications-server";
import { OfficerReviewCreateSchema } from "@/lib/officer/applications";
import { createOfficerApplicationReview } from "@/lib/officer/applications-server";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const csrfError = requireCsrf(request);
  if (csrfError) {
    return csrfError;
  }

  const auth = await requireRole(request, UserRole.BANK_OFFICER);
  if (!auth.authorized) {
    return auth.response;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      {
        success: false,
        error: "INVALID_JSON",
        message: "Request body must be valid JSON.",
      },
      { status: 400 }
    );
  }

  const parsed = OfficerReviewCreateSchema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return NextResponse.json(
      {
        success: false,
        error: "VALIDATION_FAILED",
        message: issue?.message || "Invalid officer review payload.",
      },
      { status: 400 }
    );
  }

  try {
    const { id } = await context.params;
    const result = await createOfficerApplicationReview({
      context: auth.context,
      request,
      applicationId: id,
      input: parsed.data,
    });

    return NextResponse.json(
      {
        success: true,
        message: "Officer underwriting review recorded.",
        ...result,
      },
      { status: 201 }
    );
  } catch (error) {
    return toApplicationErrorResponse(error, "Officer Review POST");
  }
}
