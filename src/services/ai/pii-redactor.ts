import type { ExtractedApplicantData } from "./types";

/**
 * Categories of sensitive personal or banking identifiers detected by heuristic regex rules.
 */
export type PiiCategory =
  | "AADHAAR"
  | "PAN"
  | "EMAIL"
  | "PHONE"
  | "IFSC"
  | "BANK_ACCOUNT";

export interface PiiRedactionResult {
  redactedText: string;
  detectedTypes: PiiCategory[];
  hasPii: boolean;
  warningMessage: string | null;
}

export interface RedactableHistoryMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: string;
}

/**
 * Heuristic regex-based PII detector and redactor for server-side chat messages.
 *
 * IMPORTANT SECURITY LIMITATIONS:
 * 1. Regex detection is defense-in-depth, NOT a guarantee of complete PII removal.
 *    Free-text names, residential street addresses without standard format cues,
 *    or deliberately spaced/obfuscated digits may not match these patterns.
 * 2. Uploaded binary documents (PDF, PNG, JPEG) stored in `.storage/` must NEVER
 *    be read, OCR-scanned, or passed to external AI providers.
 * 3. Patterns are intentionally calibrated to avoid false positives on valid Indian
 *    monetary figures (e.g., loan amounts up to 10 crore / 8-9 digits, monthly income,
 *    EMI amounts, credit scores, and tenure durations).
 */

const EMAIL_PATTERN = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

// Indian PAN format: 5 letters + 4 digits + 1 letter (strict length 10)
const PAN_PATTERN = /\b[A-Za-z]{5}\d{4}[A-Za-z]\b/g;

// Indian IFSC code: 4 bank letters + '0' + 6 alphanumeric characters (strict length 11)
const IFSC_PATTERN = /\b[A-Za-z]{4}0[A-Za-z0-9]{6}\b/g;

