"use client";

import React, { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileCheck2,
  History,
  Loader2,
  RefreshCw,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  formatCurrencyINR,
  formatCurrencyINRPrecise,
  formatPercentage,
} from "@/lib/utils";
import { formatIndianDateTime } from "@/components/applicant/application-status-badge";

export interface OfficerVerificationItem {
  id: string;
  verifiedMonthlyNetIncome: number | null;
  verifiedExistingMonthlyEmi: number | null;
  verifiedCreditScore: number | null;
  verifiedEmploymentType: string | null;
  verifiedEmployerName: string | null;
  verifiedWorkExperienceYears: number | null;
  verificationReason: string;
  isActive: boolean;
  verifiedAt: string;
  verifiedBy: {
    id: string;
    name: string;
    employeeCode: string | null;
    designation: string | null;
    department: string | null;
  };
}

export interface OfficerAssessmentCriterionItem {
  id: string;
  ruleId?: string | null;
  criterionName: string;
  criterionCategory?: string;
  passed: boolean;
  actualValue: string;
  expectedValue: string;
  explanation: string;
  isMandatory?: boolean;
}

export interface OfficerAssessmentHistoryItem {
  id: string;
  isLatest: boolean;
  status: string;
  requestedAmount: number;
  requestedTenureMonths: number;
  eligibleAmount: number | null;
  indicativeInterestRate: number | null;
  indicativeEmi: number | null;
  foir: number | null;
  existingFoirPercentage?: number | null;
  totalFoirPercentage?: number | null;
  confidenceScore?: number | null;
  riskTier: string | null;
  riskScore?: number | null;
  summary: string;
  source: string;
  reassessmentReason?: string | null;
  financialVerificationId?: string | null;
  triggeredBy?: {
    id: string;
    name: string;
    employeeCode: string | null;
    designation: string | null;
    department: string | null;
  } | null;
  createdAt: string;
  criteria: OfficerAssessmentCriterionItem[];
}

interface OfficerReassessmentPanelProps {
  applicationId: string;
  canVerifyFinancials: boolean;
  canReassess: boolean;
  declaredApplicant: {
    monthlyNetIncome: number;
    existingMonthlyEmi: number;
    creditScore: number | null;
    employmentType: string;
    employerName: string | null;
    workExperienceYears: number | null;
  };
  activeVerification: OfficerVerificationItem | null;
  financialVerifications: OfficerVerificationItem[];
  staleness: {
    isStale: boolean;
    reasons: string[];
    checkedAt: string;
  };
  assessments: OfficerAssessmentHistoryItem[];
  onUpdated: (updatedApplication: unknown) => void;
  onError: (message: string) => void;
  onSuccess: (message: string) => void;
}

