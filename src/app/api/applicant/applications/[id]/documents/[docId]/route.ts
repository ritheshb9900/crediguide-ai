import { NextResponse } from "next/server";
import { UserRole } from "@/generated/prisma/enums";
import { requireRole } from "@/lib/auth/rbac";
import { requireCsrf } from "@/lib/auth/csrf";
import { buildSafeContentDisposition } from "@/lib/applicant/documents";
import {
  getApplicationDocumentContent,
  softDeleteApplicationDocument,
  toApplicationErrorResponse,
} from "@/lib/applicant/applications-server";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string; docId: string }> }
) {
  const auth = await requireRole(request, UserRole.LOAN_APPLICANT);
  if (!auth.authorized) {
    return auth.response;
  }

  try {
    const { id, docId } = await context.params;
    const { document, buffer } = await getApplicationDocumentContent({
      context: auth.context,
      applicationId: id,
      documentId: docId,
    });

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type": document.mimeType,
        "Content-Length": String(buffer.byteLength),
        "Content-Disposition": buildSafeContentDisposition(document.originalFileName),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store, no-cache, must-revalidate",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    });
  } catch (error) {
    return toApplicationErrorResponse(error, "Application Document Download GET");
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string; docId: string }> }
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
    const { id, docId } = await context.params;
    const document = await softDeleteApplicationDocument({
      context: auth.context,
      request,
      applicationId: id,
      documentId: docId,
    });

    return NextResponse.json({
      success: true,
      message: "Document removed successfully.",
      document,
    });
  } catch (error) {
    return toApplicationErrorResponse(error, "Application Document DELETE");
  }
}
