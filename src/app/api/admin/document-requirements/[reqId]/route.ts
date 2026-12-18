import { NextResponse } from "next/server";
import { UserRole } from "@/generated/prisma/enums";
import { requireRole } from "@/lib/auth/rbac";
import { requireCsrf } from "@/lib/auth/csrf";
import { toApplicationErrorResponse } from "@/lib/applicant/applications-server";
import { AdminUpdateDocumentRequirementSchema } from "@/lib/admin/governance";
import {
  deleteDocumentRequirementByAdmin,
  updateDocumentRequirementByAdmin,
} from "@/lib/admin/governance-server";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ reqId: string }> }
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

  const parsed = AdminUpdateDocumentRequirementSchema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return NextResponse.json(
      {
        success: false,
        error: "VALIDATION_FAILED",
        message: issue?.message || "Invalid document requirement update payload.",
      },
      { status: 400 }
    );
  }

  try {
    const { reqId } = await context.params;
    const requirement = await updateDocumentRequirementByAdmin({
      context: auth.context,
      request,
      requirementId: reqId,
      input: parsed.data,
    });

    return NextResponse.json({
      success: true,
      message: "Document requirement updated.",
      requirement,
    });
  } catch (error) {
    return toApplicationErrorResponse(error, "Admin Document Requirement PATCH");
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ reqId: string }> }
) {
  const csrfError = requireCsrf(request, { allowEmptyBody: true });
  if (csrfError) {
    return csrfError;
  }

  const auth = await requireRole(request, UserRole.BANK_ADMIN);
  if (!auth.authorized) {
    return auth.response;
  }

  try {
    const { reqId } = await context.params;
    const result = await deleteDocumentRequirementByAdmin({
      context: auth.context,
      request,
      requirementId: reqId,
    });

    return NextResponse.json({
      success: true,
      message: "Unused document requirement deleted.",
      ...result,
    });
  } catch (error) {
    return toApplicationErrorResponse(error, "Admin Document Requirement DELETE");
  }
}
