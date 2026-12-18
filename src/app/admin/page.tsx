"use client";

import React, { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import {
  Users,
  FileText,
  Clock,
  CheckCircle2,
  XCircle,
  UserCheck,
  AlertCircle,
  RefreshCw,
  ArrowRight,
  ScrollText,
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
  formatIndianDateTime,
} from "@/components/applicant/application-status-badge";

interface AdminDashboardData {
  metrics: {
    totalApplicants: number;
    totalApplications: number;
    awaitingAssignment: number;
    underReview: number;
    approvedApplications: number;
    rejectedApplications: number;
    activeOfficers: number;
  };
  officerWorkloads: Array<{
    userId: string;
    name: string;
    email: string;
    isActive: boolean;
    employeeCode: string;
    department: string;
    designation: string;
    approvalLimitAmount: number;
    activeAssignedCount: number;
  }>;
  unassignedQueuePreview: Array<{
    id: string;
    applicationNumber: string;
    status: string;
    requestedAmount: number;
    applicant: { fullName: string };
    product: { name: string };
    submissionDate: string | null;
  }>;
  recentActivities: Array<{
    id: string;
    actorEmail: string | null;
    actorRole: string | null;
    action: string;
    entityType: string;
    entityId: string;
    timestamp: string;
  }>;
}

export default function AdminDashboardPage() {
  const [data, setData] = useState<AdminDashboardData | null>(null);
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

    async function load() {
      try {
        const res = await fetch("/api/admin/dashboard", {
          method: "GET",
          headers: { Accept: "application/json" },
          credentials: "include",
        });
        const json = await res.json().catch(() => null);
        if (cancelled) return;
        if (!res.ok || !json?.success) {
          setError(json?.message || "Failed to load admin overview.");
          return;
        }
        setData(json as AdminDashboardData);
        setError(null);
      } catch (err) {
        if (!cancelled) {
          console.error("[Admin Dashboard] Load error:", err);
          setError("Network error while loading administrative dashboard.");
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  if (isLoading) {
    return (
      <div className="space-y-6 max-w-6xl mx-auto" role="status" aria-label="Loading admin overview">
        <div className="h-28 bg-slate-200 dark:bg-slate-800 rounded-2xl animate-pulse" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 bg-slate-200 dark:bg-slate-800 rounded-xl animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="max-w-3xl mx-auto">
        <Card className="border-red-200 bg-red-50/50 dark:border-red-900/50 dark:bg-red-950/20">
          <CardContent className="p-6 text-center space-y-4">
            <AlertCircle className="h-8 w-8 text-red-600 mx-auto" />
            <h1 className="text-base font-semibold text-red-900 dark:text-red-200">
              Unable to Load Admin Overview
            </h1>
            <p className="text-sm text-red-700 dark:text-red-300">
              {error || "Metrics could not be fetched."}
            </p>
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
      <div className="p-6 rounded-2xl bg-gradient-to-r from-slate-900 via-purple-950 to-indigo-950 text-white shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
            Institutional Operations & Governance Overview
          </h1>
          <p className="text-xs sm:text-sm text-slate-300">
            Assign submitted applications, govern bank officer sanction authority, and configure product underwriting rules.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={reload}
            className="bg-white/10 border-white/20 text-white hover:bg-white/20 hover:text-white"
          >
            <RefreshCw className="h-3.5 w-3.5 mr-1.5" /> Refresh
          </Button>
          <Link href="/admin/applications">
            <Button size="sm" className="bg-purple-600 hover:bg-purple-500 text-white">
              Assign Applications <ArrowRight className="h-3.5 w-3.5 ml-1.5" />
            </Button>
          </Link>
        </div>
      </div>

      {/* KPI Summary Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card>
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <span className="text-xs text-slate-500 block">Total Applicants</span>
              <span className="text-2xl font-bold text-slate-900 dark:text-white">
                {data.metrics.totalApplicants}
              </span>
            </div>
            <Users className="h-5 w-5 text-blue-600" />
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <span className="text-xs text-slate-500 block">Total Applications</span>
              <span className="text-2xl font-bold text-slate-900 dark:text-white">
                {data.metrics.totalApplications}
              </span>
            </div>
            <FileText className="h-5 w-5 text-indigo-600" />
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <span className="text-xs text-slate-500 block">Awaiting Assignment</span>
              <span className="text-2xl font-bold text-amber-700 dark:text-amber-400">
                {data.metrics.awaitingAssignment}
              </span>
            </div>
            <Clock className="h-5 w-5 text-amber-600" />
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <span className="text-xs text-slate-500 block">Active Bank Officers</span>
              <span className="text-2xl font-bold text-purple-700 dark:text-purple-400">
                {data.metrics.activeOfficers}
              </span>
            </div>
            <UserCheck className="h-5 w-5 text-purple-600" />
          </CardContent>
        </Card>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card>
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <span className="text-xs text-slate-500 block">Under Review / Scrutiny</span>
              <span className="text-xl font-bold text-blue-700 dark:text-blue-400">
                {data.metrics.underReview}
              </span>
            </div>
            <Clock className="h-4 w-4 text-blue-600" />
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <span className="text-xs text-slate-500 block">Approved / Disbursed</span>
              <span className="text-xl font-bold text-emerald-700 dark:text-emerald-400">
                {data.metrics.approvedApplications}
              </span>
            </div>
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <span className="text-xs text-slate-500 block">Rejected</span>
              <span className="text-xl font-bold text-red-700 dark:text-red-400">
                {data.metrics.rejectedApplications}
              </span>
            </div>
            <XCircle className="h-4 w-4 text-red-600" />
          </CardContent>
        </Card>
      </div>

      {/* Unassigned Queue + Officer Workloads */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader className="pb-3 flex flex-row items-center justify-between gap-2">
            <div>
              <CardTitle className="text-base">Awaiting Officer Assignment</CardTitle>
              <CardDescription className="text-xs">
                Submitted applications not yet assigned to a Bank Officer.
              </CardDescription>
            </div>
            <Link href="/admin/applications" className="text-xs text-purple-700 hover:underline">
              Manage Queue
            </Link>
          </CardHeader>
          <CardContent>
            {data.unassignedQueuePreview.length === 0 ? (
              <p className="text-xs text-slate-500 p-6 text-center rounded-xl border border-dashed border-slate-200 dark:border-slate-800">
                All eligible submitted applications are currently assigned.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                {data.unassignedQueuePreview.map((app) => (
                  <div key={app.id} className="py-3 first:pt-0 last:pb-0 flex items-center justify-between gap-3">
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-semibold text-slate-900 dark:text-white">
                          {app.applicationNumber}
                        </span>
                        <ApplicationStatusBadge status={app.status} />
                      </div>
                      <p className="text-[11px] text-slate-500 truncate">
                        {app.applicant.fullName} • {app.product.name} • {formatCurrencyINR(app.requestedAmount)}
                      </p>
                    </div>
                    <Link href="/admin/applications">
                      <Button variant="outline" size="sm" className="h-7 text-[11px]">
                        Assign
                      </Button>
                    </Link>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3 flex flex-row items-center justify-between gap-2">
            <div>
              <CardTitle className="text-base">Officer Workload Distribution</CardTitle>
              <CardDescription className="text-xs">
                Open assigned caseload and sanction limits per officer.
              </CardDescription>
            </div>
            <Link href="/admin/officers" className="text-xs text-purple-700 hover:underline">
              Manage Officers
            </Link>
          </CardHeader>
          <CardContent>
            {data.officerWorkloads.length === 0 ? (
              <p className="text-xs text-slate-500 p-6 text-center rounded-xl border border-dashed border-slate-200 dark:border-slate-800">
                No bank officers provisioned yet.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                {data.officerWorkloads.map((off) => (
                  <div key={off.userId} className="py-3 first:pt-0 last:pb-0 flex items-center justify-between gap-3">
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-slate-900 dark:text-white">
                          {off.name}
                        </span>
                        <Badge variant="outline" className="text-[10px] font-mono">
                          {off.employeeCode}
                        </Badge>
                        {!off.isActive && (
                          <Badge variant="destructive" className="text-[10px]">
                            Inactive
                          </Badge>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-500 truncate">
                        {off.designation} • Limit {formatCurrencyINR(off.approvalLimitAmount)}
                      </p>
                    </div>
                    <Badge variant="info" className="shrink-0">
                      {off.activeAssignedCount} open
                    </Badge>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Recent Audit Activities */}
      <Card>
        <CardHeader className="pb-3 flex flex-row items-center justify-between gap-2">
          <div>
            <CardTitle className="text-base flex items-center gap-2">
              <ScrollText className="h-4 w-4 text-purple-600" /> Recent Governance & Underwriting Events
            </CardTitle>
            <CardDescription className="text-xs">
              Read-only trail of sanitized operational audit records.
            </CardDescription>
          </div>
          <Link href="/admin/audit-logs" className="text-xs text-purple-700 hover:underline">
            Explore All Logs
          </Link>
        </CardHeader>
        <CardContent>
          {data.recentActivities.length === 0 ? (
            <p className="text-xs text-slate-500 py-4 text-center">
              No administrative audit events recorded yet.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {data.recentActivities.map((act) => (
                <div key={act.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline" className="text-[10px] font-mono">
                      {act.action}
                    </Badge>
                    <span className="text-slate-700 dark:text-slate-300 font-medium">
                      {act.actorEmail || "System"}
                    </span>
                    <span className="text-slate-400">• {act.entityType}</span>
                  </div>
                  <span className="text-[11px] text-slate-500">
                    {formatIndianDateTime(act.timestamp)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
