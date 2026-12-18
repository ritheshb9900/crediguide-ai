"use client";

import React, { useEffect, useState, useMemo } from "react";
import Link from "next/link";
import {
  Briefcase,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  SlidersHorizontal,
  ArrowRight,
  FileText,
  ShieldCheck,
  SearchX,
} from "lucide-react";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardFooter,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatCurrencyINR, formatPercentage } from "@/lib/utils";
import { CatalogueProduct } from "@/lib/applicant/products";
import { ProductDetailModal } from "@/components/applicant/product-detail-modal";

type EmploymentFilter = "ALL" | "SALARIED" | "SELF_EMPLOYED";

export default function ApplicantProductsPage() {
  const [products, setProducts] = useState<CatalogueProduct[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);

  const [employmentFilter, setEmploymentFilter] = useState<EmploymentFilter>("ALL");
  const [targetAmountInput, setTargetAmountInput] = useState<string>("");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [selectedProduct, setSelectedProduct] = useState<CatalogueProduct | null>(null);

  useEffect(() => {
    let isCancelled = false;

    async function fetchProducts() {
      try {
        const res = await fetch("/api/applicant/products", {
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
            setError("Access forbidden. This catalogue is reserved for loan applicants.");
            return;
          }
          setError(json?.message || "Failed to load loan product catalogue.");
          return;
        }

        setProducts(Array.isArray(json.products) ? json.products : []);
        setError(null);
      } catch (err) {
        if (!isCancelled) {
          console.error("[Products Catalogue] Fetch error:", err);
          setError("Network error while fetching loan products. Please try again.");
        }
      } finally {
        if (!isCancelled) {
          setIsLoading(false);
        }
      }
    }

    void fetchProducts();

    return () => {
      isCancelled = true;
    };
  }, [retryCount]);

  const filteredProducts = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const targetAmount =
      targetAmountInput.trim() !== "" ? Number(targetAmountInput.trim()) : null;

    return products.filter((product) => {
      if (
        employmentFilter !== "ALL" &&
        !product.employmentCategories.includes(employmentFilter)
      ) {
        return false;
      }

      if (
        targetAmount !== null &&
        Number.isFinite(targetAmount) &&
        targetAmount > 0 &&
        (product.minAmount > targetAmount || product.maxAmount < targetAmount)
      ) {
        return false;
      }

      if (query) {
        const haystack =
          `${product.name} ${product.productCode} ${product.description}`.toLowerCase();
        if (!haystack.includes(query)) {
          return false;
        }
      }

      return true;
    });
  }, [products, employmentFilter, targetAmountInput, searchQuery]);

  const clearFilters = () => {
    setEmploymentFilter("ALL");
    setTargetAmountInput("");
    setSearchQuery("");
  };

  const hasActiveFilters =
    employmentFilter !== "ALL" ||
    targetAmountInput.trim() !== "" ||
    searchQuery.trim() !== "";

  if (isLoading) {
    return (
      <div className="space-y-6" role="status" aria-label="Loading loan products">
        <div className="h-24 bg-slate-200 dark:bg-slate-800 rounded-2xl animate-pulse" />
        <div className="h-16 bg-slate-200 dark:bg-slate-800 rounded-xl animate-pulse" />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-72 bg-slate-200 dark:bg-slate-800 rounded-xl animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <Card className="border-red-200 bg-red-50/50 dark:border-red-900/50 dark:bg-red-950/20">
        <CardContent className="p-6 text-center space-y-4">
          <div className="h-12 w-12 rounded-full bg-red-100 dark:bg-red-900/40 text-red-600 flex items-center justify-center mx-auto">
            <AlertCircle className="h-6 w-6" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-red-900 dark:text-red-200">
              Unable to Load Loan Catalogue
            </h2>
            <p className="text-sm text-red-700 dark:text-red-300 mt-1">{error}</p>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setIsLoading(true);
              setRetryCount((c) => c + 1);
            }}
          >
            <RefreshCw className="h-3.5 w-3.5 mr-1.5" /> Retry
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      {/* Page Banner */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 p-6 rounded-2xl bg-gradient-to-r from-blue-900 via-indigo-900 to-slate-900 text-white shadow-sm">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
              Loan Product Catalogue
            </h1>
            <Badge variant="success" className="text-[10px] uppercase">
              {products.length} Active Products
            </Badge>
          </div>
          <p className="text-xs sm:text-sm text-slate-300 max-w-2xl leading-relaxed">
            Explore transparent lending products backed by live institutional policy rules, inspect required documentation, and estimate monthly installments.
          </p>
        </div>
      </div>

      {/* Filters Bar */}
      <Card>
        <CardContent className="p-4 sm:p-5">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300 mb-3">
            <SlidersHorizontal className="h-3.5 w-3.5 text-blue-600" />
            Filter Loan Products
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
            <div className="space-y-1.5">
              <Label htmlFor="filter-employment" className="text-xs">
                Employment Category
              </Label>
              <select
                id="filter-employment"
                value={employmentFilter}
                onChange={(e) => setEmploymentFilter(e.target.value as EmploymentFilter)}
                className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              >
                <option value="ALL">All Employment Types</option>
                <option value="SALARIED">Salaried</option>
                <option value="SELF_EMPLOYED">Self-Employed / Business</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="filter-amount" className="text-xs">
                Target Loan Amount (₹)
              </Label>
              <Input
                id="filter-amount"
                type="number"
                min={1000}
                step={10000}
                placeholder="e.g. 500000"
                value={targetAmountInput}
                onChange={(e) => setTargetAmountInput(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="filter-search" className="text-xs">
                Search Name or Feature
              </Label>
              <div className="flex gap-2">
                <Input
                  id="filter-search"
                  placeholder="e.g. Prime, Express, Growth"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                {hasActiveFilters && (
                  <Button
                    type="button"
                    variant="outline"
                    size="default"
                    onClick={clearFilters}
                    className="shrink-0"
                  >
                    Reset
                  </Button>
                )}
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Catalogue Grid / Empty State */}
      {filteredProducts.length === 0 ? (
        <Card>
          <CardContent className="p-12 text-center space-y-4">
            <div className="h-14 w-14 rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-400 flex items-center justify-center mx-auto">
              <SearchX className="h-7 w-7" />
            </div>
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                No Matching Loan Products
              </h2>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                No active loan products match your selected employment category or target loan amount criteria.
              </p>
            </div>
            {hasActiveFilters && (
              <Button variant="outline" size="sm" onClick={clearFilters}>
                Clear Filters
              </Button>
            )}
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {filteredProducts.map((product) => (
            <Card
              key={product.id}
              className="flex flex-col justify-between hover:border-blue-300 dark:hover:border-blue-800 transition-all"
            >
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between gap-2 mb-2">
                  <Badge variant="outline" className="font-mono text-[11px]">
                    {product.productCode}
                  </Badge>
                  <div className="flex flex-wrap gap-1.5">
                    {product.employmentCategories.map((cat) => (
                      <Badge key={cat} variant="info" className="text-[10px]">
                        {cat === "SALARIED" ? "Salaried" : "Self-Employed"}
                      </Badge>
                    ))}
                  </div>
                </div>
                <CardTitle className="text-base sm:text-lg text-slate-900 dark:text-white flex items-center gap-2">
                  <Briefcase className="h-4 w-4 text-blue-600 shrink-0" />
                  <span>{product.name}</span>
                </CardTitle>
                <CardDescription className="text-xs leading-relaxed pt-1">
                  {product.description}
                </CardDescription>
              </CardHeader>

              <CardContent className="space-y-4 pb-4">
                <div className="grid grid-cols-2 gap-3 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-700/60 text-xs">
                  <div>
                    <span className="text-slate-500 block">Loan Amount</span>
                    <span className="font-semibold text-slate-900 dark:text-white">
                      {formatCurrencyINR(product.minAmount)} – {formatCurrencyINR(product.maxAmount)}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Interest Rate</span>
                    <span className="font-semibold text-blue-600 dark:text-blue-400">
                      {formatPercentage(product.minInterestRate)} – {formatPercentage(product.maxInterestRate)} p.a.
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Tenure Range</span>
                    <span className="font-semibold text-slate-900 dark:text-white">
                      {product.minTenureMonths} – {product.maxTenureMonths} Months
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Processing Fee</span>
                    <span className="font-semibold text-slate-900 dark:text-white">
                      {formatPercentage(product.processingFeePercentage)} + GST
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-600 dark:text-slate-400">
                  <span className="inline-flex items-center gap-1">
                    <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                    {product.eligibilityRules.length} Policy Criteria
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <FileText className="h-3.5 w-3.5 text-blue-600" />
                    {product.documentRequirements.length} Document Requirements
                  </span>
                  <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-medium">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    EMI Calculator Available
                  </span>
                </div>
              </CardContent>

              <CardFooter className="pt-0 flex flex-col sm:flex-row gap-2">
                <Button
                  type="button"
                  variant="outline"
                  className="w-full sm:flex-1"
                  onClick={() => setSelectedProduct(product)}
                >
                  Details & EMI
                </Button>
                <Link
                  href={`/applications/new?product=${encodeURIComponent(product.productCode)}`}
                  className="w-full sm:flex-1"
                >
                  <Button type="button" className="w-full">
                    Apply Now
                    <ArrowRight className="h-4 w-4 ml-1.5" />
                  </Button>
                </Link>
              </CardFooter>
            </Card>
          ))}
        </div>
      )}

      {/* Product Detail Modal */}
      <ProductDetailModal
        product={selectedProduct}
        onClose={() => setSelectedProduct(null)}
      />
    </div>
  );
}
