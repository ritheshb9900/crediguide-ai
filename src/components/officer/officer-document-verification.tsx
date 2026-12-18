"use client";

import React, { useState } from "react";
import {
  FileText,
  Download,
  CheckCircle2,
  XCircle,
  Loader2,
  ShieldCheck,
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
  formatFileSize,
  formatIndianDateTime,
} from "@/components/applicant/application-status-badge";

export interface OfficerDocumentItem {
  id: string;
  requirementId: string | null;
  category: string;
  originalFileName: string;
  mimeType: string;
  fileSizeBytes: number;
  fileHash: string | null;
  verificationStatus: string;
  verifiedByUserId: string | null;
  verifiedByName: string | null;
  rejectionReason: string | null;
  verifiedAt: string | null;
  uploadedAt: string;
}

export interface OfficerRequirementItem {
  id: string;
  name: string;
  documentType: string;
  isMandatory: boolean;
}

interface OfficerDocumentVerificationProps {
  applicationId: string;
  applicationStatus: string;
  documents: OfficerDocumentItem[];
  requirements: OfficerRequirementItem[];
  onUpdated: (updatedApplication: unknown) => void;
  onError: (msg: string) => void;
  onSuccess: (msg: string) => void;
}

export function OfficerDocumentVerification({
  applicationId,
  applicationStatus,
  documents,
  requirements,
  onUpdated,
  onError,
  onSuccess,
}: OfficerDocumentVerificationProps) {
  const [rejectingDocId, setRejectingDocId] = useState<string | null>(null);
  const [rejectionReasons, setRejectionReasons] = useState<Record<string, string>>({});
  const [submittingDocId, setSubmittingDocId] = useState<string | null>(null);

  const reqMap = new Map(requirements.map((r) => [r.id, r]));
  const isFinalized =
    applicationStatus === "REJECTED" ||
    applicationStatus === "DISBURSED" ||
    applicationStatus === "WITHDRAWN";

  const handleDecision = async (
    docId: string,
    decision: "VERIFIED" | "REJECTED",
    reason?: string
  ) => {
    if (submittingDocId) return;
    setSubmittingDocId(docId);
    onError("");
    onSuccess("");

    try {
      const payload =
        decision === "REJECTED"
          ? { decision, rejectionReason: (reason ?? "").trim() }
          : { decision };

      const res = await fetch(
        `/api/officer/applications/${encodeURIComponent(applicationId)}/documents/${encodeURIComponent(docId)}/verify`,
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
        onError(json?.message || "Failed to record document verification decision.");
        return;
      }

      setRejectingDocId(null);
      onUpdated(json.application);
      onSuccess(
        decision === "VERIFIED"
          ? "Document verified successfully."
          : "Document marked as rejected."
      );
    } catch (err) {
      console.error("[Officer Document Verification] Error:", err);
      onError("Network error while verifying document.");
    } finally {
      setSubmittingDocId(null);
    }
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2">
          <FileText className="h-4 w-4 text-blue-600" /> Document Verification ({documents.length})
        </CardTitle>
        <CardDescription className="text-xs">
          Download uploaded files via authenticated private streaming and verify or reject each submission.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {documents.length === 0 ? (
          <div className="p-5 rounded-xl border border-dashed border-slate-200 dark:border-slate-800 text-center text-xs text-slate-500">
            No active documents are currently attached to this application.
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {documents.map((doc) => {
              const req = doc.requirementId ? reqMap.get(doc.requirementId) : null;
              const isRejecting = rejectingDocId === doc.id;
              const isBusy = submittingDocId === doc.id;

              return (
                <div key={doc.id} className="py-4 first:pt-0 last:pb-0 space-y-3">
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs">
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
                              : "warning"
                          }
                          className="text-[10px]"
                        >
                          {doc.verificationStatus}
                        </Badge>
                      </div>
                      <p className="text-[11px] text-slate-500">
                        {req ? `${req.name} • ` : `${doc.category} • `}
                        {doc.mimeType} • {formatFileSize(doc.fileSizeBytes)} • Uploaded{" "}
                        {formatIndianDateTime(doc.uploadedAt)}
                      </p>
                      {doc.verifiedAt && (
                        <p className="text-[11px] text-slate-500 flex items-center gap-1">
                          <ShieldCheck className="h-3 w-3 text-emerald-600" />
                          Reviewed by {doc.verifiedByName || "Officer"} on{" "}
                          {formatIndianDateTime(doc.verifiedAt)}
                        </p>
                      )}
                      {doc.rejectionReason && (
                        <p className="text-[11px] text-red-600 dark:text-red-400">
                          Rejection reason: {doc.rejectionReason}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <a
                        href={`/api/officer/applications/${encodeURIComponent(applicationId)}/documents/${encodeURIComponent(doc.id)}`}
                      >
                        <Button variant="outline" size="sm" className="h-8 text-xs">
                          <Download className="h-3.5 w-3.5 mr-1.5" /> Download
                        </Button>
                      </a>

                      {!isFinalized && (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            variant="default"
                            className="h-8 text-xs bg-emerald-600 hover:bg-emerald-700 text-white"
                            disabled={isBusy || doc.verificationStatus === "VERIFIED"}
                            onClick={() => void handleDecision(doc.id, "VERIFIED")}
                          >
                            {isBusy && !isRejecting ? (
                              <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />
                            ) : (
                              <CheckCircle2 className="h-3.5 w-3.5 mr-1" />
                            )}
                            Verify
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-8 text-xs border-red-200 text-red-700 hover:bg-red-50 dark:border-red-900 dark:text-red-400"
                            disabled={isBusy}
                            onClick={() =>
                              setRejectingDocId(isRejecting ? null : doc.id)
                            }
                          >
                            <XCircle className="h-3.5 w-3.5 mr-1" />
                            Reject
                          </Button>
                        </>
                      )}
                    </div>
                  </div>

                  {isRejecting && !isFinalized && (
                    <div className="p-3 rounded-xl bg-red-50/70 dark:bg-red-950/20 border border-red-200 dark:border-red-900 space-y-2.5 text-xs">
                      <label className="block font-medium text-red-900 dark:text-red-200">
                        Rejection Reason (required, min 5 characters)
                      </label>
                      <input
                        type="text"
                        value={rejectionReasons[doc.id] ?? ""}
                        onChange={(e) =>
                          setRejectionReasons((prev) => ({
                            ...prev,
                            [doc.id]: e.target.value,
                          }))
                        }
                        placeholder="e.g. Blurry scan or incomplete statement pages"
                        maxLength={500}
                        className="flex h-9 w-full rounded-lg border border-red-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:border-red-800 dark:bg-slate-900 dark:text-white"
                      />
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          disabled={isBusy}
                          onClick={() =>
                            void handleDecision(
                              doc.id,
                              "REJECTED",
                              rejectionReasons[doc.id] ?? ""
                            )
                          }
                        >
                          {isBusy && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}
                          Confirm Document Rejection
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={isBusy}
                          onClick={() => setRejectingDocId(null)}
                        >
                          Cancel
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
