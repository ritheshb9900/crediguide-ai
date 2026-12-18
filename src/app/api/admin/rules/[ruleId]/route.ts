import { NextResponse } from "next/server";
import { UserRole } from "@/generated/prisma/enums";
import { requireRole } from "@/lib/auth/rbac";
import { requireCsrf } from "@/lib/auth/csrf";
import { toApplicationErrorResponse } from "@/lib/applicant/applications-server";
import { AdminUpdateRuleSchema } from "@/lib/admin/governance";
import { updateEligibilityRuleByAdmin } from "@/lib/admin/governance-server";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ ruleId: string }> }
) {
  const csrfError = requireCsrf(request);
  if (csrfError) {
    return csrfError;
  }

  const auth = await requireRole(request, UserRole.BANK_ADMIN);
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

  const parsed = AdminUpdateRuleSchema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return NextResponse.json(
      {
        success: false,
        error: "VALIDATION_FAILED",
        message: issue?.message || "Invalid eligibility rule update payload.",
      },
      { status: 400 }
    );
  }

  try {
    const { ruleId } = await context.params;
    const rule = await updateEligibilityRuleByAdmin({
      context: auth.context,
      request,
      ruleId,
      input: parsed.data,
    });

    return NextResponse.json({
      success: true,
      message: "Eligibility rule updated.",
      rule,
    });
  } catch (error) {
    return toApplicationErrorResponse(error, "Admin Rule PATCH");
  }
}
