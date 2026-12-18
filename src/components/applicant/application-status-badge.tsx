import React from "react";
import { Badge } from "@/components/ui/badge";

export interface StatusDisplayMeta {
  variant: "success" | "info" | "warning" | "secondary" | "destructive" | "outline";
  label: string;
  description: string;
}

export function getApplicationStatusMeta(status: string): StatusDisplayMeta {
  switch (status) {
    case "APPROVED":
      return {
        variant: "success",
        label: "Approved",
        description: "Formal credit sanction granted by authorized bank personnel.",
      };
    case "DISBURSED":
      return {
        variant: "success",
        label: "Disbursed",
        description: "Sanctioned loan proceeds have been disbursed.",
      };
    case "CONDITIONALLY_ELIGIBLE":
      return {
        variant: "info",
        label: "Conditionally Eligible",
        description: "Eligible subject to bank underwriting conditions.",
      };
    case "RECOMMENDED":
      return {
        variant: "info",
        label: "Recommended",
        description: "Recommended by credit officer for final sanction.",
      };
    case "UNDER_REVIEW":
      return {
        variant: "info",
        label: "Under Review",
        description: "Application is currently undergoing bank underwriting review.",
      };
    case "SUBMITTED":
      return {
        variant: "info",
        label: "Submitted",
        description: "Submitted and queued for initial bank scrutiny.",
      };
    case "DOCUMENTS_REQUIRED":
      return {
        variant: "warning",
        label: "Documents Required",
        description: "Additional or clearer documentation requested by the bank.",
      };
    case "DRAFT":
      return {
        variant: "secondary",
        label: "Draft",
        description: "Saved draft awaiting completion and formal submission.",
      };
    case "REJECTED":
      return {
        variant: "destructive",
        label: "Rejected",
        description: "Application was not approved during underwriting.",
      };
    case "WITHDRAWN":
      return {
        variant: "outline",
        label: "Withdrawn",
        description: "Application was withdrawn by the applicant.",
      };
    default:
      return {
        variant: "secondary",
        label: status,
        description: "Application status updated.",
      };
  }
}

export function ApplicationStatusBadge({
  status,
  className = "text-[10px] px-2 py-0.5",
}: {
  status: string;
  className?: string;
}) {
  const meta = getApplicationStatusMeta(status);
  return (
    <Badge variant={meta.variant} className={className}>
      {meta.label}
    </Badge>
  );
}

export function formatIndianDate(dateStr: string | null | undefined): string {
  if (!dateStr) return "—";
  try {
    return new Date(dateStr).toLocaleDateString("en-IN", {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  } catch {
    return dateStr;
  }
}

export function formatIndianDateTime(dateStr: string | null | undefined): string {
  if (!dateStr) return "—";
  try {
    return new Date(dateStr).toLocaleString("en-IN", {
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return dateStr;
  }
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
