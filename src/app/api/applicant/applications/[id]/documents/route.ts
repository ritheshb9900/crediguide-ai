import { NextResponse } from "next/server";
import { UserRole } from "@/generated/prisma/enums";
import { requireRole } from "@/lib/auth/rbac";
import { requireCsrf } from "@/lib/auth/csrf";
import {
  toApplicationErrorResponse,
  uploadApplicationDocument,
} from "@/lib/applicant/applications-server";
import { MAX_DOCUMENT_SIZE_BYTES } from "@/lib/applicant/documents";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const csrfError = requireCsrf(request, { allowMultipart: true });
  if (csrfError) {
    return csrfError;
  }

  const contentType = (request.headers.get("content-type") || "").toLowerCase();
  if (!contentType.startsWith("multipart/form-data")) {
    return NextResponse.json(
      {
        success: false,
        error: "UNSUPPORTED_MEDIA_TYPE",
        message: "Document upload requires multipart/form-data with a valid boundary.",
      },
      { status: 415 }
    );
  }

  const auth = await requireRole(request, UserRole.LOAN_APPLICANT);
  if (!auth.authorized) {
    return auth.response;
  }

  try {
    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      return NextResponse.json(
        {
          success: false,
          error: "INVALID_MULTIPART",
          message: "Failed to parse multipart form upload.",
        },
        { status: 400 }
      );
    }

    const fileEntry = formData.get("file");
    const requirementEntry = formData.get("requirementId");

    if (!fileEntry || typeof fileEntry === "string") {
      return NextResponse.json(
        {
          success: false,
          error: "VALIDATION_FAILED",
          message: "A document file must be provided.",
        },
        { status: 400 }
      );
    }

    if (fileEntry.size === 0) {
      return NextResponse.json(
        {
          success: false,
          error: "EMPTY_FILE",
          message:
            "Uploaded file is empty. Please select a valid PDF, PNG, or JPEG document.",
        },
        { status: 400 }
      );
    }

    if (fileEntry.size > MAX_DOCUMENT_SIZE_BYTES) {
      return NextResponse.json(
        {
          success: false,
          error: "FILE_TOO_LARGE",
          message: "File size exceeds the maximum limit of 5 MB.",
        },
        { status: 413 }
      );
    }

    const requirementId =
      typeof requirementEntry === "string" ? requirementEntry.trim() : "";

    const arrayBuffer = await fileEntry.arrayBuffer();
    const fileBuffer = Buffer.from(arrayBuffer);

    const { id } = await context.params;
    const document = await uploadApplicationDocument({
      context: auth.context,
      request,
      applicationId: id,
      requirementId,
      fileBuffer,
      originalFileName: fileEntry.name,
      declaredMimeType: fileEntry.type,
    });

    return NextResponse.json(
      {
        success: true,
        message: "Document uploaded securely.",
        document,
      },
      { status: 201 }
    );
  } catch (error) {
    return toApplicationErrorResponse(error, "Application Document Upload POST");
  }
}
