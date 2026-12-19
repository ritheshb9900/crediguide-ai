import type { EligibilityRuleData } from "../data/types";

export const SUPPORTED_RULE_CODES = [
  "AGE_RANGE",
  "MIN_INCOME",
  "MAX_FOIR",
  "TENURE_RANGE",
  "EMPLOYMENT_TYPE",
  "MIN_CREDIT_SCORE",
] as const;

export type SupportedRuleCode = (typeof SUPPORTED_RULE_CODES)[number];

export const SUPPORTED_RULE_OPERATORS = [
  "BETWEEN",
  "GTE",
  "LTE",
  "IN",
  "EQ",
] as const;

export type SupportedRuleOperator = (typeof SUPPORTED_RULE_OPERATORS)[number];

export const VALID_EMPLOYMENT_TOKENS = [
  "SALARIED",
  "SELF_EMPLOYED",
  "BUSINESS",
  "PROFESSIONAL",
] as const;

export type ParsedPolicyThreshold =
  | { kind: "range"; min: number; max: number }
  | { kind: "scalar"; value: number }
  | { kind: "list"; tokens: string[] };

export interface ValidatedPolicyRule {
  isValid: true;
  ruleCode: SupportedRuleCode;
  operator: SupportedRuleOperator;
  category: string;
  parsed: ParsedPolicyThreshold;
  normalizedThreshold: string;
}

export interface InvalidPolicyRule {
  isValid: false;
  message: string;
}

export type PolicyRuleValidationResult = ValidatedPolicyRule | InvalidPolicyRule;

export interface ActiveValidatedRuleEntry {
  rule: EligibilityRuleData;
  validation: ValidatedPolicyRule;
}

export interface PolicyConflictAnalysis {
  isValid: boolean;
  errors: string[];
  activeRules: EligibilityRuleData[];
  duplicateRuleCodes: string[];
  ruleMap: Map<SupportedRuleCode, ActiveValidatedRuleEntry>;
}

const RULE_CATEGORY_MAP: Record<SupportedRuleCode, string> = {
  AGE_RANGE: "AGE",
  MIN_INCOME: "INCOME",
  MAX_FOIR: "FOIR",
  TENURE_RANGE: "TENURE",
  EMPLOYMENT_TYPE: "EMPLOYMENT",
  MIN_CREDIT_SCORE: "CREDIT_SCORE",
};

const ALLOWED_OPERATORS_BY_RULE: Record<
  SupportedRuleCode,
  readonly SupportedRuleOperator[]
> = {
  AGE_RANGE: ["BETWEEN", "GTE", "LTE", "EQ"],
  MIN_INCOME: ["GTE", "LTE", "EQ", "BETWEEN"],
  MAX_FOIR: ["LTE", "GTE", "EQ", "BETWEEN"],
  TENURE_RANGE: ["BETWEEN", "GTE", "LTE", "EQ"],
  EMPLOYMENT_TYPE: ["IN", "EQ"],
  MIN_CREDIT_SCORE: ["GTE", "LTE", "EQ", "BETWEEN"],
};

const STRICT_NUMBER_REGEX = /^-?\d+(\.\d+)?$/;

export function getRuleCategory(ruleCode: string): string {
  if (ruleCode in RULE_CATEGORY_MAP) {
    return RULE_CATEGORY_MAP[ruleCode as SupportedRuleCode];
  }
  return "Policy Governance";
}

export function getAllowedOperatorsForRule(
  ruleCode: string
): readonly SupportedRuleOperator[] {
  if (ruleCode in ALLOWED_OPERATORS_BY_RULE) {
    return ALLOWED_OPERATORS_BY_RULE[ruleCode as SupportedRuleCode];
  }
  return SUPPORTED_RULE_OPERATORS;
}

function validateNumericBound(
  ruleCode: Exclude<SupportedRuleCode, "EMPLOYMENT_TYPE">,
  value: number
): string | null {
  if (!Number.isFinite(value)) {
    return `Threshold value must be a finite number for ${ruleCode}.`;
  }

  switch (ruleCode) {
    case "AGE_RANGE":
      if (!Number.isInteger(value) || value < 18 || value > 100) {
        return "Age threshold must be a whole number between 18 and 100.";
      }
      return null;
    case "MIN_INCOME":
      if (value < 0 || value > 100_000_000) {
        return "Minimum income threshold must be between 0 and 100,000,000.";
      }
      return null;
    case "MAX_FOIR":
      if (value <= 0 || value > 100) {
        return "MAX_FOIR threshold must be greater than 0 and at most 100.";
      }
      return null;
    case "TENURE_RANGE":
      if (!Number.isInteger(value) || value < 1 || value > 360) {
        return "Tenure threshold must be a whole number of months between 1 and 360.";
      }
      return null;
    case "MIN_CREDIT_SCORE":
      if (!Number.isInteger(value) || value < 300 || value > 900) {
        return "Credit score threshold must be an integer between 300 and 900.";
      }
      return null;
  }
}

function parseStrictNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!STRICT_NUMBER_REGEX.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Validates and parses an eligibility rule definition against Phase 5C invariants.
 */
export function validatePolicyRuleDefinition(input: {
  ruleCode: string;
  operator: string;
  thresholdValue: string;
  weight?: number;
}): PolicyRuleValidationResult {
  const ruleCode = input.ruleCode.trim();
  const operator = input.operator.trim();
  const threshold = input.thresholdValue.trim();

  if (!SUPPORTED_RULE_CODES.includes(ruleCode as SupportedRuleCode)) {
    return { isValid: false, message: `Unsupported rule code '${ruleCode}'.` };
  }
  const typedRuleCode = ruleCode as SupportedRuleCode;

  if (!SUPPORTED_RULE_OPERATORS.includes(operator as SupportedRuleOperator)) {
    return { isValid: false, message: `Unsupported operator '${operator}'.` };
  }
  const typedOperator = operator as SupportedRuleOperator;

  const allowedOperators = ALLOWED_OPERATORS_BY_RULE[typedRuleCode];
  if (!allowedOperators.includes(typedOperator)) {
    return {
      isValid: false,
      message: `${typedRuleCode} does not support operator '${typedOperator}'. Allowed: ${allowedOperators.join(", ")}.`,
    };
  }

  if (input.weight !== undefined) {
    if (!Number.isInteger(input.weight) || input.weight < 0 || input.weight > 100) {
      return {
        isValid: false,
        message: "Rule weight must be an integer between 0 and 100.",
      };
    }
  }

  if (!threshold) {
    return { isValid: false, message: "Threshold value cannot be empty." };
  }

  if (typedRuleCode === "EMPLOYMENT_TYPE") {
    const tokens = threshold
      .split(",")
      .map((token) =>
        token.trim().toUpperCase().replace(/[-\s]+/g, "_")
      )
      .filter(Boolean);

    if (tokens.length === 0) {
      return {
        isValid: false,
        message: "EMPLOYMENT_TYPE requires at least one employment token.",
      };
    }

    if (typedOperator === "EQ" && tokens.length !== 1) {
      return {
        isValid: false,
        message: "EMPLOYMENT_TYPE with operator EQ must specify exactly one token.",
      };
    }

    const invalidToken = tokens.find(
      (token) => !(VALID_EMPLOYMENT_TOKENS as readonly string[]).includes(token)
    );
    if (invalidToken) {
      return {
        isValid: false,
        message: `Unsupported employment token '${invalidToken}'. Allowed: ${VALID_EMPLOYMENT_TOKENS.join(", ")}.`,
      };
    }

    const uniqueTokens = Array.from(new Set(tokens));
    return {
      isValid: true,
      ruleCode: typedRuleCode,
      operator: typedOperator,
      category: getRuleCategory(typedRuleCode),
      parsed: { kind: "list", tokens: uniqueTokens },
      normalizedThreshold: uniqueTokens.join(","),
    };
  }

  if (typedOperator === "BETWEEN") {
    const parts = threshold.split(",").map((part) => part.trim());
    if (parts.length !== 2) {
      return {
        isValid: false,
        message: `${typedRuleCode} with operator BETWEEN requires 'min,max' format.`,
      };
    }

    const min = parseStrictNumber(parts[0]);
    const max = parseStrictNumber(parts[1]);
    if (min === null || max === null) {
      return {
        isValid: false,
        message: `${typedRuleCode} range bounds must be valid numbers.`,
      };
    }

    const minErr = validateNumericBound(typedRuleCode, min);
    if (minErr) return { isValid: false, message: minErr };

    const maxErr = validateNumericBound(typedRuleCode, max);
    if (maxErr) return { isValid: false, message: maxErr };

    if (min > max) {
      return {
        isValid: false,
        message: `${typedRuleCode} minimum (${min}) cannot exceed maximum (${max}).`,
      };
    }

    return {
      isValid: true,
      ruleCode: typedRuleCode,
      operator: typedOperator,
      category: getRuleCategory(typedRuleCode),
      parsed: { kind: "range", min, max },
      normalizedThreshold: `${min},${max}`,
    };
  }

  // Scalar numeric comparison: GTE, LTE, EQ
  const scalar = parseStrictNumber(threshold);
  if (scalar === null) {
    return {
      isValid: false,
      message: `${typedRuleCode} with operator ${typedOperator} requires a single numeric threshold.`,
    };
  }

  const boundError = validateNumericBound(typedRuleCode, scalar);
  if (boundError) {
    return { isValid: false, message: boundError };
  }

  return {
    isValid: true,
    ruleCode: typedRuleCode,
    operator: typedOperator,
    category: getRuleCategory(typedRuleCode),
    parsed: { kind: "scalar", value: scalar },
    normalizedThreshold: String(scalar),
  };
}

