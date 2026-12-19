"use client";

import React, { useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { LogOut, ShieldCheck, ChevronRight } from "lucide-react";
import { useAuth, type AuthUser } from "@/contexts/auth-context";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { UserRole } from "@/generated/prisma/enums";

export interface PortalNavItem {
  label: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  exact?: boolean;
  comingSoon?: boolean;
  phase?: string;
}

export interface PortalShellTheme {
  accentBgClass: string;
  activeLinkClass: string;
  activeIconClass: string;
  activeChevronClass: string;
  mobileActivePillClass: string;
  badgeVariant: "success" | "info" | "secondary";
  badgeClassName?: string;
}

export interface PortalShellProps {
  children: React.ReactNode;
  requiredRole: UserRole;
  defaultPath: string;
  portalTitle: string;
  portalSubtitle: string;
  roleLabel: string;
  defaultDisplayName: string;
  navLabel: string;
  navItems: readonly PortalNavItem[];
  brandIcon: React.ReactNode;
  theme: PortalShellTheme;
  unauthenticatedTitle: string;
  unauthenticatedDescription: string;
  unauthenticatedCtaLabel: string;
  unauthenticatedReturnUrl: string;
  wrongRoleTitle: string;
  wrongRoleDescriptionPrefix: string;
  logoutAriaLabel: string;
  logoutButtonLabel?: string;
  profileExtra?: (user: AuthUser) => React.ReactNode;
  sidebarFooterExtra?: React.ReactNode;
}

function useSafeRouter() {
  try {
    return useRouter();
  } catch {
    return null;
  }
}

function useSafePathname(fallback: string) {
  try {
    return usePathname() || fallback;
  } catch {
    return fallback;
  }
}

function resolveWrongRoleTarget(role: string): { href: string; label: string } {
  if (role === "BANK_ADMIN") {
    return { href: "/admin", label: "Admin Portal" };
  }
  if (role === "BANK_OFFICER") {
    return { href: "/officer", label: "Officer Portal" };
  }
  return { href: "/dashboard", label: "Applicant Dashboard" };
}

/**
 * Shared parameterized workspace shell coordinating sidebar navigation on tablet/desktop
 * and a compact non-redundant horizontal sub-navigation strip on mobile viewports.
 */
export function PortalShell({
  children,
  requiredRole,
  defaultPath,
  portalTitle,
  portalSubtitle,
  roleLabel,
  defaultDisplayName,
  navLabel,
  navItems,
  brandIcon,
  theme,
  unauthenticatedTitle,
  unauthenticatedDescription,
  unauthenticatedCtaLabel,
  unauthenticatedReturnUrl,
  wrongRoleTitle,
  wrongRoleDescriptionPrefix,
  logoutAriaLabel,
  logoutButtonLabel = "Sign Out",
  profileExtra,
  sidebarFooterExtra,
}: PortalShellProps) {
  const { user, isAuthenticated, isLoading, logout } = useAuth();
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const pathname = useSafePathname(defaultPath);
  const router = useSafeRouter();

  const handleLogout = async () => {
    if (isLoggingOut) return;
    setIsLoggingOut(true);
    try {
      await logout();
    } catch (err) {
      console.error(`[${portalTitle}] Logout failed:`, err);
    } finally {
      setIsLoggingOut(false);
      router?.push("/auth/login");
    }
  };

  const displayName = user
    ? [user.firstName, user.lastName].filter(Boolean).join(" ").trim() || user.email
    : defaultDisplayName;

  if (isLoading && !user) {
    return (
      <div className="flex min-h-[calc(100vh-4rem)] bg-slate-50 dark:bg-slate-950">
        <aside className="hidden md:flex w-64 flex-col border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-6">
          <div className="h-8 w-40 bg-slate-200 dark:bg-slate-800 rounded-md animate-pulse" />
          <div className="space-y-3 pt-4">
            {[1, 2, 3, 4].map((i) => (
              <div
                key={i}
                className="h-10 w-full bg-slate-200 dark:bg-slate-800 rounded-lg animate-pulse"
              />
            ))}
          </div>
        </aside>
        <div className="flex-1 p-6 sm:p-8 space-y-6">
          <div className="h-10 w-64 bg-slate-200 dark:bg-slate-800 rounded-lg animate-pulse" />
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {[1, 2, 3, 4].map((i) => (
              <div
                key={i}
                className="h-28 bg-slate-200 dark:bg-slate-800 rounded-xl animate-pulse"
              />
            ))}
          </div>
          <div className="h-64 bg-slate-200 dark:bg-slate-800 rounded-xl animate-pulse" />
        </div>
      </div>
    );
  }

  if (!isAuthenticated || !user) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center p-6">
        <div className="max-w-md w-full text-center space-y-4 p-8 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <div className="h-12 w-12 rounded-full bg-amber-50 dark:bg-amber-950/40 text-amber-600 flex items-center justify-center mx-auto">
            <ShieldCheck className="h-6 w-6" aria-hidden="true" />
          </div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white">
            {unauthenticatedTitle}
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {unauthenticatedDescription}
          </p>
          <div className="pt-2">
            <Link href={`/auth/login?returnUrl=${unauthenticatedReturnUrl}`}>
              <Button className="w-full min-h-11">{unauthenticatedCtaLabel}</Button>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (user.role !== requiredRole) {
    const target = resolveWrongRoleTarget(user.role);
    const wrongRoleIconClass =
      requiredRole === "LOAN_APPLICANT"
        ? "bg-blue-50 dark:bg-blue-950/40 text-blue-600"
        : "bg-red-50 dark:bg-red-950/40 text-red-600";

    return (
      <div className="flex min-h-[60vh] items-center justify-center p-6">
        <div className="max-w-md w-full text-center space-y-4 p-8 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <div
            className={cn(
              "h-12 w-12 rounded-full flex items-center justify-center mx-auto",
              wrongRoleIconClass
            )}
          >
            <ShieldCheck className="h-6 w-6" aria-hidden="true" />
          </div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white">
            {wrongRoleTitle}
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {wrongRoleDescriptionPrefix} (<strong>{user.role}</strong>).
          </p>
          <div className="pt-2">
            <Link href={target.href}>
              <Button className="w-full min-h-11">Go to {target.label}</Button>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const isNavItemActive = (item: PortalNavItem) => {
    if (item.exact) {
      return pathname === item.href;
    }
    if (item.href === "/applications") {
      return (
        pathname === "/applications" || pathname.startsWith("/applications/")
      );
    }
    return pathname === item.href || pathname.startsWith(item.href + "/");
  };

  return (
    <div className="flex min-h-[calc(100vh-4rem)] bg-slate-50 dark:bg-slate-950">
      {/* Desktop & Tablet Sidebar */}
      <aside className="hidden md:flex w-64 lg:w-68 shrink-0 bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 flex-col">
        <div className="h-16 flex items-center gap-2.5 px-6 border-b border-slate-200 dark:border-slate-800">
          {brandIcon}
          <div>
            <span className="font-bold text-sm text-slate-900 dark:text-white block leading-tight">
              {portalTitle}
            </span>
            <span className="text-[11px] text-slate-500 font-medium">
              {portalSubtitle}
            </span>
          </div>
        </div>

        <div className="p-4 mx-3 my-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/60 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-900 dark:text-white truncate max-w-[140px]">
              {displayName}
            </span>
            <Badge
              variant={theme.badgeVariant}
              className={cn("text-[10px] px-1.5 py-0 uppercase", theme.badgeClassName)}
            >
              {roleLabel}
            </Badge>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
            {user.email}
          </p>
          {profileExtra ? profileExtra(user) : null}
        </div>

        <nav className="flex-1 px-3 space-y-1 overflow-y-auto" aria-label={navLabel}>
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = isNavItemActive(item);

            if (item.comingSoon) {
              return (
                <div
                  key={item.href}
                  className="flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium opacity-60 cursor-not-allowed select-none text-slate-400 dark:text-slate-500"
                  title={`${item.label} (${item.phase || "Coming Soon"})`}
                  aria-disabled="true"
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span className="flex-1 truncate">{item.label}</span>
                  <Badge variant="outline" className="text-[9px] px-1.5 py-0">
                    Soon
                  </Badge>
                </div>
              );
            }

            return (
              <Link
                key={item.href}
                href={item.href}
                className={cn(
                  "flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors",
                  isActive
                    ? theme.activeLinkClass
                    : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/60 hover:text-slate-900 dark:hover:text-white"
                )}
                aria-current={isActive ? "page" : undefined}
              >
                <Icon
                  className={cn(
                    "h-4 w-4 shrink-0",
                    isActive
                      ? theme.activeIconClass
                      : "text-slate-400 dark:text-slate-500"
                  )}
                  aria-hidden="true"
                />
                <span className="flex-1 truncate">{item.label}</span>
                {isActive && (
                  <ChevronRight
                    className={cn("h-3.5 w-3.5 shrink-0", theme.activeChevronClass)}
                    aria-hidden="true"
                  />
                )}
              </Link>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
          {sidebarFooterExtra}
          <Button
            variant="outline"
            size="sm"
            onClick={handleLogout}
            disabled={isLoggingOut}
            className="w-full justify-start text-xs text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            aria-label={logoutAriaLabel}
          >
            <LogOut className="h-3.5 w-3.5 mr-2 text-slate-500" aria-hidden="true" />
            {isLoggingOut ? "Signing out..." : logoutButtonLabel}
          </Button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Coordinated Compact Mobile Portal Sub-Navigation (Replaces stacked duplicate top bar) */}
        <nav
          aria-label={`${portalTitle} mobile navigation`}
          className="md:hidden flex items-center gap-1.5 overflow-x-auto px-3 py-2 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800"
        >
          {navItems
            .filter((item) => !item.comingSoon)
            .map((item) => {
              const Icon = item.icon;
              const isActive = isNavItemActive(item);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={cn(
                    "inline-flex items-center gap-1.5 px-3 min-h-11 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition-colors border",
                    isActive
                      ? theme.mobileActivePillClass
                      : "border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                  )}
                  aria-current={isActive ? "page" : undefined}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{item.label}</span>
                </Link>
              );
            })}
        </nav>

        <div className="flex-1 p-4 sm:p-6 lg:p-8 overflow-y-auto">
          {children}
        </div>
      </div>
    </div>
  );
}
