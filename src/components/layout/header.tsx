"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Landmark,
  ShieldCheck,
  Sparkles,
  Database,
  LogOut,
  Menu,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/auth-context";

/**
 * Safely resolves useRouter() with graceful fallback for environments
 * without an AppRouter context (e.g. Node.js unit tests using renderToStaticMarkup).
 */
function useSafeRouter() {
  try {
    return useRouter();
  } catch {
    return null;
  }
}

export function Header() {
  const { user, isAuthenticated, isLoading, logout } = useAuth();
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const menuToggleRef = useRef<HTMLButtonElement | null>(null);
  const mobileMenuRef = useRef<HTMLDivElement | null>(null);
  const router = useSafeRouter();

  useEffect(() => {
    if (!mobileMenuOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMobileMenuOpen(false);
        menuToggleRef.current?.focus();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [mobileMenuOpen]);

  const handleLogout = async () => {
    if (isLoggingOut) return;
    setIsLoggingOut(true);

    try {
      const result = await logout();
      if (!result.success && result.revoked === false) {
        console.warn(
          "[Header] Session logout completed, but active server-side session revocation could not be confirmed."
        );
      }
    } catch (err: unknown) {
      console.error("[Header] Error occurred during logout:", err);
    } finally {
      setIsLoggingOut(false);
      setMobileMenuOpen(false);
      router?.push("/");
    }
  };

  // Safe display name extraction without inventing details
  const displayName = user
    ? [user.firstName, user.lastName].filter(Boolean).join(" ").trim() || user.email
    : "";

  const portalDestination =
    user?.role === "LOAN_APPLICANT"
      ? { href: "/dashboard", label: "Dashboard", linkClass: "text-emerald-700 dark:text-emerald-400" }
      : user?.role === "BANK_OFFICER"
      ? { href: "/officer", label: "Officer Portal", linkClass: "text-blue-700 dark:text-blue-400" }
      : user?.role === "BANK_ADMIN"
      ? { href: "/admin", label: "Admin Portal", linkClass: "text-purple-700 dark:text-purple-400" }
      : null;

  const renderRoleBadge = () => {
    if (!user) return null;
    if (user.role === "LOAN_APPLICANT") {
      return (
        <Badge variant="success" className="text-[10px] uppercase font-semibold">
          Applicant
        </Badge>
      );
    }
    if (user.role === "BANK_OFFICER") {
      return (
        <Badge variant="info" className="text-[10px] uppercase font-semibold">
          Officer
        </Badge>
      );
    }
    if (user.role === "BANK_ADMIN") {
      return (
        <Badge
          variant="secondary"
          className="text-[10px] uppercase font-semibold border-purple-200 bg-purple-50 text-purple-700 dark:border-purple-800 dark:bg-purple-950/40 dark:text-purple-300"
        >
          Admin
        </Badge>
      );
    }
    return null;
  };

  return (
    <header className="sticky top-0 z-40 w-full border-b border-slate-200/80 bg-white/95 backdrop-blur dark:border-slate-800 dark:bg-slate-950/90 shadow-xs">
      <div className="max-w-7xl mx-auto flex h-16 items-center justify-between gap-2 px-4 sm:px-6 lg:px-8">
        {/* Brand Institutional Indicator */}
        <div className="flex items-center min-w-0">
          <Link
            href="/"
            className="flex items-center gap-2.5 min-w-0 transition-opacity hover:opacity-90"
            onClick={() => setMobileMenuOpen(false)}
          >
            <div className="flex h-9 w-9 sm:h-10 sm:w-10 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-blue-700 to-indigo-900 text-white shadow-sm">
              <Landmark className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-bold text-slate-900 dark:text-white tracking-tight text-base sm:text-lg truncate">
                  CrediGuide AI
                </span>
                <Badge variant="secondary" className="text-[10px] uppercase font-semibold shrink-0">
                  Enterprise
                </Badge>
              </div>
              <p className="hidden md:block text-[11px] text-slate-500 dark:text-slate-400 font-medium truncate">
                Autonomous Lending Intelligence &amp; Policy Governance
              </p>
            </div>
          </Link>
        </div>

        {/* Desktop Navigation & Authentication Slot (lg+ to prevent tablet/mobile horizontal overflow) */}
        <nav aria-label="Main navigation" className="hidden lg:flex items-center gap-2 xl:gap-3 shrink-0">
          {/* Informational Feature Badges (xl+) */}
          <div className="hidden xl:flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300 font-medium mr-1">
            <span className="flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-100 dark:bg-slate-800">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
              Deterministic Engine
            </span>
            <span className="flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-100 dark:bg-slate-800">
              <Sparkles className="h-3.5 w-3.5 text-blue-600" aria-hidden="true" />
              AI Assistant
            </span>
            <span className="flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-100 dark:bg-slate-800">
              <Database className="h-3.5 w-3.5 text-indigo-600" aria-hidden="true" />
              PostgreSQL / Prisma
            </span>
          </div>

          <Link
            href="/#chat-assistant"
            className="text-xs xl:text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 px-3 py-1.5 rounded-lg transition-colors shadow-xs whitespace-nowrap"
          >
            Chat Assistant
          </Link>
          <Link
            href="/#products"
            className="text-xs xl:text-sm font-medium text-slate-700 hover:text-blue-600 dark:text-slate-300 dark:hover:text-blue-400 px-2.5 py-1.5 rounded-md transition-colors whitespace-nowrap"
          >
            Loan Products
          </Link>
          <Link
            href="/#architecture"
            className="text-xs xl:text-sm font-medium text-slate-700 hover:text-blue-600 dark:text-slate-300 dark:hover:text-blue-400 px-2.5 py-1.5 rounded-md transition-colors whitespace-nowrap"
          >
            Architecture
          </Link>

          <div className="h-5 w-px bg-slate-200 dark:bg-slate-700 mx-1" aria-hidden="true" />

          {isLoading ? (
            <div
              className="h-8 w-24 sm:w-28 rounded-lg bg-slate-200 dark:bg-slate-800 animate-pulse"
              aria-label="Loading authentication status"
              role="status"
            />
          ) : !isAuthenticated || !user ? (
            <div className="flex items-center gap-2">
              <Link
                href="/auth/login"
                className="text-xs xl:text-sm font-medium text-slate-700 hover:text-blue-600 dark:text-slate-300 dark:hover:text-blue-400 px-2.5 py-1.5 rounded-md transition-colors whitespace-nowrap"
              >
                Sign In
              </Link>
              <Link
                href="/auth/register"
                className="text-xs xl:text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 px-3 py-1.5 rounded-lg transition-colors shadow-xs whitespace-nowrap"
              >
                Register
              </Link>
            </div>
          ) : (
            <div className="flex items-center gap-2.5">
              <div className="flex flex-col items-end text-right">
                <span className="text-xs font-semibold text-slate-900 dark:text-white leading-tight max-w-[140px] truncate">
                  {displayName}
                </span>
                {renderRoleBadge()}
              </div>

              {portalDestination && (
                <Link
                  href={portalDestination.href}
                  className={`text-xs xl:text-sm font-medium hover:underline px-2 py-1 rounded transition-colors whitespace-nowrap ${portalDestination.linkClass}`}
                >
                  {portalDestination.label}
                </Link>
              )}

              <Button
                variant="outline"
                size="sm"
                onClick={handleLogout}
                disabled={isLoggingOut}
                className="text-xs h-8 px-2.5 sm:px-3 text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                aria-label="Log out of session"
              >
                <LogOut className="h-3.5 w-3.5 mr-1" aria-hidden="true" />
                {isLoggingOut ? "Signing out..." : "Logout"}
              </Button>
            </div>
          )}
        </nav>

        {/* Compact Mobile / Tablet Trigger (< lg) */}
        <div className="flex lg:hidden items-center gap-2 shrink-0">
          {isLoading ? (
            <div
              className="h-9 w-16 rounded-lg bg-slate-200 dark:bg-slate-800 animate-pulse"
              aria-hidden="true"
            />
          ) : !isAuthenticated || !user ? (
            <Link
              href="/auth/login"
              className="hidden sm:inline-flex items-center min-h-11 px-3 text-xs font-medium text-slate-700 dark:text-slate-200 hover:text-blue-600 rounded-lg"
            >
              Sign In
            </Link>
          ) : (
            portalDestination && (
              <Link
                href={portalDestination.href}
                className={`hidden sm:inline-flex items-center min-h-11 px-2.5 text-xs font-semibold hover:underline rounded-lg ${portalDestination.linkClass}`}
              >
                {portalDestination.label}
              </Link>
            )
          )}

          <button
            ref={menuToggleRef}
            type="button"
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            aria-expanded={mobileMenuOpen}
            aria-controls="header-mobile-menu"
            aria-label={mobileMenuOpen ? "Close main menu" : "Open main menu"}
            className="inline-flex items-center justify-center min-h-11 min-w-11 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            {mobileMenuOpen ? (
              <X className="h-5 w-5" aria-hidden="true" />
            ) : (
              <Menu className="h-5 w-5" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {/* Collapsible Mobile / Tablet Drawer Menu */}
      {mobileMenuOpen && (
        <>
          <div
            className="fixed inset-0 top-16 z-30 bg-slate-900/40 backdrop-blur-xs lg:hidden"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <div
            id="header-mobile-menu"
            ref={mobileMenuRef}
            className="relative z-40 lg:hidden border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 px-4 py-4 space-y-4 shadow-lg max-h-[calc(100vh-4rem)] overflow-y-auto"
          >
            <nav aria-label="Mobile navigation" className="flex flex-col gap-1.5">
              <Link
                href="/#chat-assistant"
                onClick={() => setMobileMenuOpen(false)}
                className="flex items-center min-h-11 px-3 rounded-lg text-sm font-semibold bg-blue-600 text-white hover:bg-blue-700 transition-colors"
              >
                Chat Assistant
              </Link>
              <Link
                href="/#products"
                onClick={() => setMobileMenuOpen(false)}
                className="flex items-center min-h-11 px-3 rounded-lg text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                Loan Products
              </Link>
              <Link
                href="/#architecture"
                onClick={() => setMobileMenuOpen(false)}
                className="flex items-center min-h-11 px-3 rounded-lg text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                Architecture
              </Link>
            </nav>

            <div className="pt-3 border-t border-slate-200 dark:border-slate-800">
              {isLoading ? (
                <div
                  className="h-11 w-full rounded-lg bg-slate-200 dark:bg-slate-800 animate-pulse"
                  role="status"
                  aria-label="Loading authentication status"
                />
              ) : !isAuthenticated || !user ? (
                <div className="grid grid-cols-2 gap-2.5">
                  <Link
                    href="/auth/login"
                    onClick={() => setMobileMenuOpen(false)}
                    className="inline-flex items-center justify-center min-h-11 px-4 rounded-lg border border-slate-300 dark:border-slate-700 text-sm font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    Sign In
                  </Link>
                  <Link
                    href="/auth/register"
                    onClick={() => setMobileMenuOpen(false)}
                    className="inline-flex items-center justify-center min-h-11 px-4 rounded-lg bg-blue-600 text-sm font-semibold text-white hover:bg-blue-700"
                  >
                    Register
                  </Link>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2 p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                    <div className="min-w-0">
                      <span className="block text-sm font-semibold text-slate-900 dark:text-white truncate">
                        {displayName}
                      </span>
                      <span className="block text-xs text-slate-500 dark:text-slate-400 truncate">
                        {user.email}
                      </span>
                    </div>
                    {renderRoleBadge()}
                  </div>

                  <div className="flex flex-col gap-2">
                    {portalDestination && (
                      <Link
                        href={portalDestination.href}
                        onClick={() => setMobileMenuOpen(false)}
                        className={`inline-flex items-center justify-center min-h-11 px-4 rounded-lg border border-slate-200 dark:border-slate-700 text-sm font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 ${portalDestination.linkClass}`}
                      >
                        Go to {portalDestination.label}
                      </Link>
                    )}
                    <Button
                      variant="outline"
                      onClick={handleLogout}
                      disabled={isLoggingOut}
                      className="w-full min-h-11 text-sm text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                      aria-label="Log out of session"
                    >
                      <LogOut className="h-4 w-4 mr-2" aria-hidden="true" />
                      {isLoggingOut ? "Signing out..." : "Logout"}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </header>
  );
}