// Explicit bank account / card context labels followed by 9-18 digits (allowing spaces/hyphens)
const CONTEXTUAL_ACCOUNT_PATTERN =
  /\b(?:a\/c|acct|account|bank\s*account|card)\s*(?:no\.?|num(?:ber)?|#)?\s*(?:is|:|#|-)?\s*\d(?:[\d\s-]{7,20}\d)\b/gi;

// 16-digit card-like groups (e.g. 4111-1111-1111-1111 or 4111 1111 1111 1111)
const GROUPED_16_DIGIT_PATTERN = /(?<!\d)(?:\d{4}[\s-]){3}\d{4}(?!\d)/g;

// Long standalone numeric account/card identifiers (13-18 digits; safely above <= 9-digit rupee amounts)
const LONG_ACCOUNT_DIGITS_PATTERN = /(?<!\d)\d{13,18}(?!\d)/g;

// Aadhaar: 12 digits contiguous or grouped 4-4-4 with spaces or hyphens (commas excluded so Indian currency formats don't match)
const AADHAAR_PATTERN = /(?<!\d)(?:\d{4}[\s-]\d{4}[\s-]\d{4}|\d{12})(?!\d)/g;

// Indian mobile numbers: optional +91/91 prefix + 10 digits starting with 6-9 (optional space/hyphen after 5 digits)
const INDIAN_PHONE_PATTERN =
  /(?:(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}|\+91[\s-]?\d{10})(?!\d)/g;

const PII_CATEGORY_LABELS: Record<PiiCategory, string> = {
  AADHAAR: "Aadhaar number",
  PAN: "PAN number",
  EMAIL: "email address",
  PHONE: "phone number",
  IFSC: "IFSC code",
  BANK_ACCOUNT: "bank account / card number",
};

function applyRule(
  input: string,
  pattern: RegExp,
  replacement: string,
  category: PiiCategory,
  detected: Set<PiiCategory>
): string {
  pattern.lastIndex = 0;
  return input.replace(pattern, () => {
    detected.add(category);
    return replacement;
  });
}

/**
 * Redacts common Indian financial/KYC PII identifiers before logging or forwarding chat text.
 * Never returns or logs raw matched secret substrings.
 */
export function redactSensitivePii(text: string): PiiRedactionResult {
  const detected = new Set<PiiCategory>();
  let current = text;

  // Ordered from most structured/context-rich patterns to narrower numeric patterns
  current = applyRule(current, EMAIL_PATTERN, "[REDACTED_EMAIL]", "EMAIL", detected);
  current = applyRule(current, PAN_PATTERN, "[REDACTED_PAN]", "PAN", detected);
  current = applyRule(current, IFSC_PATTERN, "[REDACTED_IFSC]", "IFSC", detected);
  current = applyRule(
    current,
    CONTEXTUAL_ACCOUNT_PATTERN,
    "[REDACTED_BANK_ACCOUNT]",
    "BANK_ACCOUNT",
    detected
  );
  current = applyRule(
    current,
    GROUPED_16_DIGIT_PATTERN,
    "[REDACTED_BANK_ACCOUNT]",
    "BANK_ACCOUNT",
    detected
  );
  current = applyRule(
    current,
    LONG_ACCOUNT_DIGITS_PATTERN,
    "[REDACTED_BANK_ACCOUNT]",
    "BANK_ACCOUNT",
    detected
  );
  current = applyRule(
    current,
    AADHAAR_PATTERN,
    "[REDACTED_AADHAAR]",
    "AADHAAR",
    detected
  );
  current = applyRule(
    current,
    INDIAN_PHONE_PATTERN,
    "[REDACTED_PHONE]",
    "PHONE",
    detected
  );

  const detectedTypes = Array.from(detected);
  const hasPii = detectedTypes.length > 0;
  const warningMessage = hasPii
    ? `Privacy notice: For your security, sensitive personal or banking identifiers (${detectedTypes
        .map((c) => PII_CATEGORY_LABELS[c])
        .join(", ")}) were detected and redacted. Please do not share Aadhaar, PAN, phone, email, or account numbers in chat; upload verification documents securely within your application portal.`
    : null;

  return {
    redactedText: current,
    detectedTypes,
    hasPii,
    warningMessage,
  };
}

/**
 * Redacts sensitive PII across validated client-supplied conversation history.
 */
export function sanitizeConversationHistoryForAI(
  history: readonly RedactableHistoryMessage[]
): {
  sanitizedHistory: RedactableHistoryMessage[];
  hasPii: boolean;
  detectedTypes: PiiCategory[];
} {
  const allDetected = new Set<PiiCategory>();
  const sanitizedHistory = history.map((entry) => {
    const res = redactSensitivePii(entry.content);
    for (const cat of res.detectedTypes) {
      allDetected.add(cat);
    }
    return {
      ...entry,
      content: res.redactedText,
    };
  });

  const detectedTypes = Array.from(allDetected);
  return {
    sanitizedHistory,
    hasPii: detectedTypes.length > 0,
    detectedTypes,
  };
}

/**
 * Removes unnecessary identifying profile attributes before external AI prompt/context use,
 * retaining strictly non-identifying underwriting parameters.
 */
export function stripPiiFromExtractedProfile(
  profile: Partial<ExtractedApplicantData> | undefined
): Partial<ExtractedApplicantData> {
  if (!profile) {
    return {};
  }

  const sanitized: Partial<ExtractedApplicantData> = {};
  if (profile.age !== undefined) sanitized.age = profile.age;
  if (profile.employmentType !== undefined) sanitized.employmentType = profile.employmentType;
  if (profile.monthlyNetIncome !== undefined) sanitized.monthlyNetIncome = profile.monthlyNetIncome;
  if (profile.existingMonthlyEmi !== undefined) sanitized.existingMonthlyEmi = profile.existingMonthlyEmi;
  if (profile.creditScore !== undefined) sanitized.creditScore = profile.creditScore;
  if (profile.requestedAmount !== undefined) sanitized.requestedAmount = profile.requestedAmount;
  if (profile.requestedTenureMonths !== undefined) {
    sanitized.requestedTenureMonths = profile.requestedTenureMonths;
  }
  if (profile.workExperienceYears !== undefined) {
    sanitized.workExperienceYears = profile.workExperienceYears;
  }
  if (profile.confidence !== undefined) sanitized.confidence = profile.confidence;

  return sanitized;
}
