"use client";

import React, { useEffect, useState, useMemo, type FormEvent } from "react";
import {
  User,
  Briefcase,
  IndianRupee,
  MapPin,
  Lock,
  CheckCircle2,
  AlertCircle,
  Loader2,
  RotateCcw,
  Save,
  UserCheck,
  RefreshCw,
} from "lucide-react";
import { useAuth } from "@/contexts/auth-context";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { formatCurrencyINR } from "@/lib/utils";

interface ProfileCompletion {
  percentage: number;
  isComplete: boolean;
  completedFields: number;
  totalFields: number;
  missingFields: string[];
}

interface ApplicantProfileResponse {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  dateOfBirth: string | null;
  age: number | null;
  employmentType: string;
  employerName: string | null;
  workExperienceYears: number | null;
  monthlyNetIncome: number;
  existingMonthlyEmi: number;
  creditScore: number | null;
  city: string | null;
  state: string | null;
  pincode: string | null;
  residenceType: string | null;
  profileCompletion: ProfileCompletion;
  updatedAt: string;
}

interface ProfileFormValues {
  firstName: string;
  lastName: string;
  phone: string;
  dateOfBirth: string;
  employmentType: string;
  employerName: string;
  workExperienceYears: string;
  monthlyNetIncome: string;
  existingMonthlyEmi: string;
  creditScore: string;
  city: string;
  state: string;
  pincode: string;
  residenceType: string;
}

type FieldErrors = Partial<Record<keyof ProfileFormValues, string>>;

const EMPLOYMENT_OPTIONS = [
  { value: "SALARIED", label: "Salaried" },
  { value: "SELF_EMPLOYED", label: "Self-Employed" },
  { value: "SELF_EMPLOYED_PROFESSIONAL", label: "Self-Employed Professional" },
  { value: "SELF_EMPLOYED_BUSINESS", label: "Self-Employed Business Owner" },
] as const;

const RESIDENCE_OPTIONS = [
  { value: "OWNED", label: "Owned" },
  { value: "RENTED", label: "Rented" },
  { value: "PARENTAL", label: "Parental / Family Owned" },
  { value: "COMPANY_PROVIDED", label: "Company Provided" },
] as const;

function profileToFormValues(p: ApplicantProfileResponse): ProfileFormValues {
  return {
    firstName: p.firstName || "",
    lastName: p.lastName || "",
    phone: p.phone || "",
    dateOfBirth: p.dateOfBirth || "",
    employmentType:
      p.employmentType && p.employmentType !== "UNSPECIFIED"
        ? p.employmentType
        : "",
    employerName: p.employerName || "",
    workExperienceYears:
      p.workExperienceYears !== null && p.workExperienceYears !== undefined
        ? String(p.workExperienceYears)
        : "",
    monthlyNetIncome:
      p.monthlyNetIncome > 0 ? String(p.monthlyNetIncome) : "",
    existingMonthlyEmi:
      p.existingMonthlyEmi !== null && p.existingMonthlyEmi !== undefined
        ? String(p.existingMonthlyEmi)
        : "0",
    creditScore:
      p.creditScore !== null && p.creditScore !== undefined
        ? String(p.creditScore)
        : "",
    city: p.city || "",
    state: p.state || "",
    pincode: p.pincode || "",
    residenceType: p.residenceType || "",
  };
}

