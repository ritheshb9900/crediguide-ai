import { NextResponse } from "next/server";
import { UserRole } from "@/generated/prisma/enums";
import { requireRole } from "@/lib/auth/rbac";
import { toApplicationErrorResponse } from "@/lib/applicant/applications-server";
import { getAdminDashboardData } from "@/lib/admin/governance-server";

export async function GET(request: Request) {
  const auth = await requireRole(request, UserRole.BANK_ADMIN);
  if (!auth.authorized) {
    return auth.response;
  }

  try {
    const dashboard = await getAdminDashboardData(auth.context);
    return NextResponse.json({
      success: true,
      ...dashboard,
    });
  } catch (error) {
    return toApplicationErrorResponse(error, "Admin Dashboard GET");
  }
}
