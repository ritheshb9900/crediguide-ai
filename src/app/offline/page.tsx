import React from "react";
import Link from "next/link";
import { WifiOff, ArrowLeft } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";

export default function OfflineFallbackPage() {
  return (
    <div className="min-h-[calc(100vh-12rem)] flex items-center justify-center px-4 py-12">
      <Card className="max-w-md w-full text-center">
        <CardContent className="p-8 space-y-4">
          <div className="h-12 w-12 rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 flex items-center justify-center mx-auto">
            <WifiOff className="h-6 w-6" aria-hidden="true" />
          </div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">
            You Are Currently Offline
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            For banking security and data privacy, CrediGuide AI does not store
            applicant profiles, financial records, uploaded documents, or
            authenticated portal sessions offline.
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Reconnect to the internet to continue using the Eligibility Assistant
            or your CrediGuide portal.
          </p>
          <div className="pt-2">
            <Link
              href="/"
              className="inline-flex items-center justify-center min-h-11 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold transition-colors"
            >
              <ArrowLeft className="h-4 w-4 mr-1.5" aria-hidden="true" />
              Return to CrediGuide Home
            </Link>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
