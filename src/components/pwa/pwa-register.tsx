"use client";

import { useEffect } from "react";

export function PwaRegister() {
  useEffect(() => {
    if (
      typeof window === "undefined" ||
      !("serviceWorker" in navigator)
    ) {
      return;
    }

    navigator.serviceWorker
      .register("/sw.js", { scope: "/" })
      .catch((err) => {
        if (process.env.NODE_ENV !== "production") {
          console.warn("[PWA] Service worker registration skipped:", err);
        }
      });
  }, []);

  return null;
}
