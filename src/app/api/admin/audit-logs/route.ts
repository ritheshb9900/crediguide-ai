import { NextResponse } from "next/server";
import { UserRole } from "@/generated/prisma/enums";
import { requireRole } from "@/lib/auth/rbac";
import { toApplicationErrorResponse } from "@/lib/applicant/applications-server";
import { AdminAuditLogQuerySchema } from "@/lib/admin/governance";
import { listAuditLogsForAdmin } from "@/lib/admin/governance-server";

export async function GET(request: Request) {
  const auth = await requireRole(request, UserRole.BANK_ADMIN);
  if (!auth.authorized) {
    return auth.response;
  }

  try {
    const url = new URL(request.url);
    const parsed = AdminAuditLogQuerySchema.safeParse({
      action: url.searchParams.get("action") || undefined,
      entityType: url.searchParams.get("entityType") || undefined,
      actorRole: url.searchParams.get("actorRole") || undefined,
      fromDate: url.searchParams.get("fromDate") || undefined,
      toDate: url.searchParams.get("toDate") || undefined,
      page: url.searchParams.get("page") || undefined,
      pageSize: url.searchParams.get("pageSize") || undefined,
    });

    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return NextResponse.json(
        {
          success: false,
          error: "VALIDATION_FAILED",
          message: issue?.message || "Invalid audit log query filters.",
        },
        { status: 400 }
      );
    }

    const result = await listAuditLogsForAdmin(auth.context, parsed.data);
    return NextResponse.json({
      success: true,
      ...result,
    });
  } catch (error) {
    return toApplicationErrorResponse(error, "Admin Audit Logs GET");
  }
}
