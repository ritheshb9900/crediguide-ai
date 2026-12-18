import React from "react";
import { AdminPortalShell } from "@/components/admin/admin-portal-shell";

export default function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <AdminPortalShell>{children}</AdminPortalShell>;
}
