"use client";

import React, { Suspense, useEffect, useState, useMemo, useCallback } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Briefcase,
  User,
  FileText,
  CheckCircle2,
  XCircle,
  AlertCircle,
  ArrowRight,
  ArrowLeft,
  Upload,
  Trash2,
  Sparkles,
  Save,
  Send,
  RefreshCw,
  Info,
  Loader2,
  Calculator,
  ExternalLink,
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  formatCurrencyINR,
  formatCurrencyINRPrecise,
  formatPercentage,
} from "@/lib/utils";
import type { CatalogueProduct } from "@/lib/applicant/products";
import {
  computeProductEmiEstimate,
  isDocumentRequirementApplicable,
} from "@/lib/applicant/client-utils";
import { formatFileSize } from "@/components/applicant/application-status-badge";

interface ApplicantProfileData {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  dateOfBirth: string | null;
  age: number | null;
  employmentType: string;
  employerName: string | null;
  workExperienceYears: number | null;
  monthlyNetIncome: number;
  existingMonthlyEmi: number;
  creditScore: number | null;
  city: string | null;
  state: string | null;
  pincode: string | null;
  residenceType: string | null;
  profileCompletion: {
    percentage: number;
    isComplete: boolean;
    completedFields: number;
    totalFields: number;
    missingFields: string[];
  };
}

interface UploadedDocItem {
  id: string;
  requirementId: string | null;
  category: string;
  originalFileName: string;
  mimeType: string;
  fileSizeBytes: number;
  verificationStatus: string;
  uploadedAt: string;
}

interface PreviewResultData {
  isPreview: boolean;
  isFormalApproval: boolean;
  status: string;
  financialMetrics: {
    proposedMonthlyEmi: number;
    existingFoirPercentage: number;
    totalFoirPercentage: number;
    maxEligibleAmount: number;
    indicativeInterestRate: number;
  };
  criteria: Array<{
    criterion: string;
    applicantValue: string;
    requiredValue: string;
    status: "PASS" | "FAIL";
    explanation: string;
    isMandatory?: boolean;
  }>;
  optionalRuleFailures?: string[];
  reasons: string[];
  disclaimer: string;
}

const WIZARD_STEPS = [
  { step: 1, label: "Loan Selection", icon: Briefcase },
  { step: 2, label: "Applicant Info", icon: User },
  { step: 3, label: "Documents", icon: FileText },
  { step: 4, label: "Review & Submit", icon: CheckCircle2 },
] as const;

const PURPOSE_SUGGESTIONS = [
  "Home Renovation",
  "Debt Consolidation",
  "Medical Emergency",
  "Higher Education",
  "Business Expansion",
  "Family / Wedding",
];

function useSafeRouter() {
  try {
    return useRouter();
  } catch {
    return null;
  }
}

function useSafeSearchParams() {
  try {
    return useSearchParams();
  } catch {
    return null;
  }
}

