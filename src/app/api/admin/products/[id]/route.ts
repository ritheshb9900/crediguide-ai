import { NextResponse } from "next/server";
import { UserRole } from "@/generated/prisma/enums";
import { requireRole } from "@/lib/auth/rbac";
import { requireCsrf } from "@/lib/auth/csrf";
import { toApplicationErrorResponse } from "@/lib/applicant/applications-server";
import { AdminUpdateProductSchema } from "@/lib/admin/governance";
import {
  getProductDetailForAdmin,
  updateLoanProductByAdmin,
} from "@/lib/admin/governance-server";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireRole(request, UserRole.BANK_ADMIN);
  if (!auth.authorized) {
    return auth.response;
  }

  try {
    const { id } = await context.params;
    const detail = await getProductDetailForAdmin(auth.context, id);
    return NextResponse.json({
      success: true,
      ...detail,
    });
  } catch (error) {
    return toApplicationErrorResponse(error, "Admin Product Detail GET");
  }
}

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

  const parsed = AdminUpdateProductSchema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return NextResponse.json(
      {
        success: false,
        error: "VALIDATION_FAILED",
        message: issue?.message || "Invalid loan product update payload.",
      },
      { status: 400 }
    );
  }

  try {
    const { id } = await context.params;
    const product = await updateLoanProductByAdmin({
      context: auth.context,
      request,
      productId: id,
      input: parsed.data,
    });

    return NextResponse.json({
      success: true,
      message: "Loan product updated successfully.",
      product,
    });
  } catch (error) {
    return toApplicationErrorResponse(error, "Admin Product PATCH");
  }
}
