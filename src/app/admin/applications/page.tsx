"use client";

import React, { useEffect, useState, useCallback } from "react";
import {
  Search,
  RefreshCw,
  AlertCircle,
  CheckCircle2,
  UserCheck,
  Loader2,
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

interface AdminApplicationRow {
  id: string;
  applicationNumber: string;
  status: string;
  requestedAmount: number;
  requestedTenureMonths: number;
  submissionDate: string | null;
  assignedOfficerId: string | null;
  applicant: { fullName: string; employmentType: string };
  product: { productCode: string; name: string };
  assignedOfficer: {
    userId: string;
    name: string;
    employeeCode: string | null;
    isActive: boolean;
  } | null;
}

interface AvailableOfficerOption {
  userId: string;
  name: string;
  employeeCode: string;
  department: string;
  approvalLimitAmount: number;
  activeAssignedCount: number;
}

const ASSIGNABLE_STATUSES = new Set([
  "SUBMITTED",
  "UNDER_REVIEW",
  "DOCUMENTS_REQUIRED",
  "CONDITIONALLY_ELIGIBLE",
  "RECOMMENDED",
]);

export default function AdminApplicationsAssignmentPage() {
  const [applications, setApplications] = useState<AdminApplicationRow[]>([]);
  const [officers, setOfficers] = useState<AvailableOfficerOption[]>([]);
  const [products, setProducts] = useState<Array<{ productCode: string; name: string }>>([]);
  const [pagination, setPagination] = useState({
    page: 1,
    pageSize: 10,
    totalCount: 0,
    totalPages: 1,
  });

  const [assignmentFilter, setAssignmentFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("");
  const [productFilter, setProductFilter] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [page, setPage] = useState(1);

  const [selectedOfficerByApp, setSelectedOfficerByApp] = useState<Record<string, string>>({});
  const [reasonByApp, setReasonByApp] = useState<Record<string, string>>({});
  const [assigningAppId, setAssigningAppId] = useState<string | null>(null);

  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const reload = useCallback(() => {
    setIsLoading(true);
    setError(null);
    setReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      setIsLoading(true);
      try {
        const params = new URLSearchParams();
        params.set("assignment", assignmentFilter);
        if (statusFilter) params.set("status", statusFilter);
        if (productFilter) params.set("productCode", productFilter);
        if (appliedSearch) params.set("search", appliedSearch);
        params.set("page", String(page));
        params.set("pageSize", "10");

        const res = await fetch(`/api/admin/applications?${params.toString()}`, {
          method: "GET",
          headers: { Accept: "application/json" },
          credentials: "include",
        });
        const json = await res.json().catch(() => null);
        if (cancelled) return;
        if (!res.ok || !json?.success) {
          setError(json?.message || "Failed to load assignment queue.");
          return;
        }
        setApplications(Array.isArray(json.applications) ? json.applications : []);
        if (Array.isArray(json.availableOfficers)) {
          setOfficers(json.availableOfficers);
        }
        if (Array.isArray(json.availableProducts)) {
          setProducts(json.availableProducts);
        }
        if (json.pagination) setPagination(json.pagination);
        setError(null);
      } catch (err) {
        if (!cancelled) {
          console.error("[Admin Applications] Load error:", err);
          setError("Network error while loading assignment queue.");
        }
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [assignmentFilter, statusFilter, productFilter, appliedSearch, page, reloadKey]);

  const handleAssign = async (app: AdminApplicationRow) => {
    const targetOfficerId = selectedOfficerByApp[app.id] || officers[0]?.userId;
    if (!targetOfficerId || assigningAppId) return;

    const reasonText =
      (reasonByApp[app.id] ?? "").trim() ||
      (app.assignedOfficerId
        ? "Workload balancing administrative reassignment"
        : "Initial underwriter assignment for submitted application");

    setAssigningAppId(app.id);
    setActionError(null);
    setActionSuccess(null);

    try {
      const res = await fetch(
        `/api/admin/applications/${encodeURIComponent(app.id)}/assign`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          credentials: "include",
          body: JSON.stringify({
            officerUserId: targetOfficerId,
            expectedAssignedOfficerId: app.assignedOfficerId,
            reason: reasonText,
          }),
        }
      );
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setActionError(json?.message || "Failed to assign application.");
        return;
      }

      setActionSuccess(
        `Application ${app.applicationNumber} ${app.assignedOfficerId ? "reassigned" : "assigned"} to ${json.application.assignedOfficer?.employeeCode || "selected officer"}.`
      );
      reload();
    } catch (err) {
      console.error("[Admin Applications] Assign error:", err);
      setActionError("Network error while assigning application.");
    } finally {
      setAssigningAppId(null);
    }
  };

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
            Application Assignment Console
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            Assign submitted applications to active Bank Officers and rebalance underwriting workloads safely.
          </p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={reload}>
          <RefreshCw className="h-3.5 w-3.5 mr-1.5" /> Refresh
        </Button>
      </div>

      {actionSuccess && (
        <div
          role="status"
          className="flex items-center gap-2.5 p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 dark:bg-emerald-950/30 dark:border-emerald-800 dark:text-emerald-200 text-sm"
        >
          <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
          <span>{actionSuccess}</span>
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          className="flex items-center gap-2.5 p-4 rounded-xl bg-red-50 border border-red-200 text-red-900 dark:bg-red-950/30 dark:border-red-800 dark:text-red-200 text-sm"
        >
          <AlertCircle className="h-4 w-4 text-red-600 shrink-0" />
          <span>{actionError}</span>
        </div>
      )}

      {/* Active Officer Workload Strip */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Active Officer Capacity Summary</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2 text-xs">
          {officers.length === 0 ? (
            <span className="text-slate-500">No active officers available for assignment.</span>
          ) : (
            officers.map((off) => (
              <div
                key={off.userId}
                className="px-3 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center gap-2"
              >
                <span className="font-semibold text-slate-900 dark:text-white">{off.name}</span>
                <span className="font-mono text-[11px] text-slate-500">{off.employeeCode}</span>
                <Badge variant="info" className="text-[10px]">{off.activeAssignedCount} open</Badge>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      {/* Filters */}
      <Card>
        <CardContent className="p-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setPage(1);
              setAppliedSearch(searchInput.trim());
            }}
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs"
          >
            <div className="lg:col-span-2 flex gap-2">
              <div className="relative flex-1">
                <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Search application number or applicant..."
                  aria-label="Search applications"
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white pl-8 pr-3 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <Button type="submit" size="sm" className="h-9">Search</Button>
            </div>

            <select
              value={assignmentFilter}
              aria-label="Filter assignment state"
              onChange={(e) => {
                setPage(1);
                setAssignmentFilter(e.target.value);
              }}
              className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-900"
            >
              <option value="all">All Submitted Workflow</option>
              <option value="unassigned">Unassigned Only</option>
              <option value="assigned">Assigned Only</option>
            </select>

            <select
              value={statusFilter}
              aria-label="Filter application status"
              onChange={(e) => {
                setPage(1);
                setStatusFilter(e.target.value);
              }}
              className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-900"
            >
              <option value="">All Statuses</option>
              {Array.from(ASSIGNABLE_STATUSES).map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
              <option value="APPROVED">APPROVED</option>
              <option value="REJECTED">REJECTED</option>
            </select>

            <select
              value={productFilter}
              aria-label="Filter product"
              onChange={(e) => {
                setPage(1);
                setProductFilter(e.target.value);
              }}
              className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-900"
            >
              <option value="">All Products</option>
              {products.map((p) => (
                <option key={p.productCode} value={p.productCode}>{p.name}</option>
              ))}
            </select>
          </form>
        </CardContent>
      </Card>

      {error && (
        <Card className="border-red-200 bg-red-50/50">
          <CardContent className="p-4 text-xs text-red-700">{error}</CardContent>
        </Card>
      )}

      {/* Assignment Table */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">
            Applications Queue ({pagination.totalCount})
          </CardTitle>
          <CardDescription className="text-xs">
            Reassignment updates only assignedOfficerId while preserving all reviews, document verification stamps, and status history.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="p-6 space-y-3">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-14 bg-slate-200 dark:bg-slate-800 rounded-lg animate-pulse" />
              ))}
            </div>
          ) : applications.length === 0 ? (
            <p className="p-8 text-center text-xs text-slate-500">
              No loan applications match the current assignment filters.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {applications.map((app) => {
                const canAssign = ASSIGNABLE_STATUSES.has(app.status);
                const defaultSelected =
                  selectedOfficerByApp[app.id] ??
                  officers.find((o) => o.userId !== app.assignedOfficerId)?.userId ??
                  officers[0]?.userId ??
                  "";

                return (
                  <div
                    key={app.id}
                    className="p-4 sm:px-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4 text-xs"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-bold text-slate-900 dark:text-white">
                          {app.applicationNumber}
                        </span>
                        <ApplicationStatusBadge status={app.status} />
                        {app.assignedOfficer ? (
                          <Badge variant="outline" className="text-[10px]">
                            Assigned: {app.assignedOfficer.name} ({app.assignedOfficer.employeeCode})
                            {!app.assignedOfficer.isActive ? " • INACTIVE" : ""}
                          </Badge>
                        ) : (
                          <Badge variant="warning" className="text-[10px]">
                            Unassigned
                          </Badge>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-500">
                        {app.applicant.fullName} • {app.product.name} • {formatCurrencyINR(app.requestedAmount)} ({app.requestedTenureMonths} mos)
                        {app.submissionDate ? ` • Submitted ${formatIndianDate(app.submissionDate)}` : ""}
                      </p>
                    </div>

                    {canAssign && officers.length > 0 && (
                      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0">
                        <select
                          aria-label={`Select officer for ${app.applicationNumber}`}
                          value={defaultSelected}
                          onChange={(e) =>
                            setSelectedOfficerByApp((prev) => ({
                              ...prev,
                              [app.id]: e.target.value,
                            }))
                          }
                          className="flex h-8 rounded-lg border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                        >
                          {officers.map((off) => (
                            <option key={off.userId} value={off.userId}>
                              {off.name} ({off.employeeCode} • {off.activeAssignedCount} open)
                            </option>
                          ))}
                        </select>

                        <input
                          type="text"
                          value={reasonByApp[app.id] ?? ""}
                          onChange={(e) =>
                            setReasonByApp((prev) => ({
                              ...prev,
                              [app.id]: e.target.value,
                            }))
                          }
                          placeholder="Assignment reason..."
                          aria-label={`Assignment reason for ${app.applicationNumber}`}
                          className="flex h-8 rounded-lg border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                        />

                        <Button
                          type="button"
                          size="sm"
                          className="h-8 text-xs"
                          disabled={assigningAppId === app.id || defaultSelected === app.assignedOfficerId}
                          onClick={() => void handleAssign(app)}
                        >
                          {assigningAppId === app.id ? (
                            <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />
                          ) : (
                            <UserCheck className="h-3.5 w-3.5 mr-1" />
                          )}
                          {app.assignedOfficerId ? "Reassign" : "Assign"}
                        </Button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