/**
 * Evaluates a numeric metric against a validated threshold and operator.
 */
export function evaluateNumericOperator(
  actual: number,
  operator: SupportedRuleOperator,
  parsed: ParsedPolicyThreshold
): boolean {
  if (!Number.isFinite(actual)) {
    return false;
  }

  if (parsed.kind === "range") {
    return actual >= parsed.min && actual <= parsed.max;
  }

  if (parsed.kind === "scalar") {
    switch (operator) {
      case "GTE":
        return actual >= parsed.value;
      case "LTE":
        return actual <= parsed.value;
      case "EQ":
        return Math.abs(actual - parsed.value) < 1e-6;
      default:
        return false;
    }
  }

  return false;
}

/**
 * Resolves supported canonical employment tokens matched by an applicant employment string.
 */
export function resolveApplicantEmploymentTokens(rawEmployment: string): string[] {
  const cleaned = rawEmployment.trim().toUpperCase().replace(/[-\s]+/g, "_");
  switch (cleaned) {
    case "SALARIED":
      return ["SALARIED"];
    case "SELF_EMPLOYED":
    case "SELFEMPLOYED":
      return ["SELF_EMPLOYED"];
    case "SELF_EMPLOYED_PROFESSIONAL":
    case "PROFESSIONAL":
      return ["SELF_EMPLOYED", "PROFESSIONAL"];
    case "SELF_EMPLOYED_BUSINESS":
    case "BUSINESS":
      return ["SELF_EMPLOYED", "BUSINESS"];
    default:
      return [];
  }
}

/**
 * Evaluates an applicant's employment type against EMPLOYMENT_TYPE IN or EQ rules.
 */
export function evaluateEmploymentOperator(
  rawEmployment: string,
  operator: SupportedRuleOperator,
  allowedTokens: string[]
): boolean {
  const applicantTokens = resolveApplicantEmploymentTokens(rawEmployment);
  if (applicantTokens.length === 0) {
    return false;
  }

  if (operator === "EQ") {
    return allowedTokens.length === 1 && applicantTokens.includes(allowedTokens[0]);
  }

  if (operator === "IN") {
    return allowedTokens.some((token) => applicantTokens.includes(token));
  }

  return false;
}

/**
 * Inspects a product's rules for missing active rules, duplicate active ruleCodes,
 * or malformed operator/threshold definitions so underwriting fails closed safely.
 */
export function detectPolicyRuleConflicts(
  rules: EligibilityRuleData[]
): PolicyConflictAnalysis {
  const activeRules = rules.filter((r) => r.isActive);
  const errors: string[] = [];
  const ruleMap = new Map<SupportedRuleCode, ActiveValidatedRuleEntry>();

  if (activeRules.length === 0) {
    errors.push(
      "No active eligibility rules are configured for this loan product."
    );
    return {
      isValid: false,
      errors,
      activeRules,
      duplicateRuleCodes: [],
      ruleMap,
    };
  }

  const countByCode = new Map<string, EligibilityRuleData[]>();
  for (const rule of activeRules) {
    const existing = countByCode.get(rule.ruleCode) ?? [];
    existing.push(rule);
    countByCode.set(rule.ruleCode, existing);
  }

  const duplicateRuleCodes: string[] = [];
  for (const [code, grouped] of countByCode.entries()) {
    if (grouped.length > 1) {
      duplicateRuleCodes.push(code);
      errors.push(
        `Conflicting active rules detected for ${code} (${grouped.length} active entries).`
      );
      continue;
    }

    const rule = grouped[0];
    const validation = validatePolicyRuleDefinition({
      ruleCode: rule.ruleCode,
      operator: rule.operator,
      thresholdValue: rule.thresholdValue,
      weight: rule.weight,
    });

    if (!validation.isValid) {
      errors.push(`Invalid active rule ${rule.ruleCode}: ${validation.message}`);
      continue;
    }

    ruleMap.set(validation.ruleCode, { rule, validation });
  }

  return {
    isValid: errors.length === 0,
    errors,
    activeRules,
    duplicateRuleCodes,
    ruleMap,
  };
}

export function formatRuleThresholdSummary(
  validation: ValidatedPolicyRule,
  weight: number,
  isMandatory: boolean
): string {
  const mandatoryLabel = isMandatory ? "Mandatory" : "Optional";
  return `${validation.operator} ${validation.normalizedThreshold} • Wt ${weight} • ${mandatoryLabel}`;
}
