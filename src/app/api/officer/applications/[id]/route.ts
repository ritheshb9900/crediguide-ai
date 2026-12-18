import { NextResponse } from "next/server";
import { UserRole } from "@/generated/prisma/enums";
import { requireRole } from "@/lib/auth/rbac";
import { toApplicationErrorResponse } from "@/lib/applicant/applications-server";
import { getOfficerApplicationDetail } from "@/lib/officer/applications-server";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireRole(request, UserRole.BANK_OFFICER);
  if (!auth.authorized) {
    return auth.response;
  }

  try {
    const { id } = await context.params;
    const detail = await getOfficerApplicationDetail(auth.context, id);
    return NextResponse.json({
      success: true,
      ...detail,
    });
  } catch (error) {
    return toApplicationErrorResponse(error, "Officer Application Detail GET");
  }
}