function NewApplicationWizardContent() {
  const router = useSafeRouter();
  const searchParams = useSafeSearchParams();
  const preselectedProductCode = searchParams?.get("product")?.trim() || "";
  const resumeDraftId = searchParams?.get("draftId")?.trim() || "";

  const [currentStep, setCurrentStep] = useState<1 | 2 | 3 | 4>(1);
  const [products, setProducts] = useState<CatalogueProduct[]>([]);
  const [profile, setProfile] = useState<ApplicantProfileData | null>(null);
  const [isInitialLoading, setIsInitialLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);

  // Draft State
  const [draftId, setDraftId] = useState<string | null>(null);
  const [applicationNumber, setApplicationNumber] = useState<string | null>(null);
  const [selectedProductCode, setSelectedProductCode] = useState<string>("");
  const [requestedAmountInput, setRequestedAmountInput] = useState<string>("");
  const [requestedTenureInput, setRequestedTenureInput] = useState<string>("");
  const [purposeInput, setPurposeInput] = useState<string>("");
  const [documents, setDocuments] = useState<UploadedDocItem[]>([]);

  // Action States
  const [isSavingDraft, setIsSavingDraft] = useState(false);
  const [uploadingReqId, setUploadingReqId] = useState<string | null>(null);
  const [deletingDocId, setDeletingDocId] = useState<string | null>(null);
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [previewResult, setPreviewResult] = useState<PreviewResultData | null>(null);
  const [acceptedDeclaration, setAcceptedDeclaration] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [feedbackSuccess, setFeedbackSuccess] = useState<string | null>(null);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [stepErrors, setStepErrors] = useState<{
    product?: string;
    amount?: string;
    tenure?: string;
    purpose?: string;
  }>({});

  const handleRetryInit = useCallback(() => {
    setIsInitialLoading(true);
    setLoadError(null);
    setRetryCount((c) => c + 1);
  }, []);

  useEffect(() => {
    let isCancelled = false;

    async function initWizard() {
      try {
        const [prodRes, profRes] = await Promise.all([
          fetch("/api/applicant/products", {
            headers: { Accept: "application/json" },
            credentials: "include",
          }),
          fetch("/api/applicant/profile", {
            headers: { Accept: "application/json" },
            credentials: "include",
          }),
        ]);

        const [prodJson, profJson] = await Promise.all([
          prodRes.json().catch(() => null),
          profRes.json().catch(() => null),
        ]);
        if (isCancelled) return;

        if (!prodRes.ok || !prodJson?.success) {
          setLoadError(prodJson?.message || "Failed to load loan products.");
          return;
        }
        if (!profRes.ok || !profJson?.success || !profJson?.profile) {
          setLoadError(profJson?.message || "Failed to load your borrower profile.");
          return;
        }

        const loadedProducts: CatalogueProduct[] = Array.isArray(prodJson.products)
          ? prodJson.products
          : [];
        setProducts(loadedProducts);
        setProfile(profJson.profile);

        if (resumeDraftId) {
          const draftRes = await fetch(
            `/api/applicant/applications/${encodeURIComponent(resumeDraftId)}`,
            {
              headers: { Accept: "application/json" },
              credentials: "include",
            }
          );
          const draftJson = await draftRes.json().catch(() => null);
          if (isCancelled) return;

          if (!draftRes.ok || !draftJson?.success || !draftJson?.application) {
            setLoadError(draftJson?.message || "Unable to load draft application.");
            return;
          }
          const app = draftJson.application;
          if (app.status !== "DRAFT") {
            setLoadError("This application has already been submitted and can no longer be edited.");
            return;
          }
          setDraftId(app.id);
          setApplicationNumber(app.applicationNumber);
          setSelectedProductCode(app.product.productCode);
          setRequestedAmountInput(String(app.requestedAmount));
          setRequestedTenureInput(String(app.requestedTenureMonths));
          setPurposeInput(app.purpose || "");
          setDocuments(Array.isArray(app.documents) ? app.documents : []);
        } else if (loadedProducts.length > 0) {
          const matched = preselectedProductCode
            ? loadedProducts.find(
                (p) => p.productCode.toUpperCase() === preselectedProductCode.toUpperCase()
              )
            : undefined;
          const initialProd = matched || loadedProducts[0];
          setSelectedProductCode(initialProd.productCode);
          const defaultAmt = Math.min(
            initialProd.maxAmount,
            Math.max(initialProd.minAmount, Math.round((initialProd.minAmount + initialProd.maxAmount) / 4))
          );
          const defaultTen = Math.min(
            initialProd.maxTenureMonths,
            Math.max(initialProd.minTenureMonths, 36)
          );
          setRequestedAmountInput(String(defaultAmt));
          setRequestedTenureInput(String(defaultTen));
        }
        setLoadError(null);
      } catch (err) {
        if (!isCancelled) {
          console.error("[Application Wizard] Init error:", err);
          setLoadError("Network error while initializing application wizard.");
        }
      } finally {
        if (!isCancelled) {
          setIsInitialLoading(false);
        }
      }
    }

    void initWizard();

    return () => {
      isCancelled = true;
    };
  }, [preselectedProductCode, resumeDraftId, retryCount]);

  const selectedProduct = useMemo(
    () => products.find((p) => p.productCode === selectedProductCode) || null,
    [products, selectedProductCode]
  );

  const handleSelectProduct = (productCode: string) => {
    if (documents.length > 0 && productCode !== selectedProductCode) {
      setFeedbackError(
        "Remove uploaded documents before switching to a different loan product."
      );
      return;
    }
    setFeedbackError(null);
    setPreviewResult(null);
    setSelectedProductCode(productCode);
    const prod = products.find((p) => p.productCode === productCode);
    if (prod) {
      const amt = Number(requestedAmountInput);
      if (!Number.isFinite(amt) || amt < prod.minAmount || amt > prod.maxAmount) {
        const defaultAmt = Math.min(
          prod.maxAmount,
          Math.max(prod.minAmount, Math.round((prod.minAmount + prod.maxAmount) / 4))
        );
        setRequestedAmountInput(String(defaultAmt));
      }
      const ten = Number(requestedTenureInput);
      if (
        !Number.isInteger(ten) ||
        ten < prod.minTenureMonths ||
        ten > prod.maxTenureMonths
      ) {
        const defaultTen = Math.min(
          prod.maxTenureMonths,
          Math.max(prod.minTenureMonths, 36)
        );
        setRequestedTenureInput(String(defaultTen));
      }
    }
    setStepErrors({});
  };

  const emiEstimate = useMemo(() => {
    if (!selectedProduct) return null;
    return computeProductEmiEstimate({
      amount: requestedAmountInput.trim() === "" ? NaN : Number(requestedAmountInput),
      annualRatePercent: selectedProduct.minInterestRate,
      tenureMonths:
        requestedTenureInput.trim() === "" ? NaN : Number(requestedTenureInput),
      product: selectedProduct,
    });
  }, [selectedProduct, requestedAmountInput, requestedTenureInput]);

  const validateStep1 = useCallback((): boolean => {
    const errors: typeof stepErrors = {};
    if (!selectedProduct) {
      errors.product = "Please select a loan product.";
    } else {
      const amount = Number(requestedAmountInput);
      const tenure = Number(requestedTenureInput);
      if (!Number.isFinite(amount) || amount <= 0) {
        errors.amount = "Enter a valid loan amount.";
      } else if (
        amount < selectedProduct.minAmount ||
        amount > selectedProduct.maxAmount
      ) {
        errors.amount = `Amount must be between ${formatCurrencyINR(
          selectedProduct.minAmount
        )} and ${formatCurrencyINR(selectedProduct.maxAmount)}.`;
      }

      if (!Number.isInteger(tenure) || tenure <= 0) {
        errors.tenure = "Tenure must be a whole number of months.";
      } else if (
        tenure < selectedProduct.minTenureMonths ||
        tenure > selectedProduct.maxTenureMonths
      ) {
        errors.tenure = `Tenure must be between ${selectedProduct.minTenureMonths} and ${selectedProduct.maxTenureMonths} months.`;
      }
    }

    const trimmedPurpose = purposeInput.trim();
    if (trimmedPurpose.length > 0 && trimmedPurpose.length < 3) {
      errors.purpose = "Loan purpose must be at least 3 characters (or leave blank).";
    } else if (trimmedPurpose.length > 200) {
      errors.purpose = "Loan purpose must not exceed 200 characters.";
    }

    setStepErrors(errors);
    return Object.keys(errors).length === 0;
  }, [selectedProduct, requestedAmountInput, requestedTenureInput, purposeInput]);

  const saveDraftToServer = async (): Promise<string | null> => {
    if (!validateStep1() || !selectedProduct) {
      return null;
    }

    setIsSavingDraft(true);
    setFeedbackError(null);
    setFeedbackSuccess(null);

    try {
      const payload = {
        productCode: selectedProduct.productCode,
        requestedAmount: Number(requestedAmountInput),
        requestedTenureMonths: Number(requestedTenureInput),
        purpose: purposeInput.trim() === "" ? null : purposeInput.trim(),
      };

      const url = draftId
        ? `/api/applicant/applications/${encodeURIComponent(draftId)}`
        : "/api/applicant/applications";
      const method = draftId ? "PUT" : "POST";

      const res = await fetch(url, {
        method,
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        credentials: "include",
        body: JSON.stringify(payload),
      });

      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success || !json?.application) {
        setFeedbackError(json?.message || "Failed to save application draft.");
        return null;
      }

      const app = json.application;
      setDraftId(app.id);
      setApplicationNumber(app.applicationNumber);
      setDocuments(Array.isArray(app.documents) ? app.documents : []);
      setPreviewResult(null);
      return app.id as string;
    } catch (err) {
      console.error("[Application Wizard] Save draft error:", err);
      setFeedbackError("Network error while saving draft.");
      return null;
    } finally {
      setIsSavingDraft(false);
    }
  };

  const handleSaveDraftButton = async () => {
    const id = await saveDraftToServer();
    if (id) {
      setFeedbackSuccess("Application draft saved safely.");
    }
  };

  const handleNextStep = async () => {
    setFeedbackError(null);
    setFeedbackSuccess(null);

    if (currentStep === 1) {
      const id = await saveDraftToServer();
      if (id) {
        setCurrentStep(2);
      }
      return;
    }

    if (currentStep === 2) {
      if (!draftId) {
        const id = await saveDraftToServer();
        if (!id) return;
      }
      setCurrentStep(3);
      return;
    }

    if (currentStep === 3) {
      setCurrentStep(4);
    }
  };

  const handleRefreshProfile = async () => {
    setFeedbackError(null);
    try {
      const res = await fetch("/api/applicant/profile", {
        headers: { Accept: "application/json" },
        credentials: "include",
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success && json?.profile) {
        setProfile(json.profile);
        setFeedbackSuccess("Profile refreshed from your latest saved borrower record.");
      } else {
        setFeedbackError(json?.message || "Unable to refresh profile.");
      }
    } catch {
      setFeedbackError("Network error while refreshing profile.");
    }
  };

  const applicableRequirements = useMemo(() => {
    if (!selectedProduct) return [];
    return selectedProduct.documentRequirements.filter((req) =>
      isDocumentRequirementApplicable(req.employmentType, profile?.employmentType)
    );
  }, [selectedProduct, profile?.employmentType]);

  const missingMandatoryRequirements = useMemo(() => {
    const uploadedReqIds = new Set(
      documents.map((d) => d.requirementId).filter(Boolean) as string[]
    );
    return applicableRequirements.filter(
      (req) => req.isMandatory && !uploadedReqIds.has(req.id)
    );
  }, [applicableRequirements, documents]);

  const handleFileUpload = async (requirementId: string, file: File | null) => {
    if (!file) return;
    setFeedbackError(null);
    setFeedbackSuccess(null);

    let activeDraftId = draftId;
    if (!activeDraftId) {
      activeDraftId = await saveDraftToServer();
      if (!activeDraftId) return;
    }

    if (file.size > 5 * 1024 * 1024) {
      setFeedbackError("File size exceeds the 5 MB limit. Please upload a smaller PDF, PNG, or JPEG file.");
      return;
    }

    setUploadingReqId(requirementId);
    try {
      const formData = new FormData();
      formData.append("requirementId", requirementId);
      formData.append("file", file);

      const res = await fetch(
        `/api/applicant/applications/${encodeURIComponent(activeDraftId)}/documents`,
        {
          method: "POST",
          credentials: "include",
          body: formData,
        }
      );

      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success || !json?.document) {
        setFeedbackError(json?.message || "Document upload failed.");
        return;
      }

      setDocuments((prev) => [...prev, json.document]);
      setFeedbackSuccess(`Uploaded "${json.document.originalFileName}" securely.`);
    } catch (err) {
      console.error("[Application Wizard] Upload error:", err);
      setFeedbackError("Network error during document upload.");
    } finally {
      setUploadingReqId(null);
    }
  };

  const handleDeleteDocument = async (docId: string) => {
    if (!draftId || deletingDocId) return;
    setDeletingDocId(docId);
    setFeedbackError(null);
    setFeedbackSuccess(null);

    try {
      const res = await fetch(
        `/api/applicant/applications/${encodeURIComponent(draftId)}/documents/${encodeURIComponent(docId)}`,
        {
          method: "DELETE",
          headers: { Accept: "application/json" },
          credentials: "include",
        }
      );

      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setFeedbackError(json?.message || "Failed to remove document.");
        return;
      }

      setDocuments((prev) => prev.filter((d) => d.id !== docId));
      setFeedbackSuccess("Document removed from draft.");
    } catch (err) {
      console.error("[Application Wizard] Delete doc error:", err);
      setFeedbackError("Network error while removing document.");
    } finally {
      setDeletingDocId(null);
    }
  };

  const handlePreviewEligibility = async () => {
    setFeedbackError(null);
    setFeedbackSuccess(null);

    const activeDraftId = await saveDraftToServer();
    if (!activeDraftId) return;

    setIsPreviewing(true);
    try {
      const res = await fetch(
        `/api/applicant/applications/${encodeURIComponent(activeDraftId)}/preview-eligibility`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          credentials: "include",
          body: JSON.stringify({}),
        }
      );

      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success || !json?.preview) {
        setFeedbackError(json?.message || "Unable to preview eligibility.");
        return;
      }

      setPreviewResult(json.preview);
    } catch (err) {
      console.error("[Application Wizard] Preview error:", err);
      setFeedbackError("Network error while running eligibility preview.");
    } finally {
      setIsPreviewing(false);
    }
  };

  const handleSubmitApplication = async () => {
    if (isSubmitting) return;
    setFeedbackError(null);
    setFeedbackSuccess(null);

    if (!acceptedDeclaration) {
      setFeedbackError("Please confirm the applicant declaration before submitting.");
      return;
    }

    const activeDraftId = await saveDraftToServer();
    if (!activeDraftId) return;

    setIsSubmitting(true);
    try {
      const res = await fetch(
        `/api/applicant/applications/${encodeURIComponent(activeDraftId)}/submit`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          credentials: "include",
          body: JSON.stringify({}),
        }
      );

      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setFeedbackError(json?.message || "Application submission failed.");
        return;
      }

      setFeedbackSuccess("Application submitted successfully!");
      router?.push(`/applications/${encodeURIComponent(activeDraftId)}`);
    } catch (err) {
      console.error("[Application Wizard] Submit error:", err);
      setFeedbackError("Network error while submitting application.");
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isInitialLoading) {
    return (
      <div className="space-y-6 max-w-5xl mx-auto" role="status" aria-label="Loading application wizard">
        <div className="h-24 bg-slate-200 dark:bg-slate-800 rounded-2xl animate-pulse" />
        <div className="h-16 bg-slate-200 dark:bg-slate-800 rounded-xl animate-pulse" />
        <div className="h-96 bg-slate-200 dark:bg-slate-800 rounded-xl animate-pulse" />
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="max-w-3xl mx-auto space-y-4">
        <Link
          href="/applications"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> Back to My Applications
        </Link>
        <Card className="border-red-200 bg-red-50/50 dark:border-red-900/50 dark:bg-red-950/20">
          <CardContent className="p-6 text-center space-y-4">
            <div className="h-12 w-12 rounded-full bg-red-100 text-red-600 flex items-center justify-center mx-auto">
              <AlertCircle className="h-6 w-6" />
            </div>
            <div>
              <h1 className="text-base font-semibold text-red-900 dark:text-red-200">
                Unable to Start Application Wizard
              </h1>
              <p className="text-sm text-red-700 dark:text-red-300 mt-1">{loadError}</p>
            </div>
            <Button variant="outline" size="sm" onClick={handleRetryInit}>
              <RefreshCw className="h-3.5 w-3.5 mr-1.5" /> Retry
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-5xl mx-auto">
      {/* Banner */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-6 rounded-2xl bg-gradient-to-r from-blue-900 via-indigo-900 to-slate-900 text-white shadow-sm">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
              {draftId ? "Complete Loan Application" : "New Loan Application"}
            </h1>
            {applicationNumber && (
              <Badge variant="outline" className="font-mono text-[11px] text-white border-white/30">
                {applicationNumber}
              </Badge>
            )}
          </div>
          <p className="text-xs sm:text-sm text-slate-300">
            4-step guided filing: choose loan terms, verify borrower profile, upload documents, and submit for underwriting.
          </p>
        </div>

        <Link href="/applications">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="bg-white/10 border-white/20 text-white hover:bg-white/20 hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5 mr-1.5" /> All Applications
          </Button>
        </Link>
      </div>

      {/* Stepper */}
      <nav aria-label="Application steps" className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        {WIZARD_STEPS.map((item) => {
          const Icon = item.icon;
          const isCurrent = currentStep === item.step;
          const isCompleted = currentStep > item.step;
          return (
            <button
              key={item.step}
              type="button"
              onClick={() => {
                if (item.step < currentStep || (draftId && item.step <= 4)) {
                  setCurrentStep(item.step as 1 | 2 | 3 | 4);
                }
              }}
              className={`flex items-center gap-2.5 p-3 rounded-xl border text-left transition-colors cursor-pointer ${
                isCurrent
                  ? "border-blue-600 bg-blue-50/70 dark:bg-blue-950/40 text-blue-900 dark:text-blue-200"
                  : isCompleted
                  ? "border-emerald-200 bg-emerald-50/50 dark:border-emerald-900 dark:bg-emerald-950/20 text-emerald-800 dark:text-emerald-300"
                  : "border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-500"
              }`}
            >
              <div
                className={`h-7 w-7 rounded-lg flex items-center justify-center shrink-0 text-xs font-bold ${
                  isCurrent
                    ? "bg-blue-600 text-white"
                    : isCompleted
                    ? "bg-emerald-600 text-white"
                    : "bg-slate-100 dark:bg-slate-800 text-slate-500"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
              </div>
              <div className="min-w-0">
                <span className="text-[10px] uppercase tracking-wider block opacity-75">
                  Step {item.step}
                </span>
                <span className="text-xs font-semibold truncate block">{item.label}</span>
              </div>
            </button>
          );
        })}
      </nav>

      {/* Alerts */}
      {feedbackSuccess && (
        <div
          role="status"
          className="flex items-center gap-2.5 p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 dark:bg-emerald-950/30 dark:border-emerald-800 dark:text-emerald-200 text-sm"
        >
          <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
          <span>{feedbackSuccess}</span>
        </div>
      )}

      {feedbackError && (
        <div
          role="alert"
          className="flex items-center gap-2.5 p-4 rounded-xl bg-red-50 border border-red-200 text-red-900 dark:bg-red-950/30 dark:border-red-800 dark:text-red-200 text-sm"
        >
          <AlertCircle className="h-4 w-4 text-red-600 shrink-0" />
          <span>{feedbackError}</span>
        </div>
      )}

      {/* STEP 1: LOAN SELECTION */}
      {currentStep === 1 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Step 1 — Loan Product & Parameters</CardTitle>
            <CardDescription className="text-xs">
              Select a lending product, requested loan amount, repayment tenure, and loan purpose.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            {/* Product selector */}
            <div className="space-y-2">
              <Label htmlFor="wizard-product" required>
                Loan Product
              </Label>
              <select
                id="wizard-product"
                value={selectedProductCode}
                onChange={(e) => handleSelectProduct(e.target.value)}
                className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              >
                {products.map((prod) => (
                  <option key={prod.id} value={prod.productCode}>
                    {prod.name} ({formatCurrencyINR(prod.minAmount)} –{" "}
                    {formatCurrencyINR(prod.maxAmount)})
                  </option>
                ))}
              </select>
              {stepErrors.product && (
                <p className="text-xs text-red-600">{stepErrors.product}</p>
              )}
              {selectedProduct && (
                <p className="text-xs text-slate-500 leading-relaxed">
                  {selectedProduct.description}
                </p>
              )}
            </div>

            {selectedProduct && (
              <>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  {/* Amount */}
                  <div className="space-y-2">
                    <Label htmlFor="wizard-amount" required>
                      Requested Loan Amount (₹)
                    </Label>
                    <Input
                      id="wizard-amount"
                      type="number"
                      min={selectedProduct.minAmount}
                      max={selectedProduct.maxAmount}
                      step={5000}
                      value={requestedAmountInput}
                      onChange={(e) => setRequestedAmountInput(e.target.value)}
                      hasError={Boolean(stepErrors.amount)}
                    />
                    <input
                      type="range"
                      aria-label="Requested Loan Amount Slider"
                      min={selectedProduct.minAmount}
                      max={selectedProduct.maxAmount}
                      step={5000}
                      value={
                        Number.isFinite(Number(requestedAmountInput))
                          ? Math.min(
                              selectedProduct.maxAmount,
                              Math.max(
                                selectedProduct.minAmount,
                                Number(requestedAmountInput)
                              )
                            )
                          : selectedProduct.minAmount
                      }
                      onChange={(e) => setRequestedAmountInput(e.target.value)}
                      className="w-full min-h-11 md:min-h-0 py-3 md:py-1 accent-blue-600 cursor-pointer"
                    />
                    <div className="flex justify-between text-[11px] text-slate-500">
                      <span>Min: {formatCurrencyINR(selectedProduct.minAmount)}</span>
                      <span>Max: {formatCurrencyINR(selectedProduct.maxAmount)}</span>
                    </div>
                    {stepErrors.amount && (
                      <p className="text-xs text-red-600">{stepErrors.amount}</p>
                    )}
                  </div>

                  {/* Tenure */}
                  <div className="space-y-2">
                    <Label htmlFor="wizard-tenure" required>
                      Requested Tenure (Months)
                    </Label>
                    <Input
                      id="wizard-tenure"
                      type="number"
                      min={selectedProduct.minTenureMonths}
                      max={selectedProduct.maxTenureMonths}
                      step={1}
                      value={requestedTenureInput}
                      onChange={(e) => setRequestedTenureInput(e.target.value)}
                      hasError={Boolean(stepErrors.tenure)}
                    />
                    <input
                      type="range"
                      aria-label="Requested Tenure Slider"
                      min={selectedProduct.minTenureMonths}
                      max={selectedProduct.maxTenureMonths}
                      step={1}
                      value={
                        Number.isFinite(Number(requestedTenureInput))
                          ? Math.min(
                              selectedProduct.maxTenureMonths,
                              Math.max(
                                selectedProduct.minTenureMonths,
                                Math.round(Number(requestedTenureInput))
                              )
                            )
                          : selectedProduct.minTenureMonths
                      }
                      onChange={(e) => setRequestedTenureInput(e.target.value)}
                      className="w-full min-h-11 md:min-h-0 py-3 md:py-1 accent-blue-600 cursor-pointer"
                    />
                    <div className="flex justify-between text-[11px] text-slate-500">
                      <span>Min: {selectedProduct.minTenureMonths} months</span>
                      <span>Max: {selectedProduct.maxTenureMonths} months</span>
                    </div>
                    {stepErrors.tenure && (
                      <p className="text-xs text-red-600">{stepErrors.tenure}</p>
                    )}
                  </div>
                </div>

                {/* Purpose */}
                <div className="space-y-2">
                  <Label htmlFor="wizard-purpose">Loan Purpose (Optional)</Label>
                  <Input
                    id="wizard-purpose"
                    value={purposeInput}
                    onChange={(e) => setPurposeInput(e.target.value)}
                    placeholder="e.g. Home Renovation, Debt Consolidation, Medical"
                    maxLength={200}
                    hasError={Boolean(stepErrors.purpose)}
                  />
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {PURPOSE_SUGGESTIONS.map((s) => (
                      <button
                        key={s}
                        type="button"
                        onClick={() => setPurposeInput(s)}
                        className="text-[11px] px-2.5 py-1 rounded-full bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 cursor-pointer"
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                  {stepErrors.purpose && (
                    <p className="text-xs text-red-600">{stepErrors.purpose}</p>
                  )}
                </div>

                {/* Live EMI Estimate */}
                <div className="p-4 rounded-xl bg-blue-50/50 dark:bg-blue-950/20 border border-blue-200 dark:border-blue-900/50 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                      <Calculator className="h-4 w-4 text-blue-600" /> Indicative EMI Estimate (at{" "}
                      {formatPercentage(selectedProduct.minInterestRate)} p.a.)
                    </span>
                    <Badge variant="outline" className="text-[10px]">
                      Estimate Only
                    </Badge>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                    <div className="p-3 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                      <span className="text-slate-500 block">Estimated Monthly EMI</span>
                      <span className="text-base font-bold text-blue-700 dark:text-blue-400">
                        {emiEstimate?.isValid
                          ? formatCurrencyINRPrecise(emiEstimate.monthlyEmi)
                          : "—"}
                      </span>
                    </div>
                    <div className="p-3 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                      <span className="text-slate-500 block">Total Interest Payable</span>
                      <span className="text-base font-bold text-amber-700 dark:text-amber-400">
                        {emiEstimate?.isValid
                          ? formatCurrencyINR(emiEstimate.totalInterestPayable)
                          : "—"}
                      </span>
                    </div>
                    <div className="p-3 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                      <span className="text-slate-500 block">Total Repayment</span>
                      <span className="text-base font-bold text-slate-900 dark:text-white">
                        {emiEstimate?.isValid
                          ? formatCurrencyINR(emiEstimate.totalRepayment)
                          : "—"}
                      </span>
                    </div>
                  </div>
                </div>
              </>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
              <Button
                type="button"
                variant="outline"
                onClick={handleSaveDraftButton}
                disabled={isSavingDraft}
              >
                {isSavingDraft && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
                <Save className="h-3.5 w-3.5 mr-1.5" /> Save Draft
              </Button>
              <Button type="button" onClick={handleNextStep} disabled={isSavingDraft}>
                Save & Continue <ArrowRight className="h-4 w-4 ml-1.5" />
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* STEP 2: APPLICANT INFORMATION */}
      {currentStep === 2 && profile && (
        <Card>
          <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <CardTitle className="text-base">
                Step 2 — Applicant Profile Information
              </CardTitle>
              <CardDescription className="text-xs">
                Reuses your verified borrower profile. Update any missing details before formal submission.
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Button type="button" variant="outline" size="sm" onClick={handleRefreshProfile}>
                <RefreshCw className="h-3.5 w-3.5 mr-1.5" /> Refresh
              </Button>
              <Link href="/dashboard/profile">
                <Button type="button" variant="secondary" size="sm">
                  Edit Profile <ExternalLink className="h-3 w-3 ml-1.5" />
                </Button>
              </Link>
            </div>
          </CardHeader>
          <CardContent className="space-y-5">
            {!profile.profileCompletion.isComplete && (
              <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 dark:bg-amber-950/30 dark:border-amber-800 dark:text-amber-200 text-xs space-y-1.5">
                <span className="font-bold block">
                  Profile Incomplete ({profile.profileCompletion.percentage}%)
                </span>
                <p>
                  Missing required fields for submission:{" "}
                  <strong>{profile.profileCompletion.missingFields.join(", ")}</strong>. Please update your profile on the{" "}
                  <Link href="/dashboard/profile" className="underline font-semibold">
                    My Profile page
                  </Link>{" "}
                  and click Refresh.
                </p>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 space-y-2">
                <span className="font-bold text-slate-900 dark:text-white block">
                  Personal Details
                </span>
                <p>
                  Name: <strong>{profile.firstName} {profile.lastName}</strong>
                </p>
                <p>
                  Email: <strong>{profile.email}</strong>
                </p>
                <p>
                  Mobile: <strong>{profile.phone || "Not provided"}</strong>
                </p>
                <p>
                  Date of Birth / Age:{" "}
                  <strong>
                    {profile.dateOfBirth || "Not set"}
                    {profile.age !== null ? ` (${profile.age} yrs)` : ""}
                  </strong>
                </p>
              </div>

              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 space-y-2">
                <span className="font-bold text-slate-900 dark:text-white block">
                  Employment & Financial
                </span>
                <p>
                  Employment Type: <strong>{profile.employmentType}</strong>
                </p>
                <p>
                  Employer / Practice: <strong>{profile.employerName || "Not provided"}</strong>
                </p>
                <p>
                  Monthly Net Income:{" "}
                  <strong>{formatCurrencyINR(profile.monthlyNetIncome)}</strong>
                </p>
                <p>
                  Existing Monthly EMI:{" "}
                  <strong>{formatCurrencyINR(profile.existingMonthlyEmi)}</strong>
                </p>
                <p>
                  Credit Score:{" "}
                  <strong>{profile.creditScore ?? "Not specified"}</strong>
                </p>
              </div>

              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 space-y-2 md:col-span-2">
                <span className="font-bold text-slate-900 dark:text-white block">
                  Residential Details
                </span>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div>
                    <span className="text-slate-500 block">City</span>
                    <strong>{profile.city || "Not provided"}</strong>
                  </div>
                  <div>
                    <span className="text-slate-500 block">State</span>
                    <strong>{profile.state || "Not provided"}</strong>
                  </div>
                  <div>
                    <span className="text-slate-500 block">PIN Code</span>
                    <strong>{profile.pincode || "Not provided"}</strong>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Residence Type</span>
                    <strong>{profile.residenceType || "Not provided"}</strong>
                  </div>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
              <Button
                type="button"
                variant="outline"
                onClick={() => setCurrentStep(1)}
              >
                <ArrowLeft className="h-4 w-4 mr-1.5" /> Back
              </Button>
              <Button type="button" onClick={handleNextStep}>
                Continue to Documents <ArrowRight className="h-4 w-4 ml-1.5" />
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* STEP 3: DOCUMENT CHECKLIST */}
      {currentStep === 3 && selectedProduct && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Step 3 — Required Document Checklist
            </CardTitle>
            <CardDescription className="text-xs">
              Upload PDF, PNG, or JPEG documents (maximum 5 MB per file, up to 15 active files).
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            {missingMandatoryRequirements.length > 0 ? (
              <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 dark:bg-amber-950/30 dark:border-amber-800 dark:text-amber-200 text-xs space-y-1">
                <span className="font-bold block">
                  Missing Mandatory Documents ({missingMandatoryRequirements.length})
                </span>
                <p>
                  Required before submission:{" "}
                  {missingMandatoryRequirements.map((r) => r.name).join(", ")}
                </p>
              </div>
            ) : (
              <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 dark:bg-emerald-950/30 dark:border-emerald-800 dark:text-emerald-200 text-xs flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                <span>All mandatory documents for your profile have been uploaded.</span>
              </div>
            )}

            <div className="space-y-4">
              {applicableRequirements.map((req) => {
                const reqDocs = documents.filter((d) => d.requirementId === req.id);
                const isUploadingThis = uploadingReqId === req.id;

                return (
                  <div
                    key={req.id}
                    className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-3"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-slate-900 dark:text-white">
                            {req.name}
                          </span>
                          <Badge variant={req.isMandatory ? "warning" : "outline"} className="text-[10px]">
                            {req.isMandatory ? "Mandatory" : "Optional"}
                          </Badge>
                          {reqDocs.length > 0 && (
                            <Badge variant="success" className="text-[10px]">
                              {reqDocs.length} Uploaded
                            </Badge>
                          )}
                        </div>
                        <p className="text-xs text-slate-500">{req.description}</p>
                      </div>

                      <label className="shrink-0">
                        <input
                          type="file"
                          accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg"
                          className="sr-only"
                          disabled={Boolean(uploadingReqId)}
                          onChange={(e) => {
                            const f = e.target.files?.[0] ?? null;
                            e.target.value = "";
                            void handleFileUpload(req.id, f);
                          }}
                        />
                        <span className="inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 shadow-xs hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 cursor-pointer">
                          {isUploadingThis ? (
                            <>
                              <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> Uploading...
                            </>
                          ) : (
                            <>
                              <Upload className="h-3.5 w-3.5 mr-1.5" /> Upload File
                            </>
                          )}
                        </span>
                      </label>
                    </div>

                    {reqDocs.length > 0 && (
                      <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                        {reqDocs.map((doc) => (
                          <div
                            key={doc.id}
                            className="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 text-xs"
                          >
                            <div className="min-w-0">
                              <span className="font-medium text-slate-900 dark:text-white truncate block">
                                {doc.originalFileName}
                              </span>
                              <span className="text-[11px] text-slate-500">
                                {doc.mimeType} • {formatFileSize(doc.fileSizeBytes)} •{" "}
                                {doc.verificationStatus}
                              </span>
                            </div>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              disabled={deletingDocId === doc.id}
                              onClick={() => handleDeleteDocument(doc.id)}
                              className="text-red-600 hover:text-red-700 hover:bg-red-50 h-7 px-2"
                              aria-label={`Remove ${doc.originalFileName}`}
                            >
                              {deletingDocId === doc.id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Trash2 className="h-3.5 w-3.5" />
                              )}
                            </Button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
              <Button
                type="button"
                variant="outline"
                onClick={() => setCurrentStep(2)}
              >
                <ArrowLeft className="h-4 w-4 mr-1.5" /> Back
              </Button>
              <Button type="button" onClick={handleNextStep}>
                Review & Submit <ArrowRight className="h-4 w-4 ml-1.5" />
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* STEP 4: REVIEW & SUBMIT */}
      {currentStep === 4 && selectedProduct && profile && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Step 4 — Review, Preview Eligibility & Submit
            </CardTitle>
            <CardDescription className="text-xs">
              Verify your loan parameters, borrower summary, and uploaded documents before formal submission.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            {/* Summary Grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 space-y-2">
                <span className="font-bold text-slate-900 dark:text-white block">
                  Loan Request Summary
                </span>
                <p>
                  Product: <strong>{selectedProduct.name}</strong>
                </p>
                <p>
                  Requested Amount:{" "}
                  <strong>{formatCurrencyINR(Number(requestedAmountInput))}</strong>
                </p>
                <p>
                  Tenure: <strong>{requestedTenureInput} months</strong>
                </p>
                <p>
                  Estimated EMI:{" "}
                  <strong>
                    {emiEstimate?.isValid
                      ? formatCurrencyINRPrecise(emiEstimate.monthlyEmi)
                      : "—"}
                  </strong>
                </p>
                <p>
                  Purpose: <strong>{purposeInput.trim() || "Personal / General"}</strong>
                </p>
              </div>

              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 space-y-2">
                <span className="font-bold text-slate-900 dark:text-white block">
                  Applicant & Documents Summary
                </span>
                <p>
                  Applicant:{" "}
                  <strong>
                    {profile.firstName} {profile.lastName}
                  </strong>
                </p>
                <p>
                  Employment: <strong>{profile.employmentType}</strong>
                </p>
                <p>
                  Monthly Income:{" "}
                  <strong>{formatCurrencyINR(profile.monthlyNetIncome)}</strong>
                </p>
                <p>
                  Profile Completion:{" "}
                  <strong>{profile.profileCompletion.percentage}%</strong>
                </p>
                <p>
                  Uploaded Documents: <strong>{documents.length} file(s)</strong>
                </p>
              </div>
            </div>

            {/* Uploaded Docs list */}
            <div className="space-y-2">
              <span className="text-xs font-bold text-slate-900 dark:text-white block">
                Attached Documents
              </span>
              {documents.length === 0 ? (
                <p className="text-xs text-red-600">
                  No documents uploaded yet. Return to Step 3 to upload required documents.
                </p>
              ) : (
                <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  {documents.map((d) => (
                    <li
                      key={d.id}
                      className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2"
                    >
                      <span className="truncate font-medium">{d.originalFileName}</span>
                      <span className="text-[11px] text-slate-500 shrink-0">
                        {formatFileSize(d.fileSizeBytes)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Eligibility Preview Section */}
            <div className="p-4 rounded-xl border border-blue-200 dark:border-blue-900/50 bg-blue-50/40 dark:bg-blue-950/20 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                    <Sparkles className="h-4 w-4 text-blue-600" /> Deterministic Eligibility Preview
                  </h2>
                  <p className="text-[11px] text-slate-600 dark:text-slate-400">
                    Runs our deterministic policy rules without creating a formal bank decision.
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handlePreviewEligibility}
                  disabled={isPreviewing}
                >
                  {isPreviewing && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
                  {isPreviewing ? "Evaluating..." : "Preview Eligibility"}
                </Button>
              </div>

              {previewResult && (
                <div className="space-y-3 pt-2 border-t border-blue-200/70 dark:border-blue-900/40">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge
                      variant={
                        previewResult.status === "ELIGIBLE"
                          ? "success"
                          : previewResult.status === "CONDITIONAL"
                          ? "info"
                          : "destructive"
                      }
                    >
                      Preview Status: {previewResult.status}
                    </Badge>
                    <span className="text-xs text-slate-700 dark:text-slate-300">
                      Max Capacity:{" "}
                      <strong>
                        {formatCurrencyINR(previewResult.financialMetrics.maxEligibleAmount)}
                      </strong>{" "}
                      • Indicative Rate:{" "}
                      <strong>
                        {formatPercentage(
                          previewResult.financialMetrics.indicativeInterestRate
                        )}
                      </strong>{" "}
                      • Existing FOIR:{" "}
                      <strong>
                        {formatPercentage(
                          previewResult.financialMetrics.existingFoirPercentage
                        )}
                      </strong>{" "}
                      • Total FOIR:{" "}
                      <strong>
                        {formatPercentage(
                          previewResult.financialMetrics.totalFoirPercentage
                        )}
                      </strong>
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {previewResult.criteria.map((c) => (
                      <div
                        key={c.criterion}
                        className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs flex items-start gap-2"
                      >
                        {c.status === "PASS" ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0 mt-0.5" />
                        ) : (
                          <XCircle className="h-3.5 w-3.5 text-red-600 shrink-0 mt-0.5" />
                        )}
                        <div>
                          <span className="font-semibold flex items-center gap-1.5">
                            {c.criterion}
                            {c.isMandatory !== undefined && (
                              <Badge variant={c.isMandatory ? "outline" : "secondary"} className="text-[9px] px-1 py-0">
                                {c.isMandatory ? "Mandatory" : "Optional"}
                              </Badge>
                            )}
                          </span>
                          <span className="text-[11px] text-slate-500">
                            {c.applicantValue} (Req: {c.requiredValue})
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex items-start gap-2 text-[11px] text-blue-900 dark:text-blue-300">
                <Info className="h-4 w-4 shrink-0 mt-0.5" />
                <span>
                  <strong>Important Notice:</strong> An eligibility estimate or preview is strictly indicative and does <strong>not</strong> constitute a final loan approval, sanction, or credit commitment. Final lending decisions are made solely by authorized bank personnel after document verification and underwriting.
                </span>
              </div>
            </div>

            {/* Terms & Declaration */}
            <label className="flex items-start gap-2.5 p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={acceptedDeclaration}
                onChange={(e) => setAcceptedDeclaration(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-blue-600"
              />
              <span className="text-slate-700 dark:text-slate-300 leading-relaxed">
                I declare that the borrower profile details and uploaded documents are accurate and authentic. I understand that submitting this application forwards it for formal bank underwriting review and that indicative eligibility estimates are non-binding.
              </span>
            </label>

            {/* Footer Actions */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
              <Button
                type="button"
                variant="outline"
                onClick={() => setCurrentStep(3)}
                disabled={isSubmitting}
              >
                <ArrowLeft className="h-4 w-4 mr-1.5" /> Back
              </Button>

              <div className="flex flex-wrap items-center gap-2.5">
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleSaveDraftButton}
                  disabled={isSavingDraft || isSubmitting}
                >
                  <Save className="h-3.5 w-3.5 mr-1.5" /> Save Draft
                </Button>
                <Button
                  type="button"
                  variant="brand"
                  onClick={handleSubmitApplication}
                  disabled={isSubmitting || isSavingDraft}
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> Submitting...
                    </>
                  ) : (
                    <>
                      <Send className="h-4 w-4 mr-1.5" /> Submit Application
                    </>
                  )}
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

export default function NewApplicationWizardPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-6 max-w-5xl mx-auto" role="status" aria-label="Loading application wizard">
          <div className="h-24 bg-slate-200 dark:bg-slate-800 rounded-2xl animate-pulse" />
          <div className="h-96 bg-slate-200 dark:bg-slate-800 rounded-xl animate-pulse" />
        </div>
      }
    >
      <NewApplicationWizardContent />
    </Suspense>
  );
}
