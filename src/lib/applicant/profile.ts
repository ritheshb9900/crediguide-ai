import { z } from "zod";
import { toFinancialNumber } from "@/lib/financial";

/**
 * Allowed employment types for applicant profile management.
 */
export const ALLOWED_EMPLOYMENT_TYPES = [
  "SALARIED",
  "SELF_EMPLOYED",
  "SELF_EMPLOYED_PROFESSIONAL",
  "SELF_EMPLOYED_BUSINESS",
] as const;

export type ApplicantEmploymentType = (typeof ALLOWED_EMPLOYMENT_TYPES)[number];

/**
 * Allowed residence types for applicant profile management.
 */
export const ALLOWED_RESIDENCE_TYPES = [
  "OWNED",
  "RENTED",
  "PARENTAL",
  "COMPANY_PROVIDED",
] as const;

export type ApplicantResidenceType = (typeof ALLOWED_RESIDENCE_TYPES)[number];

export interface ProfileCompletionFieldCheck {
  key: string;
  label: string;
  isFilled: boolean;
}

export interface ProfileCompletionResult {
  percentage: number;
  isComplete: boolean;
  completedFields: number;
  totalFields: number;
  missingFields: string[];
}

export interface ProfileCompletionInput {
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  employmentType: string;
  employerName: string | null;
  monthlyNetIncome: unknown;
  city: string | null;
  state: string | null;
  pincode: string | null;
  residenceType: string | null;
  age: number | null;
  dateOfBirth: Date | null;
}

/**
 * Computes consistent applicant profile completion percentage and missing field labels
 * across both the overview dashboard and the detailed profile management screens.
 */
export function calculateProfileCompletion(
  applicant: ProfileCompletionInput
): ProfileCompletionResult {
  const isSalaried = applicant.employmentType?.toUpperCase().includes("SALARIED");
  const incomeNumber = toFinancialNumber(applicant.monthlyNetIncome as number) ?? 0;

  const checks: ProfileCompletionFieldCheck[] = [
    { key: "firstName", label: "First Name", isFilled: Boolean(applicant.firstName?.trim()) },
    { key: "lastName", label: "Last Name", isFilled: Boolean(applicant.lastName?.trim()) },
    { key: "email", label: "Email", isFilled: Boolean(applicant.email?.trim()) },
    { key: "phone", label: "Phone Number", isFilled: Boolean(applicant.phone?.trim()) },
    {
      key: "employmentType",
      label: "Employment Type",
      isFilled: Boolean(applicant.employmentType && applicant.employmentType !== "UNSPECIFIED"),
    },
    { key: "monthlyNetIncome", label: "Monthly Income", isFilled: incomeNumber > 0 },
    { key: "city", label: "City", isFilled: Boolean(applicant.city?.trim()) },
    { key: "state", label: "State", isFilled: Boolean(applicant.state?.trim()) },
    { key: "pincode", label: "PIN Code", isFilled: Boolean(applicant.pincode?.trim()) },
    {
      key: "residenceType",
      label: "Residence Type",
      isFilled: Boolean(applicant.residenceType?.trim()),
    },
    {
      key: "ageOrDob",
      label: "Age / Date of Birth",
      isFilled: Boolean((applicant.age && applicant.age > 0) || applicant.dateOfBirth),
    },
  ];

  if (isSalaried) {
    checks.push({
      key: "employerName",
      label: "Employer Name",
      isFilled: Boolean(applicant.employerName?.trim()),
    });
  }

  const completedCount = checks.filter((c) => c.isFilled).length;
  const totalCount = checks.length;
  const percentage = Math.round((completedCount / totalCount) * 100);
  const missingFields = checks.filter((c) => !c.isFilled).map((c) => c.label);

  return {
    percentage,
    isComplete: completedCount === totalCount,
    completedFields: completedCount,
    totalFields: totalCount,
    missingFields,
  };
}

/**
 * Parses a strict ISO-8601 date string (YYYY-MM-DD or full ISO-8601 timestamp with timezone)
 * into a UTC midnight Date, validating calendar correctness (e.g., rejects 2020-02-30)
 * and rejecting malformed timestamps (e.g., 1995-05-15Tinvalid).
 * Returns null if invalid.
 */
export function parseIsoDateStrict(rawDate: string): Date | null {
  const trimmed = rawDate.trim();
  const ymdMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const isoTimestampMatch = ymdMatch
    ? null
    : trimmed.match(
        /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/
      );

  const match = ymdMatch || isoTimestampMatch;
  if (!match) {
    return null;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }

  if (isoTimestampMatch && Number.isNaN(Date.parse(trimmed))) {
    return null;
  }

  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    return null;
  }

  return parsed;
}

/**
 * Deterministically derives completed age in years from a Date of Birth relative to a reference date (UTC).
 */
export function deriveAgeFromDateOfBirth(
  dateOfBirth: Date,
  referenceDate: Date = new Date()
): number {
  const birthYear = dateOfBirth.getUTCFullYear();
  const birthMonth = dateOfBirth.getUTCMonth();
  const birthDay = dateOfBirth.getUTCDate();

  const currentYear = referenceDate.getUTCFullYear();
  const currentMonth = referenceDate.getUTCMonth();
  const currentDay = referenceDate.getUTCDate();

  let age = currentYear - birthYear;
  if (
    currentMonth < birthMonth ||
    (currentMonth === birthMonth && currentDay < birthDay)
  ) {
    age -= 1;
  }

  return age;
}