export function OfficerReassessmentPanel({
  applicationId,
  canVerifyFinancials,
  canReassess,
  declaredApplicant,
  activeVerification,
  financialVerifications,
  staleness,
  assessments,
  onUpdated,
  onError,
  onSuccess,
}: OfficerReassessmentPanelProps) {
  const [reassessReason, setReassessReason] = useState("");
  const [isReassessing, setIsReassessing] = useState(false);

  const [showVerifyForm, setShowVerifyForm] = useState(false);
  const [verifiedIncome, setVerifiedIncome] = useState("");
  const [verifiedEmi, setVerifiedEmi] = useState("");
  const [verifiedScore, setVerifiedScore] = useState("");
  const [verifiedEmployment, setVerifiedEmployment] = useState("");
  const [verifiedEmployer, setVerifiedEmployer] = useState("");
  const [verifiedExperience, setVerifiedExperience] = useState("");
  const [verificationReason, setVerificationReason] = useState("");
  const [isSubmittingVerification, setIsSubmittingVerification] = useState(false);

  const [expandedAssessmentId, setExpandedAssessmentId] = useState<string | null>(null);

  const handleRecordVerification = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingVerification) return;
    onError("");
    onSuccess("");

    const payload: Record<string, unknown> = {
      verificationReason: verificationReason.trim(),
    };
    if (verifiedIncome.trim() !== "") {
      payload.verifiedMonthlyNetIncome = Number(verifiedIncome);
    }
    if (verifiedEmi.trim() !== "") {
      payload.verifiedExistingMonthlyEmi = Number(verifiedEmi);
    }
    if (verifiedScore.trim() !== "") {
      payload.verifiedCreditScore = Number(verifiedScore);
    }
    if (verifiedEmployment.trim() !== "") {
      payload.verifiedEmploymentType = verifiedEmployment.trim();
    }
    if (verifiedEmployer.trim() !== "") {
      payload.verifiedEmployerName = verifiedEmployer.trim();
    }
    if (verifiedExperience.trim() !== "") {
      payload.verifiedWorkExperienceYears = Number(verifiedExperience);
    }

    setIsSubmittingVerification(true);
    try {
      const res = await fetch(
        `/api/officer/applications/${encodeURIComponent(applicationId)}/verifications`,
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
        onError(json?.message || "Failed to record financial verification.");
        return;
      }
      onUpdated(json.application);
      onSuccess("Officer financial verification saved without altering applicant-declared profile.");
      setVerifiedIncome("");
      setVerifiedEmi("");
      setVerifiedScore("");
      setVerifiedEmployment("");
      setVerifiedEmployer("");
      setVerifiedExperience("");
      setVerificationReason("");
      setShowVerifyForm(false);
    } catch (err) {
      console.error("[Officer Financial Verification] Error:", err);
      onError("Network error while saving financial verification.");
    } finally {
      setIsSubmittingVerification(false);
    }
  };

  const handleTriggerReassessment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isReassessing) return;
    onError("");
    onSuccess("");

    setIsReassessing(true);
    try {
      const res = await fetch(
        `/api/officer/applications/${encodeURIComponent(applicationId)}/reassess`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          credentials: "include",
          body: JSON.stringify({
            reassessmentReason: reassessReason.trim(),
          }),
        }
      );
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        onError(json?.message || "Failed to trigger application reassessment.");
        return;
      }
      onUpdated(json.application);
      onSuccess("Deterministic reassessment completed and recorded in assessment history.");
      setReassessReason("");
    } catch (err) {
      console.error("[Officer Reassessment] Error:", err);
      onError("Network error while executing reassessment.");
    } finally {
      setIsReassessing(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* 1. Assessment Staleness & Officer Reassessment Trigger */}
      <Card
        className={
          staleness.isStale
            ? "border-amber-300 dark:border-amber-800/80"
            : undefined
        }
      >
        <CardHeader className="pb-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <CardTitle className="text-base flex items-center gap-2">
              {staleness.isStale ? (
                <AlertTriangle className="h-4 w-4 text-amber-600" />
              ) : (
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              )}
              Reassessment &amp; Policy Currency
            </CardTitle>
            <CardDescription className="text-xs">
              Deterministic reassessment uses active admin policy rules and{" "}
              {activeVerification
                ? "the active officer-verified financial snapshot"
                : "applicant-declared financial figures"}
              . Reassessment never auto-approves or auto-rejects a loan.
            </CardDescription>
          </div>
          <Badge variant={staleness.isStale ? "warning" : "success"}>
            {staleness.isStale ? "Potentially Stale" : "Current with Inputs & Policy"}
          </Badge>
        </CardHeader>
        <CardContent className="space-y-4 text-xs">
          {staleness.isStale && staleness.reasons.length > 0 && (
            <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 space-y-1.5">
              <p className="font-semibold text-amber-900 dark:text-amber-300 flex items-center gap-1.5">
                <ShieldAlert className="h-3.5 w-3.5" />
                Staleness Indicators Detected
              </p>
              <ul className="list-disc pl-5 space-y-0.5 text-amber-800 dark:text-amber-200">
                {staleness.reasons.map((r, idx) => (
                  <li key={idx}>{r}</li>
                ))}
              </ul>
            </div>
          )}

          {canReassess ? (
            <form
              onSubmit={handleTriggerReassessment}
              className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row gap-3 items-stretch sm:items-end"
            >
              <div className="flex-1 space-y-1">
                <Label htmlFor="reassessment-reason" className="text-xs">
                  Reassessment Reason *
                </Label>
                <input
                  id="reassessment-reason"
                  required
                  minLength={5}
                  maxLength={1000}
                  value={reassessReason}
                  onChange={(e) => setReassessReason(e.target.value)}
                  placeholder="e.g. Re-evaluating after salary slip verification and updated MAX_FOIR policy..."
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <Button type="submit" size="sm" disabled={isReassessing}>
                {isReassessing ? (
                  <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
                )}
                Trigger Reassessment
              </Button>
            </form>
          ) : (
            <p className="text-slate-500 italic">
              Reassessment is disabled in the current terminal or finalized application state.
            </p>
          )}
        </CardContent>
      </Card>

      {/* 2. Applicant-Declared vs. Officer-Verified Financials */}
      <Card>
        <CardHeader className="pb-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <CardTitle className="text-base flex items-center gap-2">
              <FileCheck2 className="h-4 w-4 text-blue-600" /> Financial Verification &amp; Overrides
            </CardTitle>
            <CardDescription className="text-xs">
              Applicant-declared figures remain preserved. Verified corrections apply strictly to officer reassessment.
            </CardDescription>
          </div>
          {canVerifyFinancials && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setShowVerifyForm((v) => !v)}
            >
              {showVerifyForm ? "Cancel" : "Record Verified Financials"}
            </Button>
          )}
        </CardHeader>
        <CardContent className="space-y-4 text-xs">
          {/* Mobile Stacked Financial Comparison Cards */}
          <div className="md:hidden space-y-2.5">
            {[
              {
                label: "Monthly Net Income",
                declared: formatCurrencyINR(declaredApplicant.monthlyNetIncome),
                verified:
                  activeVerification?.verifiedMonthlyNetIncome !== null &&
                  activeVerification?.verifiedMonthlyNetIncome !== undefined
                    ? formatCurrencyINR(activeVerification.verifiedMonthlyNetIncome)
                    : null,
                effective: formatCurrencyINR(
                  activeVerification?.verifiedMonthlyNetIncome ??
                    declaredApplicant.monthlyNetIncome
                ),
              },
              {
                label: "Existing Monthly EMI",
                declared: formatCurrencyINR(declaredApplicant.existingMonthlyEmi),
                verified:
                  activeVerification?.verifiedExistingMonthlyEmi !== null &&
                  activeVerification?.verifiedExistingMonthlyEmi !== undefined
                    ? formatCurrencyINR(activeVerification.verifiedExistingMonthlyEmi)
                    : null,
                effective: formatCurrencyINR(
                  activeVerification?.verifiedExistingMonthlyEmi ??
                    declaredApplicant.existingMonthlyEmi
                ),
              },
              {
                label: "Credit Bureau Score",
                declared: String(declaredApplicant.creditScore ?? "Not provided"),
                verified:
                  activeVerification?.verifiedCreditScore !== null &&
                  activeVerification?.verifiedCreditScore !== undefined
                    ? String(activeVerification.verifiedCreditScore)
                    : null,
                effective: String(
                  activeVerification?.verifiedCreditScore ??
                    declaredApplicant.creditScore ??
                    "Not provided"
                ),
              },
              {
                label: "Employment Type",
                declared: declaredApplicant.employmentType,
                verified: activeVerification?.verifiedEmploymentType || null,
                effective:
                  activeVerification?.verifiedEmploymentType ??
                  declaredApplicant.employmentType,
              },
              {
                label: "Employer / Work Experience",
                declared: `${declaredApplicant.employerName || "—"} (${
                  declaredApplicant.workExperienceYears !== null
                    ? `${declaredApplicant.workExperienceYears} yrs`
                    : "N/A"
                })`,
                verified:
                  activeVerification?.verifiedEmployerName ||
                  (activeVerification?.verifiedWorkExperienceYears !== null &&
                    activeVerification?.verifiedWorkExperienceYears !== undefined)
                    ? `${activeVerification?.verifiedEmployerName || "—"} (${
                        activeVerification?.verifiedWorkExperienceYears !== null &&
                        activeVerification?.verifiedWorkExperienceYears !== undefined
                          ? `${activeVerification.verifiedWorkExperienceYears} yrs`
                          : "—"
                      })`
                    : null,
                effective: `${
                  activeVerification?.verifiedEmployerName ??
                  declaredApplicant.employerName ??
                  "—"
                } (${
                  activeVerification?.verifiedWorkExperienceYears ??
                  declaredApplicant.workExperienceYears ??
                  "N/A"
                }${
                  activeVerification?.verifiedWorkExperienceYears != null ||
                  declaredApplicant.workExperienceYears != null
                    ? " yrs"
                    : ""
                })`,
              },
            ].map((row) => (
              <div
                key={row.label}
                className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 space-y-1.5"
              >
                <div className="font-semibold text-slate-900 dark:text-white">
                  {row.label}
                </div>
                <div className="grid grid-cols-1 gap-1 text-[11px]">
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Applicant-Declared:</span>
                    <span className="font-medium text-slate-800 dark:text-slate-200">{row.declared}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Officer-Verified:</span>
                    {row.verified ? (
                      <Badge variant="info" className="text-[10px]">{row.verified}</Badge>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </div>
                  <div className="flex justify-between gap-2 pt-1 border-t border-slate-200/70 dark:border-slate-800">
                    <span className="text-slate-600 dark:text-slate-400 font-medium">Effective:</span>
                    <span className="font-bold text-slate-900 dark:text-white">{row.effective}</span>
                  </div>
                </div>
              </div>
            ))}
          </div>

          {/* Desktop Comparison Table */}
          <div className="hidden md:block overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300">
                  <th className="py-2 px-3 font-semibold">Field</th>
                  <th className="py-2 px-3 font-semibold">Applicant-Declared</th>
                  <th className="py-2 px-3 font-semibold">Active Officer-Verified</th>
                  <th className="py-2 px-3 font-semibold">Effective for Reassessment</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                <tr>
                  <td className="py-2 px-3 font-medium">Monthly Net Income</td>
                  <td className="py-2 px-3">
                    {formatCurrencyINR(declaredApplicant.monthlyNetIncome)}
                  </td>
                  <td className="py-2 px-3">
                    {activeVerification?.verifiedMonthlyNetIncome !== null &&
                    activeVerification?.verifiedMonthlyNetIncome !== undefined ? (
                      <Badge variant="info">
                        {formatCurrencyINR(activeVerification.verifiedMonthlyNetIncome)}
                      </Badge>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  <td className="py-2 px-3 font-semibold">
                    {formatCurrencyINR(
                      activeVerification?.verifiedMonthlyNetIncome ??
                        declaredApplicant.monthlyNetIncome
                    )}
                  </td>
                </tr>
                <tr>
                  <td className="py-2 px-3 font-medium">Existing Monthly EMI</td>
                  <td className="py-2 px-3">
                    {formatCurrencyINR(declaredApplicant.existingMonthlyEmi)}
                  </td>
                  <td className="py-2 px-3">
                    {activeVerification?.verifiedExistingMonthlyEmi !== null &&
                    activeVerification?.verifiedExistingMonthlyEmi !== undefined ? (
                      <Badge variant="info">
                        {formatCurrencyINR(activeVerification.verifiedExistingMonthlyEmi)}
                      </Badge>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  <td className="py-2 px-3 font-semibold">
                    {formatCurrencyINR(
                      activeVerification?.verifiedExistingMonthlyEmi ??
                        declaredApplicant.existingMonthlyEmi
                    )}
                  </td>
                </tr>
                <tr>
                  <td className="py-2 px-3 font-medium">Credit Bureau Score</td>
                  <td className="py-2 px-3">
                    {declaredApplicant.creditScore ?? "Not provided"}
                  </td>
                  <td className="py-2 px-3">
                    {activeVerification?.verifiedCreditScore !== null &&
                    activeVerification?.verifiedCreditScore !== undefined ? (
                      <Badge variant="info">
                        {activeVerification.verifiedCreditScore}
                      </Badge>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  <td className="py-2 px-3 font-semibold">
                    {activeVerification?.verifiedCreditScore ??
                      declaredApplicant.creditScore ??
                      "Not provided"}
                  </td>
                </tr>
                <tr>
                  <td className="py-2 px-3 font-medium">Employment Type</td>
                  <td className="py-2 px-3">{declaredApplicant.employmentType}</td>
                  <td className="py-2 px-3">
                    {activeVerification?.verifiedEmploymentType ? (
                      <Badge variant="info">
                        {activeVerification.verifiedEmploymentType}
                      </Badge>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  <td className="py-2 px-3 font-semibold">
                    {activeVerification?.verifiedEmploymentType ??
                      declaredApplicant.employmentType}
                  </td>
                </tr>
                <tr>
                  <td className="py-2 px-3 font-medium">Employer / Work Experience</td>
                  <td className="py-2 px-3">
                    {declaredApplicant.employerName || "—"} (
                    {declaredApplicant.workExperienceYears !== null
                      ? `${declaredApplicant.workExperienceYears} yrs`
                      : "N/A"}
                    )
                  </td>
                  <td className="py-2 px-3">
                    {activeVerification?.verifiedEmployerName ||
                    activeVerification?.verifiedWorkExperienceYears !== null &&
                      activeVerification?.verifiedWorkExperienceYears !== undefined ? (
                      <Badge variant="info">
                        {activeVerification?.verifiedEmployerName || "—"} (
                        {activeVerification?.verifiedWorkExperienceYears !== null &&
                        activeVerification?.verifiedWorkExperienceYears !== undefined
                          ? `${activeVerification.verifiedWorkExperienceYears} yrs`
                          : "—"}
                        )
                      </Badge>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  <td className="py-2 px-3 font-semibold">
                    {activeVerification?.verifiedEmployerName ??
                      declaredApplicant.employerName ??
                      "—"}{" "}
                    (
                    {activeVerification?.verifiedWorkExperienceYears ??
                      declaredApplicant.workExperienceYears ??
                      "N/A"}
                    {activeVerification?.verifiedWorkExperienceYears != null ||
                    declaredApplicant.workExperienceYears != null
                      ? " yrs"
                      : ""}
                    )
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          {activeVerification && (
            <div className="p-3 rounded-xl bg-blue-50/70 dark:bg-blue-950/20 border border-blue-200 dark:border-blue-900/50 space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-blue-900 dark:text-blue-200">
                  Active Verification by {activeVerification.verifiedBy.name}
                  {activeVerification.verifiedBy.employeeCode
                    ? ` (${activeVerification.verifiedBy.employeeCode})`
                    : ""}
                </span>
                <span className="text-[11px] text-blue-700 dark:text-blue-300">
                  {formatIndianDateTime(activeVerification.verifiedAt)}
                </span>
              </div>
              <p className="text-blue-800 dark:text-blue-300">
                Reason: {activeVerification.verificationReason}
              </p>
            </div>
          )}

          {showVerifyForm && canVerifyFinancials && (
            <form
              onSubmit={handleRecordVerification}
              className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-3 gap-3"
            >
              <div className="space-y-1">
                <Label htmlFor="ver-income" className="text-xs">
                  Verified Monthly Net Income (₹)
                </Label>
                <input
                  id="ver-income"
                  type="number"
                  min={1}
                  step="0.01"
                  value={verifiedIncome}
                  onChange={(e) => setVerifiedIncome(e.target.value)}
                  placeholder={String(declaredApplicant.monthlyNetIncome)}
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="ver-emi" className="text-xs">
                  Verified Existing EMI (₹)
                </Label>
                <input
                  id="ver-emi"
                  type="number"
                  min={0}
                  step="0.01"
                  value={verifiedEmi}
                  onChange={(e) => setVerifiedEmi(e.target.value)}
                  placeholder={String(declaredApplicant.existingMonthlyEmi)}
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="ver-score" className="text-xs">
                  Verified Credit Score (300–900)
                </Label>
                <input
                  id="ver-score"
                  type="number"
                  min={300}
                  max={900}
                  value={verifiedScore}
                  onChange={(e) => setVerifiedScore(e.target.value)}
                  placeholder={
                    declaredApplicant.creditScore !== null
                      ? String(declaredApplicant.creditScore)
                      : "e.g. 740"
                  }
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="ver-emp-type" className="text-xs">
                  Verified Employment Type
                </Label>
                <select
                  id="ver-emp-type"
                  value={verifiedEmployment}
                  onChange={(e) => setVerifiedEmployment(e.target.value)}
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                >
                  <option value="">Keep unchanged</option>
                  <option value="SALARIED">SALARIED</option>
                  <option value="SELF_EMPLOYED">SELF_EMPLOYED</option>
                  <option value="SELF_EMPLOYED_PROFESSIONAL">
                    SELF_EMPLOYED_PROFESSIONAL
                  </option>
                  <option value="SELF_EMPLOYED_BUSINESS">
                    SELF_EMPLOYED_BUSINESS
                  </option>
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="ver-employer" className="text-xs">
                  Verified Employer Name
                </Label>
                <input
                  id="ver-employer"
                  maxLength={150}
                  value={verifiedEmployer}
                  onChange={(e) => setVerifiedEmployer(e.target.value)}
                  placeholder={declaredApplicant.employerName || "Employer name"}
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="ver-exp" className="text-xs">
                  Verified Work Experience (Years)
                </Label>
                <input
                  id="ver-exp"
                  type="number"
                  min={0}
                  max={70}
                  step="0.5"
                  value={verifiedExperience}
                  onChange={(e) => setVerifiedExperience(e.target.value)}
                  placeholder={
                    declaredApplicant.workExperienceYears !== null
                      ? String(declaredApplicant.workExperienceYears)
                      : "e.g. 5"
                  }
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <div className="sm:col-span-2 space-y-1">
                <Label htmlFor="ver-reason" className="text-xs">
                  Verification Reason *
                </Label>
                <input
                  id="ver-reason"
                  required
                  minLength={5}
                  maxLength={1000}
                  value={verificationReason}
                  onChange={(e) => setVerificationReason(e.target.value)}
                  placeholder="Cite documentary evidence (e.g. Verified 3 months salary slips and Form 16)..."
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900"
                />
              </div>
              <div className="flex items-end justify-end">
                <Button
                  type="submit"
                  size="sm"
                  disabled={isSubmittingVerification}
                >
                  {isSubmittingVerification && (
                    <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                  )}
                  Save Verified Values
                </Button>
              </div>
            </form>
          )}

          {financialVerifications.length > 0 && (
            <div className="space-y-1.5 pt-1">
              <p className="font-semibold text-slate-700 dark:text-slate-300">
                Verification Audit History ({financialVerifications.length})
              </p>
              <div className="divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800">
                {financialVerifications.map((ver) => (
                  <div
                    key={ver.id}
                    className="p-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                  >
                    <div className="space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant={ver.isActive ? "success" : "secondary"}>
                          {ver.isActive ? "Active Snapshot" : "Historical (Superseded)"}
                        </Badge>
                        <span className="font-medium text-slate-900 dark:text-white">
                          {ver.verifiedBy.name}
                          {ver.verifiedBy.employeeCode
                            ? ` (${ver.verifiedBy.employeeCode})`
                            : ""}
                        </span>
                      </div>
                      <p className="text-slate-600 dark:text-slate-400">
                        {ver.verificationReason}
                      </p>
                    </div>
                    <span className="text-[11px] text-slate-500 shrink-0">
                      {formatIndianDateTime(ver.verifiedAt)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* 3. Chronological Eligibility Assessment History */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <History className="h-4 w-4 text-blue-600" /> Eligibility Assessment History ({assessments.length})
          </CardTitle>
          <CardDescription className="text-xs">
            Every submitted and officer-triggered assessment is preserved immutably with its exact policy criteria snapshot.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-xs">
          {assessments.length === 0 ? (
            <p className="text-slate-500">No historical assessments recorded.</p>
          ) : (
            assessments.map((hist) => {
              const isExpanded = expandedAssessmentId === hist.id;
              const existingFoir = hist.existingFoirPercentage ?? hist.foir;
              return (
                <div
                  key={hist.id}
                  className={`p-3.5 rounded-xl border ${
                    hist.isLatest
                      ? "border-blue-300 bg-blue-50/30 dark:border-blue-800/70 dark:bg-blue-950/15"
                      : "border-slate-200 dark:border-slate-800"
                  } space-y-2.5`}
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant={hist.isLatest ? "default" : "secondary"}>
                        {hist.isLatest ? "Latest Assessment" : "Historical Snapshot"}
                      </Badge>
                      <Badge
                        variant={hist.status === "ELIGIBLE" ? "success" : "info"}
                      >
                        {hist.status}
                      </Badge>
                      {hist.riskTier && (
                        <Badge
                          variant={
                            hist.riskTier === "LOW"
                              ? "success"
                              : hist.riskTier === "HIGH"
                              ? "destructive"
                              : "outline"
                          }
                        >
                          Risk: {hist.riskTier}
                          {hist.riskScore !== null && hist.riskScore !== undefined
                            ? ` (${hist.riskScore}/100)`
                            : ""}
                        </Badge>
                      )}
                      {hist.confidenceScore !== null &&
                        hist.confidenceScore !== undefined && (
                          <Badge variant="outline">
                            Confidence: {Math.round(hist.confidenceScore * 100)}%
                          </Badge>
                        )}
                      <span className="font-mono text-[10px] text-slate-500">
                        {hist.source}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 text-[11px] text-slate-500">
                      <Clock className="h-3.5 w-3.5" />
                      <span>{formatIndianDateTime(hist.createdAt)}</span>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-6 px-2 text-[11px]"
                        onClick={() =>
                          setExpandedAssessmentId(isExpanded ? null : hist.id)
                        }
                      >
                        {isExpanded
                          ? "Hide Criteria"
                          : `Criteria (${hist.criteria.length})`}
                      </Button>
                    </div>
                  </div>

                  {hist.triggeredBy && (
                    <p className="text-[11px] text-slate-600 dark:text-slate-300">
                      Triggered by <strong>{hist.triggeredBy.name}</strong>
                      {hist.triggeredBy.employeeCode
                        ? ` (${hist.triggeredBy.employeeCode})`
                        : ""}
                      {hist.reassessmentReason
                        ? ` — "${hist.reassessmentReason}"`
                        : ""}
                    </p>
                  )}

                  {hist.financialVerificationId && (
                    <p className="text-[11px] text-blue-700 dark:text-blue-300 font-mono">
                      Evaluated with Financial Verification Snapshot: {hist.financialVerificationId}
                    </p>
                  )}

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                    <div>
                      <span className="text-slate-500 block">Eligible Capacity</span>
                      <strong>
                        {hist.eligibleAmount !== null
                          ? formatCurrencyINR(hist.eligibleAmount)
                          : "—"}
                      </strong>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Proposed EMI</span>
                      <strong>
                        {hist.indicativeEmi !== null
                          ? formatCurrencyINRPrecise(hist.indicativeEmi)
                          : "—"}
                      </strong>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Existing FOIR</span>
                      <strong>
                        {existingFoir !== null && existingFoir !== undefined
                          ? formatPercentage(existingFoir)
                          : "—"}
                      </strong>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Total FOIR</span>
                      <strong>
                        {hist.totalFoirPercentage !== null &&
                        hist.totalFoirPercentage !== undefined
                          ? formatPercentage(hist.totalFoirPercentage)
                          : "—"}
                      </strong>
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
                      {hist.criteria.map((c) => (
                        <div
                          key={c.id}
                          className="flex items-start gap-2 text-[11px] p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
                        >
                          {c.passed ? (
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0 mt-0.5" />
                          ) : (
                            <XCircle className="h-3.5 w-3.5 text-red-600 shrink-0 mt-0.5" />
                          )}
                          <div className="flex-1">
                            <div className="flex flex-wrap justify-between gap-1">
                              <span className="font-semibold">{c.criterionName}</span>
                              <span className="text-slate-500">
                                {c.actualValue} | Req: {c.expectedValue}
                              </span>
                            </div>
                            <p className="text-slate-600 dark:text-slate-400">
                              {c.explanation}
                            </p>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </CardContent>
      </Card>
    </div>
  );
}
