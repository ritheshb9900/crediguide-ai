"use client";

import React, { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ArrowLeft,
  AlertCircle,
  RefreshCw,
  User,
  Briefcase,
  ShieldCheck,
  CheckCircle2,
  XCircle,
  Clock,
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
  formatIndianDate,
  formatIndianDateTime,
} from "@/components/applicant/application-status-badge";
import {
  OfficerDocumentVerification,
  OfficerDocumentItem,
  OfficerRequirementItem,
} from "@/components/officer/officer-document-verification";
import {
  OfficerReviewPanel,
  OfficerReviewHistoryItem,
} from "@/components/officer/officer-review-panel";
import { OfficerTransitionPanel } from "@/components/officer/officer-transition-panel";
import {
  OfficerReassessmentPanel,
  OfficerAssessmentHistoryItem,
  OfficerVerificationItem,
} from "@/components/officer/officer-reassessment-panel";

interface OfficerApplicationDetail {
  id: string;
  applicationNumber: string;
  status: string;
  assessmentId?: string | null;
  activeVerificationId?: string | null;
  canVerifyFinancials?: boolean;
  canReassess?: boolean;
  staleness?: {
    isStale: boolean;
    reasons: string[];
    checkedAt: string;
  };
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
  allowedTransitions: string[];
  updatedAt: string;
  applicant: {
    id: string;
    fullName: string;
    email: string;
    phone: string | null;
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
  };
  product: {
    id: string;
    productCode: string;
    name: string;
    minInterestRate: number;
    maxInterestRate: number;
    documentRequirements: OfficerRequirementItem[];
  };
  documents: OfficerDocumentItem[];
  assessment: OfficerAssessmentHistoryItem | null;
  assessments?: OfficerAssessmentHistoryItem[];
  activeVerification?: OfficerVerificationItem | null;
  financialVerifications?: OfficerVerificationItem[];
  reviews: OfficerReviewHistoryItem[];
  statusHistory: Array<{
    id: string;
    fromStatus: string;
    toStatus: string;
    changeReason: string | null;
    createdAt: string;
    changedBy: {
      id: string;
      name: string;
      role: string;
    } | null;
  }>;
}

function useSafeApplicationId(): string {
  try {
    const params = useParams<{ id?: string }>();
    if (params?.id) return String(params.id);
  } catch {
    // Outside Next.js App Router context during isolated SSR tests
  }
  return "";
}

