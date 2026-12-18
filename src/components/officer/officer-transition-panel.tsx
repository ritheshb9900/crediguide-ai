"use client";

import React, { useState } from "react";
import { GitBranch, AlertTriangle, Loader2 } from "lucide-react";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { formatCurrencyINR } from "@/lib/utils";

interface OfficerTransitionPanelProps {
  applicationId: string;
  currentStatus: string;
  allowedTransitions: string[];
  requestedAmount: number;
  requestedTenureMonths: number;
  defaultRate: number;
  approvalLimitAmount: number;
  onUpdated: (updatedApplication: unknown) => void;
  onError: (msg: string) => void;
  onSuccess: (msg: string) => void;
}

export function OfficerTransitionPanel({
  applicationId,
  currentStatus,
  allowedTransitions,
  requestedAmount,
  requestedTenureMonths,
  defaultRate,
  approvalLimitAmount,
  onUpdated,
  onError,
  onSuccess,
}: OfficerTransitionPanelProps) {
  const [selectedStatus, setSelectedStatus] = useState(allowedTransitions[0] ?? "");
  const toStatus = allowedTransitions.includes(selectedStatus)
    ? selectedStatus
    : (allowedTransitions[0] ?? "");
  const [changeReason, setChangeReason] = useState("");
  const [rejectionReason, setRejectionReason] = useState("");
  const [approvedAmount, setApprovedAmount] = useState(String(requestedAmount));
  const [approvedInterestRate, setApprovedInterestRate] = useState(String(defaultRate));
  const [approvedTenureMonths, setApprovedTenureMonths] = useState(
    String(requestedTenureMonths)
  );
  const [isSubmitting, setIsSubmitting] = useState(false);

  const effectiveApprovedAmount = Number(approvedAmount);
  const exceedsLimit =
    toStatus === "APPROVED" &&
    Number.isFinite(effectiveApprovedAmount) &&
    effectiveApprovedAmount > approvalLimitAmount;

  const handleTransition = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!toStatus || isSubmitting) return;
    setIsSubmitting(true);
    onError("");
    onSuccess("");

    try {
      const payload: Record<string, unknown> = {
        toStatus,
        changeReason: changeReason.trim(),
      };

      if (toStatus === "REJECTED") {
        payload.rejectionReason = rejectionReason.trim();
      } else if (toStatus === "APPROVED") {
        payload.approvedAmount = Number(approvedAmount);
        payload.approvedInterestRate = Number(approvedInterestRate);
        payload.approvedTenureMonths = Number(approvedTenureMonths);
      }

      const res = await fetch(
        `/api/officer/applications/${encodeURIComponent(applicationId)}/transition`,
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
        onError(json?.message || "Failed to update application status.");
        return;
      }

      setChangeReason("");
      setRejectionReason("");
      onUpdated(json.application);
      onSuccess(`Application transitioned to ${json.application.status}.`);
    } catch (err) {
      console.error("[Officer Transition] Error:", err);
      onError("Network error while updating application status.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2">
          <GitBranch className="h-4 w-4 text-blue-600" /> Workflow Status Transition
        </CardTitle>
        <CardDescription className="text-xs">
          Execute authorized underwriting stage transitions with approval-limit governance ({formatCurrencyINR(approvalLimitAmount)} max).
        </CardDescription>
      </CardHeader>
      <CardContent>
        {allowedTransitions.length === 0 ? (
          <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800 text-xs text-slate-500">
            No further officer status transitions are permitted from status <strong>{currentStatus}</strong>.
          </div>
        ) : (
          <form onSubmit={handleTransition} className="space-y-4 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="transition-target" className="text-xs">Next Workflow Status</Label>
                <select
                  id="transition-target"
                  value={toStatus}
                  onChange={(e) => setSelectedStatus(e.target.value)}
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                >
                  {allowedTransitions.map((st) => (
                    <option key={st} value={st}>{st}</option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="transition-reason" className="text-xs">Audit Change Reason *</Label>
                <input
                  id="transition-reason"
                  type="text"
                  required
                  minLength={5}
                  maxLength={500}
                  value={changeReason}
                  onChange={(e) => setChangeReason(e.target.value)}
                  placeholder="Explain the operational reason for this transition"
                  className="flex h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                />
              </div>
            </div>

            {toStatus === "APPROVED" && (
              <div className="p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-800 space-y-3">
                <span className="font-semibold text-emerald-900 dark:text-emerald-200 block">
                  Sanction Terms (Officer Authority Limit: {formatCurrencyINR(approvalLimitAmount)})
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <Label htmlFor="approved-amount" className="text-[11px]">Approved Amount (INR)</Label>
                    <input
                      id="approved-amount"
                      type="number"
                      min={1}
                      step="1"
                      required
                      value={approvedAmount}
                      onChange={(e) => setApprovedAmount(e.target.value)}
                      className="flex h-9 w-full rounded-lg border border-emerald-300 bg-white px-3 text-xs dark:border-emerald-800 dark:bg-slate-900 dark:text-white"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="approved-rate" className="text-[11px]">Approved Rate (% p.a.)</Label>
                    <input
                      id="approved-rate"
                      type="number"
                      min={0}
                      max={100}
                      step="0.01"
                      required
                      value={approvedInterestRate}
                      onChange={(e) => setApprovedInterestRate(e.target.value)}
                      className="flex h-9 w-full rounded-lg border border-emerald-300 bg-white px-3 text-xs dark:border-emerald-800 dark:bg-slate-900 dark:text-white"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="approved-tenure" className="text-[11px]">Approved Tenure (Months)</Label>
                    <input
                      id="approved-tenure"
                      type="number"
                      min={1}
                      max={360}
                      step="1"
                      required
                      value={approvedTenureMonths}
                      onChange={(e) => setApprovedTenureMonths(e.target.value)}
                      className="flex h-9 w-full rounded-lg border border-emerald-300 bg-white px-3 text-xs dark:border-emerald-800 dark:bg-slate-900 dark:text-white"
                    />
                  </div>
                </div>
                {exceedsLimit && (
                  <div className="flex items-start gap-2 text-amber-800 dark:text-amber-300 text-[11px]">
                    <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>
                      Approved amount exceeds your limit of {formatCurrencyINR(approvalLimitAmount)}. Choose <strong>RECOMMENDED</strong> to escalate this application for higher sanction authority.
                    </span>
                  </div>
                )}
              </div>
            )}

            {toStatus === "REJECTED" && (
              <div className="p-3 rounded-xl bg-red-50/70 dark:bg-red-950/20 border border-red-200 dark:border-red-900 space-y-1.5">
                <Label htmlFor="transition-rejection-reason" className="text-xs text-red-900 dark:text-red-200">
                  Formal Rejection Reason * (min 5 characters)
                </Label>
                <textarea
                  id="transition-rejection-reason"
                  rows={2}
                  required
                  minLength={5}
                  maxLength={1000}
                  value={rejectionReason}
                  onChange={(e) => setRejectionReason(e.target.value)}
                  placeholder="Provide objective policy-aligned rejection rationale"
                  className="flex w-full rounded-lg border border-red-300 bg-white p-2.5 text-xs dark:border-red-800 dark:bg-slate-900 dark:text-white"
                />
              </div>
            )}

            <div className="flex justify-end">
              <Button type="submit" size="sm" disabled={isSubmitting || exceedsLimit}>
                {isSubmitting && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
                {isSubmitting ? "Applying Transition..." : `Transition to ${toStatus}`}
              </Button>
            </div>
          </form>
        )}
      </CardContent>
    </Card>
  );
}