function buildPartialPayload(
  current: ProfileFormValues,
  baseline: ProfileFormValues
): { payload: Record<string, unknown>; errors: FieldErrors } {
  const errors: FieldErrors = {};
  const payload: Record<string, unknown> = {};

  // 1. First Name
  if (current.firstName !== baseline.firstName) {
    const trimmed = current.firstName.trim();
    if (trimmed.length < 2) {
      errors.firstName = "First name must be at least 2 characters long.";
    } else if (trimmed.length > 50) {
      errors.firstName = "First name must not exceed 50 characters.";
    } else {
      payload.firstName = trimmed;
    }
  }

  // 2. Last Name
  if (current.lastName !== baseline.lastName) {
    const trimmed = current.lastName.trim();
    if (trimmed.length < 1) {
      errors.lastName = "Last name must be at least 1 character long.";
    } else if (trimmed.length > 50) {
      errors.lastName = "Last name must not exceed 50 characters.";
    } else {
      payload.lastName = trimmed;
    }
  }

  // 3. Phone
  if (current.phone !== baseline.phone) {
    const trimmed = current.phone.trim();
    if (trimmed === "") {
      payload.phone = null;
    } else if (!/^[6-9]\d{9}$/.test(trimmed)) {
      errors.phone = "Phone number must be a valid 10-digit Indian mobile number.";
    } else {
      payload.phone = trimmed;
    }
  }

  // 4. Date of Birth
  if (current.dateOfBirth !== baseline.dateOfBirth) {
    const trimmed = current.dateOfBirth.trim();
    if (trimmed === "") {
      payload.dateOfBirth = null;
    } else if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      errors.dateOfBirth = "Date of birth must be a valid ISO date (YYYY-MM-DD).";
    } else {
      const [y, m, d] = trimmed.split("-").map(Number);
      const parsed = new Date(Date.UTC(y, m - 1, d));
      const now = new Date();
      const todayUtc = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
      );
      if (
        Number.isNaN(parsed.getTime()) ||
        parsed.getUTCFullYear() !== y ||
        parsed.getUTCMonth() !== m - 1 ||
        parsed.getUTCDate() !== d
      ) {
        errors.dateOfBirth = "Please enter a valid calendar date.";
      } else if (parsed.getTime() >= todayUtc.getTime()) {
        errors.dateOfBirth = "Date of birth must be in the past.";
      } else {
        let age = now.getUTCFullYear() - y;
        if (
          now.getUTCMonth() < m - 1 ||
          (now.getUTCMonth() === m - 1 && now.getUTCDate() < d)
        ) {
          age -= 1;
        }
        if (age < 18) {
          errors.dateOfBirth = "Applicant must be at least 18 years old.";
        } else if (age > 100) {
          errors.dateOfBirth = "Date of birth exceeds supported age range.";
        } else {
          payload.dateOfBirth = trimmed;
        }
      }
    }
  }

  // 5. Employment Type
  if (current.employmentType !== baseline.employmentType) {
    if (current.employmentType !== "") {
      payload.employmentType = current.employmentType;
    } else {
      errors.employmentType = "Please select a valid employment type.";
    }
  }

  // 6. Employer Name
  if (current.employerName !== baseline.employerName) {
    const trimmed = current.employerName.trim();
    if (trimmed === "") {
      payload.employerName = null;
    } else if (trimmed.length > 100) {
      errors.employerName = "Employer name must not exceed 100 characters.";
    } else {
      payload.employerName = trimmed;
    }
  }

  // 7. Work Experience
  if (current.workExperienceYears !== baseline.workExperienceYears) {
    const trimmed = current.workExperienceYears.trim();
    if (trimmed === "") {
      payload.workExperienceYears = null;
    } else {
      const val = Number(trimmed);
      if (Number.isNaN(val) || !Number.isFinite(val)) {
        errors.workExperienceYears = "Work experience must be a valid number.";
      } else if (val < 0 || val > 50) {
        errors.workExperienceYears = "Work experience must be between 0 and 50 years.";
      } else {
        payload.workExperienceYears = val;
      }
    }
  }

  // 8. Monthly Net Income
  if (current.monthlyNetIncome !== baseline.monthlyNetIncome) {
    const trimmed = current.monthlyNetIncome.trim();
    const val = Number(trimmed);
    if (trimmed === "" || Number.isNaN(val) || !Number.isFinite(val)) {
      errors.monthlyNetIncome = "Please enter a valid monthly net income.";
    } else if (val <= 0) {
      errors.monthlyNetIncome = "Monthly net income must be greater than zero.";
    } else if (val > 100000000) {
      errors.monthlyNetIncome = "Monthly net income cannot exceed ₹10,00,00,000.";
    } else {
      payload.monthlyNetIncome = val;
    }
  }

  // 9. Existing Monthly EMI
  if (current.existingMonthlyEmi !== baseline.existingMonthlyEmi) {
    const trimmed = current.existingMonthlyEmi.trim();
    if (trimmed === "") {
      payload.existingMonthlyEmi = 0;
    } else {
      const val = Number(trimmed);
      if (Number.isNaN(val) || !Number.isFinite(val) || val < 0) {
        errors.existingMonthlyEmi = "Existing monthly EMI must be ₹0 or greater.";
      } else if (val > 100000000) {
        errors.existingMonthlyEmi = "Existing monthly EMI cannot exceed ₹10,00,00,000.";
      } else {
        payload.existingMonthlyEmi = val;
      }
    }
  }

  // 10. Credit Score
  if (current.creditScore !== baseline.creditScore) {
    const trimmed = current.creditScore.trim();
    if (trimmed === "") {
      payload.creditScore = null;
    } else {
      const val = Number(trimmed);
      if (!Number.isInteger(val) || val < 300 || val > 900) {
        errors.creditScore = "Credit score must be a whole number between 300 and 900.";
      } else {
        payload.creditScore = val;
      }
    }
  }

  // 11. City
  if (current.city !== baseline.city) {
    const trimmed = current.city.trim();
    if (trimmed === "") {
      payload.city = null;
    } else if (trimmed.length < 2 || trimmed.length > 100) {
      errors.city = "City must be between 2 and 100 characters.";
    } else {
      payload.city = trimmed;
    }
  }

  // 12. State
  if (current.state !== baseline.state) {
    const trimmed = current.state.trim();
    if (trimmed === "") {
      payload.state = null;
    } else if (trimmed.length < 2 || trimmed.length > 100) {
      errors.state = "State must be between 2 and 100 characters.";
    } else {
      payload.state = trimmed;
    }
  }

  // 13. Pincode
  if (current.pincode !== baseline.pincode) {
    const trimmed = current.pincode.trim();
    if (trimmed === "") {
      payload.pincode = null;
    } else if (!/^\d{6}$/.test(trimmed)) {
      errors.pincode = "PIN code must be exactly 6 digits.";
    } else {
      payload.pincode = trimmed;
    }
  }

  // 14. Residence Type
  if (current.residenceType !== baseline.residenceType) {
    payload.residenceType = current.residenceType === "" ? null : current.residenceType;
  }

  return { payload, errors };
}

