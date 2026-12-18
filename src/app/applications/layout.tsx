import React from "react";
import ApplicantDashboardLayout from "@/app/dashboard/layout";

export default function ApplicationsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <ApplicantDashboardLayout>{children}</ApplicantDashboardLayout>;
}
