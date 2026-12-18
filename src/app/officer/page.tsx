"use client";

import React, { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import {
  ClipboardList,
  Clock,
  FileWarning,
  CheckCircle2,
  RefreshCw,
  AlertCircle,
  ArrowRight,
  ShieldCheck,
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
  formatIndianDateTime,
} from "@/components/applicant/application-status-badge";

interface QueueItem {
  id: string;
  applicationNumber: string;
  status: string;
  requestedAmount: number;
  requestedTenureMonths: number;
  submissionDate: string | null;
  updatedAt: string;
  applicant: {
    fullName: string;
    employmentType: string;
    creditScore: number | null;
  };
  product: {
    productCode: string;
    name: string;
  };
  documentSummary: {
    total: number;
    pending: number;
    verified: number;
    rejected: number;
  };
}

interface RecentReviewItem {
  reviewId: string;
  applicationId: string;
  applicationNumber: string;
  applicationStatus: string;
  requestedAmount: number;
  applicantName: string;
  productName: string;
  stage: string;
  recommendation: string;
  decision: string;
  createdAt: string;
}

interface OfficerDashboardResponse {
  officer: {
    id: string;
    firstName: string;
    lastName: string;
    employeeCode: string;
    department: string;
    branchCode: string | null;
    designation: string;
    approvalLimitAmount: number;
  };
  summary: {
    totalAssigned: number;
    awaitingReview: number;
    pendingDocumentVerification: number;
    reviewedRecently: number;
  };
  pendingVerificationApplications: QueueItem[];
  recentAssignedApplications: QueueItem[];
  recentlyReviewed: RecentReviewItem[];
}

export default function OfficerDashboardPage() {
  const [data, setData] = useState<OfficerDashboardResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const reload = useCallback(() => {
    setIsLoading(true);
    setError(null);
    setReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function fetchDashboard() {
      try {
        const res = await fetch("/api/officer/dashboard", {
          method: "GET",
          headers: { Accept: "application/json" },
          credentials: "include",
        });
        const json = await res.json().catch(() => null);
        if (cancelled) return;

        if (!res.ok || !json?.success) {
          setError(json?.message || "Failed to load officer dashboard.");
          return;
        }
        setData(json as OfficerDashboardResponse);
        setError(null);
      } catch (err) {
        if (!cancelled) {
          console.error("[Officer Dashboard] Error:", err);
          setError("Network error while loading officer dashboard.");
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    }

    void fetchDashboard();
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  if (isLoading) {
    return (
      <div className="space-y-6 max-w-6xl mx-auto" role="status" aria-label="Loading officer dashboard">
        <div className="h-28 bg-slate-200 dark:bg-slate-800 rounded-2xl animate-pulse" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-28 bg-slate-200 dark:bg-slate-800 rounded-xl animate-pulse" />
          ))}
        </div>
        <div className="h-64 bg-slate-200 dark:bg-slate-800 rounded-xl animate-pulse" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="max-w-3xl mx-auto">
        <Card className="border-red-200 bg-red-50/50 dark:border-red-900/50 dark:bg-red-950/20">
          <CardContent className="p-6 text-center space-y-4">
            <AlertCircle className="h-8 w-8 text-red-600 mx-auto" />
            <div>
              <h1 className="text-base font-semibold text-red-900 dark:text-red-200">
                Unable to Load Officer Dashboard
              </h1>
              <p className="text-sm text-red-700 dark:text-red-300 mt-1">
                {error || "Dashboard metrics could not be loaded."}
              </p>
            </div>
            <Button variant="outline" size="sm" onClick={reload}>
              <RefreshCw className="h-3.5 w-3.5 mr-1.5" /> Retry
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      {/* Officer Identity & Sanction Authority Banner */}
      <div className="p-6 rounded-2xl bg-gradient-to-r from-slate-900 via-blue-950 to-indigo-950 text-white shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
              Bank Officer Underwriting Workbench
            </h1>
            <Badge variant="info" className="text-[10px] font-mono uppercase">
              {data.officer.employeeCode}
            </Badge>
          </div>
          <p className="text-xs sm:text-sm text-slate-300">
            {data.officer.firstName} {data.officer.lastName} • {data.officer.designation} ({data.officer.department}
            {data.officer.branchCode ? ` • Branch ${data.officer.branchCode}` : ""})
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <div className="px-4 py-2 rounded-xl bg-white/10 border border-white/15 text-xs">
            <span className="text-slate-300 block text-[10px] uppercase">Approval Limit</span>
            <span className="font-bold text-sm text-emerald-300">
              {formatCurrencyINR(data.officer.approvalLimitAmount)}
            </span>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={reload}
            className="bg-white/10 border-white/20 text-white hover:bg-white/20 hover:text-white"
          >
            <RefreshCw className="h-3.5 w-3.5 mr-1.5" /> Refresh
          </Button>
          <Link href="/officer/applications">
            <Button size="sm" className="bg-blue-600 hover:bg-blue-500 text-white">
              Open Assigned Queue <ArrowRight className="h-3.5 w-3.5 ml-1.5" />
            </Button>
          </Link>
        </div>
      </div>

      {/* KPI Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card>
          <CardContent className="p-5 flex items-center justify-between">
            <div>
              <span className="text-xs text-slate-500 block">Assigned Applications</span>
              <span className="text-2xl font-bold text-slate-900 dark:text-white">
                {data.summary.totalAssigned}
              </span>
            </div>
            <div className="h-10 w-10 rounded-xl bg-blue-50 dark:bg-blue-950/40 text-blue-600 flex items-center justify-center">
              <ClipboardList className="h-5 w-5" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-5 flex items-center justify-between">
            <div>
              <span className="text-xs text-slate-500 block">Awaiting Review</span>
              <span className="text-2xl font-bold text-indigo-700 dark:text-indigo-400">
                {data.summary.awaitingReview}
              </span>
            </div>
            <div className="h-10 w-10 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 flex items-center justify-center">
              <Clock className="h-5 w-5" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-5 flex items-center justify-between">
            <div>
              <span className="text-xs text-slate-500 block">Document Verification</span>
              <span className="text-2xl font-bold text-amber-700 dark:text-amber-400">
                {data.summary.pendingDocumentVerification}
              </span>
            </div>
            <div className="h-10 w-10 rounded-xl bg-amber-50 dark:bg-amber-950/40 text-amber-600 flex items-center justify-center">
              <FileWarning className="h-5 w-5" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-5 flex items-center justify-between">
            <div>
              <span className="text-xs text-slate-500 block">Recently Reviewed</span>
              <span className="text-2xl font-bold text-emerald-700 dark:text-emerald-400">
                {data.summary.reviewedRecently}
              </span>
            </div>
            <div className="h-10 w-10 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 flex items-center justify-center">
              <CheckCircle2 className="h-5 w-5" />
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Verification Queue & Recently Reviewed */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader className="pb-3 flex flex-row items-center justify-between gap-2">
            <div>
              <CardTitle className="text-base">Pending Document Verification</CardTitle>
              <CardDescription className="text-xs">
                Assigned applications with unverified or requested documents.
              </CardDescription>
            </div>
            <Link href="/officer/applications" className="text-xs text-blue-600 hover:underline">
              View All
            </Link>
          </CardHeader>
          <CardContent>
            {data.pendingVerificationApplications.length === 0 ? (
              <p className="text-xs text-slate-500 p-6 text-center rounded-xl border border-dashed border-slate-200 dark:border-slate-800">
                No assigned applications currently require document verification.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.pendingVerificationApplications.map((app) => (
                  <div
                    key={app.id}
                    className="py-3 first:pt-0 last:pb-0 flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-semibold text-slate-900 dark:text-white">
                          {app.applicationNumber}
                        </span>
                        <ApplicationStatusBadge status={app.status} />
                      </div>
                      <p className="text-[11px] text-slate-500 truncate">
                        {app.applicant.fullName} • {app.product.name} •{" "}
                        {formatCurrencyINR(app.requestedAmount)} ({app.documentSummary.pending} pending docs)
                      </p>
                    </div>
                    <Link href={`/officer/applications/${encodeURIComponent(app.id)}`}>
                      <Button variant="outline" size="sm" className="h-7 text-[11px] shrink-0">
                        Inspect
                      </Button>
                    </Link>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Recently Reviewed Applications</CardTitle>
            <CardDescription className="text-xs">
              Latest internal underwriting reviews recorded by you.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {data.recentlyReviewed.length === 0 ? (
              <p className="text-xs text-slate-500 p-6 text-center rounded-xl border border-dashed border-slate-200 dark:border-slate-800">
                No underwriting reviews recorded yet.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.recentlyReviewed.map((rev) => (
                  <div
                    key={rev.reviewId}
                    className="py-3 first:pt-0 last:pb-0 flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono font-semibold text-slate-900 dark:text-white">
                          {rev.applicationNumber}
                        </span>
                        <Badge variant="outline" className="text-[10px]">
                          {rev.recommendation}
                        </Badge>
                      </div>
                      <p className="text-[11px] text-slate-500 truncate">
                        {rev.applicantName} • {rev.stage} • {formatIndianDateTime(rev.createdAt)}
                      </p>
                    </div>
                    <Link href={`/officer/applications/${encodeURIComponent(rev.applicationId)}`}>
                      <Button variant="outline" size="sm" className="h-7 text-[11px] shrink-0">
                        Open
                      </Button>
                    </Link>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Recently Assigned Overview */}
      <Card>
        <CardHeader className="pb-3 flex flex-row items-center justify-between gap-2">
          <div>
            <CardTitle className="text-base">Recent Assigned Applications</CardTitle>
            <CardDescription className="text-xs">
              Strictly limited to applications explicitly assigned to {data.officer.employeeCode}.
            </CardDescription>
          </div>
          <Link href="/officer/applications">
            <Button variant="outline" size="sm" className="text-xs">
              Manage Full Queue
            </Button>
          </Link>
        </CardHeader>
        <CardContent>
          {data.recentAssignedApplications.length === 0 ? (
            <div className="p-8 text-center space-y-2 text-xs text-slate-500">
              <ShieldCheck className="h-7 w-7 text-slate-400 mx-auto" />
              <p>No loan applications are currently assigned to your queue.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <tr>
                    <th className="py-2.5 pr-4">Application No.</th>
                    <th className="py-2.5 px-3">Applicant</th>
                    <th className="py-2.5 px-3">Loan Product</th>
                    <th className="py-2.5 px-3">Requested Amount</th>
                    <th className="py-2.5 px-3">Status</th>
                    <th className="py-2.5 px-3">Submitted</th>
                    <th className="py-2.5 pl-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {data.recentAssignedApplications.map((app) => (
                    <tr key={app.id}>
                      <td className="py-3 pr-4 font-mono font-semibold text-slate-900 dark:text-white">
                        {app.applicationNumber}
                      </td>
                      <td className="py-3 px-3">{app.applicant.fullName}</td>
                      <td className="py-3 px-3">{app.product.name}</td>
                      <td className="py-3 px-3 font-semibold">
                        {formatCurrencyINR(app.requestedAmount)}
                      </td>
                      <td className="py-3 px-3">
                        <ApplicationStatusBadge status={app.status} />
                      </td>
                      <td className="py-3 px-3 text-slate-500">
                        {app.submissionDate ? formatIndianDate(app.submissionDate) : "—"}
                      </td>
                      <td className="py-3 pl-3 text-right">
                        <Link href={`/officer/applications/${encodeURIComponent(app.id)}`}>
                          <Button variant="outline" size="sm" className="h-7 text-[11px]">
                            Review
                          </Button>
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
