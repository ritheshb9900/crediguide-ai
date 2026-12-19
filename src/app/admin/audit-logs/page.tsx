"use client";

import React, { useEffect, useState, useCallback } from "react";
import { ScrollText, RefreshCw, AlertCircle, ChevronLeft, ChevronRight } from "lucide-react";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatIndianDateTime } from "@/components/applicant/application-status-badge";

interface AuditLogRow {
  id: string;
  actorId: string | null;
  actorEmail: string | null;
  actorRole: string | null;
  action: string;
  entityType: string;
  entityId: string;
  ipAddress: string | null;
  details: Record<string, unknown> | null;
  timestamp: string;
}

export default function AdminAuditLogsPage() {
  const [logs, setLogs] = useState<AuditLogRow[]>([]);
  const [pagination, setPagination] = useState({
    page: 1,
    pageSize: 20,
    totalCount: 0,
    totalPages: 1,
  });

  const [actionInput, setActionInput] = useState("");
  const [appliedAction, setAppliedAction] = useState("");
  const [entityTypeFilter, setEntityTypeFilter] = useState("");
  const [actorRoleFilter, setActorRoleFilter] = useState("");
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
    async function loadLogs() {
      setIsLoading(true);
      try {
        const params = new URLSearchParams();
        if (appliedAction) params.set("action", appliedAction);
        if (entityTypeFilter) params.set("entityType", entityTypeFilter);
        if (actorRoleFilter) params.set("actorRole", actorRoleFilter);
        params.set("page", String(page));
        params.set("pageSize", "20");

        const res = await fetch(`/api/admin/audit-logs?${params.toString()}`, {
          method: "GET",
          headers: { Accept: "application/json" },
          credentials: "include",
        });
        const json = await res.json().catch(() => null);
        if (cancelled) return;
        if (!res.ok || !json?.success) {
          setError(json?.message || "Failed to load audit logs.");
          return;
        }
        setLogs(Array.isArray(json.logs) ? json.logs : []);
        if (json.pagination) setPagination(json.pagination);
        setError(null);
      } catch (err) {
        if (!cancelled) {
          console.error("[Admin Audit Logs] Load error:", err);
          setError("Network error while loading audit logs.");
        }
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    }
    void loadLogs();
    return () => {
      cancelled = true;
    };
  }, [appliedAction, entityTypeFilter, actorRoleFilter, page, reloadKey]);

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
            Regulatory Audit Log Explorer
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            Read-only, sanitized audit trail across applications, officer decisions, assignments, and policy governance.
          </p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={reload}>
          <RefreshCw className="h-3.5 w-3.5 mr-1.5" /> Refresh
        </Button>
      </div>

      {/* Filters */}
      <Card>
        <CardContent className="p-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setPage(1);
              setAppliedAction(actionInput.trim());
            }}
            className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs"
          >
            <div className="sm:col-span-2 flex gap-2">
              <input
                type="text"
                value={actionInput}
                onChange={(e) => setActionInput(e.target.value)}
                placeholder="Filter by action (e.g. APPLICATION_ASSIGNED)..."
                aria-label="Filter action"
                className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
              <Button type="submit" size="sm" className="h-9">Filter</Button>
            </div>

            <select
              value={entityTypeFilter}
              aria-label="Filter entity type"
              onChange={(e) => {
                setPage(1);
                setEntityTypeFilter(e.target.value);
              }}
              className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-900"
            >
              <option value="">All Entity Types</option>
              <option value="APPLICATION">APPLICATION</option>
              <option value="DOCUMENT">DOCUMENT</option>
              <option value="REVIEW">REVIEW</option>
              <option value="USER">USER</option>
              <option value="PRODUCT">PRODUCT</option>
              <option value="RULE">RULE</option>
              <option value="DOCUMENT_REQUIREMENT">DOCUMENT_REQUIREMENT</option>
            </select>

            <select
              value={actorRoleFilter}
              aria-label="Filter actor role"
              onChange={(e) => {
                setPage(1);
                setActorRoleFilter(e.target.value);
              }}
              className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-900"
            >
              <option value="">All Actor Roles</option>
              <option value="BANK_ADMIN">BANK_ADMIN</option>
              <option value="BANK_OFFICER">BANK_OFFICER</option>
              <option value="LOAN_APPLICANT">LOAN_APPLICANT</option>
            </select>
          </form>
        </CardContent>
      </Card>

      {error && (
        <Card className="border-red-200 bg-red-50/50">
          <CardContent className="p-4 flex items-center gap-2 text-xs text-red-700">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <ScrollText className="h-4 w-4 text-purple-600" /> Audit Events ({pagination.totalCount})
          </CardTitle>
          <CardDescription className="text-xs">
            Sensitive keys (passwords, session hashes, tokens, storage keys, raw documents) are automatically stripped.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="p-6 space-y-3">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-12 bg-slate-200 dark:bg-slate-800 rounded-lg animate-pulse" />
              ))}
            </div>
          ) : logs.length === 0 ? (
            <p className="p-8 text-center text-xs text-slate-500">
              No audit log entries match your filter criteria.
            </p>
          ) : (
            <>
              {/* Desktop Table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <tr>
                      <th className="py-3 px-6">Timestamp</th>
                      <th className="py-3 px-4">Actor & Role</th>
                      <th className="py-3 px-4">Action</th>
                      <th className="py-3 px-4">Entity</th>
                      <th className="py-3 px-6">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {logs.map((l) => (
                      <tr key={l.id}>
                        <td className="py-3 px-6 text-slate-500 whitespace-nowrap">
                          {formatIndianDateTime(l.timestamp)}
                        </td>
                        <td className="py-3 px-4">
                          <span className="block font-medium text-slate-900 dark:text-white">
                            {l.actorEmail || "System"}
                          </span>
                          {l.actorRole && (
                            <Badge variant="outline" className="text-[10px] mt-0.5">
                              {l.actorRole}
                            </Badge>
                          )}
                        </td>
                        <td className="py-3 px-4 font-mono font-semibold text-slate-900 dark:text-white">
                          {l.action}
                        </td>
                        <td className="py-3 px-4">
                          <span className="font-semibold block">{l.entityType}</span>
                          <span className="font-mono text-[10px] text-slate-500">{l.entityId}</span>
                        </td>
                        <td className="py-3 px-6 font-mono text-[11px] text-slate-600 dark:text-slate-400 max-w-md truncate">
                          {l.details ? JSON.stringify(l.details) : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Mobile Stacked Cards */}
              <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-800">
                {logs.map((l) => (
                  <div key={l.id} className="p-4 space-y-2 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-slate-900 dark:text-white break-all">
                        {l.action}
                      </span>
                      {l.actorRole && (
                        <Badge variant="outline" className="text-[10px]">
                          {l.actorRole}
                        </Badge>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      <span className="block">
                        <strong>Time:</strong> {formatIndianDateTime(l.timestamp)}
                      </span>
                      <span className="block break-all">
                        <strong>Actor:</strong> {l.actorEmail || "System"}
                      </span>
                      <span className="block font-mono break-all">
                        <strong>Entity:</strong> {l.entityType} • {l.entityId}
                      </span>
                    </div>
                    {l.details && (
                      <p className="p-2 rounded bg-slate-50 dark:bg-slate-800/60 font-mono text-[11px] text-slate-600 dark:text-slate-300 break-all">
                        {JSON.stringify(l.details)}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
        </CardContent>
      </Card>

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
