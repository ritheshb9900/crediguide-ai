"use client";

import React, { useState, useEffect, useMemo, useRef } from "react";
import Link from "next/link";
import {
  X,
  CheckCircle2,
  FileText,
  Calculator,
  ShieldCheck,
  Info,
  Briefcase,
  Percent,
  Calendar,
  IndianRupee,
  ArrowRight,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  formatCurrencyINR,
  formatCurrencyINRPrecise,
  formatPercentage,
} from "@/lib/utils";
import type {
  CatalogueProduct,
  CatalogueDocumentRequirement,
} from "@/lib/applicant/products";
import { computeProductEmiEstimate } from "@/lib/applicant/client-utils";

interface ProductDetailModalProps {
  product: CatalogueProduct | null;
  onClose: () => void;
}

const DOC_CATEGORY_LABELS: Record<string, string> = {
  IDENTITY_PROOF: "Identity Proof",
  ADDRESS_PROOF: "Address Proof",
  INCOME_PROOF: "Income & Earnings Proof",
  BANK_STATEMENT: "Bank Statements",
  EMPLOYMENT_ID: "Employment & Vintage Proof",
  TAX_RETURN: "Tax Returns",
  COLLATERAL_DEED: "Collateral Documents",
  OTHER: "Other Documents",
};

function formatEmploymentLabel(emp: string): string {
  if (emp === "SALARIED") return "Salaried";
  if (emp === "SELF_EMPLOYED") return "Self-Employed";
  return "All Applicants";
}

export function ProductDetailModal({ product, onClose }: ProductDetailModalProps) {
  if (!product) {
    return null;
  }

  return <ProductDetailModalContent key={product.id} product={product} onClose={onClose} />;
}

