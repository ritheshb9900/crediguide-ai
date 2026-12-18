import { NextResponse } from "next/server";
import { UserRole } from "@/generated/prisma/enums";
import { requireRole } from "@/lib/auth/rbac";
import { buildSafeContentDisposition } from "@/lib/applicant/documents";
import { toApplicationErrorResponse } from "@/lib/applicant/applications-server";
import { getOfficerApplicationDocumentContent } from "@/lib/officer/applications-server";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string; docId: string }> }
) {
  const auth = await requireRole(request, UserRole.BANK_OFFICER);
  if (!auth.authorized) {
    return auth.response;
  }

  try {
    const { id, docId } = await context.params;
    const { document, buffer } = await getOfficerApplicationDocumentContent({
      context: auth.context,
      request,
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
    return toApplicationErrorResponse(error, "Officer Document Download GET");
  }
}
