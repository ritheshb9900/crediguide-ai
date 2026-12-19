"use client";

import React from "react";
import {
  LayoutDashboard,
  ClipboardCheck,
  Users,
  Briefcase,
  ScrollText,
  Landmark,
} from "lucide-react";
import { UserRole } from "@/generated/prisma/enums";
import {
  PortalShell,
  type PortalNavItem,
} from "@/components/layout/portal-shell";

const ADMIN_NAV_ITEMS: PortalNavItem[] = [
  { label: "Overview", href: "/admin", icon: LayoutDashboard, exact: true },
  {
    label: "Application Assignments",
    href: "/admin/applications",
    icon: ClipboardCheck,
  },
  { label: "Bank Officers", href: "/admin/officers", icon: Users },
  { label: "Loan Products & Policies", href: "/admin/products", icon: Briefcase },
  { label: "Audit Logs", href: "/admin/audit-logs", icon: ScrollText },
];

export function AdminPortalShell({ children }: { children: React.ReactNode }) {
  return (
    <PortalShell
      requiredRole={UserRole.BANK_ADMIN}
      defaultPath="/admin"
      portalTitle="Admin Portal"
      portalSubtitle="Policy & Operations"
      roleLabel="Admin"
      defaultDisplayName="Administrator"
      navLabel="Admin Navigation"
      navItems={ADMIN_NAV_ITEMS}
      brandIcon={
        <div className="h-8 w-8 rounded-lg bg-purple-700 text-white flex items-center justify-center shadow-xs">
          <Landmark className="h-4 w-4" aria-hidden="true" />
        </div>
      }
      theme={{
        accentBgClass: "bg-purple-700",
        activeLinkClass:
          "bg-purple-50 text-purple-900 dark:bg-purple-950/40 dark:text-purple-300 font-semibold shadow-xs",
        activeIconClass: "text-purple-700 dark:text-purple-400",
        activeChevronClass: "text-purple-600",
        mobileActivePillClass:
          "bg-purple-700 text-white border-purple-700 font-semibold shadow-xs",
        badgeVariant: "secondary",
        badgeClassName:
          "bg-purple-100 text-purple-800 dark:bg-purple-950/60 dark:text-purple-300",
      }}
      unauthenticatedTitle="Administrator Authentication Required"
      unauthenticatedDescription="Please sign in with an authorized Bank Admin account to access governance controls."
      unauthenticatedCtaLabel="Sign In to Admin Portal"
      unauthenticatedReturnUrl="/admin"
      wrongRoleTitle="Bank Admin Access Only"
      wrongRoleDescriptionPrefix="Your active session is not authorized for institutional administration"
      logoutAriaLabel="Log out of admin session"
    >
      {children}
    </PortalShell>
  );
}
