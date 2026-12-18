import { NextResponse } from "next/server";
import { UserRole } from "@/generated/prisma/enums";
import { requireRole } from "@/lib/auth/rbac";
import { toApplicationErrorResponse } from "@/lib/applicant/applications-server";
import { AdminApplicationQuerySchema } from "@/lib/admin/governance";
import { listApplicationsForAdmin } from "@/lib/admin/governance-server";

export async function GET(request: Request) {
  const auth = await requireRole(request, UserRole.BANK_ADMIN);
  if (!auth.authorized) {
    return auth.response;
  }

  try {
    const url = new URL(request.url);
    const parsed = AdminApplicationQuerySchema.safeParse({
      assignment: url.searchParams.get("assignment") || undefined,
      status: url.searchParams.get("status") || undefined,
      productCode: url.searchParams.get("productCode") || undefined,
      assignedOfficerId: url.searchParams.get("assignedOfficerId") || undefined,
      search: url.searchParams.get("search") ?? undefined,
      page: url.searchParams.get("page") || undefined,
      pageSize: url.searchParams.get("pageSize") || undefined,
    });

    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return NextResponse.json(
        {
          success: false,
          error: "VALIDATION_FAILED",
          message: issue?.message || "Invalid application assignment query parameters.",
        },
        { status: 400 }
      );
    }

    const result = await listApplicationsForAdmin(auth.context, parsed.data);
    return NextResponse.json({
      success: true,
      ...result,
    });
  } catch (error) {
    return toApplicationErrorResponse(error, "Admin Applications GET");
  }
}
