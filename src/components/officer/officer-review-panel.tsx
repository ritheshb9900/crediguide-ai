"use client";

import React, { useState } from "react";
import { ClipboardCheck, Loader2, MessageSquarePlus } from "lucide-react";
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
import { formatIndianDateTime } from "@/components/applicant/application-status-badge";

export interface OfficerReviewHistoryItem {
  id: string;
  stage: string;
  recommendation: string;
  decision: string;
  recommendedAmount: number | null;
  recommendedRate: number | null;
  recommendedTenure: number | null;
  reviewNotes: string;
  conditions: string | null;
  createdAt: string;
  officer: {
    id: string;
    name: string;
    employeeCode: string | null;
    designation: string | null;
    department: string | null;
  };
}

interface OfficerReviewPanelProps {
  applicationId: string;
  applicationStatus: string;
  requestedAmount: number;
  requestedTenureMonths: number;
  defaultRate: number;
  approvalLimitAmount: number;
  reviews: OfficerReviewHistoryItem[];
  onUpdated: (updatedApplication: unknown) => void;
  onError: (msg: string) => void;
  onSuccess: (msg: string) => void;
}

const REVIEW_STAGES = [
  { value: "INITIAL_SCRUTINY", label: "Initial Scrutiny" },
  { value: "DOCUMENT_VERIFICATION", label: "Document Verification" },
  { value: "CREDIT_APPRAISAL", label: "Credit Appraisal" },
  { value: "RISK_ASSESSMENT", label: "Risk Assessment" },
  { value: "FINAL_APPROVAL", label: "Final Approval" },
];

const RECOMMENDATIONS = [
  { value: "RECOMMEND_APPROVAL", label: "Recommend Approval" },
  { value: "RECOMMEND_REJECTION", label: "Recommend Rejection" },
  { value: "REQUEST_MORE_INFO", label: "Request More Information" },
  { value: "ESCALATE_TO_COMMITTEE", label: "Escalate to Credit Committee" },
];

const DECISIONS = [
  { value: "PENDING", label: "Pending" },
  { value: "APPROVED", label: "Approved" },
  { value: "DEFERRED", label: "Deferred" },
  { value: "REJECTED", label: "Rejected" },
];

