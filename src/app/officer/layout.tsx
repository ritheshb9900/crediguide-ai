import React from "react";
import { OfficerPortalShell } from "@/components/officer/officer-portal-shell";

export default function OfficerLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <OfficerPortalShell>{children}</OfficerPortalShell>;
}
