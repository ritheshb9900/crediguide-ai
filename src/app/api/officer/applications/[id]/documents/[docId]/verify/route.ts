import { NextResponse } from "next/server";
import { UserRole } from "@/generated/prisma/enums";
import { requireRole } from "@/lib/auth/rbac";
import { requireCsrf } from "@/lib/auth/csrf";
import { toApplicationErrorResponse } from "@/lib/applicant/applications-server";
import { OfficerDocumentVerifySchema } from "@/lib/officer/applications";
import { verifyOfficerApplicationDocument } from "@/lib/officer/applications-server";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string; docId: string }> }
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

  const parsed = OfficerDocumentVerifySchema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return NextResponse.json(
      {
        success: false,
        error: "VALIDATION_FAILED",
        message: issue?.message || "Invalid document verification decision.",
      },
      { status: 400 }
    );
  }

  try {
    const { id, docId } = await context.params;
    const result = await verifyOfficerApplicationDocument({
      context: auth.context,
      request,
      applicationId: id,
      documentId: docId,
      input: parsed.data,
    });

    return NextResponse.json({
      success: true,
      message:
        parsed.data.decision === "VERIFIED"
          ? "Document marked as verified."
          : "Document marked as rejected.",
      ...result,
    });
  } catch (error) {
    return toApplicationErrorResponse(error, "Officer Document Verify POST");
  }
}
