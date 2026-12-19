"use client";

import React from "react";
import { LayoutDashboard, ClipboardList, Landmark } from "lucide-react";
import { UserRole } from "@/generated/prisma/enums";
import { formatCurrencyINR } from "@/lib/utils";
import {
  PortalShell,
  type PortalNavItem,
} from "@/components/layout/portal-shell";

const OFFICER_NAV_ITEMS: PortalNavItem[] = [
  {
    label: "Dashboard",
    href: "/officer",
    icon: LayoutDashboard,
    exact: true,
  },
  {
    label: "Assigned Queue",
    href: "/officer/applications",
    icon: ClipboardList,
  },
];

export function OfficerPortalShell({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <PortalShell
      requiredRole={UserRole.BANK_OFFICER}
      defaultPath="/officer"
      portalTitle="Officer Portal"
      portalSubtitle="Credit Underwriting"
      roleLabel="Officer"
      defaultDisplayName="Bank Officer"
      navLabel="Officer Navigation"
      navItems={OFFICER_NAV_ITEMS}
      brandIcon={
        <div className="h-8 w-8 rounded-lg bg-blue-700 text-white flex items-center justify-center shadow-xs">
          <Landmark className="h-4 w-4" aria-hidden="true" />
        </div>
      }
      theme={{
        accentBgClass: "bg-blue-700",
        activeLinkClass:
          "bg-blue-50 text-blue-800 dark:bg-blue-950/40 dark:text-blue-300 font-semibold shadow-xs",
        activeIconClass: "text-blue-700 dark:text-blue-400",
        activeChevronClass: "text-blue-600",
        mobileActivePillClass:
          "bg-blue-700 text-white border-blue-700 font-semibold shadow-xs",
        badgeVariant: "info",
      }}
      unauthenticatedTitle="Officer Authentication Required"
      unauthenticatedDescription="Please sign in with an authorized Bank Officer account to access underwriting queues."
      unauthenticatedCtaLabel="Sign In to Officer Portal"
      unauthenticatedReturnUrl="/officer"
      wrongRoleTitle="Bank Officer Access Only"
      wrongRoleDescriptionPrefix="Your active session is not permitted to access underwriting officer queues"
      logoutAriaLabel="Log out of officer session"
      profileExtra={(user) =>
        user.officerProfile ? (
          <div className="pt-1.5 mt-1.5 border-t border-slate-200/70 dark:border-slate-700/70 text-[11px] text-slate-600 dark:text-slate-300 space-y-0.5">
            <div className="flex justify-between gap-2">
              <span className="text-slate-500">Emp Code</span>
              <span className="font-mono font-semibold">
                {user.officerProfile.employeeCode}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-500">Limit</span>
              <span className="font-semibold text-blue-700 dark:text-blue-400">
                {formatCurrencyINR(user.officerProfile.approvalLimitAmount)}
              </span>
            </div>
          </div>
        ) : null
      }
    >
      {children}
    </PortalShell>
  );
}
