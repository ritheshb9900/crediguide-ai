"use client";

import React, { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import {
  Search,
  RefreshCw,
  AlertCircle,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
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

interface OfficerQueueApplication {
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
    monthlyNetIncome: number;
  };
  product: {
    id: string;
    productCode: string;
    name: string;
  };
  assessmentSummary: {
    status: string;
    riskTier: string | null;
    foir: number | null;
  } | null;
  documentSummary: {
    total: number;
    pending: number;
    verified: number;
    rejected: number;
  };
  reviewCount: number;
}

const OFFICER_STATUS_FILTERS = [
  "",
  "SUBMITTED",
  "UNDER_REVIEW",
  "DOCUMENTS_REQUIRED",
  "CONDITIONALLY_ELIGIBLE",
  "RECOMMENDED",
  "APPROVED",
  "REJECTED",
  "DISBURSED",
  "WITHDRAWN",
];

export default function OfficerApplicationsQueuePage() {
  const [applications, setApplications] = useState<OfficerQueueApplication[]>([]);
  const [products, setProducts] = useState<Array<{ productCode: string; name: string }>>([]);
  const [pagination, setPagination] = useState({
    page: 1,
    pageSize: 10,
    totalCount: 0,
    totalPages: 1,
  });

  const [searchInput, setSearchInput] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [productFilter, setProductFilter] = useState("");
  const [sortBy, setSortBy] = useState("updatedAt");
  const [sortOrder, setSortOrder] = useState("desc");
  const [page, setPage] = useState(1);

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

    async function loadQueue() {
      setIsLoading(true);
      try {
        const params = new URLSearchParams();
        if (appliedSearch) params.set("search", appliedSearch);
        if (statusFilter) params.set("status", statusFilter);
        if (productFilter) params.set("productCode", productFilter);
        params.set("sortBy", sortBy);
        params.set("sortOrder", sortOrder);
        params.set("page", String(page));
        params.set("pageSize", "10");

        const res = await fetch(`/api/officer/applications?${params.toString()}`, {
          method: "GET",
          headers: { Accept: "application/json" },
          credentials: "include",
        });

        const json = await res.json().catch(() => null);
        if (cancelled) return;

        if (!res.ok || !json?.success) {
          setError(json?.message || "Failed to load assigned application queue.");
          return;
        }

        setApplications(Array.isArray(json.applications) ? json.applications : []);
        if (Array.isArray(json.availableProducts)) {
          setProducts(json.availableProducts);
        }
        if (json.pagination) {
          setPagination(json.pagination);
        }
        setError(null);
      } catch (err) {
        if (!cancelled) {
          console.error("[Officer Queue] Fetch error:", err);
          setError("Network error while loading assigned applications.");
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    }

    void loadQueue();
    return () => {
      cancelled = true;
    };
  }, [appliedSearch, statusFilter, productFilter, sortBy, sortOrder, page, reloadKey]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    setAppliedSearch(searchInput.trim());
  };

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
            Assigned Application Queue
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            Review loan applications explicitly assigned to you. Draft and unassigned records are excluded server-side.
          </p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={reload}>
          <RefreshCw className="h-3.5 w-3.5 mr-1.5" /> Refresh
        </Button>
      </div>

      {/* Filters & Search */}
      <Card>
        <CardContent className="p-4">
          <form onSubmit={handleSearchSubmit} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
            <div className="lg:col-span-2 flex gap-2">
              <div className="relative flex-1">
                <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Search App No., applicant, or product..."
                  aria-label="Search assigned applications"
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white pl-8 pr-3 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                />
              </div>
              <Button type="submit" size="sm" className="h-9">
                Search
              </Button>
            </div>

            <select
              value={statusFilter}
              aria-label="Filter by status"
              onChange={(e) => {
                setPage(1);
                setStatusFilter(e.target.value);
              }}
              className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
            >
              <option value="">All Statuses</option>
              {OFFICER_STATUS_FILTERS.filter(Boolean).map((st) => (
                <option key={st} value={st}>{st}</option>
              ))}
            </select>

            <select
              value={productFilter}
              aria-label="Filter by loan product"
              onChange={(e) => {
                setPage(1);
                setProductFilter(e.target.value);
              }}
              className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
            >
              <option value="">All Products</option>
              {products.map((p) => (
                <option key={p.productCode} value={p.productCode}>
                  {p.name}
                </option>
              ))}
            </select>

            <div className="flex gap-2">
              <select
                value={sortBy}
                aria-label="Sort field"
                onChange={(e) => {
                  setPage(1);
                  setSortBy(e.target.value);
                }}
                className="flex h-9 flex-1 rounded-lg border border-slate-300 bg-white px-2 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              >
                <option value="updatedAt">Updated</option>
                <option value="submissionDate">Submitted</option>
                <option value="requestedAmount">Amount</option>
                <option value="applicationNumber">App Number</option>
              </select>
              <select
                value={sortOrder}
                aria-label="Sort order"
                onChange={(e) => {
                  setPage(1);
                  setSortOrder(e.target.value);
                }}
                className="flex h-9 rounded-lg border border-slate-300 bg-white px-2 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              >
                <option value="desc">Desc</option>
                <option value="asc">Asc</option>
              </select>
            </div>
          </form>
        </CardContent>
      </Card>

      {error && (
        <Card className="border-red-200 bg-red-50/50 dark:border-red-900/50 dark:bg-red-950/20">
          <CardContent className="p-4 flex items-center justify-between gap-3 text-xs text-red-800 dark:text-red-200">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 text-red-600 shrink-0" />
              <span>{error}</span>
            </div>
            <Button variant="outline" size="sm" onClick={reload}>
              Retry
            </Button>
          </CardContent>
        </Card>
      )}

      {/* Results Table & Cards */}
      <Card>
        <CardHeader className="pb-3 flex flex-row items-center justify-between">
          <div>
            <CardTitle className="text-base">
              Queue Records ({pagination.totalCount})
            </CardTitle>
            <CardDescription className="text-xs">
              Page {pagination.page} of {pagination.totalPages}
            </CardDescription>
          </div>
        </CardHeader>

        <CardContent className="p-0">
          {isLoading ? (
            <div className="p-6 space-y-3" role="status" aria-label="Loading queue">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-14 bg-slate-200 dark:bg-slate-800 rounded-lg animate-pulse" />
              ))}
            </div>
          ) : applications.length === 0 ? (
            <div className="p-12 text-center space-y-3 text-xs text-slate-500">
              <ClipboardList className="h-8 w-8 text-slate-400 mx-auto" />
              <p className="font-medium text-slate-800 dark:text-slate-200">
                No Matching Assigned Applications
              </p>
              <p>Try clearing search filters or check back after new applications are assigned.</p>
            </div>
          ) : (
            <>
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <tr>
                      <th className="py-3 px-6">Application No.</th>
                      <th className="py-3 px-4">Applicant</th>
                      <th className="py-3 px-4">Product</th>
                      <th className="py-3 px-4">Requested Amount</th>
                      <th className="py-3 px-4">Docs / Risk</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-4">Submitted</th>
                      <th className="py-3 px-6 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {applications.map((app) => (
                      <tr
                        key={app.id}
                        className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40"
                      >
                        <td className="py-3.5 px-6 font-mono font-semibold text-slate-900 dark:text-white">
                          {app.applicationNumber}
                        </td>
                        <td className="py-3.5 px-4">
                          <span className="font-medium text-slate-900 dark:text-white block">
                            {app.applicant.fullName}
                          </span>
                          <span className="text-[11px] text-slate-500">
                            {app.applicant.employmentType} • Income {formatCurrencyINR(app.applicant.monthlyNetIncome)}
                          </span>
                        </td>
                        <td className="py-3.5 px-4">{app.product.name}</td>
                        <td className="py-3.5 px-4 font-semibold text-slate-900 dark:text-white">
                          {formatCurrencyINR(app.requestedAmount)}
                        </td>
                        <td className="py-3.5 px-4 space-y-1">
                          <span className="block text-[11px] text-slate-600 dark:text-slate-300">
                            {app.documentSummary.verified}/{app.documentSummary.total} verified
                          </span>
                          {app.assessmentSummary?.riskTier && (
                            <Badge variant="outline" className="text-[10px]">
                              Risk: {app.assessmentSummary.riskTier}
                            </Badge>
                          )}
                        </td>
                        <td className="py-3.5 px-4">
                          <ApplicationStatusBadge status={app.status} />
                        </td>
                        <td className="py-3.5 px-4 text-slate-500">
                          {app.submissionDate ? formatIndianDate(app.submissionDate) : "—"}
                        </td>
                        <td className="py-3.5 px-6 text-right">
                          <Link href={`/officer/applications/${encodeURIComponent(app.id)}`}>
                            <Button variant="outline" size="sm" className="h-7 text-[11px]">
                              Open Review <ArrowRight className="h-3 w-3 ml-1" />
                            </Button>
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-800">
                {applications.map((app) => (
                  <div key={app.id} className="p-4 space-y-2.5 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span className="font-mono font-bold text-slate-900 dark:text-white block">
                          {app.applicationNumber}
                        </span>
                        <span className="text-slate-600 dark:text-slate-300">
                          {app.applicant.fullName}
                        </span>
                      </div>
                      <ApplicationStatusBadge status={app.status} />
                    </div>
                    <div className="flex justify-between text-[11px] text-slate-500">
                      <span>{app.product.name}</span>
                      <span className="font-semibold text-slate-900 dark:text-white">
                        {formatCurrencyINR(app.requestedAmount)}
                      </span>
                    </div>
                    <Link href={`/officer/applications/${encodeURIComponent(app.id)}`} className="block">
                      <Button variant="outline" size="sm" className="w-full text-xs">
                        Open Underwriting Workspace
                      </Button>
                    </Link>
                  </div>
                ))}
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {/* Pagination Controls */}
      {pagination.totalPages > 1 && (
        <div className="flex items-center justify-between text-xs">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            <ChevronLeft className="h-3.5 w-3.5 mr-1" /> Previous
          </Button>
          <span className="text-slate-500">
            Page {pagination.page} of {pagination.totalPages}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={page >= pagination.totalPages}
            onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
          >
            Next <ChevronRight className="h-3.5 w-3.5 ml-1" />
          </Button>
        </div>
      )}
    </div>
  );
}