const nullableTrimmedText = (minLen: number, maxLen: number, label: string) =>
  z.preprocess(
    (val) => {
      if (val === undefined) return undefined;
      if (val === null) return null;
      if (typeof val === "string") {
        const trimmed = val.trim();
        return trimmed === "" ? null : trimmed;
      }
      return val;
    },
    z
      .string()
      .min(minLen, `${label} must be at least ${minLen} characters.`)
      .max(maxLen, `${label} must not exceed ${maxLen} characters.`)
      .nullable()
      .optional()
  );

const nullablePhoneSchema = z.preprocess(
  (val) => {
    if (val === undefined) return undefined;
    if (val === null) return null;
    if (typeof val === "string") {
      const trimmed = val.trim();
      return trimmed === "" ? null : trimmed;
    }
    return val;
  },
  z
    .string()
    .regex(/^[6-9]\d{9}$/, "Phone number must be a valid 10-digit Indian mobile number.")
    .nullable()
    .optional()
);

const nullablePincodeSchema = z.preprocess(
  (val) => {
    if (val === undefined) return undefined;
    if (val === null) return null;
    if (typeof val === "string") {
      const trimmed = val.trim();
      return trimmed === "" ? null : trimmed;
    }
    return val;
  },
  z
    .string()
    .regex(/^\d{6}$/, "PIN code must be exactly 6 digits.")
    .nullable()
    .optional()
);

const nullableDateOfBirthSchema = z.preprocess(
  (val) => {
    if (val === undefined) return undefined;
    if (val === null) return null;
    if (typeof val === "string") {
      const trimmed = val.trim();
      return trimmed === "" ? null : trimmed;
    }
    return val;
  },
  z
    .string()
    .superRefine((val, ctx) => {
      const parsed = parseIsoDateStrict(val);
      if (!parsed) {
        ctx.addIssue({
          code: "custom",
          message: "Date of birth must be a valid ISO date (YYYY-MM-DD).",
        });
        return;
      }
      const now = new Date();
      const todayUtc = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
      );
      if (parsed.getTime() >= todayUtc.getTime()) {
        ctx.addIssue({
          code: "custom",
          message: "Date of birth must be in the past.",
        });
        return;
      }
      const age = deriveAgeFromDateOfBirth(parsed, now);
      if (age < 18) {
        ctx.addIssue({
          code: "custom",
          message: "Applicant must be at least 18 years old.",
        });
        return;
      }
      if (age > 100) {
        ctx.addIssue({
          code: "custom",
          message: "Date of birth exceeds maximum supported age range (100 years).",
        });
      }
    })
    .nullable()
    .optional()
);

/**
 * Strict Partial Update Schema for PUT /api/applicant/profile.
 *
 * SECURITY INVARIANTS:
 * - Uses `.strict()` so client attempts to inject `email`, `role`, `id`, `userId`,
 *   `age`, `isEmailVerified`, `isActive`, or admin privileges fail validation immediately.
 * - `age` cannot be supplied directly; it is derived deterministically from `dateOfBirth`.
 */
export const UpdateApplicantProfileSchema = z
  .object({
    firstName: z
      .string()
      .trim()
      .min(2, "First name must be at least 2 characters long.")
      .max(50, "First name must not exceed 50 characters.")
      .optional(),
    lastName: z
      .string()
      .trim()
      .min(1, "Last name must be at least 1 character long.")
      .max(50, "Last name must not exceed 50 characters.")
      .optional(),
    phone: nullablePhoneSchema,
    dateOfBirth: nullableDateOfBirthSchema,
    employmentType: z.enum(ALLOWED_EMPLOYMENT_TYPES).optional(),
    employerName: nullableTrimmedText(1, 100, "Employer name"),
    workExperienceYears: z
      .number()
      .finite("Work experience must be a valid finite number.")
      .min(0, "Work experience cannot be negative.")
      .max(50, "Work experience cannot exceed 50 years.")
      .nullable()
      .optional(),
    monthlyNetIncome: z
      .number()
      .finite("Monthly net income must be a valid finite number.")
      .gt(0, "Monthly net income must be greater than zero.")
      .max(100000000, "Monthly net income cannot exceed ₹10,00,00,000.")
      .optional(),
    existingMonthlyEmi: z
      .number()
      .finite("Existing monthly EMI must be a valid finite number.")
      .min(0, "Existing monthly EMI cannot be negative.")
      .max(100000000, "Existing monthly EMI cannot exceed ₹10,00,00,000.")
      .optional(),
    creditScore: z
      .number()
      .int("Credit score must be a whole integer.")
      .min(300, "Credit score must be at least 300.")
      .max(900, "Credit score cannot exceed 900.")
      .nullable()
      .optional(),
    city: nullableTrimmedText(2, 100, "City"),
    state: nullableTrimmedText(2, 100, "State"),
    pincode: nullablePincodeSchema,
    residenceType: z.enum(ALLOWED_RESIDENCE_TYPES).nullable().optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one profile field must be provided for update.",
  });

export type UpdateApplicantProfileInput = z.infer<typeof UpdateApplicantProfileSchema>;
