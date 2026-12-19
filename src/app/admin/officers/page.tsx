"use client";

import React, { useEffect, useState, useCallback } from "react";
import {
  UserPlus,
  Search,
  RefreshCw,
  AlertCircle,
  CheckCircle2,
  Edit3,
  Power,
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
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Label } from "@/components/ui/label";
import { formatCurrencyINR } from "@/lib/utils";

interface OfficerRow {
  userId: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  isActive: boolean;
  isEmailVerified: boolean;
  employeeCode: string | null;
  department: string | null;
  branchCode: string | null;
  designation: string | null;
  approvalLimitAmount: number;
  activeAssignedCount: number;
}

export default function AdminOfficersPage() {
  const [officers, setOfficers] = useState<OfficerRow[]>([]);
  const [pagination, setPagination] = useState({
    page: 1,
    pageSize: 10,
    totalCount: 0,
    totalPages: 1,
  });

  const [searchInput, setSearchInput] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [departmentFilter, setDepartmentFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [page, setPage] = useState(1);

  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  // Create officer form
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [newOfficer, setNewOfficer] = useState({
    firstName: "",
    lastName: "",
    email: "",
    phone: "",
    employeeCode: "",
    department: "Retail Lending",
    branchCode: "BLR01",
    designation: "Credit Officer",
    approvalLimitAmount: "500000",
    temporaryPassword: "",
  });

  // Edit officer state
  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  const [editForm, setEditForm] = useState({
    firstName: "",
    lastName: "",
    phone: "",
    department: "",
    branchCode: "",
    designation: "",
    approvalLimitAmount: "",
  });
  const [togglingUserId, setTogglingUserId] = useState<string | null>(null);
  const [confirmDeactivateOfficer, setConfirmDeactivateOfficer] =
    useState<OfficerRow | null>(null);

  const reload = useCallback(() => {
    setIsLoading(true);
    setError(null);
    setReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function loadOfficers() {
      setIsLoading(true);
      try {
        const params = new URLSearchParams();
        if (appliedSearch) params.set("search", appliedSearch);
        if (departmentFilter) params.set("department", departmentFilter);
        if (statusFilter) params.set("isActive", statusFilter);
        params.set("page", String(page));
        params.set("pageSize", "10");

        const res = await fetch(`/api/admin/officers?${params.toString()}`, {
          method: "GET",
          headers: { Accept: "application/json" },
          credentials: "include",
        });
        const json = await res.json().catch(() => null);
        if (cancelled) return;
        if (!res.ok || !json?.success) {
          setError(json?.message || "Failed to load bank officers.");
          return;
        }
        setOfficers(Array.isArray(json.officers) ? json.officers : []);
        if (json.pagination) setPagination(json.pagination);
        setError(null);
      } catch (err) {
        if (!cancelled) {
          console.error("[Admin Officers] Load error:", err);
          setError("Network error while fetching bank officers.");
        }
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    }
    void loadOfficers();
    return () => {
      cancelled = true;
    };
  }, [appliedSearch, departmentFilter, statusFilter, page, reloadKey]);

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isCreating) return;
    setIsCreating(true);
    setActionError(null);
    setActionSuccess(null);

    try {
      const res = await fetch("/api/admin/officers", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        credentials: "include",
        body: JSON.stringify({
          ...newOfficer,
          approvalLimitAmount: Number(newOfficer.approvalLimitAmount),
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setActionError(json?.message || "Failed to provision bank officer.");
        return;
      }
      setActionSuccess(
        `Bank officer ${json.officer.employeeCode} (${json.officer.email}) provisioned successfully.`
      );
      setShowCreateForm(false);
      setNewOfficer({
        firstName: "",
        lastName: "",
        email: "",
        phone: "",
        employeeCode: "",
        department: "Retail Lending",
        branchCode: "BLR01",
        designation: "Credit Officer",
        approvalLimitAmount: "500000",
        temporaryPassword: "",
      });
      reload();
    } catch (err) {
      console.error("[Admin Officers] Provision error:", err);
      setActionError("Network error while provisioning bank officer.");
    } finally {
      setIsCreating(false);
    }
  };

  const openEditForm = (officer: OfficerRow) => {
    setEditingUserId(officer.userId);
    setEditForm({
      firstName: officer.firstName,
      lastName: officer.lastName,
      phone: officer.phone || "",
      department: officer.department || "",
      branchCode: officer.branchCode || "",
      designation: officer.designation || "",
      approvalLimitAmount: String(officer.approvalLimitAmount),
    });
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUserId || isSavingEdit) return;
    setIsSavingEdit(true);
    setActionError(null);
    setActionSuccess(null);

    try {
      const res = await fetch(
        `/api/admin/officers/${encodeURIComponent(editingUserId)}`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          credentials: "include",
          body: JSON.stringify({
            firstName: editForm.firstName,
            lastName: editForm.lastName,
            phone: editForm.phone,
            department: editForm.department,
            branchCode: editForm.branchCode || null,
            designation: editForm.designation,
            approvalLimitAmount: Number(editForm.approvalLimitAmount),
          }),
        }
      );
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setActionError(json?.message || "Failed to update officer profile.");
        return;
      }
      setEditingUserId(null);
      setActionSuccess("Officer profile and approval authority updated.");
      reload();
    } catch (err) {
      console.error("[Admin Officers] Edit error:", err);
      setActionError("Network error while updating officer.");
    } finally {
      setIsSavingEdit(false);
    }
  };

  const handleToggleActive = async (officer: OfficerRow) => {
    if (togglingUserId) return;
    setTogglingUserId(officer.userId);
    setActionError(null);
    setActionSuccess(null);

    try {
      const res = await fetch(
        `/api/admin/officers/${encodeURIComponent(officer.userId)}`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          credentials: "include",
          body: JSON.stringify({ isActive: !officer.isActive }),
        }
      );
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setActionError(json?.message || "Failed to update officer active state.");
        return;
      }
      setActionSuccess(
        !officer.isActive
          ? `${officer.employeeCode} reactivated.`
          : `${officer.employeeCode} deactivated and active sessions revoked.`
      );
      setConfirmDeactivateOfficer(null);
      reload();
    } catch (err) {
      console.error("[Admin Officers] Toggle active error:", err);
      setActionError("Network error while changing officer status.");
    } finally {
      setTogglingUserId(null);
    }
  };

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
            Bank Officer Management
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            Provision internal underwriters, configure approval limits, and govern account activation.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" size="sm" onClick={reload}>
            <RefreshCw className="h-3.5 w-3.5 mr-1.5" /> Refresh
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => setShowCreateForm((v) => !v)}
          >
            <UserPlus className="h-3.5 w-3.5 mr-1.5" />
            {showCreateForm ? "Close Form" : "Provision Officer"}
          </Button>
        </div>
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

      {showCreateForm && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Provision New Bank Officer</CardTitle>
            <CardDescription className="text-xs">
              Creates a BANK_OFFICER user and OfficerProfile with Argon2id password hashing and audit logging.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleCreateSubmit} className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div className="space-y-1">
                <Label htmlFor="off-first" className="text-xs">First Name *</Label>
                <input
                  id="off-first"
                  required
                  value={newOfficer.firstName}
                  onChange={(e) => setNewOfficer((p) => ({ ...p, firstName: e.target.value }))}
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="off-last" className="text-xs">Last Name *</Label>
                <input
                  id="off-last"
                  required
                  value={newOfficer.lastName}
                  onChange={(e) => setNewOfficer((p) => ({ ...p, lastName: e.target.value }))}
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="off-email" className="text-xs">Work Email *</Label>
                <input
                  id="off-email"
                  type="email"
                  required
                  value={newOfficer.email}
                  onChange={(e) => setNewOfficer((p) => ({ ...p, email: e.target.value }))}
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="off-phone" className="text-xs">Mobile (10 digits)</Label>
                <input
                  id="off-phone"
                  value={newOfficer.phone}
                  onChange={(e) => setNewOfficer((p) => ({ ...p, phone: e.target.value }))}
                  placeholder="9876543210"
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="off-code" className="text-xs">Employee Code *</Label>
                <input
                  id="off-code"
                  required
                  value={newOfficer.employeeCode}
                  onChange={(e) => setNewOfficer((p) => ({ ...p, employeeCode: e.target.value }))}
                  placeholder="EMP-101"
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="off-dept" className="text-xs">Department *</Label>
                <input
                  id="off-dept"
                  required
                  value={newOfficer.department}
                  onChange={(e) => setNewOfficer((p) => ({ ...p, department: e.target.value }))}
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="off-branch" className="text-xs">Branch Code</Label>
                <input
                  id="off-branch"
                  value={newOfficer.branchCode}
                  onChange={(e) => setNewOfficer((p) => ({ ...p, branchCode: e.target.value }))}
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="off-desig" className="text-xs">Designation *</Label>
                <input
                  id="off-desig"
                  required
                  value={newOfficer.designation}
                  onChange={(e) => setNewOfficer((p) => ({ ...p, designation: e.target.value }))}
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="off-limit" className="text-xs">Approval Limit (INR) *</Label>
                <input
                  id="off-limit"
                  type="number"
                  min={1}
                  required
                  value={newOfficer.approvalLimitAmount}
                  onChange={(e) => setNewOfficer((p) => ({ ...p, approvalLimitAmount: e.target.value }))}
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <div className="sm:col-span-2 space-y-1">
                <Label htmlFor="off-pass" className="text-xs">Temporary Password *</Label>
                <input
                  id="off-pass"
                  type="password"
                  required
                  minLength={8}
                  value={newOfficer.temporaryPassword}
                  onChange={(e) => setNewOfficer((p) => ({ ...p, temporaryPassword: e.target.value }))}
                  placeholder="Min 8 chars, upper, lower, digit, symbol"
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <div className="flex items-end justify-end">
                <Button type="submit" size="sm" disabled={isCreating} className="w-full sm:w-auto">
                  {isCreating && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
                  {isCreating ? "Provisioning..." : "Create Officer"}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {editingUserId && (
        <Card className="border-purple-200 dark:border-purple-800">
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Edit Officer Profile & Sanction Limit</CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSaveEdit} className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div className="space-y-1">
                <Label htmlFor="edit-first" className="text-xs">First Name</Label>
                <input
                  id="edit-first"
                  required
                  value={editForm.firstName}
                  onChange={(e) => setEditForm((p) => ({ ...p, firstName: e.target.value }))}
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="edit-last" className="text-xs">Last Name</Label>
                <input
                  id="edit-last"
                  required
                  value={editForm.lastName}
                  onChange={(e) => setEditForm((p) => ({ ...p, lastName: e.target.value }))}
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="edit-dept" className="text-xs">Department</Label>
                <input
                  id="edit-dept"
                  required
                  value={editForm.department}
                  onChange={(e) => setEditForm((p) => ({ ...p, department: e.target.value }))}
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="edit-desig" className="text-xs">Designation</Label>
                <input
                  id="edit-desig"
                  required
                  value={editForm.designation}
                  onChange={(e) => setEditForm((p) => ({ ...p, designation: e.target.value }))}
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="edit-branch" className="text-xs">Branch Code</Label>
                <input
                  id="edit-branch"
                  value={editForm.branchCode}
                  onChange={(e) => setEditForm((p) => ({ ...p, branchCode: e.target.value }))}
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="edit-limit" className="text-xs">Approval Limit (INR)</Label>
                <input
                  id="edit-limit"
                  type="number"
                  min={1}
                  required
                  value={editForm.approvalLimitAmount}
                  onChange={(e) => setEditForm((p) => ({ ...p, approvalLimitAmount: e.target.value }))}
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <div className="sm:col-span-3 flex items-center justify-end gap-2 pt-1">
                <Button type="button" variant="outline" size="sm" onClick={() => setEditingUserId(null)}>
                  Cancel
                </Button>
                <Button type="submit" size="sm" disabled={isSavingEdit}>
                  {isSavingEdit && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}
                  Save Officer Changes
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {/* Search & Filter */}
      <Card>
        <CardContent className="p-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setPage(1);
              setAppliedSearch(searchInput.trim());
            }}
            className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs"
          >
            <div className="sm:col-span-2 flex gap-2">
              <div className="relative flex-1">
                <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Search name, email, or employee code..."
                  aria-label="Search officers"
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white pl-8 pr-3 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <Button type="submit" size="sm" className="h-9">Search</Button>
            </div>

            <input
              type="text"
              value={departmentFilter}
              onChange={(e) => {
                setPage(1);
                setDepartmentFilter(e.target.value);
              }}
              placeholder="Filter department..."
              aria-label="Filter department"
              className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
            />

            <select
              value={statusFilter}
              aria-label="Filter officer active status"
              onChange={(e) => {
                setPage(1);
                setStatusFilter(e.target.value);
              }}
              className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-900"
            >
              <option value="">All Statuses</option>
              <option value="true">Active Only</option>
              <option value="false">Deactivated Only</option>
            </select>
          </form>
        </CardContent>
      </Card>

      {error && (
        <Card className="border-red-200 bg-red-50/50">
          <CardContent className="p-4 text-xs text-red-700">{error}</CardContent>
        </Card>
      )}

      {/* Officers Directory */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Officer Directory ({pagination.totalCount})</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="p-6 space-y-3">
              {[1, 2].map((i) => (
                <div key={i} className="h-12 bg-slate-200 dark:bg-slate-800 rounded-lg animate-pulse" />
              ))}
            </div>
          ) : officers.length === 0 ? (
            <p className="p-8 text-center text-xs text-slate-500">
              No bank officers match the current filters.
            </p>
          ) : (
            <>
              {/* Mobile Card View */}
              <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-800">
                {officers.map((off) => (
                  <div key={off.userId} className="p-4 space-y-3 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <span className="font-semibold text-sm text-slate-900 dark:text-white block truncate">
                          {off.firstName} {off.lastName}
                        </span>
                        <span className="text-[11px] text-slate-500 block truncate">
                          {off.email}
                        </span>
                      </div>
                      <Badge variant={off.isActive ? "success" : "destructive"} className="shrink-0">
                        {off.isActive ? "Active" : "Inactive"}
                      </Badge>
                    </div>

                    <div className="grid grid-cols-2 gap-2 p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/50 text-[11px]">
                      <div>
                        <span className="text-slate-500 block">Code &amp; Branch</span>
                        <span className="font-mono font-semibold text-slate-900 dark:text-white">
                          {off.employeeCode || "—"} {off.branchCode ? `(${off.branchCode})` : ""}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Department</span>
                        <span className="font-medium text-slate-900 dark:text-white">
                          {off.department || "—"}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Approval Limit</span>
                        <span className="font-semibold text-slate-900 dark:text-white">
                          {formatCurrencyINR(off.approvalLimitAmount)}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Workload</span>
                        <Badge variant="info" className="mt-0.5">{off.activeAssignedCount} open</Badge>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="w-full min-h-11 text-xs"
                        onClick={() => openEditForm(off)}
                      >
                        <Edit3 className="h-3.5 w-3.5 mr-1.5" aria-hidden="true" /> Edit
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant={off.isActive ? "outline" : "default"}
                        className="w-full min-h-11 text-xs"
                        disabled={togglingUserId === off.userId}
                        onClick={() => {
                          if (off.isActive) {
                            setConfirmDeactivateOfficer(off);
                          } else {
                            void handleToggleActive(off);
                          }
                        }}
                      >
                        <Power className="h-3.5 w-3.5 mr-1.5" aria-hidden="true" />
                        {off.isActive ? "Deactivate" : "Reactivate"}
                      </Button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Desktop Table View */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <tr>
                      <th className="py-3 px-6">Officer</th>
                      <th className="py-3 px-4">Code & Branch</th>
                      <th className="py-3 px-4">Department & Role</th>
                      <th className="py-3 px-4">Approval Limit</th>
                      <th className="py-3 px-4">Workload</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-6 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {officers.map((off) => (
                      <tr key={off.userId}>
                        <td className="py-3.5 px-6">
                          <span className="font-semibold text-slate-900 dark:text-white block">
                            {off.firstName} {off.lastName}
                          </span>
                          <span className="text-[11px] text-slate-500">{off.email}</span>
                        </td>
                        <td className="py-3.5 px-4 font-mono">
                          <span className="block font-semibold">{off.employeeCode || "—"}</span>
                          <span className="text-[11px] text-slate-500">{off.branchCode || "No branch"}</span>
                        </td>
                        <td className="py-3.5 px-4">
                          <span className="block">{off.department || "—"}</span>
                          <span className="text-[11px] text-slate-500">{off.designation || "—"}</span>
                        </td>
                        <td className="py-3.5 px-4 font-semibold">
                          {formatCurrencyINR(off.approvalLimitAmount)}
                        </td>
                        <td className="py-3.5 px-4">
                          <Badge variant="info">{off.activeAssignedCount} open</Badge>
                        </td>
                        <td className="py-3.5 px-4">
                          <Badge variant={off.isActive ? "success" : "destructive"}>
                            {off.isActive ? "Active" : "Inactive"}
                          </Badge>
                        </td>
                        <td className="py-3.5 px-6 text-right">
                          <div className="inline-flex items-center gap-2">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="sm:h-7 text-[11px]"
                              onClick={() => openEditForm(off)}
                            >
                              <Edit3 className="h-3 w-3 mr-1" /> Edit
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant={off.isActive ? "outline" : "default"}
                              className="sm:h-7 text-[11px]"
                              disabled={togglingUserId === off.userId}
                              onClick={() => {
                                if (off.isActive) {
                                  setConfirmDeactivateOfficer(off);
                                } else {
                                  void handleToggleActive(off);
                                }
                              }}
                            >
                              <Power className="h-3 w-3 mr-1" />
                              {off.isActive ? "Deactivate" : "Reactivate"}
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={Boolean(confirmDeactivateOfficer)}
        title="Deactivate Bank Officer Account?"
        description={
          confirmDeactivateOfficer
            ? `Deactivating ${confirmDeactivateOfficer.firstName} ${confirmDeactivateOfficer.lastName} (${confirmDeactivateOfficer.employeeCode || confirmDeactivateOfficer.email}) will immediately revoke all active database sessions and prevent portal sign-in. Existing application assignments (${confirmDeactivateOfficer.activeAssignedCount} open) and historical review records will remain preserved for admin reassignment.`
            : ""
        }
        confirmLabel="Deactivate & Revoke Sessions"
        cancelLabel="Keep Officer Active"
        variant="destructive"
        isPending={Boolean(
          confirmDeactivateOfficer &&
            togglingUserId === confirmDeactivateOfficer.userId
        )}
        onCancel={() => {
          if (!togglingUserId) {
            setConfirmDeactivateOfficer(null);
          }
        }}
        onConfirm={() => {
          if (confirmDeactivateOfficer) {
            void handleToggleActive(confirmDeactivateOfficer);
          }
        }}
      />
    </div>
  );
}
