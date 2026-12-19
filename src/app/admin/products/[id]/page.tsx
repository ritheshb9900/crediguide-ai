"use client";

import React, { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ArrowLeft,
  RefreshCw,
  AlertCircle,
  CheckCircle2,
  Plus,
  Trash2,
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

interface AdminRule {
  id: string;
  ruleCode: string;
  name: string;
  description: string;
  category: string;
  operator: string;
  thresholdValue: string;
  weight: number;
  isMandatory: boolean;
  errorMessage: string;
  isActive: boolean;
}

interface AdminDocRequirement {
  id: string;
  documentType: string;
  name: string;
  description: string;
  isMandatory: boolean;
  employmentType: string;
  uploadedDocumentCount: number;
}

interface PolicyHealthSummary {
  isValid: boolean;
  errors: string[];
  duplicateRuleCodes: string[];
  activeRuleCount: number;
  totalActiveWeight: number;
}

interface ProductDetailResponse {
  product: {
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
  };
  policyHealth?: PolicyHealthSummary;
  rules: AdminRule[];
  documentRequirements: AdminDocRequirement[];
}

function useSafeProductId(): string {
  try {
    const p = useParams<{ id?: string }>();
    if (p?.id) return String(p.id);
  } catch {
    // SSR isolated context
  }
  return "";
}

const RULE_CODE_DEFAULT_OPERATORS: Record<string, string> = {
  AGE_RANGE: "BETWEEN",
  MIN_INCOME: "GTE",
  MAX_FOIR: "LTE",
  TENURE_RANGE: "BETWEEN",
  EMPLOYMENT_TYPE: "IN",
  MIN_CREDIT_SCORE: "GTE",
};

const RULE_CODE_ALLOWED_OPERATORS: Record<string, string[]> = {
  AGE_RANGE: ["BETWEEN", "GTE", "LTE", "EQ"],
  MIN_INCOME: ["GTE", "LTE", "EQ", "BETWEEN"],
  MAX_FOIR: ["LTE", "GTE", "EQ", "BETWEEN"],
  TENURE_RANGE: ["BETWEEN", "GTE", "LTE", "EQ"],
  EMPLOYMENT_TYPE: ["IN", "EQ"],
  MIN_CREDIT_SCORE: ["GTE", "LTE", "EQ", "BETWEEN"],
};

export default function AdminProductGovernancePage() {
  const productId = useSafeProductId();
  const [detail, setDetail] = useState<ProductDetailResponse | null>(null);
  const [isLoading, setIsLoading] = useState(() => Boolean(productId));
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const [prodEdit, setProdEdit] = useState({
    name: "",
    description: "",
    minAmount: "",
    maxAmount: "",
    minTenureMonths: "",
    maxTenureMonths: "",
    minInterestRate: "",
    maxInterestRate: "",
    processingFeePercentage: "",
  });
  const [isSavingProduct, setIsSavingProduct] = useState(false);
  const [confirmDeleteDoc, setConfirmDeleteDoc] =
    useState<AdminDocRequirement | null>(null);
  const [deletingDocId, setDeletingDocId] = useState<string | null>(null);

  const [newRule, setNewRule] = useState({
    ruleCode: "MIN_CREDIT_SCORE",
    name: "",
    description: "",
    operator: "GTE",
    thresholdValue: "680",
    weight: "15",
    isMandatory: true,
    errorMessage: "",
  });
  const [isAddingRule, setIsAddingRule] = useState(false);

  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [ruleEdit, setRuleEdit] = useState({
    operator: "GTE",
    thresholdValue: "",
    weight: "15",
    isMandatory: true,
    errorMessage: "",
  });
  const [isSavingRule, setIsSavingRule] = useState(false);

  const [newDoc, setNewDoc] = useState({
    documentType: "INCOME_PROOF",
    name: "",
    description: "",
    isMandatory: true,
    employmentType: "ALL",
  });
  const [isAddingDoc, setIsAddingDoc] = useState(false);

  const reload = useCallback(() => {
    setIsLoading(true);
    setError(null);
    setReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    if (!productId) return;
    let cancelled = false;

    async function load() {
      try {
        const res = await fetch(
          `/api/admin/products/${encodeURIComponent(productId)}`,
          {
            method: "GET",
            headers: { Accept: "application/json" },
            credentials: "include",
          }
        );
        const json = await res.json().catch(() => null);
        if (cancelled) return;
        if (!res.ok || !json?.success) {
          setError(json?.message || "Failed to load product details.");
          return;
        }
        const typed = json as ProductDetailResponse;
        setDetail(typed);
        setProdEdit({
          name: typed.product.name,
          description: typed.product.description,
          minAmount: String(typed.product.minAmount),
          maxAmount: String(typed.product.maxAmount),
          minTenureMonths: String(typed.product.minTenureMonths),
          maxTenureMonths: String(typed.product.maxTenureMonths),
          minInterestRate: String(typed.product.minInterestRate),
          maxInterestRate: String(typed.product.maxInterestRate),
          processingFeePercentage: String(typed.product.processingFeePercentage),
        });
        setError(null);
      } catch (err) {
        if (!cancelled) {
          console.error("[Admin Product Detail] Load error:", err);
          setError("Network error while loading product policies.");
        }
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [productId, reloadKey]);

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!productId || isSavingProduct) return;
    setIsSavingProduct(true);
    setActionError(null);
    setActionSuccess(null);

    try {
      const res = await fetch(
        `/api/admin/products/${encodeURIComponent(productId)}`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          credentials: "include",
          body: JSON.stringify({
            name: prodEdit.name.trim(),
            description: prodEdit.description.trim(),
            minAmount: Number(prodEdit.minAmount),
            maxAmount: Number(prodEdit.maxAmount),
            minTenureMonths: Number(prodEdit.minTenureMonths),
            maxTenureMonths: Number(prodEdit.maxTenureMonths),
            minInterestRate: Number(prodEdit.minInterestRate),
            maxInterestRate: Number(prodEdit.maxInterestRate),
            processingFeePercentage: Number(prodEdit.processingFeePercentage),
          }),
        }
      );
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setActionError(json?.message || "Failed to update loan product.");
        return;
      }
      setActionSuccess("Product parameters updated cleanly.");
      reload();
    } catch (err) {
      console.error("[Admin Product Save] Error:", err);
      setActionError("Network error while saving product.");
    } finally {
      setIsSavingProduct(false);
    }
  };

  const handleAddRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!productId || isAddingRule) return;
    setIsAddingRule(true);
    setActionError(null);
    setActionSuccess(null);

    try {
      const res = await fetch(
        `/api/admin/products/${encodeURIComponent(productId)}/rules`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          credentials: "include",
          body: JSON.stringify({
            ruleCode: newRule.ruleCode,
            name: newRule.name.trim(),
            description: newRule.description.trim(),
            operator: newRule.operator,
            thresholdValue: newRule.thresholdValue.trim(),
            weight: Number(newRule.weight),
            isMandatory: newRule.isMandatory,
            errorMessage: newRule.errorMessage.trim(),
            isActive: true,
          }),
        }
      );
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setActionError(json?.message || "Failed to create eligibility rule.");
        return;
      }
      setActionSuccess(`Rule ${json.rule.ruleCode} added.`);
      setNewRule({
        ruleCode: "MIN_CREDIT_SCORE",
        name: "",
        description: "",
        operator: "GTE",
        thresholdValue: "680",
        weight: "15",
        isMandatory: true,
        errorMessage: "",
      });
      reload();
    } catch (err) {
      console.error("[Admin Rule Create] Error:", err);
      setActionError("Network error while adding eligibility rule.");
    } finally {
      setIsAddingRule(false);
    }
  };

  const handleStartEditRule = (rule: AdminRule) => {
    setEditingRuleId(rule.id);
    setRuleEdit({
      operator: rule.operator,
      thresholdValue: rule.thresholdValue,
      weight: String(rule.weight),
      isMandatory: rule.isMandatory,
      errorMessage: rule.errorMessage,
    });
  };

  const handleSaveRuleEdit = async (rule: AdminRule) => {
    if (isSavingRule) return;
    setIsSavingRule(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = await fetch(`/api/admin/rules/${encodeURIComponent(rule.id)}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        credentials: "include",
        body: JSON.stringify({
          operator: ruleEdit.operator,
          thresholdValue: ruleEdit.thresholdValue.trim(),
          weight: Number(ruleEdit.weight),
          isMandatory: ruleEdit.isMandatory,
          errorMessage: ruleEdit.errorMessage.trim(),
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setActionError(json?.message || "Failed to update eligibility rule.");
        return;
      }
      setEditingRuleId(null);
      setActionSuccess(`Rule ${rule.name} updated.`);
      reload();
    } catch (err) {
      console.error("[Admin Rule Edit] Error:", err);
      setActionError("Network error while saving rule changes.");
    } finally {
      setIsSavingRule(false);
    }
  };

  const handleToggleRule = async (rule: AdminRule) => {
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = await fetch(`/api/admin/rules/${encodeURIComponent(rule.id)}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        credentials: "include",
        body: JSON.stringify({ isActive: !rule.isActive }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setActionError(json?.message || "Failed to update eligibility rule.");
        return;
      }
      setActionSuccess(`Rule ${rule.name} updated.`);
      reload();
    } catch (err) {
      console.error("[Admin Rule Toggle] Error:", err);
      setActionError("Network error while updating rule.");
    }
  };

  const handleAddDocumentRequirement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!productId || isAddingDoc) return;
    setIsAddingDoc(true);
    setActionError(null);
    setActionSuccess(null);

    try {
      const res = await fetch(
        `/api/admin/products/${encodeURIComponent(productId)}/documents`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          credentials: "include",
          body: JSON.stringify(newDoc),
        }
      );
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setActionError(json?.message || "Failed to add document requirement.");
        return;
      }
      setActionSuccess(`Document requirement "${json.requirement.name}" added.`);
      setNewDoc({
        documentType: "INCOME_PROOF",
        name: "",
        description: "",
        isMandatory: true,
        employmentType: "ALL",
      });
      reload();
    } catch (err) {
      console.error("[Admin Doc Req Add] Error:", err);
      setActionError("Network error while adding document requirement.");
    } finally {
      setIsAddingDoc(false);
    }
  };

  const handleDeleteDocumentRequirement = async (reqId: string) => {
    if (deletingDocId) return;
    setDeletingDocId(reqId);
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = await fetch(
        `/api/admin/document-requirements/${encodeURIComponent(reqId)}`,
        {
          method: "DELETE",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          credentials: "include",
        }
      );
      const json = await res.json().catch(() => null);
      setConfirmDeleteDoc(null);
      if (!res.ok || !json?.success) {
        setActionError(json?.message || "Failed to delete document requirement.");
        return;
      }
      setActionSuccess("Unused document requirement deleted.");
      reload();
    } catch (err) {
      console.error("[Admin Doc Req Delete] Error:", err);
      setConfirmDeleteDoc(null);
      setActionError("Network error while deleting document requirement.");
    } finally {
      setDeletingDocId(null);
    }
  };

  if (isLoading) {
    return (
      <div className="space-y-6 max-w-6xl mx-auto">
        <div className="h-24 bg-slate-200 dark:bg-slate-800 rounded-2xl animate-pulse" />
        <div className="h-64 bg-slate-200 dark:bg-slate-800 rounded-xl animate-pulse" />
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="max-w-3xl mx-auto space-y-4">
        <Link href="/admin/products" className="text-xs text-slate-600 inline-flex items-center gap-1">
          <ArrowLeft className="h-3.5 w-3.5" /> Back to Products
        </Link>
        <Card className="border-red-200 bg-red-50/50">
          <CardContent className="p-6 text-center space-y-3">
            <h1 className="text-base font-semibold text-red-900">Product Unavailable</h1>
            <p className="text-xs text-red-700">{error || "Product not found."}</p>
            <Button size="sm" variant="outline" onClick={reload}>
              <RefreshCw className="h-3.5 w-3.5 mr-1.5" /> Retry
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-1">
          <Link href="/admin/products" className="inline-flex items-center min-h-11 md:min-h-0 text-xs font-medium text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white gap-1.5">
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" /> Back to Loan Products
          </Link>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
            Product &amp; Policy Governance: {detail.product.name}
          </h1>
        </div>
        <Button size="sm" variant="outline" onClick={reload} className="min-h-11 sm:min-h-8 self-start sm:self-auto">
          <RefreshCw className="h-3.5 w-3.5 mr-1.5" aria-hidden="true" /> Refresh
        </Button>
      </div>

      {actionSuccess && (
        <div role="status" className="flex items-center gap-2.5 p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-sm">
          <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
          <span>{actionSuccess}</span>
        </div>
      )}

      {actionError && (
        <div role="alert" className="flex items-center gap-2.5 p-4 rounded-xl bg-red-50 border border-red-200 text-red-900 text-sm">
          <AlertCircle className="h-4 w-4 text-red-600 shrink-0" />
          <span>{actionError}</span>
        </div>
      )}

      {/* Product Parameters Editor */}
      <Card>
        <CardHeader className="pb-3 flex flex-row items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <CardTitle className="text-base">{detail.product.name}</CardTitle>
              <Badge variant="outline" className="font-mono text-[10px]">
                {detail.product.productCode}
              </Badge>
              <Badge variant={detail.product.isActive ? "success" : "destructive"}>
                {detail.product.isActive ? "Active" : "Inactive"}
              </Badge>
            </div>
            <CardDescription className="text-xs">
              Edit financial boundaries and interest bands. Existing submitted applications and assessments preserve their original snapshots.
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSaveProduct} className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="sm:col-span-2 space-y-1">
              <Label htmlFor="edit-prod-name" className="text-xs">Product Name</Label>
              <input
                id="edit-prod-name"
                required
                value={prodEdit.name}
                onChange={(e) => setProdEdit((p) => ({ ...p, name: e.target.value }))}
                className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="edit-prod-fee" className="text-xs">Processing Fee (%)</Label>
              <input
                id="edit-prod-fee"
                type="number"
                step="0.01"
                required
                value={prodEdit.processingFeePercentage}
                onChange={(e) => setProdEdit((p) => ({ ...p, processingFeePercentage: e.target.value }))}
                className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            <div className="sm:col-span-3 space-y-1">
              <Label htmlFor="edit-prod-desc" className="text-xs">Description</Label>
              <input
                id="edit-prod-desc"
                required
                value={prodEdit.description}
                onChange={(e) => setProdEdit((p) => ({ ...p, description: e.target.value }))}
                className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="edit-prod-min-amount" className="text-xs">Min Amount</Label>
              <input
                id="edit-prod-min-amount"
                type="number"
                required
                value={prodEdit.minAmount}
                onChange={(e) => setProdEdit((p) => ({ ...p, minAmount: e.target.value }))}
                className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="edit-prod-max-amount" className="text-xs">Max Amount</Label>
              <input
                id="edit-prod-max-amount"
                type="number"
                required
                value={prodEdit.maxAmount}
                onChange={(e) => setProdEdit((p) => ({ ...p, maxAmount: e.target.value }))}
                className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label htmlFor="edit-prod-min-tenure" className="text-xs">Min Tenure</Label>
                <input
                  id="edit-prod-min-tenure"
                  type="number"
                  required
                  value={prodEdit.minTenureMonths}
                  onChange={(e) => setProdEdit((p) => ({ ...p, minTenureMonths: e.target.value }))}
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="edit-prod-max-tenure" className="text-xs">Max Tenure</Label>
                <input
                  id="edit-prod-max-tenure"
                  type="number"
                  required
                  value={prodEdit.maxTenureMonths}
                  onChange={(e) => setProdEdit((p) => ({ ...p, maxTenureMonths: e.target.value }))}
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
            </div>
            <div className="space-y-1">
              <Label htmlFor="edit-prod-min-rate" className="text-xs">Min Interest Rate (%)</Label>
              <input
                id="edit-prod-min-rate"
                type="number"
                step="0.01"
                required
                value={prodEdit.minInterestRate}
                onChange={(e) => setProdEdit((p) => ({ ...p, minInterestRate: e.target.value }))}
                className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="edit-prod-max-rate" className="text-xs">Max Interest Rate (%)</Label>
              <input
                id="edit-prod-max-rate"
                type="number"
                step="0.01"
                required
                value={prodEdit.maxInterestRate}
                onChange={(e) => setProdEdit((p) => ({ ...p, maxInterestRate: e.target.value }))}
                className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            <div className="flex items-end justify-end">
              <Button type="submit" size="sm" disabled={isSavingProduct}>
                {isSavingProduct && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}
                Save Product Parameters
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {/* Eligibility Rules Governance */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-base">Eligibility Rules ({detail.rules.length})</CardTitle>
              <CardDescription className="text-xs">
                Engine-validated rules controlling live deterministic underwriting and weighted risk scoring.
              </CardDescription>
            </div>
            {detail.policyHealth && (
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={detail.policyHealth.isValid ? "success" : "destructive"} className="text-[10px]">
                  {detail.policyHealth.isValid ? "Policy Valid" : "Policy Conflict / Invalid"}
                </Badge>
                <Badge variant="outline" className="text-[10px]">
                  {detail.policyHealth.activeRuleCount} Active • Total Wt: {detail.policyHealth.totalActiveWeight}
                </Badge>
              </div>
            )}
          </div>
          {detail.policyHealth && !detail.policyHealth.isValid && (
            <div className="mt-2 rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-800 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
              {detail.policyHealth.errors.join(" ")}
            </div>
          )}
        </CardHeader>
        <CardContent className="space-y-4 text-xs">
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {detail.rules.map((r) => (
              <div key={r.id} className="py-3 first:pt-0 space-y-2.5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-slate-900 dark:text-white">{r.name}</span>
                      <Badge variant="outline" className="font-mono text-[10px]">
                        {r.ruleCode} ({r.operator} {r.thresholdValue})
                      </Badge>
                      <Badge variant={r.isMandatory ? "info" : "secondary"} className="text-[10px]">
                        {r.isMandatory ? "Mandatory" : "Optional"}
                      </Badge>
                      <Badge variant="outline" className="text-[10px]">
                        Wt {r.weight}
                      </Badge>
                      <Badge variant={r.isActive ? "success" : "secondary"} className="text-[10px]">
                        {r.isActive ? "Active" : "Inactive"}
                      </Badge>
                    </div>
                    <p className="text-[11px] text-slate-500">
                      {r.description} • Failure msg: &ldquo;{r.errorMessage}&rdquo;
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="min-h-10 sm:min-h-0 sm:h-7 text-[11px]"
                      onClick={() =>
                        editingRuleId === r.id ? setEditingRuleId(null) : handleStartEditRule(r)
                      }
                    >
                      {editingRuleId === r.id ? "Cancel" : "Edit"}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="min-h-10 sm:min-h-0 sm:h-7 text-[11px]"
                      onClick={() => void handleToggleRule(r)}
                    >
                      {r.isActive ? "Deactivate" : "Activate"}
                    </Button>
                  </div>
                </div>

                {editingRuleId === r.id && (
                  <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 grid grid-cols-1 sm:grid-cols-4 gap-2.5">
                    <div className="space-y-1">
                      <Label className="text-[11px]">Operator</Label>
                      <select
                        value={ruleEdit.operator}
                        onChange={(e) => setRuleEdit((p) => ({ ...p, operator: e.target.value }))}
                        className="flex h-8 w-full rounded-md border border-slate-300 bg-white px-2 text-xs dark:border-slate-700 dark:bg-slate-900"
                      >
                        {(RULE_CODE_ALLOWED_OPERATORS[r.ruleCode] ?? ["GTE"]).map((op) => (
                          <option key={op} value={op}>{op}</option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-1">
                      <Label className="text-[11px]">Threshold</Label>
                      <input
                        value={ruleEdit.thresholdValue}
                        onChange={(e) => setRuleEdit((p) => ({ ...p, thresholdValue: e.target.value }))}
                        className="flex h-8 w-full rounded-md border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-[11px]">Risk Weight (0–100)</Label>
                      <input
                        type="number"
                        min={0}
                        max={100}
                        value={ruleEdit.weight}
                        onChange={(e) => setRuleEdit((p) => ({ ...p, weight: e.target.value }))}
                        className="flex h-8 w-full rounded-md border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                      />
                    </div>
                    <div className="space-y-1 flex flex-col justify-end">
                      <label className="flex items-center gap-2 text-[11px] h-8 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={ruleEdit.isMandatory}
                          onChange={(e) => setRuleEdit((p) => ({ ...p, isMandatory: e.target.checked }))}
                          className="h-3.5 w-3.5 accent-blue-600"
                        />
                        Mandatory Rule
                      </label>
                    </div>
                    <div className="sm:col-span-3 space-y-1">
                      <Label className="text-[11px]">Failure Error Message</Label>
                      <input
                        value={ruleEdit.errorMessage}
                        onChange={(e) => setRuleEdit((p) => ({ ...p, errorMessage: e.target.value }))}
                        className="flex h-8 w-full rounded-md border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                      />
                    </div>
                    <div className="flex items-end justify-end">
                      <Button
                        type="button"
                        size="sm"
                        disabled={isSavingRule}
                        onClick={() => void handleSaveRuleEdit(r)}
                      >
                        {isSavingRule && <Loader2 className="h-3 w-3 mr-1 animate-spin" />}
                        Save Rule
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>

          <form onSubmit={handleAddRule} className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-4 gap-3">
            <div className="space-y-1">
              <Label htmlFor="rule-code" className="text-xs">Rule Code</Label>
              <select
                id="rule-code"
                value={newRule.ruleCode}
                onChange={(e) => {
                  const code = e.target.value;
                  setNewRule((p) => ({
                    ...p,
                    ruleCode: code,
                    operator: RULE_CODE_DEFAULT_OPERATORS[code] ?? "GTE",
                  }));
                }}
                className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-900"
              >
                {Object.keys(RULE_CODE_DEFAULT_OPERATORS).map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="rule-operator" className="text-xs">Operator</Label>
              <select
                id="rule-operator"
                value={newRule.operator}
                onChange={(e) => setNewRule((p) => ({ ...p, operator: e.target.value }))}
                className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-900"
              >
                {(RULE_CODE_ALLOWED_OPERATORS[newRule.ruleCode] ?? ["GTE"]).map((op) => (
                  <option key={op} value={op}>{op}</option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="rule-name" className="text-xs">Rule Name *</Label>
              <input
                id="rule-name"
                required
                minLength={3}
                value={newRule.name}
                onChange={(e) => setNewRule((p) => ({ ...p, name: e.target.value }))}
                className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="rule-threshold" className="text-xs">Threshold *</Label>
              <input
                id="rule-threshold"
                required
                value={newRule.thresholdValue}
                onChange={(e) => setNewRule((p) => ({ ...p, thresholdValue: e.target.value }))}
                className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="rule-weight" className="text-xs">Risk Weight (0–100)</Label>
              <input
                id="rule-weight"
                type="number"
                min={0}
                max={100}
                required
                value={newRule.weight}
                onChange={(e) => setNewRule((p) => ({ ...p, weight: e.target.value }))}
                className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            <div className="flex items-end pb-2">
              <label className="flex items-center gap-2 text-xs cursor-pointer">
                <input
                  id="rule-mandatory"
                  type="checkbox"
                  checked={newRule.isMandatory}
                  onChange={(e) => setNewRule((p) => ({ ...p, isMandatory: e.target.checked }))}
                  className="h-4 w-4 accent-blue-600"
                />
                Mandatory Rule
              </label>
            </div>
            <div className="sm:col-span-2 space-y-1">
              <Label htmlFor="rule-desc" className="text-xs">Description *</Label>
              <input
                id="rule-desc"
                required
                minLength={5}
                value={newRule.description}
                onChange={(e) => setNewRule((p) => ({ ...p, description: e.target.value }))}
                className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            <div className="sm:col-span-3 space-y-1">
              <Label htmlFor="rule-err" className="text-xs">Failure Message *</Label>
              <input
                id="rule-err"
                required
                minLength={5}
                value={newRule.errorMessage}
                onChange={(e) => setNewRule((p) => ({ ...p, errorMessage: e.target.value }))}
                className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            <div className="flex items-end justify-end">
              <Button type="submit" size="sm" disabled={isAddingRule}>
                <Plus className="h-3.5 w-3.5 mr-1" /> Add Eligibility Rule
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {/* Document Requirements Governance */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">
            Document Requirements ({detail.documentRequirements.length})
          </CardTitle>
          <CardDescription className="text-xs">
            Requirements referenced by uploaded applicant documents cannot be deleted (409 REQUIREMENT_IN_USE).
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 text-xs">
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {detail.documentRequirements.map((d) => (
              <div key={d.id} className="py-3 first:pt-0 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-slate-900 dark:text-white">{d.name}</span>
                    <Badge variant="outline" className="text-[10px]">{d.documentType}</Badge>
                    <Badge variant="secondary" className="text-[10px]">{d.employmentType}</Badge>
                    {d.isMandatory && <Badge variant="info" className="text-[10px]">Mandatory</Badge>}
                  </div>
                  <p className="text-[11px] text-slate-500">
                    {d.description} • Referenced by {d.uploadedDocumentCount} document(s)
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="min-h-10 sm:min-h-0 sm:h-7 text-[11px] text-red-600 border-red-200 hover:bg-red-50 shrink-0"
                  disabled={d.uploadedDocumentCount > 0 || deletingDocId === d.id}
                  onClick={() => setConfirmDeleteDoc(d)}
                >
                  <Trash2 className="h-3 w-3 mr-1" aria-hidden="true" /> Delete
                </Button>
              </div>
            ))}
          </div>

          <form onSubmit={handleAddDocumentRequirement} className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-4 gap-3">
            <div className="space-y-1">
              <Label htmlFor="doc-type" className="text-xs">Document Type</Label>
              <select
                id="doc-type"
                value={newDoc.documentType}
                onChange={(e) => setNewDoc((p) => ({ ...p, documentType: e.target.value }))}
                className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-900"
              >
                <option value="IDENTITY_PROOF">IDENTITY_PROOF</option>
                <option value="ADDRESS_PROOF">ADDRESS_PROOF</option>
                <option value="INCOME_PROOF">INCOME_PROOF</option>
                <option value="BANK_STATEMENT">BANK_STATEMENT</option>
                <option value="EMPLOYMENT_ID">EMPLOYMENT_ID</option>
                <option value="TAX_RETURN">TAX_RETURN</option>
                <option value="COLLATERAL_DEED">COLLATERAL_DEED</option>
                <option value="OTHER">OTHER</option>
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="doc-emp" className="text-xs">Employment</Label>
              <select
                id="doc-emp"
                value={newDoc.employmentType}
                onChange={(e) => setNewDoc((p) => ({ ...p, employmentType: e.target.value }))}
                className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-900"
              >
                <option value="ALL">ALL</option>
                <option value="SALARIED">SALARIED</option>
                <option value="SELF_EMPLOYED">SELF_EMPLOYED</option>
              </select>
            </div>
            <div className="sm:col-span-2 space-y-1">
              <Label htmlFor="doc-name" className="text-xs">Requirement Name *</Label>
              <input
                id="doc-name"
                required
                minLength={3}
                value={newDoc.name}
                onChange={(e) => setNewDoc((p) => ({ ...p, name: e.target.value }))}
                className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            <div className="sm:col-span-3 space-y-1">
              <Label htmlFor="doc-desc" className="text-xs">Description *</Label>
              <input
                id="doc-desc"
                required
                minLength={5}
                value={newDoc.description}
                onChange={(e) => setNewDoc((p) => ({ ...p, description: e.target.value }))}
                className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            <div className="flex items-end justify-end">
              <Button type="submit" size="sm" disabled={isAddingDoc} className="w-full sm:w-auto">
                <Plus className="h-3.5 w-3.5 mr-1" /> Add Requirement
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <ConfirmDialog
        open={Boolean(confirmDeleteDoc)}
        title="Delete Document Requirement?"
        description={
          confirmDeleteDoc
            ? `Permanently delete requirement "${confirmDeleteDoc.name}" (${confirmDeleteDoc.documentType}) from ${detail.product.name}? Applicants starting new drafts for this product will no longer be prompted to upload this requirement.`
            : ""
        }
        confirmLabel="Delete Requirement"
        cancelLabel="Cancel"
        variant="destructive"
        isPending={Boolean(
          confirmDeleteDoc && deletingDocId === confirmDeleteDoc.id
        )}
        onCancel={() => {
          if (!deletingDocId) {
            setConfirmDeleteDoc(null);
          }
        }}
        onConfirm={() => {
          if (confirmDeleteDoc) {
            void handleDeleteDocumentRequirement(confirmDeleteDoc.id);
          }
        }}
      />
    </div>
  );
}
