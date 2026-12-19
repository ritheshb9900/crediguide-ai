"use client";

import React, { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ArrowLeft,
  FileText,
  Download,
  Clock,
  CheckCircle2,
  XCircle,
  AlertCircle,
  RefreshCw,
  ShieldCheck,
  Edit3,
  Ban,
  Info,
  Loader2,
  Upload,
  Trash2,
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
import {
  formatCurrencyINR,
  formatCurrencyINRPrecise,
  formatPercentage,
} from "@/lib/utils";
import {
  ApplicationStatusBadge,
  formatFileSize,
  formatIndianDate,
  formatIndianDateTime,
  getApplicationStatusMeta,
} from "@/components/applicant/application-status-badge";

interface UploadedDocumentItem {
  id: string;
  requirementId: string | null;
  category: string;
  originalFileName: string;
  mimeType: string;
  fileSizeBytes: number;
  verificationStatus: string;
  rejectionReason: string | null;
  uploadedAt: string;
}

interface AssessmentCriterionItem {
  id: string;
  criterionName: string;
  criterionCategory: string;
  passed: boolean;
  actualValue: string;
  expectedValue: string;
  explanation: string;
  isMandatory: boolean;
}

interface ApplicationDetailData {
  id: string;
  applicationNumber: string;
  status: string;
  requestedAmount: number;
  requestedTenureMonths: number;
  purpose: string | null;
  indicativeEmi: number;
  submissionDate: string | null;
  decisionDate: string | null;
  approvedAmount: number | null;
  approvedInterestRate: number | null;
  approvedTenureMonths: number | null;
  rejectionReason: string | null;
  canEdit: boolean;
  canWithdraw: boolean;
  createdAt: string;
  updatedAt: string;
  product: {
    id: string;
    productCode: string;
    name: string;
    description: string;
    minInterestRate: number;
    maxInterestRate: number;
    processingFeePercentage: number;
    documentRequirements: Array<{
      id: string;
      name: string;
      documentType: string;
      isMandatory: boolean;
    }>;
  };
  documents: UploadedDocumentItem[];
  assessment: {
    id: string;
    status: string;
    requestedAmount: number;
    requestedTenureMonths: number;
    eligibleAmount: number | null;
    indicativeInterestRate: number | null;
    indicativeEmi: number | null;
    foir?: number | null;
    existingFoirPercentage?: number | null;
    totalFoirPercentage?: number | null;
    summary: string;
    disclaimer: string;
    createdAt: string;
    criteria: AssessmentCriterionItem[];
  } | null;
  statusHistory: Array<{
    id: string;
    fromStatus: string;
    toStatus: string;
    changeReason: string | null;
    createdAt: string;
  }>;
}

function useSafeApplicationId(): string {
  try {
    const params = useParams<{ id?: string }>();
    if (params?.id) return String(params.id);
  } catch {
    // Outside Next.js router context during isolated SSR tests
  }
  return "";
}

export default function ApplicationDetailPage() {
  const applicationId = useSafeApplicationId();
  const [application, setApplication] = useState<ApplicationDetailData | null>(null);
  const [isLoading, setIsLoading] = useState(() => Boolean(applicationId));
  const [error, setError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);

  const [showWithdrawConfirm, setShowWithdrawConfirm] = useState(false);
  const [withdrawReason, setWithdrawReason] = useState("");
  const [isWithdrawing, setIsWithdrawing] = useState(false);
  const [uploadingReqId, setUploadingReqId] = useState<string | null>(null);
  const [deletingDocId, setDeletingDocId] = useState<string | null>(null);
  const [isResubmitting, setIsResubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  const reload = useCallback(() => {
    setIsLoading(true);
    setError(null);
    setRetryCount((c) => c + 1);
  }, []);

  useEffect(() => {
    if (!applicationId) {
      return;
    }

    let isCancelled = false;
    async function loadDetail() {
      try {
        const res = await fetch(
          `/api/applicant/applications/${encodeURIComponent(applicationId)}`,
          {
            method: "GET",
            headers: { Accept: "application/json" },
            credentials: "include",
          }
        );

        const json = await res.json().catch(() => null);
        if (isCancelled) return;

        if (!res.ok || !json?.success || !json?.application) {
          if (res.status === 401) {
            setError("Your session has expired. Please sign in again.");
            return;
          }
          if (res.status === 403) {
            setError("You do not have permission to view this application.");
            return;
          }
          if (res.status === 404) {
            setError("This loan application could not be found.");
            return;
          }
          setError(json?.message || "Failed to load application details.");
          return;
        }

        setApplication(json.application);
        setError(null);
      } catch (err) {
        if (!isCancelled) {
          console.error("[Application Detail] Load error:", err);
          setError("Network error while loading application details.");
        }
      } finally {
        if (!isCancelled) {
          setIsLoading(false);
        }
      }
    }

    void loadDetail();
    return () => {
      isCancelled = true;
    };
  }, [applicationId, retryCount]);

  const handleWithdraw = async () => {
    if (!application || isWithdrawing) return;
    setIsWithdrawing(true);
    setActionError(null);
    setActionSuccess(null);

    try {
      const payload = withdrawReason.trim()
        ? { reason: withdrawReason.trim() }
        : {};

      const res = await fetch(
        `/api/applicant/applications/${encodeURIComponent(application.id)}/withdraw`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          credentials: "include",
          body: JSON.stringify(payload),
        }
      );

      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setActionError(json?.message || "Failed to withdraw loan application.");
        return;
      }

      setApplication(json.application);
      setShowWithdrawConfirm(false);
      setWithdrawReason("");
      setActionSuccess("Your loan application has been withdrawn.");
    } catch (err) {
      console.error("[Application Detail] Withdraw error:", err);
      setActionError("Network error while withdrawing application.");
    } finally {
      setIsWithdrawing(false);
    }
  };

  const handleReplacementUpload = async (requirementId: string, file: File) => {
    if (!application || uploadingReqId) return;
    setUploadingReqId(requirementId);
    setActionError(null);
    setActionSuccess(null);

    try {
      const formData = new FormData();
      formData.append("requirementId", requirementId);
      formData.append("file", file);

      const res = await fetch(
        `/api/applicant/applications/${encodeURIComponent(application.id)}/documents`,
        {
          method: "POST",
          credentials: "include",
          body: formData,
        }
      );

      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setActionError(json?.message || "Failed to upload replacement document.");
        return;
      }

      setActionSuccess(`Uploaded replacement file "${file.name}".`);
      reload();
    } catch (err) {
      console.error("[Application Detail] Replacement upload error:", err);
      setActionError("Network error while uploading replacement document.");
    } finally {
      setUploadingReqId(null);
    }
  };

  const handleRemoveDocument = async (docId: string) => {
    if (!application || deletingDocId) return;
    setDeletingDocId(docId);
    setActionError(null);
    setActionSuccess(null);

    try {
      const res = await fetch(
        `/api/applicant/applications/${encodeURIComponent(application.id)}/documents/${encodeURIComponent(docId)}`,
        {
          method: "DELETE",
          credentials: "include",
        }
      );
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setActionError(json?.message || "Failed to remove document.");
        return;
      }
      setActionSuccess("Document removed.");
      reload();
    } catch (err) {
      console.error("[Application Detail] Remove document error:", err);
      setActionError("Network error while removing document.");
    } finally {
      setDeletingDocId(null);
    }
  };

  const handleResubmitDocuments = async () => {
    if (!application || isResubmitting) return;
    setIsResubmitting(true);
    setActionError(null);
    setActionSuccess(null);

    try {
      const res = await fetch(
        `/api/applicant/applications/${encodeURIComponent(application.id)}/resubmit`,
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
      if (!res.ok || !json?.success || !json?.application) {
        setActionError(json?.message || "Failed to resubmit documents.");
        return;
      }
      setApplication(json.application);
      setActionSuccess("Replacement documents submitted for bank officer review.");
    } catch (err) {
      console.error("[Application Detail] Resubmit error:", err);
      setActionError("Network error while resubmitting documents.");
    } finally {
      setIsResubmitting(false);
    }
  };

  if (isLoading) {
    return (
      <div className="space-y-6 max-w-5xl mx-auto" role="status" aria-label="Loading application details">
        <div className="h-28 bg-slate-200 dark:bg-slate-800 rounded-2xl animate-pulse" />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="h-56 bg-slate-200 dark:bg-slate-800 rounded-xl animate-pulse" />
          <div className="h-56 bg-slate-200 dark:bg-slate-800 rounded-xl animate-pulse" />
        </div>
        <div className="h-64 bg-slate-200 dark:bg-slate-800 rounded-xl animate-pulse" />
      </div>
    );
  }

  if (error || !application) {
    return (
      <div className="max-w-3xl mx-auto space-y-4">
        <Link
          href="/applications"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> Back to Applications
        </Link>
        <Card className="border-red-200 bg-red-50/50 dark:border-red-900/50 dark:bg-red-950/20">
          <CardContent className="p-6 text-center space-y-4">
            <div className="h-12 w-12 rounded-full bg-red-100 dark:bg-red-900/40 text-red-600 flex items-center justify-center mx-auto">
              <AlertCircle className="h-6 w-6" />
            </div>
            <div>
              <h1 className="text-base font-semibold text-red-900 dark:text-red-200">
                Application Unavailable
              </h1>
              <p className="text-sm text-red-700 dark:text-red-300 mt-1">
                {error || "Application details could not be loaded."}
              </p>
            </div>
            <Button variant="outline" size="sm" onClick={reload}>
              <RefreshCw className="h-3.5 w-3.5 mr-1.5" /> Retry
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const statusMeta = getApplicationStatusMeta(application.status);
  const requirementMap = new Map(
    application.product.documentRequirements.map((r) => [r.id, r])
  );

  return (
    <div className="space-y-6 max-w-5xl mx-auto">
      {/* Top Breadcrumb */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/applications"
          className="inline-flex items-center min-h-11 sm:min-h-0 gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" /> Back to My Applications
        </Link>

        <div className="flex flex-wrap items-center gap-2">
          {application.canEdit && (
            <Link href={`/applications/new?draftId=${encodeURIComponent(application.id)}`}>
              <Button size="sm" variant="default">
                <Edit3 className="h-3.5 w-3.5 mr-1.5" /> Continue Draft & Submit
              </Button>
            </Link>
          )}
          {application.canWithdraw && !showWithdrawConfirm && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setShowWithdrawConfirm(true)}
              className="border-red-200 text-red-700 hover:bg-red-50 dark:border-red-900 dark:text-red-400"
            >
              <Ban className="h-3.5 w-3.5 mr-1.5" /> Withdraw Application
            </Button>
          )}
        </div>
      </div>

      {/* Feedback Messages */}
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

      {/* Withdrawal Confirmation Card */}
      {showWithdrawConfirm && application.canWithdraw && (
        <Card className="border-amber-300 bg-amber-50/70 dark:border-amber-800 dark:bg-amber-950/20">
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-bold text-amber-900 dark:text-amber-200">
              Confirm Application Withdrawal
            </CardTitle>
            <CardDescription className="text-xs text-amber-800 dark:text-amber-300">
              Withdrawing application {application.applicationNumber} is permanent and cannot be undone.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <input
              type="text"
              value={withdrawReason}
              onChange={(e) => setWithdrawReason(e.target.value)}
              placeholder="Optional reason for withdrawal (e.g. No longer required)"
              aria-label="Reason for application withdrawal"
              maxLength={300}
              className="flex h-9 w-full rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 dark:border-amber-700 dark:bg-slate-900 dark:text-white"
            />
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="destructive"
                onClick={handleWithdraw}
                disabled={isWithdrawing}
              >
                {isWithdrawing && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
                {isWithdrawing ? "Withdrawing..." : "Confirm Withdraw"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setShowWithdrawConfirm(false)}
                disabled={isWithdrawing}
              >
                Cancel
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Application Hero Header */}
      <div className="p-6 rounded-2xl bg-gradient-to-r from-slate-900 via-blue-950 to-indigo-950 text-white shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-xl sm:text-2xl font-bold font-mono tracking-tight">
                {application.applicationNumber}
              </h1>
              <ApplicationStatusBadge status={application.status} className="text-xs px-2.5 py-0.5" />
            </div>
            <p className="text-xs sm:text-sm text-slate-300">
              {application.product.name} ({application.product.productCode})
            </p>
          </div>
          <div className="text-left sm:text-right text-xs text-slate-300">
            <span className="block">
              Submitted:{" "}
              <strong className="text-white">
                {application.submissionDate
                  ? formatIndianDate(application.submissionDate)
                  : "Draft (Not Submitted)"}
              </strong>
            </span>
            <span className="block mt-0.5">
              Last Updated:{" "}
              <strong className="text-white">{formatIndianDate(application.updatedAt)}</strong>
            </span>
          </div>
        </div>

        <p className="text-xs text-slate-300 bg-white/10 border border-white/15 rounded-xl px-4 py-2.5">
          {statusMeta.description}
        </p>
      </div>

      {/* Loan Summary + Status History */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Loan Parameters */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Loan Parameters</CardTitle>
            <CardDescription className="text-xs">
              Requested credit terms and indicative repayment projection.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
                <span className="text-slate-500 block">Requested Amount</span>
                <span className="text-sm font-bold text-slate-900 dark:text-white">
                  {formatCurrencyINR(application.requestedAmount)}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
                <span className="text-slate-500 block">Requested Tenure</span>
                <span className="text-sm font-bold text-slate-900 dark:text-white">
                  {application.requestedTenureMonths} Months
                </span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
                <span className="text-slate-500 block">Indicative EMI (from {formatPercentage(application.product.minInterestRate)})</span>
                <span className="text-sm font-bold text-blue-700 dark:text-blue-400">
                  {formatCurrencyINRPrecise(application.indicativeEmi)}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
                <span className="text-slate-500 block">Loan Purpose</span>
                <span className="text-sm font-semibold text-slate-900 dark:text-white">
                  {application.purpose || "Personal / General"}
                </span>
              </div>
            </div>

            {application.approvedAmount !== null && (
              <div className="p-4 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-xs space-y-1">
                <span className="font-bold text-emerald-900 dark:text-emerald-200 block">
                  Sanctioned Terms
                </span>
                <p className="text-emerald-800 dark:text-emerald-300">
                  Approved Amount: <strong>{formatCurrencyINR(application.approvedAmount)}</strong>
                  {application.approvedInterestRate !== null &&
                    ` • Rate: ${formatPercentage(application.approvedInterestRate)} p.a.`}
                  {application.approvedTenureMonths !== null &&
                    ` • Tenure: ${application.approvedTenureMonths} months`}
                </p>
              </div>
            )}

            {application.rejectionReason && (
              <div className="p-4 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 text-xs space-y-1">
                <span className="font-bold text-red-900 dark:text-red-200 block">
                  Decision Note
                </span>
                <p className="text-red-800 dark:text-red-300">{application.rejectionReason}</p>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Status History Timeline */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <Clock className="h-4 w-4 text-blue-600" /> Status History
            </CardTitle>
            <CardDescription className="text-xs">
              Applicant-visible lifecycle milestones recorded on this application.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {application.statusHistory.length === 0 ? (
              <div className="p-5 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-dashed border-slate-200 dark:border-slate-700 text-center text-xs text-slate-500">
                Application is currently in <strong>Draft</strong> stage. Lifecycle transitions will appear here once submitted.
              </div>
            ) : (
              <ol className="space-y-4">
                {application.statusHistory.map((item) => (
                  <li key={item.id} className="flex items-start gap-3 text-xs">
                    <div className="h-6 w-6 rounded-full bg-blue-50 dark:bg-blue-950/40 text-blue-600 flex items-center justify-center shrink-0 mt-0.5">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    </div>
                    <div className="flex-1 space-y-1 pb-3 border-b border-slate-100 dark:border-slate-800 last:border-0 last:pb-0">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <ApplicationStatusBadge status={item.fromStatus} />
                          <span className="text-slate-400">→</span>
                          <ApplicationStatusBadge status={item.toStatus} />
                        </div>
                        <span className="text-[11px] text-slate-500">
                          {formatIndianDateTime(item.createdAt)}
                        </span>
                      </div>
                      {item.changeReason && (
                        <p className="text-slate-600 dark:text-slate-400">
                          {item.changeReason}
                        </p>
                      )}
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Uploaded Documents */}
      <Card>
        <CardHeader className="pb-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <CardTitle className="text-base flex items-center gap-2">
              <FileText className="h-4 w-4 text-blue-600" /> Uploaded Documents ({application.documents.length})
            </CardTitle>
            <CardDescription className="text-xs">
              Documents are stored privately and streamed securely via authenticated download.
            </CardDescription>
          </div>
          {application.status === "DOCUMENTS_REQUIRED" && (
            <Button
              type="button"
              size="sm"
              onClick={handleResubmitDocuments}
              disabled={isResubmitting}
            >
              {isResubmitting && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
              {isResubmitting ? "Resubmitting..." : "Resubmit Documents for Review"}
            </Button>
          )}
        </CardHeader>
        <CardContent className="space-y-4">
          {application.status === "DOCUMENTS_REQUIRED" && (
            <div className="p-4 rounded-xl border border-amber-200 bg-amber-50/70 dark:border-amber-800 dark:bg-amber-950/20 space-y-3 text-xs">
              <div>
                <span className="font-semibold text-amber-900 dark:text-amber-200 block">
                  Action Required: Upload Replacement Documents
                </span>
                <p className="text-amber-800 dark:text-amber-300 mt-0.5">
                  Upload replacement PDF, PNG, or JPEG documents for any rejected or missing requirements below, then click Resubmit Documents for Review.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {application.product.documentRequirements.map((req) => (
                  <div
                    key={req.id}
                    className="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-white/80 dark:bg-slate-900/60 border border-amber-200/80 dark:border-amber-800/60"
                  >
                    <span className="font-medium text-slate-800 dark:text-slate-200 truncate">
                      {req.name}
                    </span>
                    <label className="shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-[11px] font-medium cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-700">
                      {uploadingReqId === req.id ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Upload className="h-3 w-3" />
                      )}
                      <span>Upload</span>
                      <input
                        type="file"
                        accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg"
                        className="sr-only"
                        disabled={uploadingReqId !== null}
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) {
                            void handleReplacementUpload(req.id, file);
                          }
                          e.target.value = "";
                        }}
                      />
                    </label>
                  </div>
                ))}
              </div>
            </div>
          )}

          {application.documents.length === 0 ? (
            <p className="text-xs text-slate-500 p-4 rounded-xl border border-dashed border-slate-200 dark:border-slate-800 text-center">
              No documents uploaded yet.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {application.documents.map((doc) => {
                const req = doc.requirementId ? requirementMap.get(doc.requirementId) : null;
                const canRemoveInDocsRequired =
                  application.status === "DOCUMENTS_REQUIRED" &&
                  (doc.verificationStatus === "PENDING" ||
                    doc.verificationStatus === "REJECTED");
                return (
                  <div
                    key={doc.id}
                    className="py-3 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-slate-900 dark:text-white">
                          {doc.originalFileName}
                        </span>
                        <Badge
                          variant={
                            doc.verificationStatus === "VERIFIED"
                              ? "success"
                              : doc.verificationStatus === "REJECTED"
                              ? "destructive"
                              : "outline"
                          }
                          className="text-[10px]"
                        >
                          {doc.verificationStatus}
                        </Badge>
                      </div>
                      <p className="text-[11px] text-slate-500">
                        {req ? `${req.name} • ` : ""}
                        {doc.mimeType} • {formatFileSize(doc.fileSizeBytes)} • Uploaded{" "}
                        {formatIndianDate(doc.uploadedAt)}
                      </p>
                      {doc.rejectionReason && (
                        <p className="text-[11px] text-red-600 dark:text-red-400">
                          Rejection reason: {doc.rejectionReason}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <a
                        href={`/api/applicant/applications/${encodeURIComponent(application.id)}/documents/${encodeURIComponent(doc.id)}`}
                      >
                        <Button variant="outline" size="sm" className="h-8 text-xs">
                          <Download className="h-3.5 w-3.5 mr-1.5" /> Download
                        </Button>
                      </a>
                      {canRemoveInDocsRequired && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-8 text-xs text-red-600 border-red-200 hover:bg-red-50"
                          onClick={() => void handleRemoveDocument(doc.id)}
                          disabled={deletingDocId === doc.id}
                          aria-label={`Remove ${doc.originalFileName}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Deterministic Eligibility Assessment Summary */}
      {application.assessment && (
        <Card>
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="text-base flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-emerald-600" /> Eligibility Assessment Summary
              </CardTitle>
              <Badge
                variant={
                  application.assessment.status === "ELIGIBLE"
                    ? "success"
                    : application.assessment.status === "CONDITIONAL"
                    ? "info"
                    : "destructive"
                }
              >
                {application.assessment.status}
              </Badge>
            </div>
            <CardDescription className="text-xs">
              Computed deterministically from institutional policy rules at submission.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
                <span className="text-slate-500 block">Calculated Borrowing Capacity</span>
                <span className="text-sm font-bold text-slate-900 dark:text-white">
                  {application.assessment.eligibleAmount !== null
                    ? formatCurrencyINR(application.assessment.eligibleAmount)
                    : "—"}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
                <span className="text-slate-500 block">Indicative Interest Rate</span>
                <span className="text-sm font-bold text-blue-700 dark:text-blue-400">
                  {application.assessment.indicativeInterestRate !== null
                    ? `${formatPercentage(application.assessment.indicativeInterestRate)} p.a.`
                    : "—"}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
                <span className="text-slate-500 block">Indicative Proposed EMI</span>
                <span className="text-sm font-bold text-slate-900 dark:text-white">
                  {application.assessment.indicativeEmi !== null
                    ? formatCurrencyINRPrecise(application.assessment.indicativeEmi)
                    : "—"}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
                <span className="text-slate-500 block">Existing FOIR</span>
                <span className="text-sm font-bold text-slate-900 dark:text-white">
                  {(() => {
                    const existingFoir =
                      application.assessment.existingFoirPercentage ??
                      application.assessment.foir;
                    return existingFoir !== null && existingFoir !== undefined
                      ? formatPercentage(existingFoir)
                      : "—";
                  })()}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
                <span className="text-slate-500 block">Total Proposed FOIR</span>
                <span className="text-sm font-bold text-slate-900 dark:text-white">
                  {application.assessment.totalFoirPercentage !== null &&
                  application.assessment.totalFoirPercentage !== undefined
                    ? formatPercentage(application.assessment.totalFoirPercentage)
                    : "—"}
                </span>
              </div>
            </div>

            <div className="space-y-2">
              {application.assessment.criteria.map((c) => (
                <div
                  key={c.id}
                  className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 flex items-start gap-3 text-xs"
                >
                  {c.passed ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
                  ) : (
                    <XCircle className="h-4 w-4 text-red-600 shrink-0 mt-0.5" />
                  )}
                  <div className="space-y-0.5 flex-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                        {c.criterionName}
                        {(c as { isMandatory?: boolean }).isMandatory !== undefined && (
                          <Badge
                            variant={(c as { isMandatory?: boolean }).isMandatory ? "outline" : "secondary"}
                            className="text-[9px] px-1.5 py-0"
                          >
                            {(c as { isMandatory?: boolean }).isMandatory ? "Mandatory" : "Optional"}
                          </Badge>
                        )}
                      </span>
                      <span className="text-[11px] text-slate-500">
                        Actual: <strong>{c.actualValue}</strong> • Required: {c.expectedValue}
                      </span>
                    </div>
                    <p className="text-slate-600 dark:text-slate-400">{c.explanation}</p>
                  </div>
                </div>
              ))}
            </div>

            <div className="flex items-start gap-2 p-3 rounded-xl bg-blue-50/70 dark:bg-blue-950/30 border border-blue-100 dark:border-blue-900/40 text-[11px] text-blue-800 dark:text-blue-300">
              <Info className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{application.assessment.disclaimer}</span>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