export default function ApplicantProfilePage() {
  const { refreshUser } = useAuth();
  const [profile, setProfile] = useState<ApplicantProfileResponse | null>(null);
  const [formValues, setFormValues] = useState<ProfileFormValues | null>(null);
  const [baselineValues, setBaselineValues] = useState<ProfileFormValues | null>(null);

  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);

  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});

  useEffect(() => {
    let isCancelled = false;

    async function fetchProfile() {
      try {
        const res = await fetch("/api/applicant/profile", {
          method: "GET",
          headers: { Accept: "application/json" },
          credentials: "include",
        });

        const json = await res.json().catch(() => null);
        if (isCancelled) return;

        if (!res.ok || !json?.success || !json?.profile) {
          if (res.status === 401) {
            setLoadError("Your session has expired. Please sign in again.");
            return;
          }
          if (res.status === 403) {
            setLoadError("Access forbidden. Only loan applicants may manage this profile.");
            return;
          }
          setLoadError(json?.message || "Failed to load your applicant profile.");
          return;
        }

        const fetched: ApplicantProfileResponse = json.profile;
        const mapped = profileToFormValues(fetched);

        setProfile(fetched);
        setBaselineValues(mapped);
        setFormValues(mapped);
        setLoadError(null);
      } catch (err) {
        if (!isCancelled) {
          console.error("[Applicant Profile] Fetch failed:", err);
          setLoadError("Unable to reach profile service. Please check your connection and try again.");
        }
      } finally {
        if (!isCancelled) {
          setIsLoading(false);
        }
      }
    }

    void fetchProfile();

    return () => {
      isCancelled = true;
    };
  }, [retryCount]);

  const isDirty = useMemo(() => {
    if (!formValues || !baselineValues) return false;
    return (Object.keys(baselineValues) as (keyof ProfileFormValues)[]).some(
      (k) => formValues[k] !== baselineValues[k]
    );
  }, [formValues, baselineValues]);

  // Warn browser before leaving with unsaved changes
  useEffect(() => {
    if (!isDirty) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [isDirty]);

  const updateField = <K extends keyof ProfileFormValues>(key: K, value: ProfileFormValues[K]) => {
    setFormValues((prev) => (prev ? { ...prev, [key]: value } : prev));
    if (fieldErrors[key]) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
    if (saveSuccess) setSaveSuccess(null);
    if (saveError) setSaveError(null);
  };

  const handleDiscard = () => {
    if (!baselineValues || isSaving) return;
    setFormValues({ ...baselineValues });
    setFieldErrors({});
    setSaveError(null);
    setSaveSuccess(null);
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSaving || !formValues || !baselineValues) return;

    setSaveError(null);
    setSaveSuccess(null);

    const { payload, errors } = buildPartialPayload(formValues, baselineValues);

    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      setSaveError("Please fix the highlighted fields before saving.");
      return;
    }

    if (Object.keys(payload).length === 0) {
      setSaveSuccess("Your profile is already up to date.");
      return;
    }

    setFieldErrors({});
    setIsSaving(true);

    try {
      const res = await fetch("/api/applicant/profile", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        credentials: "include",
        body: JSON.stringify(payload),
      });

      const json = await res.json().catch(() => null);

      if (!res.ok || !json?.success) {
        // Map Zod server validation field errors if returned
        const serverFieldErrors = json?.details?.fieldErrors as
          | Record<string, string[]>
          | undefined;
        if (serverFieldErrors) {
          const mappedErrors: FieldErrors = {};
          for (const [k, msgs] of Object.entries(serverFieldErrors)) {
            if (Array.isArray(msgs) && msgs.length > 0) {
              mappedErrors[k as keyof ProfileFormValues] = msgs[0];
            }
          }
          setFieldErrors(mappedErrors);
        }
        // Preserve unsaved formValues on error
        setSaveError(
          json?.message || `Failed to save profile changes (HTTP ${res.status}).`
        );
        return;
      }

      const updatedProfile: ApplicantProfileResponse = json.profile;
      const nextBaseline = profileToFormValues(updatedProfile);
      const identityChanged =
        "firstName" in payload || "lastName" in payload || "phone" in payload;

      setProfile(updatedProfile);
      setBaselineValues(nextBaseline);
      setFormValues(nextBaseline);
      setSaveSuccess("Your profile has been updated and saved.");

      // Refresh auth context only when displayed identity fields changed
      if (identityChanged) {
        await refreshUser();
      }
    } catch (err) {
      console.error("[Applicant Profile] Save error:", err);
      // Preserve unsaved changes on network error
      setSaveError(
        "A network error occurred while saving. Your unsaved changes have been preserved."
      );
    } finally {
      setIsSaving(false);
    }
  };

  // Loading Skeleton
  if (isLoading) {
    return (
      <div className="space-y-6" role="status" aria-label="Loading profile">
        <div className="h-24 bg-slate-200 dark:bg-slate-800 rounded-2xl animate-pulse" />
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-64 bg-slate-200 dark:bg-slate-800 rounded-xl animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  // Error State
  if (loadError || !profile || !formValues) {
    return (
      <Card className="border-red-200 bg-red-50/50 dark:border-red-900/50 dark:bg-red-950/20">
        <CardContent className="p-6 text-center space-y-4">
          <div className="h-12 w-12 rounded-full bg-red-100 dark:bg-red-900/40 text-red-600 flex items-center justify-center mx-auto">
            <AlertCircle className="h-6 w-6" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-red-900 dark:text-red-200">
              Unable to Load Profile
            </h2>
            <p className="text-sm text-red-700 dark:text-red-300 mt-1">
              {loadError || "Profile data could not be retrieved."}
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setIsLoading(true);
              setRetryCount((c) => c + 1);
            }}
          >
            <RefreshCw className="h-3.5 w-3.5 mr-1.5" /> Retry
          </Button>
        </CardContent>
      </Card>
    );
  }

  const completion = profile.profileCompletion;
  const isSalaried = formValues.employmentType.includes("SALARIED");

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      {/* Page Header & Profile Completion Card */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 p-6 rounded-2xl bg-gradient-to-r from-slate-900 via-blue-950 to-indigo-950 text-white shadow-sm">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
              My Borrower Profile
            </h1>
            {isDirty ? (
              <Badge variant="warning" className="text-[10px] uppercase">
                Unsaved Changes
              </Badge>
            ) : (
              <Badge variant="success" className="text-[10px] uppercase">
                Synced
              </Badge>
            )}
          </div>
          <p className="text-xs sm:text-sm text-slate-300 max-w-2xl leading-relaxed">
            Maintain accurate personal, employment, financial, and residential records to streamline credit underwriting and eligibility verification.
          </p>
        </div>

        <div className="shrink-0 bg-white/10 border border-white/15 p-4 rounded-xl min-w-[260px]">
          <div className="flex items-center justify-between text-xs mb-1.5">
            <span className="font-semibold text-slate-200 flex items-center gap-1.5">
              <UserCheck className="h-3.5 w-3.5 text-emerald-400" /> Profile Completion
            </span>
            <span className="font-bold text-white">
              {completion.percentage}% ({completion.completedFields}/{completion.totalFields})
            </span>
          </div>
          <div className="w-full bg-white/20 h-2 rounded-full overflow-hidden">
            <div
              className="bg-emerald-400 h-full rounded-full transition-all duration-500"
              style={{ width: `${completion.percentage}%` }}
            />
          </div>
          {!completion.isComplete ? (
            <div className="mt-2.5 flex flex-wrap gap-1">
              {completion.missingFields.slice(0, 4).map((field) => (
                <span
                  key={field}
                  className="text-[10px] px-1.5 py-0.5 rounded bg-white/10 text-amber-200"
                >
                  {field}
                </span>
              ))}
              {completion.missingFields.length > 4 && (
                <span className="text-[10px] px-1.5 py-0.5 text-slate-300">
                  +{completion.missingFields.length - 4} more
                </span>
              )}
            </div>
          ) : (
            <p className="text-[11px] text-emerald-300 mt-2 flex items-center gap-1">
              <CheckCircle2 className="h-3 w-3" /> All required profile fields completed
            </p>
          )}
        </div>
      </div>

      {/* Feedback Alerts */}
      {saveSuccess && (
        <div
          role="status"
          className="flex items-center gap-2.5 p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 dark:bg-emerald-950/30 dark:border-emerald-800 dark:text-emerald-200 text-sm"
        >
          <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
          <span>{saveSuccess}</span>
        </div>
      )}

      {saveError && (
        <div
          role="alert"
          className="flex items-center gap-2.5 p-4 rounded-xl bg-red-50 border border-red-200 text-red-900 dark:bg-red-950/30 dark:border-red-800 dark:text-red-200 text-sm"
        >
          <AlertCircle className="h-4 w-4 text-red-600 shrink-0" />
          <span>{saveError}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} noValidate className="space-y-6">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Section 1: Personal Information */}
          <Card>
            <CardHeader className="pb-4">
              <div className="flex items-center gap-2.5">
                <div className="h-8 w-8 rounded-lg bg-blue-50 dark:bg-blue-950/40 text-blue-600 flex items-center justify-center">
                  <User className="h-4 w-4" />
                </div>
                <div>
                  <CardTitle className="text-base">Personal Information</CardTitle>
                  <CardDescription className="text-xs">
                    Legal identity and verified contact details.
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="firstName" required>
                    First Name
                  </Label>
                  <Input
                    id="firstName"
                    name="firstName"
                    value={formValues.firstName}
                    onChange={(e) => updateField("firstName", e.target.value)}
                    disabled={isSaving}
                    hasError={Boolean(fieldErrors.firstName)}
                    maxLength={50}
                  />
                  {fieldErrors.firstName && (
                    <p className="text-xs text-red-600">{fieldErrors.firstName}</p>
                  )}
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="lastName" required>
                    Last Name
                  </Label>
                  <Input
                    id="lastName"
                    name="lastName"
                    value={formValues.lastName}
                    onChange={(e) => updateField("lastName", e.target.value)}
                    disabled={isSaving}
                    hasError={Boolean(fieldErrors.lastName)}
                    maxLength={50}
                  />
                  {fieldErrors.lastName && (
                    <p className="text-xs text-red-600">{fieldErrors.lastName}</p>
                  )}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label htmlFor="email">Email Address</Label>
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500">
                    <Lock className="h-3 w-3" /> Read-only verified identity
                  </span>
                </div>
                <Input
                  id="email"
                  name="email"
                  type="email"
                  value={profile.email}
                  readOnly
                  disabled
                  aria-readonly="true"
                  className="bg-slate-100 dark:bg-slate-800/70 text-slate-600 dark:text-slate-400"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="phone">Mobile Number (10 digits)</Label>
                  <Input
                    id="phone"
                    name="phone"
                    type="tel"
                    placeholder="e.g. 9876543210"
                    value={formValues.phone}
                    onChange={(e) => updateField("phone", e.target.value)}
                    disabled={isSaving}
                    hasError={Boolean(fieldErrors.phone)}
                    maxLength={10}
                  />
                  {fieldErrors.phone && (
                    <p className="text-xs text-red-600">{fieldErrors.phone}</p>
                  )}
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="dateOfBirth">Date of Birth</Label>
                    {profile.age !== null && (
                      <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                        Derived Age: {profile.age} yrs
                      </span>
                    )}
                  </div>
                  <Input
                    id="dateOfBirth"
                    name="dateOfBirth"
                    type="date"
                    value={formValues.dateOfBirth}
                    onChange={(e) => updateField("dateOfBirth", e.target.value)}
                    disabled={isSaving}
                    hasError={Boolean(fieldErrors.dateOfBirth)}
                  />
                  {fieldErrors.dateOfBirth && (
                    <p className="text-xs text-red-600">{fieldErrors.dateOfBirth}</p>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Section 2: Employment Information */}
          <Card>
            <CardHeader className="pb-4">
              <div className="flex items-center gap-2.5">
                <div className="h-8 w-8 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 flex items-center justify-center">
                  <Briefcase className="h-4 w-4" />
                </div>
                <div>
                  <CardTitle className="text-base">Employment Information</CardTitle>
                  <CardDescription className="text-xs">
                    Income source classification and career tenure.
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="employmentType">Employment Type</Label>
                <select
                  id="employmentType"
                  name="employmentType"
                  value={formValues.employmentType}
                  onChange={(e) => updateField("employmentType", e.target.value)}
                  disabled={isSaving}
                  aria-invalid={Boolean(fieldErrors.employmentType)}
                  className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                >
                  <option value="">Select employment type</option>
                  {EMPLOYMENT_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                {fieldErrors.employmentType && (
                  <p className="text-xs text-red-600">{fieldErrors.employmentType}</p>
                )}
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label htmlFor="employerName">
                    {isSalaried ? "Employer / Organization Name" : "Organization / Practice Name"}
                  </Label>
                  {isSalaried && (
                    <span className="text-[11px] text-slate-500">
                      Required for salaried profile completion
                    </span>
                  )}
                </div>
                <Input
                  id="employerName"
                  name="employerName"
                  placeholder="e.g. Tata Consultancy Services"
                  value={formValues.employerName}
                  onChange={(e) => updateField("employerName", e.target.value)}
                  disabled={isSaving}
                  hasError={Boolean(fieldErrors.employerName)}
                  maxLength={100}
                />
                {fieldErrors.employerName && (
                  <p className="text-xs text-red-600">{fieldErrors.employerName}</p>
                )}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="workExperienceYears">Total Work Experience (Years)</Label>
                <Input
                  id="workExperienceYears"
                  name="workExperienceYears"
                  type="number"
                  min={0}
                  max={50}
                  step="0.5"
                  placeholder="e.g. 4.5"
                  value={formValues.workExperienceYears}
                  onChange={(e) => updateField("workExperienceYears", e.target.value)}
                  disabled={isSaving}
                  hasError={Boolean(fieldErrors.workExperienceYears)}
                />
                {fieldErrors.workExperienceYears && (
                  <p className="text-xs text-red-600">{fieldErrors.workExperienceYears}</p>
                )}
              </div>
            </CardContent>
          </Card>

          {/* Section 3: Financial Information */}
          <Card>
            <CardHeader className="pb-4">
              <div className="flex items-center gap-2.5">
                <div className="h-8 w-8 rounded-lg bg-amber-50 dark:bg-amber-950/40 text-amber-600 flex items-center justify-center">
                  <IndianRupee className="h-4 w-4" />
                </div>
                <div>
                  <CardTitle className="text-base">Financial Information</CardTitle>
                  <CardDescription className="text-xs">
                    Used by the deterministic engine for FOIR and repayment capacity checks.
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="monthlyNetIncome">Monthly Net Income (₹)</Label>
                <Input
                  id="monthlyNetIncome"
                  name="monthlyNetIncome"
                  type="number"
                  min={1}
                  max={100000000}
                  step="1"
                  placeholder="e.g. 75000"
                  value={formValues.monthlyNetIncome}
                  onChange={(e) => updateField("monthlyNetIncome", e.target.value)}
                  disabled={isSaving}
                  hasError={Boolean(fieldErrors.monthlyNetIncome)}
                />
                {formValues.monthlyNetIncome && !fieldErrors.monthlyNetIncome && Number(formValues.monthlyNetIncome) > 0 && (
                  <p className="text-[11px] text-slate-500">
                    Formatted: {formatCurrencyINR(Number(formValues.monthlyNetIncome))} / month
                  </p>
                )}
                {fieldErrors.monthlyNetIncome && (
                  <p className="text-xs text-red-600">{fieldErrors.monthlyNetIncome}</p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="existingMonthlyEmi">Existing Monthly EMI (₹)</Label>
                  <Input
                    id="existingMonthlyEmi"
                    name="existingMonthlyEmi"
                    type="number"
                    min={0}
                    max={100000000}
                    step="1"
                    placeholder="0"
                    value={formValues.existingMonthlyEmi}
                    onChange={(e) => updateField("existingMonthlyEmi", e.target.value)}
                    disabled={isSaving}
                    hasError={Boolean(fieldErrors.existingMonthlyEmi)}
                  />
                  {fieldErrors.existingMonthlyEmi && (
                    <p className="text-xs text-red-600">{fieldErrors.existingMonthlyEmi}</p>
                  )}
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="creditScore">Credit Score (300–900)</Label>
                  <Input
                    id="creditScore"
                    name="creditScore"
                    type="number"
                    min={300}
                    max={900}
                    step="1"
                    placeholder="e.g. 760"
                    value={formValues.creditScore}
                    onChange={(e) => updateField("creditScore", e.target.value)}
                    disabled={isSaving}
                    hasError={Boolean(fieldErrors.creditScore)}
                  />
                  {fieldErrors.creditScore && (
                    <p className="text-xs text-red-600">{fieldErrors.creditScore}</p>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Section 4: Residential Information */}
          <Card>
            <CardHeader className="pb-4">
              <div className="flex items-center gap-2.5">
                <div className="h-8 w-8 rounded-lg bg-purple-50 dark:bg-purple-950/40 text-purple-600 flex items-center justify-center">
                  <MapPin className="h-4 w-4" />
                </div>
                <div>
                  <CardTitle className="text-base">Residential Information</CardTitle>
                  <CardDescription className="text-xs">
                    Current residence stability and regional details.
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="city">City</Label>
                  <Input
                    id="city"
                    name="city"
                    placeholder="e.g. Bengaluru"
                    value={formValues.city}
                    onChange={(e) => updateField("city", e.target.value)}
                    disabled={isSaving}
                    hasError={Boolean(fieldErrors.city)}
                    maxLength={100}
                  />
                  {fieldErrors.city && (
                    <p className="text-xs text-red-600">{fieldErrors.city}</p>
                  )}
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="state">State</Label>
                  <Input
                    id="state"
                    name="state"
                    placeholder="e.g. Karnataka"
                    value={formValues.state}
                    onChange={(e) => updateField("state", e.target.value)}
                    disabled={isSaving}
                    hasError={Boolean(fieldErrors.state)}
                    maxLength={100}
                  />
                  {fieldErrors.state && (
                    <p className="text-xs text-red-600">{fieldErrors.state}</p>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="pincode">PIN Code (6 digits)</Label>
                  <Input
                    id="pincode"
                    name="pincode"
                    placeholder="e.g. 560001"
                    value={formValues.pincode}
                    onChange={(e) => updateField("pincode", e.target.value)}
                    disabled={isSaving}
                    hasError={Boolean(fieldErrors.pincode)}
                    maxLength={6}
                  />
                  {fieldErrors.pincode && (
                    <p className="text-xs text-red-600">{fieldErrors.pincode}</p>
                  )}
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="residenceType">Residence Type</Label>
                  <select
                    id="residenceType"
                    name="residenceType"
                    value={formValues.residenceType}
                    onChange={(e) => updateField("residenceType", e.target.value)}
                    disabled={isSaving}
                    aria-invalid={Boolean(fieldErrors.residenceType)}
                    className="flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  >
                    <option value="">Select residence type</option>
                    {RESIDENCE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  {fieldErrors.residenceType && (
                    <p className="text-xs text-red-600">{fieldErrors.residenceType}</p>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Action Bar */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Updating profile fields saves your borrower record without altering past underwriting assessments or submitted loan decisions.
          </p>
          <div className="flex items-center gap-3 shrink-0">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleDiscard}
              disabled={!isDirty || isSaving}
            >
              <RotateCcw className="h-3.5 w-3.5 mr-1.5" />
              Discard Changes
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={!isDirty || isSaving}
            >
              {isSaving ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                  Saving...
                </>
              ) : (
                <>
                  <Save className="h-3.5 w-3.5 mr-1.5" />
                  Save Changes
                </>
              )}
            </Button>
          </div>
        </div>
      </form>
    </div>
  );
}
