import { NextResponse } from "next/server";
import { UserRole } from "@/generated/prisma/enums";
import { requireRole } from "@/lib/auth/rbac";
import { requireCsrf } from "@/lib/auth/csrf";
import { toApplicationErrorResponse } from "@/lib/applicant/applications-server";
import { AdminOfficerUpdateSchema } from "@/lib/admin/governance";
import { updateBankOfficerByAdmin } from "@/lib/admin/governance-server";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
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

  const parsed = AdminOfficerUpdateSchema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return NextResponse.json(
      {
        success: false,
        error: "VALIDATION_FAILED",
        message: issue?.message || "Invalid bank officer update payload.",
      },
      { status: 400 }
    );
  }

  try {
    const { id } = await context.params;
    const officer = await updateBankOfficerByAdmin({
      context: auth.context,
      request,
      officerUserId: id,
      input: parsed.data,
    });

    return NextResponse.json({
      success: true,
      message: officer.isActive
        ? "Bank officer profile updated."
        : "Bank officer deactivated and active sessions revoked.",
      officer,
    });
  } catch (error) {
    return toApplicationErrorResponse(error, "Admin Officer PATCH");
  }
}