export function OfficerReviewPanel({
  applicationId,
  applicationStatus,
  requestedAmount,
  requestedTenureMonths,
  defaultRate,
  approvalLimitAmount,
  reviews,
  onUpdated,
  onError,
  onSuccess,
}: OfficerReviewPanelProps) {
  const [stage, setStage] = useState("INITIAL_SCRUTINY");
  const [recommendation, setRecommendation] = useState("RECOMMEND_APPROVAL");
  const [decision, setDecision] = useState("PENDING");
  const [recommendedAmount, setRecommendedAmount] = useState(String(requestedAmount));
  const [recommendedRate, setRecommendedRate] = useState(String(defaultRate));
  const [recommendedTenure, setRecommendedTenure] = useState(String(requestedTenureMonths));
  const [reviewNotes, setReviewNotes] = useState("");
  const [conditions, setConditions] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const isClosed =
    applicationStatus === "REJECTED" ||
    applicationStatus === "DISBURSED" ||
    applicationStatus === "WITHDRAWN";

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setIsSubmitting(true);
    onError("");
    onSuccess("");

    try {
      const payload: Record<string, unknown> = {
        stage,
        recommendation,
        decision,
        reviewNotes: reviewNotes.trim(),
        conditions: conditions.trim() ? conditions.trim() : null,
      };

      if (recommendedAmount.trim()) {
        const parsedAmount = Number(recommendedAmount);
        if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
          onError("Recommended amount must be a valid positive number.");
          setIsSubmitting(false);
          return;
        }
        payload.recommendedAmount = parsedAmount;
      }

      if (recommendedRate.trim()) {
        const parsedRate = Number(recommendedRate);
        if (!Number.isFinite(parsedRate) || parsedRate < 0) {
          onError("Recommended interest rate must be a valid non-negative number.");
          setIsSubmitting(false);
          return;
        }
        payload.recommendedRate = parsedRate;
      }

      if (recommendedTenure.trim()) {
        const parsedTenure = Number(recommendedTenure);
        if (!Number.isInteger(parsedTenure) || parsedTenure < 1) {
          onError("Recommended tenure must be a whole number of months.");
          setIsSubmitting(false);
          return;
        }
        payload.recommendedTenure = parsedTenure;
      }

      const res = await fetch(
        `/api/officer/applications/${encodeURIComponent(applicationId)}/reviews`,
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
      if (!res.ok || !json?.success || !json?.application) {
        onError(json?.message || "Failed to record underwriting review.");
        return;
      }

      setReviewNotes("");
      setConditions("");
      onUpdated(json.application);
      onSuccess("Append-only officer review recorded.");
    } catch (err) {
      console.error("[Officer Review] Submit error:", err);
      onError("Network error while recording officer review.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2">
          <ClipboardCheck className="h-4 w-4 text-blue-600" /> Internal Underwriting Reviews ({reviews.length})
        </CardTitle>
        <CardDescription className="text-xs">
          Append-only underwriting findings, stipulations, and recommendations. Never exposed to applicant endpoints.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {!isClosed && (
          <form onSubmit={handleSubmit} className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800 space-y-4 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                <MessageSquarePlus className="h-3.5 w-3.5 text-blue-600" /> Add Review Entry
              </span>
              <span className="text-[11px] text-slate-500">
                Your approval authority: {formatCurrencyINR(approvalLimitAmount)}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="review-stage" className="text-xs">Review Stage</Label>
                <select
                  id="review-stage"
                  value={stage}
                  onChange={(e) => setStage(e.target.value)}
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                >
                  {REVIEW_STAGES.map((s) => (
                    <option key={s.value} value={s.value}>{s.label}</option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="review-recommendation" className="text-xs">Recommendation</Label>
                <select
                  id="review-recommendation"
                  value={recommendation}
                  onChange={(e) => setRecommendation(e.target.value)}
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                >
                  {RECOMMENDATIONS.map((r) => (
                    <option key={r.value} value={r.value}>{r.label}</option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="review-decision" className="text-xs">Stage Decision</Label>
                <select
                  id="review-decision"
                  value={decision}
                  onChange={(e) => setDecision(e.target.value)}
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                >
                  {DECISIONS.map((d) => (
                    <option key={d.value} value={d.value}>{d.label}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="review-amount" className="text-xs">Recommended Amount (INR)</Label>
                <input
                  id="review-amount"
                  type="number"
                  min={1}
                  step="1"
                  value={recommendedAmount}
                  onChange={(e) => setRecommendedAmount(e.target.value)}
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="review-rate" className="text-xs">Recommended Rate (%)</Label>
                <input
                  id="review-rate"
                  type="number"
                  min={0}
                  max={100}
                  step="0.01"
                  value={recommendedRate}
                  onChange={(e) => setRecommendedRate(e.target.value)}
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="review-tenure" className="text-xs">Recommended Tenure (Mos)</Label>
                <input
                  id="review-tenure"
                  type="number"
                  min={1}
                  max={360}
                  step="1"
                  value={recommendedTenure}
                  onChange={(e) => setRecommendedTenure(e.target.value)}
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="review-notes" className="text-xs">Internal Review Notes *</Label>
              <textarea
                id="review-notes"
                rows={3}
                value={reviewNotes}
                onChange={(e) => setReviewNotes(e.target.value)}
                required
                minLength={5}
                maxLength={4000}
                placeholder="Record credit appraisal findings, income verification observations, or risk concerns..."
                className="flex w-full rounded-lg border border-slate-300 bg-white p-3 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="review-conditions" className="text-xs">Sanction Conditions / Stipulations (Optional)</Label>
              <input
                id="review-conditions"
                type="text"
                value={conditions}
                onChange={(e) => setConditions(e.target.value)}
                maxLength={2000}
                placeholder="e.g. Subject to latest bank statement NACH mandate verification"
                className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              />
            </div>

            <div className="flex justify-end">
              <Button type="submit" size="sm" disabled={isSubmitting}>
                {isSubmitting && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
                {isSubmitting ? "Recording..." : "Record Review"}
              </Button>
            </div>
          </form>
        )}

        {reviews.length === 0 ? (
          <p className="text-xs text-slate-500 text-center py-3">
            No internal officer reviews recorded yet.
          </p>
        ) : (
          <div className="space-y-3">
            {reviews.map((rev) => (
              <div
                key={rev.id}
                className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="outline" className="text-[10px]">{rev.stage}</Badge>
                    <Badge variant="info" className="text-[10px]">{rev.recommendation}</Badge>
                    <Badge
                      variant={
                        rev.decision === "APPROVED"
                          ? "success"
                          : rev.decision === "REJECTED"
                          ? "destructive"
                          : "secondary"
                      }
                      className="text-[10px]"
                    >
                      {rev.decision}
                    </Badge>
                  </div>
                  <span className="text-[11px] text-slate-500">
                    {formatIndianDateTime(rev.createdAt)}
                  </span>
                </div>

                <p className="text-slate-700 dark:text-slate-300 leading-relaxed">
                  {rev.reviewNotes}
                </p>

                {rev.conditions && (
                  <p className="text-[11px] text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 px-2.5 py-1.5 rounded-md">
                    Conditions: {rev.conditions}
                  </p>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-slate-500 border-t border-slate-100 dark:border-slate-800">
                  <span>
                    {rev.officer.name}
                    {rev.officer.employeeCode ? ` (${rev.officer.employeeCode})` : ""}
                    {rev.officer.designation ? ` • ${rev.officer.designation}` : ""}
                  </span>
                  <span>
                    {rev.recommendedAmount !== null && formatCurrencyINR(rev.recommendedAmount)}
                    {rev.recommendedRate !== null && ` • ${formatPercentage(rev.recommendedRate)}`}
                    {rev.recommendedTenure !== null && ` • ${rev.recommendedTenure} mos`}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
