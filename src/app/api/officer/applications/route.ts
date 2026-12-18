import { NextResponse } from "next/server";
import { UserRole } from "@/generated/prisma/enums";
import { requireRole } from "@/lib/auth/rbac";
import { toApplicationErrorResponse } from "@/lib/applicant/applications-server";
import { OfficerQueueQuerySchema } from "@/lib/officer/applications";
import { listOfficerAssignedApplications } from "@/lib/officer/applications-server";

export async function GET(request: Request) {
  const auth = await requireRole(request, UserRole.BANK_OFFICER);
  if (!auth.authorized) {
    return auth.response;
  }

  try {
    const url = new URL(request.url);
    const rawQuery = {
      search: url.searchParams.get("search") ?? undefined,
      status: url.searchParams.get("status") || undefined,
      productCode: url.searchParams.get("productCode") || undefined,
      sortBy: url.searchParams.get("sortBy") || undefined,
      sortOrder: url.searchParams.get("sortOrder") || undefined,
      page: url.searchParams.get("page") || undefined,
      pageSize: url.searchParams.get("pageSize") || undefined,
    };

    const parsed = OfficerQueueQuerySchema.safeParse(rawQuery);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return NextResponse.json(
        {
          success: false,
          error: "VALIDATION_FAILED",
          message: issue?.message || "Invalid queue filter or pagination parameters.",
        },
        { status: 400 }
      );
    }

    const result = await listOfficerAssignedApplications(
      auth.context,
      parsed.data
    );
    return NextResponse.json({
      success: true,
      ...result,
    });
  } catch (error) {
    return toApplicationErrorResponse(error, "Officer Applications Queue GET");
  }
}
