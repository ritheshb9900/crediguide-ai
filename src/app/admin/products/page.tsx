"use client";

import React, { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import {
  Plus,
  RefreshCw,
  AlertCircle,
  CheckCircle2,
  Settings,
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
import { Label } from "@/components/ui/label";
import { formatCurrencyINR, formatPercentage } from "@/lib/utils";

interface AdminProductRow {
  id: string;
  productCode: string;
  name: string;
  description: string;
  minAmount: number;
  maxAmount: number;
  minTenureMonths: number;
  maxTenureMonths: number;
  minInterestRate: number;
  maxInterestRate: number;
  processingFeePercentage: number;
  isActive: boolean;
  counts?: {
    rules: number;
    documentRequirements: number;
    applications: number;
    assessments: number;
  };
}

export default function AdminProductsPage() {
  const [products, setProducts] = useState<AdminProductRow[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const [showCreateForm, setShowCreateForm] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [form, setForm] = useState({
    productCode: "",
    name: "",
    description: "",
    minAmount: "50000",
    maxAmount: "1500000",
    minTenureMonths: "12",
    maxTenureMonths: "60",
    minInterestRate: "10.5",
    maxInterestRate: "16.0",
    processingFeePercentage: "1.0",
  });

  const reload = useCallback(() => {
    setIsLoading(true);
    setError(null);
    setReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const res = await fetch("/api/admin/products", {
          method: "GET",
          headers: { Accept: "application/json" },
          credentials: "include",
        });
        const json = await res.json().catch(() => null);
        if (cancelled) return;
        if (!res.ok || !json?.success) {
          setError(json?.message || "Failed to load loan products.");
          return;
        }
        setProducts(Array.isArray(json.products) ? json.products : []);
        setError(null);
      } catch (err) {
        if (!cancelled) {
          console.error("[Admin Products] Load error:", err);
          setError("Network error while loading loan products.");
        }
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isCreating) return;
    setIsCreating(true);
    setActionError(null);
    setActionSuccess(null);

    try {
      const res = await fetch("/api/admin/products", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        credentials: "include",
        body: JSON.stringify({
          productCode: form.productCode.trim().toUpperCase(),
          name: form.name.trim(),
          description: form.description.trim(),
          minAmount: Number(form.minAmount),
          maxAmount: Number(form.maxAmount),
          minTenureMonths: Number(form.minTenureMonths),
          maxTenureMonths: Number(form.maxTenureMonths),
          minInterestRate: Number(form.minInterestRate),
          maxInterestRate: Number(form.maxInterestRate),
          processingFeePercentage: Number(form.processingFeePercentage),
          isActive: true,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setActionError(json?.message || "Failed to create loan product.");
        return;
      }
      setShowCreateForm(false);
      setActionSuccess(`Product ${json.product.productCode} created successfully.`);
      setForm({
        productCode: "",
        name: "",
        description: "",
        minAmount: "50000",
        maxAmount: "1500000",
        minTenureMonths: "12",
        maxTenureMonths: "60",
        minInterestRate: "10.5",
        maxInterestRate: "16.0",
        processingFeePercentage: "1.0",
      });
      reload();
    } catch (err) {
      console.error("[Admin Products] Create error:", err);
      setActionError("Network error while creating loan product.");
    } finally {
      setIsCreating(false);
    }
  };

  const handleToggleProduct = async (product: AdminProductRow) => {
    if (togglingId) return;
    setTogglingId(product.id);
    setActionError(null);
    setActionSuccess(null);

    try {
      const res = await fetch(`/api/admin/products/${encodeURIComponent(product.id)}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        credentials: "include",
        body: JSON.stringify({ isActive: !product.isActive }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setActionError(json?.message || "Failed to toggle product status.");
        return;
      }
      setActionSuccess(
        `${product.productCode} is now ${!product.isActive ? "Active" : "Inactive"}.`
      );
      reload();
    } catch (err) {
      console.error("[Admin Products] Toggle error:", err);
      setActionError("Network error while updating product.");
    } finally {
      setTogglingId(null);
    }
  };

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
            Loan Products & Policy Governance
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            Configure lending products, interest ranges, deterministic eligibility rules, and document checklists.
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
            <Plus className="h-3.5 w-3.5 mr-1.5" />
            {showCreateForm ? "Close Form" : "New Product"}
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
            <CardTitle className="text-base">Create Loan Product</CardTitle>
            <CardDescription className="text-xs">
              Configure credit bounds and rate bands. Rules and document requirements can be configured immediately after creation.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleCreate} className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div className="space-y-1">
                <Label htmlFor="prod-code" className="text-xs">Product Code *</Label>
                <input
                  id="prod-code"
                  required
                  value={form.productCode}
                  onChange={(e) => setForm((p) => ({ ...p, productCode: e.target.value }))}
                  placeholder="PL_FESTIVAL_2026"
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <div className="sm:col-span-2 space-y-1">
                <Label htmlFor="prod-name" className="text-xs">Product Name *</Label>
                <input
                  id="prod-name"
                  required
                  value={form.name}
                  onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <div className="sm:col-span-3 space-y-1">
                <Label htmlFor="prod-desc" className="text-xs">Description *</Label>
                <input
                  id="prod-desc"
                  required
                  minLength={10}
                  value={form.description}
                  onChange={(e) => setForm((p) => ({ ...p, description: e.target.value }))}
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="prod-min-amt" className="text-xs">Min Amount (INR)</Label>
                <input
                  id="prod-min-amt"
                  type="number"
                  required
                  value={form.minAmount}
                  onChange={(e) => setForm((p) => ({ ...p, minAmount: e.target.value }))}
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="prod-max-amt" className="text-xs">Max Amount (INR)</Label>
                <input
                  id="prod-max-amt"
                  type="number"
                  required
                  value={form.maxAmount}
                  onChange={(e) => setForm((p) => ({ ...p, maxAmount: e.target.value }))}
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="prod-fee" className="text-xs">Processing Fee (%)</Label>
                <input
                  id="prod-fee"
                  type="number"
                  step="0.01"
                  required
                  value={form.processingFeePercentage}
                  onChange={(e) => setForm((p) => ({ ...p, processingFeePercentage: e.target.value }))}
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="prod-min-ten" className="text-xs">Min Tenure (Mos)</Label>
                <input
                  id="prod-min-ten"
                  type="number"
                  required
                  value={form.minTenureMonths}
                  onChange={(e) => setForm((p) => ({ ...p, minTenureMonths: e.target.value }))}
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="prod-max-ten" className="text-xs">Max Tenure (Mos)</Label>
                <input
                  id="prod-max-ten"
                  type="number"
                  required
                  value={form.maxTenureMonths}
                  onChange={(e) => setForm((p) => ({ ...p, maxTenureMonths: e.target.value }))}
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <Label htmlFor="prod-min-rate" className="text-xs">Min Rate %</Label>
                  <input
                    id="prod-min-rate"
                    type="number"
                    step="0.01"
                    required
                    value={form.minInterestRate}
                    onChange={(e) => setForm((p) => ({ ...p, minInterestRate: e.target.value }))}
                    className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="prod-max-rate" className="text-xs">Max Rate %</Label>
                  <input
                    id="prod-max-rate"
                    type="number"
                    step="0.01"
                    required
                    value={form.maxInterestRate}
                    onChange={(e) => setForm((p) => ({ ...p, maxInterestRate: e.target.value }))}
                    className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                  />
                </div>
              </div>
              <div className="sm:col-span-3 flex justify-end pt-1">
                <Button type="submit" size="sm" disabled={isCreating}>
                  {isCreating && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
                  {isCreating ? "Creating..." : "Create Loan Product"}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {error && (
        <Card className="border-red-200 bg-red-50/50">
          <CardContent className="p-4 text-xs text-red-700">{error}</CardContent>
        </Card>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {isLoading
          ? [1, 2].map((i) => (
              <div key={i} className="h-48 bg-slate-200 dark:bg-slate-800 rounded-xl animate-pulse" />
            ))
          : products.map((p) => (
              <Card key={p.id}>
                <CardHeader className="pb-3 flex flex-row items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <CardTitle className="text-base">{p.name}</CardTitle>
                      <Badge variant={p.isActive ? "success" : "destructive"} className="text-[10px]">
                        {p.isActive ? "Active" : "Inactive"}
                      </Badge>
                    </div>
                    <CardDescription className="text-xs font-mono mt-0.5">
                      {p.productCode}
                    </CardDescription>
                  </div>
                </CardHeader>
                <CardContent className="space-y-3 text-xs">
                  <p className="text-slate-600 dark:text-slate-400">{p.description}</p>
                  <div className="grid grid-cols-2 gap-2 bg-slate-50 dark:bg-slate-800/60 p-3 rounded-xl">
                    <div>
                      <span className="text-slate-500 block text-[11px]">Amount Range</span>
                      <span className="font-semibold">
                        {formatCurrencyINR(p.minAmount)} – {formatCurrencyINR(p.maxAmount)}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 block text-[11px]">Interest & Tenure</span>
                      <span className="font-semibold">
                        {formatPercentage(p.minInterestRate)}–{formatPercentage(p.maxInterestRate)} • {p.minTenureMonths}–{p.maxTenureMonths}m
                      </span>
                    </div>
                  </div>
                  {p.counts && (
                    <div className="flex flex-wrap gap-2 text-[11px] text-slate-500">
                      <span>{p.counts.rules} Rules</span>
                      <span>• {p.counts.documentRequirements} Doc Requirements</span>
                      <span>• {p.counts.applications} Applications</span>
                    </div>
                  )}
                  <div className="flex items-center justify-between pt-1">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={togglingId === p.id}
                      onClick={() => void handleToggleProduct(p)}
                    >
                      <Power className="h-3.5 w-3.5 mr-1.5" />
                      {p.isActive ? "Deactivate" : "Activate"}
                    </Button>
                    <Link href={`/admin/products/${encodeURIComponent(p.id)}`}>
                      <Button size="sm">
                        <Settings className="h-3.5 w-3.5 mr-1.5" /> Configure Rules & Docs
                      </Button>
                    </Link>
                  </div>
                </CardContent>
              </Card>
            ))}
      </div>
    </div>
  );
}