export default function OfficerApplicationWorkspacePage() {
  const applicationId = useSafeApplicationId();
  const [application, setApplication] = useState<OfficerApplicationDetail | null>(null);
  const [approvalLimitAmount, setApprovalLimitAmount] = useState(500000);
  const [isLoading, setIsLoading] = useState(() => Boolean(applicationId));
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
    if (!applicationId) return;
    let cancelled = false;

    async function loadDetail() {
      try {
        const res = await fetch(
          `/api/officer/applications/${encodeURIComponent(applicationId)}`,
          {
            method: "GET",
            headers: { Accept: "application/json" },
            credentials: "include",
          }
        );
        const json = await res.json().catch(() => null);
        if (cancelled) return;

        if (!res.ok || !json?.success || !json?.application) {
          setError(json?.message || "Failed to load underwriting workspace.");
          return;
        }
        setApplication(json.application as OfficerApplicationDetail);
        if (json.officer?.approvalLimitAmount !== undefined) {
          setApprovalLimitAmount(Number(json.officer.approvalLimitAmount));
        }
        setError(null);
      } catch (err) {
        if (!cancelled) {
          console.error("[Officer Workspace] Load error:", err);
          setError("Network error while loading application dossier.");
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    }

    void loadDetail();
    return () => {
      cancelled = true;
    };
  }, [applicationId, reloadKey]);

  const handleUpdatedApplication = useCallback((updated: unknown) => {
    if (updated && typeof updated === "object") {
      setApplication(updated as OfficerApplicationDetail);
    }
  }, []);

  if (isLoading) {
    return (
      <div className="space-y-6 max-w-6xl mx-auto" role="status" aria-label="Loading underwriting workspace">
        <div className="h-28 bg-slate-200 dark:bg-slate-800 rounded-2xl animate-pulse" />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="h-56 bg-slate-200 dark:bg-slate-800 rounded-xl animate-pulse" />
          <div className="h-56 bg-slate-200 dark:bg-slate-800 rounded-xl animate-pulse" />
        </div>
      </div>
    );
  }

  if (error || !application) {
    return (
      <div className="max-w-3xl mx-auto space-y-4">
        <Link
          href="/officer/applications"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 dark:text-slate-400"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> Back to Assigned Queue
        </Link>
        <Card className="border-red-200 bg-red-50/50 dark:border-red-900/50 dark:bg-red-950/20">
          <CardContent className="p-6 text-center space-y-4">
            <AlertCircle className="h-8 w-8 text-red-600 mx-auto" />
            <div>
              <h1 className="text-base font-semibold text-red-900 dark:text-red-200">
                Application Workspace Unavailable
              </h1>
              <p className="text-sm text-red-700 dark:text-red-300 mt-1">
                {error || "This application cannot be accessed."}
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

  const defaultRate =
    application.assessment?.indicativeInterestRate ??
    application.product.minInterestRate;

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      <div className="flex items-center justify-between gap-3">
        <Link
          href="/officer/applications"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 dark:text-slate-400"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> Back to Assigned Queue
        </Link>
        <Button variant="outline" size="sm" onClick={reload}>
          <RefreshCw className="h-3.5 w-3.5 mr-1.5" /> Refresh Dossier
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

      {/* Application Dossier Header */}
      <div className="p-6 rounded-2xl bg-gradient-to-r from-slate-900 via-blue-950 to-indigo-950 text-white shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl sm:text-2xl font-bold font-mono tracking-tight">
              {application.applicationNumber}
            </h1>
            <ApplicationStatusBadge status={application.status} className="text-xs px-2.5 py-0.5" />
          </div>
          <p className="text-xs sm:text-sm text-slate-300">
            {application.product.name} ({application.product.productCode}) • Applicant: {application.applicant.fullName}
          </p>
        </div>
        <div className="text-xs text-slate-300 sm:text-right">
          <span className="block">
            Submitted:{" "}
            <strong className="text-white">
              {application.submissionDate ? formatIndianDate(application.submissionDate) : "—"}
            </strong>
          </span>
          <span className="block mt-0.5">
            Updated: <strong className="text-white">{formatIndianDateTime(application.updatedAt)}</strong>
          </span>
        </div>
      </div>

      {/* Borrower & Loan Terms Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <User className="h-4 w-4 text-blue-600" /> Borrower Lending Profile
            </CardTitle>
            <CardDescription className="text-xs">
              Minimized personal, employment, financial, and residential verification profile.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-2 gap-3 text-xs">
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
              <span className="text-slate-500 block">Applicant Name</span>
              <span className="font-semibold text-slate-900 dark:text-white">
                {application.applicant.fullName}
              </span>
            </div>
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
              <span className="text-slate-500 block">Age / Contact</span>
              <span className="font-semibold text-slate-900 dark:text-white">
                {application.applicant.age ?? "—"} yrs • {application.applicant.phone || "—"}
              </span>
            </div>
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
              <span className="text-slate-500 block">Employment</span>
              <span className="font-semibold text-slate-900 dark:text-white">
                {application.applicant.employmentType} ({application.applicant.workExperienceYears ?? "—"} yrs)
              </span>
            </div>
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
              <span className="text-slate-500 block">Employer / Practice</span>
              <span className="font-semibold text-slate-900 dark:text-white">
                {application.applicant.employerName || "—"}
              </span>
            </div>
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
              <span className="text-slate-500 block">Monthly Net Income</span>
              <span className="font-bold text-slate-900 dark:text-white">
                {formatCurrencyINR(application.applicant.monthlyNetIncome)}
              </span>
            </div>
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
              <span className="text-slate-500 block">Existing Monthly EMI</span>
              <span className="font-semibold text-slate-900 dark:text-white">
                {formatCurrencyINR(application.applicant.existingMonthlyEmi)}
              </span>
            </div>
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
              <span className="text-slate-500 block">Credit Bureau Score</span>
              <span className="font-bold text-blue-700 dark:text-blue-400">
                {application.applicant.creditScore ?? "Not Reported"}
              </span>
            </div>
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
              <span className="text-slate-500 block">Location / Residence</span>
              <span className="font-semibold text-slate-900 dark:text-white">
                {[application.applicant.city, application.applicant.state, application.applicant.pincode]
                  .filter(Boolean)
                  .join(", ") || "—"}{" "}
                {application.applicant.residenceType ? `(${application.applicant.residenceType})` : ""}
              </span>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <Briefcase className="h-4 w-4 text-blue-600" /> Requested Terms & Decision Summary
            </CardTitle>
            <CardDescription className="text-xs">
              Requested facility details and finalized decision parameters.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-3">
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
                <span className="text-slate-500 block">Indicative EMI</span>
                <span className="font-semibold text-blue-700 dark:text-blue-400">
                  {formatCurrencyINRPrecise(application.indicativeEmi)}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
                <span className="text-slate-500 block">Purpose</span>
                <span className="font-semibold text-slate-900 dark:text-white">
                  {application.purpose || "General"}
                </span>
              </div>
            </div>

            {application.approvedAmount !== null && (
              <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800">
                <span className="font-bold text-emerald-900 dark:text-emerald-200 block">
                  Sanctioned Loan Terms
                </span>
                <p className="text-emerald-800 dark:text-emerald-300 mt-0.5">
                  Approved Amount: <strong>{formatCurrencyINR(application.approvedAmount)}</strong>
                  {application.approvedInterestRate !== null &&
                    ` • Rate: ${formatPercentage(application.approvedInterestRate)} p.a.`}
                  {application.approvedTenureMonths !== null &&
                    ` • Tenure: ${application.approvedTenureMonths} months`}
                </p>
              </div>
            )}

            {application.rejectionReason && (
              <div className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800">
                <span className="font-bold text-red-900 dark:text-red-200 block">
                  Recorded Rejection Reason
                </span>
                <p className="text-red-800 dark:text-red-300 mt-0.5">
                  {application.rejectionReason}
                </p>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Deterministic Eligibility Assessment Breakdown */}
      {application.assessment && (
        <Card>
          <CardHeader className="pb-3 flex flex-row items-center justify-between gap-2">
            <div>
              <CardTitle className="text-base flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-emerald-600" /> Deterministic Eligibility Assessment
              </CardTitle>
              <CardDescription className="text-xs">
                {application.assessment.summary}
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {application.assessment.riskTier && (
                <Badge
                  variant={
                    application.assessment.riskTier === "LOW"
                      ? "success"
                      : application.assessment.riskTier === "HIGH"
                      ? "destructive"
                      : "outline"
                  }
                >
                  Risk Tier: {application.assessment.riskTier}
                  {application.assessment.riskScore !== null &&
                  application.assessment.riskScore !== undefined
                    ? ` (${application.assessment.riskScore}/100)`
                    : ""}
                </Badge>
              )}
              {application.assessment.confidenceScore !== null &&
                application.assessment.confidenceScore !== undefined && (
                  <Badge variant="secondary" className="text-[10px]">
                    Data Confidence: {Math.round(application.assessment.confidenceScore * 100)}%
                  </Badge>
                )}
              <Badge variant={application.assessment.status === "ELIGIBLE" ? "success" : "info"}>
                Eligibility: {application.assessment.status}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-4 text-xs">
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
                <span className="text-slate-500 block">Eligible Capacity</span>
                <span className="font-bold text-slate-900 dark:text-white">
                  {application.assessment.eligibleAmount !== null
                    ? formatCurrencyINR(application.assessment.eligibleAmount)
                    : "—"}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
                <span className="text-slate-500 block">Existing FOIR</span>
                <span className="font-bold text-slate-900 dark:text-white">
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
                <span className="font-bold text-slate-900 dark:text-white">
                  {application.assessment.totalFoirPercentage !== null &&
                  application.assessment.totalFoirPercentage !== undefined
                    ? formatPercentage(application.assessment.totalFoirPercentage)
                    : "—"}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
                <span className="text-slate-500 block">Indicative Rate</span>
                <span className="font-bold text-blue-700 dark:text-blue-400">
                  {application.assessment.indicativeInterestRate !== null
                    ? `${formatPercentage(application.assessment.indicativeInterestRate)}`
                    : "—"}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
                <span className="text-slate-500 block">Proposed EMI</span>
                <span className="font-bold text-slate-900 dark:text-white">
                  {application.assessment.indicativeEmi !== null
                    ? formatCurrencyINRPrecise(application.assessment.indicativeEmi)
                    : "—"}
                </span>
              </div>
            </div>

            <div className="space-y-2">
              {application.assessment.criteria.map((c) => (
                <div
                  key={c.id}
                  className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 flex items-start gap-2.5"
                >
                  {c.passed ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
                  ) : (
                    <XCircle className="h-4 w-4 text-red-600 shrink-0 mt-0.5" />
                  )}
                  <div className="flex-1 space-y-0.5">
                    <div className="flex flex-wrap justify-between gap-2">
                      <span className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                        {c.criterionName}
                        {c.isMandatory !== undefined && (
                          <Badge variant={c.isMandatory ? "outline" : "secondary"} className="text-[9px] px-1.5 py-0">
                            {c.isMandatory ? "Mandatory" : "Optional"}
                          </Badge>
                        )}
                      </span>
                      <span className="text-[11px] text-slate-500">
                        Actual: <strong>{c.actualValue}</strong> • Req: {c.expectedValue}
                      </span>
                    </div>
                    <p className="text-slate-600 dark:text-slate-400">{c.explanation}</p>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Document Verification */}
      <OfficerDocumentVerification
        applicationId={application.id}
        applicationStatus={application.status}
        documents={application.documents}
        requirements={application.product.documentRequirements}
        onUpdated={handleUpdatedApplication}
        onError={(m) => setActionError(m || null)}
        onSuccess={(m) => setActionSuccess(m || null)}
      />

      {/* Officer Intelligence: Financial Verification, Staleness & Reassessment History */}
      <OfficerReassessmentPanel
        applicationId={application.id}
        canVerifyFinancials={Boolean(application.canVerifyFinancials)}
        canReassess={Boolean(application.canReassess)}
        declaredApplicant={{
          monthlyNetIncome: application.applicant.monthlyNetIncome,
          existingMonthlyEmi: application.applicant.existingMonthlyEmi,
          creditScore: application.applicant.creditScore,
          employmentType: application.applicant.employmentType,
          employerName: application.applicant.employerName,
          workExperienceYears: application.applicant.workExperienceYears,
        }}
        activeVerification={application.activeVerification ?? null}
        financialVerifications={application.financialVerifications ?? []}
        staleness={
          application.staleness ?? {
            isStale: false,
            reasons: [],
            checkedAt: application.updatedAt,
          }
        }
        assessments={
          application.assessments && application.assessments.length > 0
            ? application.assessments
            : application.assessment
            ? [application.assessment]
            : []
        }
        onUpdated={handleUpdatedApplication}
        onError={(m) => setActionError(m || null)}
        onSuccess={(m) => setActionSuccess(m || null)}
      />

      {/* Transition Panel + Append-Only Reviews */}
      <OfficerTransitionPanel
        applicationId={application.id}
        currentStatus={application.status}
        allowedTransitions={application.allowedTransitions}
        requestedAmount={application.requestedAmount}
        requestedTenureMonths={application.requestedTenureMonths}
        defaultRate={defaultRate}
        approvalLimitAmount={approvalLimitAmount}
        onUpdated={handleUpdatedApplication}
        onError={(m) => setActionError(m || null)}
        onSuccess={(m) => setActionSuccess(m || null)}
      />

      <OfficerReviewPanel
        applicationId={application.id}
        applicationStatus={application.status}
        requestedAmount={application.requestedAmount}
        requestedTenureMonths={application.requestedTenureMonths}
        defaultRate={defaultRate}
        approvalLimitAmount={approvalLimitAmount}
        reviews={application.reviews}
        onUpdated={handleUpdatedApplication}
        onError={(m) => setActionError(m || null)}
        onSuccess={(m) => setActionSuccess(m || null)}
      />

      {/* Status History */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Clock className="h-4 w-4 text-blue-600" /> Application Status History
          </CardTitle>
        </CardHeader>
        <CardContent>
          {application.statusHistory.length === 0 ? (
            <p className="text-xs text-slate-500">No status transitions recorded.</p>
          ) : (
            <ol className="space-y-3 text-xs">
              {application.statusHistory.map((item) => (
                <li
                  key={item.id}
                  className="p-3 rounded-xl border border-slate-100 dark:border-slate-800 space-y-1"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <ApplicationStatusBadge status={item.fromStatus} />
                      <span className="text-slate-400">→</span>
                      <ApplicationStatusBadge status={item.toStatus} />
                    </div>
                    <span className="text-[11px] text-slate-500">
                      {formatIndianDateTime(item.createdAt)}
                      {item.changedBy ? ` • ${item.changedBy.name} (${item.changedBy.role})` : ""}
                    </span>
                  </div>
                  {item.changeReason && (
                    <p className="text-slate-600 dark:text-slate-400">{item.changeReason}</p>
                  )}
                </li>
              ))}
            </ol>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
