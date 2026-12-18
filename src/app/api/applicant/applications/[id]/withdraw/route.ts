import { NextResponse } from "next/server";
import { UserRole } from "@/generated/prisma/enums";
import { requireRole } from "@/lib/auth/rbac";
import { requireCsrf } from "@/lib/auth/csrf";
import { WithdrawApplicationSchema } from "@/lib/applicant/applications";
import {
  toApplicationErrorResponse,
  withdrawLoanApplication,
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
    let reason: string | null | undefined;
    const rawText = await request.text();
    if (rawText.trim().length > 0) {
      let body: unknown;
      try {
        body = JSON.parse(rawText);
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

      const parsed = WithdrawApplicationSchema.safeParse(body);
      if (!parsed.success) {
        return NextResponse.json(
          {
            success: false,
            error: "VALIDATION_FAILED",
            message: "Invalid withdrawal request payload.",
            details: parsed.error.flatten(),
          },
          { status: 400 }
        );
      }
      reason = parsed.data.reason;
    }

    const { id } = await context.params;
    const application = await withdrawLoanApplication({
      context: auth.context,
      request,
      applicationId: id,
      reason,
    });

    return NextResponse.json({
      success: true,
      message: "Loan application withdrawn successfully.",
      application,
    });
  } catch (error) {
    return toApplicationErrorResponse(error, "Application Withdraw POST");
  }
}
