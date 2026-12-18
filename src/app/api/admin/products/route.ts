import { NextResponse } from "next/server";
import { UserRole } from "@/generated/prisma/enums";
import { requireRole } from "@/lib/auth/rbac";
import { requireCsrf } from "@/lib/auth/csrf";
import { toApplicationErrorResponse } from "@/lib/applicant/applications-server";
import { AdminCreateProductSchema } from "@/lib/admin/governance";
import {
  createLoanProductByAdmin,
  listProductsForAdmin,
} from "@/lib/admin/governance-server";

export async function GET(request: Request) {
  const auth = await requireRole(request, UserRole.BANK_ADMIN);
  if (!auth.authorized) {
    return auth.response;
  }

  try {
    const products = await listProductsForAdmin(auth.context);
    return NextResponse.json({
      success: true,
      products,
    });
  } catch (error) {
    return toApplicationErrorResponse(error, "Admin Products GET");
  }
}

export async function POST(request: Request) {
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

  const parsed = AdminCreateProductSchema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return NextResponse.json(
      {
        success: false,
        error: "VALIDATION_FAILED",
        message: issue?.message || "Invalid loan product configuration.",
      },
      { status: 400 }
    );
  }

  try {
    const product = await createLoanProductByAdmin({
      context: auth.context,
      request,
      input: parsed.data,
    });

    return NextResponse.json(
      {
        success: true,
        message: "Loan product created successfully.",
        product,
      },
      { status: 201 }
    );
  } catch (error) {
    return toApplicationErrorResponse(error, "Admin Products POST");
  }
}
