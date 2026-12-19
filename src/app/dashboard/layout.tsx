"use client";

import React from "react";
import Link from "next/link";
import {
  LayoutDashboard,
  User,
  Briefcase,
  FileText,
  ExternalLink,
} from "lucide-react";
import { UserRole } from "@/generated/prisma/enums";
import {
  PortalShell,
  type PortalNavItem,
} from "@/components/layout/portal-shell";

const APPLICANT_NAV_ITEMS: PortalNavItem[] = [
  {
    label: "Dashboard",
    href: "/dashboard",
    icon: LayoutDashboard,
    exact: true,
  },
  {
    label: "My Profile",
    href: "/dashboard/profile",
    icon: User,
  },
  {
    label: "Loan Products",
    href: "/dashboard/products",
    icon: Briefcase,
  },
  {
    label: "Applications",
    href: "/applications",
    icon: FileText,
  },
];

export default function ApplicantDashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <PortalShell
      requiredRole={UserRole.LOAN_APPLICANT}
      defaultPath="/dashboard"
      portalTitle="Applicant Portal"
      portalSubtitle="Borrower Services"
      roleLabel="Applicant"
      defaultDisplayName="Applicant"
      navLabel="Applicant Navigation"
      navItems={APPLICANT_NAV_ITEMS}
      brandIcon={
        <div className="h-8 w-8 rounded-lg bg-emerald-600 text-white flex items-center justify-center font-bold text-sm shadow-xs">
          CG
        </div>
      }
      theme={{
        accentBgClass: "bg-emerald-600",
        activeLinkClass:
          "bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300 font-semibold shadow-xs",
        activeIconClass: "text-emerald-700 dark:text-emerald-400",
        activeChevronClass: "text-emerald-600",
        mobileActivePillClass:
          "bg-emerald-600 text-white border-emerald-600 font-semibold shadow-xs",
        badgeVariant: "success",
      }}
      unauthenticatedTitle="Authentication Required"
      unauthenticatedDescription="Please sign in to access your loan applications, credit assessments, and profile."
      unauthenticatedCtaLabel="Sign In to Dashboard"
      unauthenticatedReturnUrl="/dashboard"
      wrongRoleTitle="Staff Role Detected"
      wrongRoleDescriptionPrefix="You are currently signed in as an institutional staff member. Please navigate to your operational portal"
      logoutAriaLabel="Log out of applicant session"
      sidebarFooterExtra={
        <div className="p-3 rounded-lg bg-blue-50/70 dark:bg-blue-950/30 border border-blue-100 dark:border-blue-900/40 text-[11px] text-blue-800 dark:text-blue-300">
          <span className="font-semibold block mb-0.5">Need Assistance?</span>
          Speak with our conversational AI assistant for instant eligibility guidance.
          <div className="mt-2">
            <Link
              href="/#chat-assistant"
              className="inline-flex items-center gap-1 font-semibold text-blue-700 dark:text-blue-400 hover:underline py-1"
            >
              Open Chat Assistant <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </Link>
          </div>
        </div>
      }
    >
      {children}
    </PortalShell>
  );
}
