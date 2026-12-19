"use client";

import React, { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import {
  FileText,
  Plus,
  RefreshCw,
  AlertCircle,
  ArrowRight,
  Clock,
  CheckCircle2,
  Edit3,
  Briefcase,
} from "lucide-react";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatCurrencyINR } from "@/lib/utils";
import {
  ApplicationStatusBadge,
  formatIndianDate,
} from "@/components/applicant/application-status-badge";

interface ApplicationListItem {
  id: string;
  applicationNumber: string;
  status: string;
  requestedAmount: number;
  requestedTenureMonths: number;
  purpose: string | null;
  indicativeEmi: number;
  submissionDate: string | null;
  createdAt: string;
  updatedAt: string;
  documentCount?: number;
  product: {
    id: string;
    productCode: string;
    name: string;
  };
}

export default function ApplicantApplicationsPage() {
  const [applications, setApplications] = useState<ApplicationListItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);

  const handleRetry = useCallback(() => {
    setIsLoading(true);
    setError(null);
    setRetryCount((c) => c + 1);
  }, []);

  useEffect(() => {
    let isCancelled = false;

    async function loadApplications() {
      try {
        const res = await fetch("/api/applicant/applications", {
          method: "GET",
          headers: { Accept: "application/json" },
          credentials: "include",
        });

        const json = await res.json().catch(() => null);
        if (isCancelled) return;

        if (!res.ok || !json?.success) {
          if (res.status === 401) {
            setError("Your session has expired. Please sign in again.");
            return;
          }
          if (res.status === 403) {
            setError("Access forbidden. This section is reserved for loan applicants.");
            return;
          }
          setError(json?.message || "Failed to load your loan applications.");
          return;
        }

        setApplications(Array.isArray(json.applications) ? json.applications : []);
        setError(null);
      } catch (err) {
        if (!isCancelled) {
          console.error("[Applications List] Error fetching applications:", err);
          setError("Network error while loading your loan applications. Please try again.");
        }
      } finally {
        if (!isCancelled) {
          setIsLoading(false);
        }
      }
    }

    void loadApplications();

    return () => {
      isCancelled = true;
    };
  }, [retryCount]);

  if (isLoading) {
    return (
      <div className="space-y-6 max-w-6xl mx-auto" role="status" aria-label="Loading applications">
        <div className="h-24 bg-slate-200 dark:bg-slate-800 rounded-2xl animate-pulse" />
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-24 bg-slate-200 dark:bg-slate-800 rounded-xl animate-pulse" />
          ))}
        </div>
        <div className="h-72 bg-slate-200 dark:bg-slate-800 rounded-xl animate-pulse" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="max-w-3xl mx-auto">
        <Card className="border-red-200 bg-red-50/50 dark:border-red-900/50 dark:bg-red-950/20">
          <CardContent className="p-6 text-center space-y-4">
            <div className="h-12 w-12 rounded-full bg-red-100 dark:bg-red-900/40 text-red-600 flex items-center justify-center mx-auto">
              <AlertCircle className="h-6 w-6" />
            </div>
            <div>
              <h1 className="text-base font-semibold text-red-900 dark:text-red-200">
                Unable to Load Applications
              </h1>
              <p className="text-sm text-red-700 dark:text-red-300 mt-1">{error}</p>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={handleRetry}
              className="border-red-300 text-red-700 hover:bg-red-100"
            >
              <RefreshCw className="h-3.5 w-3.5 mr-1.5" /> Retry
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const draftCount = applications.filter((a) => a.status === "DRAFT").length;
  const submittedCount = applications.filter(
    (a) =>
      a.status === "SUBMITTED" ||
      a.status === "UNDER_REVIEW" ||
      a.status === "DOCUMENTS_REQUIRED" ||
      a.status === "CONDITIONALLY_ELIGIBLE" ||
      a.status === "RECOMMENDED"
  ).length;
  const finalizedCount = applications.filter(
    (a) =>
      a.status === "APPROVED" ||
      a.status === "DISBURSED" ||
      a.status === "REJECTED" ||
      a.status === "WITHDRAWN"
  ).length;

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      {/* Page Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 p-6 rounded-2xl bg-gradient-to-r from-blue-900 via-indigo-900 to-slate-900 text-white shadow-sm">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
              My Loan Applications
            </h1>
            <Badge variant="success" className="text-[10px] uppercase">
              {applications.length} Total
            </Badge>
          </div>
          <p className="text-xs sm:text-sm text-slate-300 max-w-2xl leading-relaxed">
            Create draft loan applications, upload supporting documents securely, preview deterministic eligibility, and track underwriting status.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleRetry}
            className="bg-white/10 border-white/20 text-white hover:bg-white/20 hover:text-white"
          >
            <RefreshCw className="h-3.5 w-3.5 mr-1.5" /> Refresh
          </Button>
          <Link href="/applications/new">
            <Button
              size="sm"
              className="bg-emerald-500 hover:bg-emerald-600 text-white shadow-sm"
            >
              <Plus className="h-4 w-4 mr-1.5" /> Start New Application
            </Button>
          </Link>
        </div>
      </div>

      {/* Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card>
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <span className="text-xs text-slate-500 block">Draft Applications</span>
              <span className="text-2xl font-bold text-slate-900 dark:text-white">
                {draftCount}
              </span>
            </div>
            <div className="h-10 w-10 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 flex items-center justify-center">
              <Edit3 className="h-5 w-5" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <span className="text-xs text-slate-500 block">Submitted / In Review</span>
              <span className="text-2xl font-bold text-blue-700 dark:text-blue-400">
                {submittedCount}
              </span>
            </div>
            <div className="h-10 w-10 rounded-xl bg-blue-50 dark:bg-blue-950/40 text-blue-600 flex items-center justify-center">
              <Clock className="h-5 w-5" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <span className="text-xs text-slate-500 block">Completed / Closed</span>
              <span className="text-2xl font-bold text-emerald-700 dark:text-emerald-400">
                {finalizedCount}
              </span>
            </div>
            <div className="h-10 w-10 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 flex items-center justify-center">
              <CheckCircle2 className="h-5 w-5" />
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Applications List / Empty State */}
      <Card>
        <CardHeader className="p-5 sm:p-6 border-b border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <CardTitle className="text-base font-bold text-slate-900 dark:text-white">
              Application Records
            </CardTitle>
            <CardDescription className="text-xs">
              Select any application to inspect documents, status history, and eligibility summary.
            </CardDescription>
          </div>
          <Link href="/dashboard/products" className="text-xs font-medium text-blue-600 hover:underline inline-flex items-center min-h-11 sm:min-h-0 gap-1">
            <Briefcase className="h-3.5 w-3.5" aria-hidden="true" /> Compare Loan Products
          </Link>
        </CardHeader>

        <CardContent className="p-0">
          {applications.length === 0 ? (
            <div className="p-12 text-center space-y-4">
              <div className="h-14 w-14 rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-400 flex items-center justify-center mx-auto">
                <FileText className="h-7 w-7" />
              </div>
              <div className="space-y-1">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  No Loan Applications Yet
                </h2>
                <p className="text-xs text-slate-500 max-w-md mx-auto">
                  Start a new formal loan application by choosing a product, reviewing your borrower profile, and uploading required verification documents.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
                <Link href="/applications/new">
                  <Button size="sm">
                    <Plus className="h-4 w-4 mr-1.5" /> Start Application
                  </Button>
                </Link>
                <Link href="/dashboard/products">
                  <Button variant="outline" size="sm">
                    Browse Loan Catalogue
                  </Button>
                </Link>
              </div>
            </div>
          ) : (
            <>
              {/* Desktop Table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-slate-500 font-medium">
                    <tr>
                      <th className="py-3.5 px-6">Application No.</th>
                      <th className="py-3.5 px-4">Loan Product</th>
                      <th className="py-3.5 px-4">Requested Amount</th>
                      <th className="py-3.5 px-4">Tenure</th>
                      <th className="py-3.5 px-4">Status</th>
                      <th className="py-3.5 px-4">Submitted</th>
                      <th className="py-3.5 px-4">Last Updated</th>
                      <th className="py-3.5 px-6 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-slate-700 dark:text-slate-300">
                    {applications.map((app) => (
                      <tr
                        key={app.id}
                        className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                      >
                        <td className="py-4 px-6 font-mono font-semibold text-slate-900 dark:text-white">
                          {app.applicationNumber}
                        </td>
                        <td className="py-4 px-4">
                          <span className="font-medium text-slate-900 dark:text-white block">
                            {app.product.name}
                          </span>
                          <span className="text-[11px] text-slate-500 font-mono">
                            {app.product.productCode}
                          </span>
                        </td>
                        <td className="py-4 px-4 font-semibold text-slate-900 dark:text-white">
                          {formatCurrencyINR(app.requestedAmount)}
                        </td>
                        <td className="py-4 px-4">{app.requestedTenureMonths} mos</td>
                        <td className="py-4 px-4">
                          <ApplicationStatusBadge status={app.status} />
                        </td>
                        <td className="py-4 px-4 text-slate-500">
                          {app.submissionDate
                            ? formatIndianDate(app.submissionDate)
                            : "Not submitted"}
                        </td>
                        <td className="py-4 px-4 text-slate-500">
                          {formatIndianDate(app.updatedAt)}
                        </td>
                        <td className="py-4 px-6 text-right">
                          <div className="inline-flex items-center gap-2">
                            {app.status === "DRAFT" && (
                              <Link href={`/applications/new?draftId=${encodeURIComponent(app.id)}`}>
                                <Button variant="secondary" size="sm" className="h-7 text-[11px]">
                                  Resume Draft
                                </Button>
                              </Link>
                            )}
                            <Link href={`/applications/${encodeURIComponent(app.id)}`}>
                              <Button variant="outline" size="sm" className="h-7 text-[11px]">
                                View Details <ArrowRight className="h-3 w-3 ml-1" />
                              </Button>
                            </Link>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Mobile Card List */}
              <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-800">
                {applications.map((app) => (
                  <div key={app.id} className="p-4 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span className="text-xs font-mono font-bold text-slate-900 dark:text-white block">
                          {app.applicationNumber}
                        </span>
                        <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                          {app.product.name}
                        </span>
                      </div>
                      <ApplicationStatusBadge status={app.status} />
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-xs bg-slate-50 dark:bg-slate-800/50 p-3 rounded-lg">
                      <div>
                        <span className="text-slate-500 block text-[11px]">Amount</span>
                        <span className="font-semibold text-slate-900 dark:text-white">
                          {formatCurrencyINR(app.requestedAmount)}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block text-[11px]">Tenure</span>
                        <span className="font-semibold text-slate-900 dark:text-white">
                          {app.requestedTenureMonths} months
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block text-[11px]">Submitted</span>
                        <span className="text-slate-700 dark:text-slate-300">
                          {app.submissionDate
                            ? formatIndianDate(app.submissionDate)
                            : "Not submitted"}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block text-[11px]">Updated</span>
                        <span className="text-slate-700 dark:text-slate-300">
                          {formatIndianDate(app.updatedAt)}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-2">
                      {app.status === "DRAFT" && (
                        <Link
                          href={`/applications/new?draftId=${encodeURIComponent(app.id)}`}
                          className="flex-1"
                        >
                          <Button variant="secondary" size="sm" className="w-full text-xs">
                            Resume Draft
                          </Button>
                        </Link>
                      )}
                      <Link
                        href={`/applications/${encodeURIComponent(app.id)}`}
                        className="flex-1"
                      >
                        <Button variant="outline" size="sm" className="w-full text-xs">
                          View Details <ArrowRight className="h-3 w-3 ml-1" />
                        </Button>
                      </Link>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