function ProductDetailModalContent({
  product,
  onClose,
}: {
  product: CatalogueProduct;
  onClose: () => void;
}) {
  const [selectedDocEmpFilter, setSelectedDocEmpFilter] = useState<
    "ALL_VIEW" | "SALARIED" | "SELF_EMPLOYED"
  >("ALL_VIEW");

  const defaultAmount = Math.min(
    product.maxAmount,
    Math.max(product.minAmount, Math.round((product.minAmount + product.maxAmount) / 4))
  );
  const defaultTenure = Math.min(
    product.maxTenureMonths,
    Math.max(product.minTenureMonths, 36)
  );

  // EMI Estimator inputs initialized safely from product defaults
  const [amountInput, setAmountInput] = useState<string>(String(defaultAmount));
  const [rateInput, setRateInput] = useState<string>(String(product.minInterestRate));
  const [tenureInput, setTenureInput] = useState<string>(String(defaultTenure));
  const modalContainerRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const frame = window.requestAnimationFrame(() => {
      closeButtonRef.current?.focus();
    });

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === "Tab" && modalContainerRef.current) {
        const focusables = Array.from(
          modalContainerRef.current.querySelectorAll<HTMLElement>(
            'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        ).filter((el) => el.offsetParent !== null);

        if (focusables.length === 0) {
          e.preventDefault();
          return;
        }

        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = prevOverflow;
      previousFocusRef.current?.focus();
    };
  }, [onClose]);

  const emiResult = useMemo(() => {
    const amount = Number(amountInput);
    const annualRatePercent = Number(rateInput);
    const tenureMonths = Number(tenureInput);

    return computeProductEmiEstimate({
      amount: amountInput.trim() === "" ? NaN : amount,
      annualRatePercent: rateInput.trim() === "" ? NaN : annualRatePercent,
      tenureMonths: tenureInput.trim() === "" ? NaN : tenureMonths,
      product,
    });
  }, [product, amountInput, rateInput, tenureInput]);

  const groupedDocuments = useMemo(() => {
    const filteredDocs = product.documentRequirements.filter((doc) => {
      if (selectedDocEmpFilter === "ALL_VIEW") return true;
      return (
        doc.employmentType === "ALL" ||
        doc.employmentType === selectedDocEmpFilter
      );
    });

    const groups = new Map<string, CatalogueDocumentRequirement[]>();
    for (const doc of filteredDocs) {
      const category = doc.documentType || "OTHER";
      const list = groups.get(category) || [];
      list.push(doc);
      groups.set(category, list);
    }

    return Array.from(groups.entries()).map(([category, items]) => ({
      category,
      label: DOC_CATEGORY_LABELS[category] || category.replace(/_/g, " "),
      items,
    }));
  }, [product, selectedDocEmpFilter]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-900/60 backdrop-blur-xs"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="product-modal-title"
    >
      <div
        ref={modalContainerRef}
        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-4xl w-full max-h-[90vh] flex flex-col shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex items-start justify-between gap-4 p-5 sm:p-6 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline" className="font-mono text-[11px]">
                {product.productCode}
              </Badge>
              {product.employmentCategories.map((cat) => (
                <Badge key={cat} variant="info" className="text-[10px]">
                  {formatEmploymentLabel(cat)}
                </Badge>
              ))}
            </div>
            <h2
              id="product-modal-title"
              className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white"
            >
              {product.name}
            </h2>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              {product.description}
            </p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            className="inline-flex items-center justify-center min-h-11 min-w-11 p-2 rounded-lg text-slate-500 hover:text-slate-800 hover:bg-slate-200/70 dark:hover:text-white dark:hover:bg-slate-800 transition-colors shrink-0 cursor-pointer"
            aria-label="Close product details"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-6">
          {/* 1. Core Product Terms Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/60">
              <span className="text-[11px] text-slate-500 flex items-center gap-1 mb-1">
                <IndianRupee className="h-3 w-3 text-blue-600" /> Loan Amount
              </span>
              <span className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white block">
                {formatCurrencyINR(product.minAmount)} – {formatCurrencyINR(product.maxAmount)}
              </span>
            </div>

            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/60">
              <span className="text-[11px] text-slate-500 flex items-center gap-1 mb-1">
                <Percent className="h-3 w-3 text-emerald-600" /> Interest Rate
              </span>
              <span className="text-xs sm:text-sm font-bold text-blue-700 dark:text-blue-400 block">
                {formatPercentage(product.minInterestRate)} – {formatPercentage(product.maxInterestRate)} p.a.
              </span>
            </div>

            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/60">
              <span className="text-[11px] text-slate-500 flex items-center gap-1 mb-1">
                <Calendar className="h-3 w-3 text-amber-600" /> Tenure Range
              </span>
              <span className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white block">
                {product.minTenureMonths} – {product.maxTenureMonths} Months
              </span>
            </div>

            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/60">
              <span className="text-[11px] text-slate-500 flex items-center gap-1 mb-1">
                <Briefcase className="h-3 w-3 text-purple-600" /> Processing Fee
              </span>
              <span className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white block">
                {formatPercentage(product.processingFeePercentage)} + GST
              </span>
            </div>
          </div>

          {/* 2. Interactive EMI Estimator */}
          <section
            aria-label="Interactive EMI Estimator"
            className="p-5 rounded-2xl border border-blue-200 dark:border-blue-900/50 bg-blue-50/40 dark:bg-blue-950/20 space-y-4"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="h-8 w-8 rounded-lg bg-blue-600 text-white flex items-center justify-center">
                  <Calculator className="h-4 w-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    Indicative EMI Estimator
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Reducing-balance monthly installment estimate within product parameters.
                  </p>
                </div>
              </div>
              <Badge variant="outline" className="text-[10px] self-start sm:self-center">
                Estimate Only • Non-Binding
              </Badge>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {/* Loan Amount Input */}
              <div className="space-y-1.5">
                <Label htmlFor="emi-amount" className="text-xs">
                  Loan Amount (₹)
                </Label>
                <Input
                  id="emi-amount"
                  type="number"
                  min={product.minAmount}
                  max={product.maxAmount}
                  step={5000}
                  value={amountInput}
                  onChange={(e) => setAmountInput(e.target.value)}
                  hasError={Boolean(emiResult?.errors.amount)}
                />
                <input
                  type="range"
                  aria-label="Loan Amount Slider"
                  min={product.minAmount}
                  max={product.maxAmount}
                  step={5000}
                  value={
                    Number.isFinite(Number(amountInput))
                      ? Math.min(product.maxAmount, Math.max(product.minAmount, Number(amountInput)))
                      : product.minAmount
                  }
                  onChange={(e) => setAmountInput(e.target.value)}
                  className="w-full accent-blue-600 cursor-pointer"
                />
                {emiResult?.errors.amount && (
                  <p className="text-[11px] text-red-600">{emiResult.errors.amount}</p>
                )}
              </div>

              {/* Interest Rate Input */}
              <div className="space-y-1.5">
                <Label htmlFor="emi-rate" className="text-xs">
                  Annual Interest Rate (% p.a.)
                </Label>
                <Input
                  id="emi-rate"
                  type="number"
                  min={product.minInterestRate}
                  max={product.maxInterestRate}
                  step="0.01"
                  value={rateInput}
                  onChange={(e) => setRateInput(e.target.value)}
                  hasError={Boolean(emiResult?.errors.annualRatePercent)}
                />
                <input
                  type="range"
                  aria-label="Interest Rate Slider"
                  min={product.minInterestRate}
                  max={product.maxInterestRate}
                  step="0.01"
                  value={
                    Number.isFinite(Number(rateInput))
                      ? Math.min(
                          product.maxInterestRate,
                          Math.max(product.minInterestRate, Number(rateInput))
                        )
                      : product.minInterestRate
                  }
                  onChange={(e) => setRateInput(e.target.value)}
                  className="w-full accent-blue-600 cursor-pointer"
                />
                {emiResult?.errors.annualRatePercent && (
                  <p className="text-[11px] text-red-600">
                    {emiResult.errors.annualRatePercent}
                  </p>
                )}
              </div>

              {/* Tenure Input */}
              <div className="space-y-1.5">
                <Label htmlFor="emi-tenure" className="text-xs">
                  Tenure (Months)
                </Label>
                <Input
                  id="emi-tenure"
                  type="number"
                  min={product.minTenureMonths}
                  max={product.maxTenureMonths}
                  step={1}
                  value={tenureInput}
                  onChange={(e) => setTenureInput(e.target.value)}
                  hasError={Boolean(emiResult?.errors.tenureMonths)}
                />
                <input
                  type="range"
                  aria-label="Tenure Slider"
                  min={product.minTenureMonths}
                  max={product.maxTenureMonths}
                  step={1}
                  value={
                    Number.isFinite(Number(tenureInput))
                      ? Math.min(
                          product.maxTenureMonths,
                          Math.max(product.minTenureMonths, Math.round(Number(tenureInput)))
                        )
                      : product.minTenureMonths
                  }
                  onChange={(e) => setTenureInput(e.target.value)}
                  className="w-full accent-blue-600 cursor-pointer"
                />
                {emiResult?.errors.tenureMonths && (
                  <p className="text-[11px] text-red-600">{emiResult.errors.tenureMonths}</p>
                )}
              </div>
            </div>

            {/* Calculated Output Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
              <div className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <span className="text-[11px] text-slate-500 block">
                  Estimated Monthly EMI
                </span>
                <span className="text-lg font-bold text-blue-700 dark:text-blue-400">
                  {emiResult?.isValid
                    ? formatCurrencyINRPrecise(emiResult.monthlyEmi)
                    : "—"}
                </span>
              </div>

              <div className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <span className="text-[11px] text-slate-500 block">
                  Total Interest Payable
                </span>
                <span className="text-lg font-bold text-amber-700 dark:text-amber-400">
                  {emiResult?.isValid
                    ? formatCurrencyINR(emiResult.totalInterestPayable)
                    : "—"}
                </span>
              </div>

              <div className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <span className="text-[11px] text-slate-500 block">
                  Total Repayment
                </span>
                <span className="text-lg font-bold text-slate-900 dark:text-white">
                  {emiResult?.isValid
                    ? formatCurrencyINR(emiResult.totalRepayment)
                    : "—"}
                </span>
              </div>
            </div>

            <div className="flex items-start gap-2 text-[11px] text-slate-600 dark:text-slate-400 pt-1">
              <Info className="h-3.5 w-3.5 text-blue-600 shrink-0 mt-0.5" />
              <span>
                <strong>Estimate Disclaimer:</strong> Displayed figures represent an indicative mathematical projection using the reducing-balance formula. Formal eligibility and interest pricing are determined exclusively by the deterministic underwriting engine upon application evaluation.
              </span>
            </div>
          </section>

          {/* 3. Eligibility Criteria */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-emerald-600" />
                Product Eligibility Criteria ({product.eligibilityRules.length})
              </h3>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {product.eligibilityRules.map((rule) => (
                <div
                  key={rule.id}
                  className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/40 space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-900 dark:text-white">
                      {rule.name}
                    </span>
                    <Badge
                      variant={rule.isMandatory ? "secondary" : "outline"}
                      className="text-[10px] shrink-0"
                    >
                      {rule.isMandatory ? "Mandatory" : "Advisory"}
                    </Badge>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                    {rule.description}
                  </p>
                </div>
              ))}
            </div>
          </section>

          {/* 4. Required Documents Grouped by Category */}
          <section className="space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <FileText className="h-4 w-4 text-blue-600" />
                Required Documents Checklist
              </h3>
              <div className="flex items-center gap-1.5 text-[11px]">
                <span className="text-slate-500 mr-1">Filter by employment:</span>
                {(["ALL_VIEW", "SALARIED", "SELF_EMPLOYED"] as const).map((filterKey) => (
                  <button
                    key={filterKey}
                    type="button"
                    onClick={() => setSelectedDocEmpFilter(filterKey)}
                    className={`px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                      selectedDocEmpFilter === filterKey
                        ? "bg-blue-600 text-white"
                        : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
                    }`}
                  >
                    {filterKey === "ALL_VIEW"
                      ? "All"
                      : filterKey === "SALARIED"
                      ? "Salaried"
                      : "Self-Employed"}
                  </button>
                ))}
              </div>
            </div>

            {groupedDocuments.length === 0 ? (
              <p className="text-xs text-slate-500 p-4 rounded-xl border border-dashed border-slate-200 dark:border-slate-800 text-center">
                No specific documents match the selected employment filter.
              </p>
            ) : (
              <div className="space-y-3">
                {groupedDocuments.map((group) => (
                  <div
                    key={group.category}
                    className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2.5"
                  >
                    <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                      {group.label}
                    </h4>
                    <div className="divide-y divide-slate-100 dark:divide-slate-800">
                      {group.items.map((doc) => (
                        <div
                          key={doc.id}
                          className="py-2 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                        >
                          <div className="space-y-0.5">
                            <div className="flex items-center gap-2">
                              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                              <span className="text-xs font-semibold text-slate-900 dark:text-white">
                                {doc.name}
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-500 pl-5">
                              {doc.description}
                            </p>
                          </div>
                          <div className="flex items-center gap-1.5 pl-5 sm:pl-0 shrink-0">
                            <Badge variant="outline" className="text-[10px]">
                              {formatEmploymentLabel(doc.employmentType)}
                            </Badge>
                            {doc.isMandatory && (
                              <Badge variant="warning" className="text-[10px]">
                                Required
                              </Badge>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* Footer */}
        <div className="p-4 sm:px-6 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900 flex flex-wrap items-center justify-between gap-3">
          <span className="text-[11px] text-slate-500">
            Ready to apply? Continue directly to the guided application wizard.
          </span>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={onClose}>
              Close
            </Button>
            <Link href={`/applications/new?product=${encodeURIComponent(product.productCode)}`}>
              <Button size="sm">
                Apply Now <ArrowRight className="h-3.5 w-3.5 ml-1" />
              </Button>
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
