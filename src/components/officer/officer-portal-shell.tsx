"use client";

import React, { useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  LayoutDashboard,
  ClipboardList,
  LogOut,
  Menu,
  X,
  ShieldCheck,
  ChevronRight,
  Landmark,
} from "lucide-react";
import { useAuth } from "@/contexts/auth-context";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn, formatCurrencyINR } from "@/lib/utils";

interface OfficerNavItem {
  label: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  exact?: boolean;
}

const OFFICER_NAV_ITEMS: OfficerNavItem[] = [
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

function useSafeRouter() {
  try {
    return useRouter();
  } catch {
    return null;
  }
}

function useSafePathname() {
  try {
    return usePathname() || "/officer";
  } catch {
    return "/officer";
  }
}

export function OfficerPortalShell({
  children,
}: {
  children: React.ReactNode;
}) {
  const { user, isAuthenticated, isLoading, logout } = useAuth();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const pathname = useSafePathname();
  const router = useSafeRouter();

  const handleLogout = async () => {
    if (isLoggingOut) return;
    setIsLoggingOut(true);
    try {
      await logout();
    } catch (err) {
      console.error("[Officer Shell] Logout failed:", err);
    } finally {
      setIsLoggingOut(false);
      router?.push("/auth/login");
    }
  };

  const displayName = user
    ? [user.firstName, user.lastName].filter(Boolean).join(" ").trim() || user.email
    : "Bank Officer";

  if (isLoading && !user) {
    return (
      <div className="flex min-h-[calc(100vh-4rem)] bg-slate-50 dark:bg-slate-950">
        <aside className="hidden md:flex w-64 flex-col border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-6">
          <div className="h-8 w-40 bg-slate-200 dark:bg-slate-800 rounded-md animate-pulse" />
          <div className="space-y-3 pt-4">
            <div className="h-10 w-full bg-slate-200 dark:bg-slate-800 rounded-lg animate-pulse" />
            <div className="h-10 w-full bg-slate-200 dark:bg-slate-800 rounded-lg animate-pulse" />
          </div>
        </aside>
        <main className="flex-1 p-6 sm:p-8 space-y-6">
          <div className="h-10 w-64 bg-slate-200 dark:bg-slate-800 rounded-lg animate-pulse" />
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-28 bg-slate-200 dark:bg-slate-800 rounded-xl animate-pulse" />
            ))}
          </div>
        </main>
      </div>
    );
  }

  if (!isAuthenticated || !user) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center p-6">
        <div className="max-w-md w-full text-center space-y-4 p-8 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <div className="h-12 w-12 rounded-full bg-amber-50 dark:bg-amber-950/40 text-amber-600 flex items-center justify-center mx-auto">
            <ShieldCheck className="h-6 w-6" />
          </div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white">
            Officer Authentication Required
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Please sign in with an authorized Bank Officer account to access underwriting queues.
          </p>
          <div className="pt-2">
            <Link href="/auth/login?returnUrl=/officer">
              <Button className="w-full">Sign In to Officer Portal</Button>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (user.role !== "BANK_OFFICER") {
    const targetUrl = user.role === "BANK_ADMIN" ? "/admin" : "/dashboard";
    const targetLabel = user.role === "BANK_ADMIN" ? "Admin Portal" : "Applicant Dashboard";

    return (
      <div className="flex min-h-[60vh] items-center justify-center p-6">
        <div className="max-w-md w-full text-center space-y-4 p-8 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <div className="h-12 w-12 rounded-full bg-red-50 dark:bg-red-950/40 text-red-600 flex items-center justify-center mx-auto">
            <ShieldCheck className="h-6 w-6" />
          </div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white">
            Bank Officer Access Only
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Your active session (<strong>{user.role}</strong>) is not permitted to access underwriting officer queues.
          </p>
          <div className="pt-2">
            <Link href={targetUrl}>
              <Button className="w-full">Go to {targetLabel}</Button>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const officerProfile = user.officerProfile;

  return (
    <div className="flex min-h-[calc(100vh-4rem)] bg-slate-50 dark:bg-slate-950">
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-900/50 backdrop-blur-xs md:hidden"
          onClick={() => setMobileMenuOpen(false)}
          aria-hidden="true"
        />
      )}

      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-50 w-68 bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 flex flex-col transition-transform duration-200 ease-in-out md:static md:translate-x-0",
          mobileMenuOpen ? "translate-x-0" : "-translate-x-full md:translate-x-0"
        )}
      >
        <div className="h-16 flex items-center justify-between px-6 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="h-8 w-8 rounded-lg bg-blue-700 text-white flex items-center justify-center shadow-xs">
              <Landmark className="h-4 w-4" />
            </div>
            <div>
              <span className="font-bold text-sm text-slate-900 dark:text-white block leading-tight">
                Officer Portal
              </span>
              <span className="text-[11px] text-slate-500 font-medium">
                Credit Underwriting
              </span>
            </div>
          </div>
          <button
            type="button"
            className="md:hidden text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 p-1"
            onClick={() => setMobileMenuOpen(false)}
            aria-label="Close officer menu"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="p-4 mx-3 my-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/60 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-900 dark:text-white truncate max-w-[140px]">
              {displayName}
            </span>
            <Badge variant="info" className="text-[10px] px-1.5 py-0 uppercase">
              Officer
            </Badge>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
            {user.email}
          </p>
          {officerProfile && (
            <div className="pt-1.5 mt-1.5 border-t border-slate-200/70 dark:border-slate-700/70 text-[11px] text-slate-600 dark:text-slate-300 space-y-0.5">
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Emp Code</span>
                <span className="font-mono font-semibold">{officerProfile.employeeCode}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Limit</span>
                <span className="font-semibold text-blue-700 dark:text-blue-400">
                  {formatCurrencyINR(officerProfile.approvalLimitAmount)}
                </span>
              </div>
            </div>
          )}
        </div>

        <nav className="flex-1 px-3 space-y-1 overflow-y-auto" aria-label="Officer Navigation">
          {OFFICER_NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = item.exact
              ? pathname === item.href
              : pathname === item.href || pathname.startsWith(item.href + "/");

            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setMobileMenuOpen(false)}
                className={cn(
                  "flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors",
                  isActive
                    ? "bg-blue-50 text-blue-800 dark:bg-blue-950/40 dark:text-blue-300 font-semibold shadow-xs"
                    : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/60 hover:text-slate-900 dark:hover:text-white"
                )}
                aria-current={isActive ? "page" : undefined}
              >
                <Icon
                  className={cn(
                    "h-4 w-4 shrink-0",
                    isActive
                      ? "text-blue-700 dark:text-blue-400"
                      : "text-slate-400 dark:text-slate-500"
                  )}
                />
                <span className="flex-1 truncate">{item.label}</span>
                {isActive && <ChevronRight className="h-3.5 w-3.5 text-blue-600 shrink-0" />}
              </Link>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 dark:border-slate-800">
          <Button
            variant="outline"
            size="sm"
            onClick={handleLogout}
            disabled={isLoggingOut}
            className="w-full justify-start text-xs text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            aria-label="Log out of officer session"
          >
            <LogOut className="h-3.5 w-3.5 mr-2 text-slate-500" />
            {isLoggingOut ? "Signing out..." : "Sign Out"}
          </Button>
        </div>
      </aside>

      <div className="flex-1 flex flex-col min-w-0">
        <div className="md:hidden flex items-center justify-between h-14 px-4 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800">
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            className="p-1.5 rounded-md text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800"
            aria-label="Open officer navigation menu"
          >
            <Menu className="h-5 w-5" />
          </button>

          <span className="text-xs font-semibold text-slate-900 dark:text-white">
            Officer Portal
          </span>

          <Badge variant="info" className="text-[10px] uppercase">
            Officer
          </Badge>
        </div>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 overflow-y-auto">
          {children}
        </main>
      </div>
    </div>
  );
}
