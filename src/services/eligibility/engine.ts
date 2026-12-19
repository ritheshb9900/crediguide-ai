import {
  ApplicantProfile,
  DeterministicAssessmentResponse,
  ExplainedCriterion,
  FinancialMetrics,
  DocumentItem,
  EligibilityStatus,
} from "@/types/domain";
import { LoanProductData, EligibilityRuleData, DocumentRequirementData } from "../data/types";
import {
  calculateReducingBalanceEmi,
  calculateExistingFoir,
  calculateTotalFoir,
  calculateAvailableMonthlyHeadroom,
  calculateMaxEligibleLoanAmount,
  calculateEmiBurdenRatio,
} from "./financial-math";
import {
  detectPolicyRuleConflicts,
  evaluateEmploymentOperator,
  evaluateNumericOperator,
  formatRuleThresholdSummary,
  type ActiveValidatedRuleEntry,
} from "./policy-rules";
import { computeDeterministicRiskAssessment } from "./risk-scoring";
import { formatCurrencyINR } from "@/lib/utils";

export interface DeterministicEvaluationInput {
  applicant: ApplicantProfile;
  requestedAmount: number;
  requestedTenureMonths: number;
  product: LoanProductData;
  rules: EligibilityRuleData[];
  documents: DocumentRequirementData[];
}

/**
 * Normalizes applicant employment type string into "Salaried" | "Self-employed" | "Unsupported"
 */
export function normalizeEmploymentType(raw: string): "Salaried" | "Self-employed" | "Unsupported" {
  const cleaned = raw.trim().toUpperCase().replace(/[-_\s]+/g, "");
  if (cleaned.includes("SALARIED")) {
    return "Salaried";
  }
  if (
    cleaned.includes("SELF") ||
    cleaned.includes("EMPLOYED") ||
    cleaned.includes("BUSINESS") ||
    cleaned.includes("PROFESSIONAL")
  ) {
    return "Self-employed";
  }
  return "Unsupported";
}

function resolveIndicativeInterestRate(rawRate: number | null | undefined): number {
  if (rawRate === null || rawRate === undefined) {
    return 10.5;
  }
  if (typeof rawRate !== "number" || !Number.isFinite(rawRate) || rawRate < 0 || rawRate > 100) {
    throw new Error(
      "INVALID_INTEREST_RATE: Loan product minimum interest rate must be a finite percentage between 0 and 100."
    );
  }
  return rawRate;
}

function formatTenureYearsLabel(minMonths: number, maxMonths: number): string {
  const formatYears = (months: number) => {
    const years = months / 12;
    return Number.isInteger(years) ? String(years) : years.toFixed(1);
  };
  return `${formatYears(minMonths)} to ${formatYears(maxMonths)} years`;
}

function formatNumericRuleRequirement(
  entry: ActiveValidatedRuleEntry,
  unitSuffix: string,
  currencyFormat = false
): string {
  const { validation, rule } = entry;
  const fmt = (val: number) =>
    currencyFormat ? formatCurrencyINR(val) : `${val}${unitSuffix}`;

  let humanText = "";
  if (validation.parsed.kind === "range") {
    humanText = `${fmt(validation.parsed.min)} to ${fmt(validation.parsed.max)}`;
  } else if (validation.parsed.kind === "scalar") {
    switch (validation.operator) {
      case "GTE":
        humanText = `${fmt(validation.parsed.value)} or higher`;
        break;
      case "LTE":
        humanText = `${fmt(validation.parsed.value)} or lower`;
        break;
      case "EQ":
        humanText = `Exactly ${fmt(validation.parsed.value)}`;
        break;
      default:
        humanText = fmt(validation.parsed.value);
    }
  }
  return `${humanText} [${formatRuleThresholdSummary(validation, rule.weight, rule.isMandatory)}]`;
}

function formatEmploymentTokensLabel(tokens: string[]): string {
  return tokens
    .map((t) => {
      switch (t) {
        case "SALARIED":
          return "Salaried";
        case "SELF_EMPLOYED":
          return "Self-employed";
        case "BUSINESS":
          return "Business";
        case "PROFESSIONAL":
          return "Professional";
        default:
          return t;
      }
    })
    .join(", ");
}

function resolveFoirCeilingForCapacity(
  foirEntry: ActiveValidatedRuleEntry | undefined
): number | null {
  if (!foirEntry) return null;
  const { parsed, operator } = foirEntry.validation;
  if (parsed.kind === "range") return parsed.max;
  if (parsed.kind === "scalar") {
    if (operator === "LTE" || operator === "EQ") {
      return parsed.value;
    }
    return 100;
  }
  return null;
}

function filterApplicableDocuments(
  documents: DocumentRequirementData[],
  normalizedEmp: "Salaried" | "Self-employed" | "Unsupported"
): DocumentItem[] {
  return documents
    .filter((doc) => {
      if (!doc.employmentType || doc.employmentType === "ALL") return true;
      if (normalizedEmp === "Salaried" && doc.employmentType === "SALARIED") return true;
      if (
        normalizedEmp === "Self-employed" &&
        (doc.employmentType === "SELF_EMPLOYED" || doc.employmentType.includes("SELF"))
      ) {
        return true;
      }
      return false;
    })
    .map((doc) => ({
      documentType: doc.documentType,
      name: doc.name,
      description: doc.description,
      isMandatory: doc.isMandatory,
    }));
}

/**
 * Evaluates loan eligibility deterministically using active administrator-configured
 * product rules and computes an explainable composite risk assessment.
 * Fails closed on empty, conflicting, or invalid policy configurations.
 */
export function evaluateLoanEligibility(
  input: DeterministicEvaluationInput
): DeterministicAssessmentResponse {
  const { applicant, requestedAmount, requestedTenureMonths, product, rules, documents } = input;
  const normalizedEmp = normalizeEmploymentType(applicant.employmentType);
  const indicativeRate = resolveIndicativeInterestRate(product.minInterestRate);

  const policyAnalysis = detectPolicyRuleConflicts(rules ?? []);
  const ageEntry = policyAnalysis.ruleMap.get("AGE_RANGE");
  const incomeEntry = policyAnalysis.ruleMap.get("MIN_INCOME");
  const foirEntry = policyAnalysis.ruleMap.get("MAX_FOIR");
  const tenureEntry = policyAnalysis.ruleMap.get("TENURE_RANGE");
  const empEntry = policyAnalysis.ruleMap.get("EMPLOYMENT_TYPE");
  const creditEntry = policyAnalysis.ruleMap.get("MIN_CREDIT_SCORE");

  const effectiveFoirCeiling = resolveFoirCeilingForCapacity(foirEntry);
  const capacityFoirLimit = effectiveFoirCeiling ?? 100;

  // Baseline financial metrics (pure deterministic math)
  const existingFoir = calculateExistingFoir(
    applicant.existingMonthlyEmi,
    applicant.monthlyNetIncome
  );
  const proposedEmi = calculateReducingBalanceEmi(
    requestedAmount,
    indicativeRate,
    requestedTenureMonths
  );
  const totalFoir = calculateTotalFoir(
    applicant.existingMonthlyEmi,
    proposedEmi,
    applicant.monthlyNetIncome
  );
  const availableMonthlyCapacity = calculateAvailableMonthlyHeadroom(
    applicant.monthlyNetIncome,
    applicant.existingMonthlyEmi,
    capacityFoirLimit
  );
  const maxEligibleAmount = calculateMaxEligibleLoanAmount(
    applicant.monthlyNetIncome,
    applicant.existingMonthlyEmi,
    capacityFoirLimit,
    indicativeRate,
    requestedTenureMonths,
    product.maxAmount
  );
  const emiBurdenRatio = calculateEmiBurdenRatio(
    applicant.existingMonthlyEmi,
    applicant.monthlyNetIncome
  );

  const financialMetrics: FinancialMetrics = {
    monthlyIncome: applicant.monthlyNetIncome,
    existingEmi: applicant.existingMonthlyEmi,
    requestedAmount,
    requestedTenureMonths,
    indicativeInterestRate: indicativeRate,
    proposedMonthlyEmi: proposedEmi,
    existingFoirPercentage: existingFoir,
    totalFoirPercentage: totalFoir,
    maxEligibleAmount,
    emiBurdenRatio,
    availableMonthlyCapacity,
  };

  let resolvedMinTenure = product.minTenureMonths;
  let resolvedMaxTenure = product.maxTenureMonths;
  if (tenureEntry?.validation.parsed.kind === "range") {
    resolvedMinTenure = tenureEntry.validation.parsed.min;
    resolvedMaxTenure = tenureEntry.validation.parsed.max;
  }

  const applicableDocuments = filterApplicableDocuments(documents ?? [], normalizedEmp);

  // FAIL-CLOSED GUARDRAIL: Empty, conflicting/duplicate, or invalid policy rules
  if (!policyAnalysis.isValid) {
    const policyFailCriterion: ExplainedCriterion = {
      criterion: "Policy Configuration Integrity",
      applicantValue: `${policyAnalysis.activeRules.length} active rule(s)`,
      requiredValue: "Unique valid active rule definitions",
      status: "FAIL",
      explanation: `Policy configuration failed validation: ${policyAnalysis.errors.join(" ")}`,
      isMandatory: true,
      category: "POLICY_GOVERNANCE",
    };

    const failRisk = computeDeterministicRiskAssessment({
      policyValid: false,
      policyErrors: policyAnalysis.errors,
      activeRuleCriteria: [],
      totalFoirPercentage: totalFoir,
      maxFoirLimit: effectiveFoirCeiling,
      creditScore: applicant.creditScore,
      minCreditScoreConfigured: false,
      workExperienceYears: applicant.workExperienceYears,
      employmentType: applicant.employmentType,
      employerName: applicant.employerName,
      mandatoryPolicyFailuresCount: 1,
      requiresMoreInformation: false,
    });

    return {
      status: "NOT_ELIGIBLE",
      applicant: {
        firstName: applicant.firstName,
        lastName: applicant.lastName,
        email: applicant.email,
        age: applicant.age,
        employmentType: applicant.employmentType,
        monthlyNetIncome: applicant.monthlyNetIncome,
        existingMonthlyEmi: applicant.existingMonthlyEmi,
        creditScore: applicant.creditScore,
      },
      loanProduct: {
        id: product.id,
        productCode: product.productCode,
        name: product.name,
        minAmount: product.minAmount,
        maxAmount: product.maxAmount,
        minTenureMonths: resolvedMinTenure,
        maxTenureMonths: resolvedMaxTenure,
        indicativeInterestRate: indicativeRate,
        processingFeePercentage: product.processingFeePercentage,
      },
      financialMetrics,
      criteria: [policyFailCriterion],
      reasons: policyAnalysis.errors,
      nextSteps: [
        "Product eligibility rules contain missing, duplicate, or invalid policy configurations.",
        "Contact a Bank Administrator to resolve product eligibility rules before assessment.",
      ],
      documents: applicableDocuments,
      disclaimer:
        "This is a PRELIMINARY, INDICATIVE eligibility assessment based on demonstration policy rules and self-declared applicant information. It does NOT constitute a final loan sanction, approval, or binding credit commitment. Real disbursement requires physical KYC, underwriting review, and formal sanction letter issuance.",
      evaluatedAt: new Date().toISOString(),
      policyConfigurationStatus: {
        isValid: false,
        errors: policyAnalysis.errors,
      },
      riskAssessment: failRisk,
    };
  }

  // Dynamic Evaluation of Active Admin-Configured Rules ONLY (no silent defaults for disabled rules)
  const criteria: ExplainedCriterion[] = [];
  const activeRuleCriteria: ExplainedCriterion[] = [];
  const reasons: string[] = [];
  const optionalRuleFailures: string[] = [];
  let mandatoryFailuresCount = 0;

  const recordRuleOutcome = (
    entry: ActiveValidatedRuleEntry,
    criterionObj: ExplainedCriterion,
    fallbackFailureReason: string
  ) => {
    criteria.push(criterionObj);
    activeRuleCriteria.push(criterionObj);

    if (criterionObj.status === "FAIL") {
      const ruleMsg = entry.rule.errorMessage?.trim() || fallbackFailureReason;
      if (entry.rule.isMandatory) {
        mandatoryFailuresCount += 1;
        reasons.push(ruleMsg);
      } else {
        optionalRuleFailures.push(ruleMsg);
        reasons.push(`Optional policy notice (${entry.rule.name}): ${ruleMsg}`);
      }
    }
  };

  // CRITERION 1: AGE_RANGE (if active)
  if (ageEntry) {
    const { rule, validation } = ageEntry;
    const passed = evaluateNumericOperator(applicant.age, validation.operator, validation.parsed);
    const reqLabel = formatNumericRuleRequirement(ageEntry, " years");
    const defaultFail = `Applicant age of ${applicant.age} years does not satisfy ${rule.operator} ${validation.normalizedThreshold}.`;
    const criterionObj: ExplainedCriterion = {
      criterion: "Applicant Age Range",
      applicantValue: `${applicant.age} years`,
      requiredValue: reqLabel,
      status: passed ? "PASS" : "FAIL",
      explanation: passed
        ? `Applicant's age of ${applicant.age} years satisfies ${rule.name} (${rule.operator} ${validation.normalizedThreshold}).`
        : rule.errorMessage?.trim() || defaultFail,
      isMandatory: rule.isMandatory,
      ruleId: rule.id,
      ruleCode: rule.ruleCode,
      category: validation.category,
      operator: rule.operator,
      thresholdValue: validation.normalizedThreshold,
      weight: rule.weight,
    };
    recordRuleOutcome(ageEntry, criterionObj, defaultFail);
  }

  // CRITERION 2: MIN_INCOME (if active)
  if (incomeEntry) {
    const { rule, validation } = incomeEntry;
    const passed = evaluateNumericOperator(
      applicant.monthlyNetIncome,
      validation.operator,
      validation.parsed
    );
    const reqLabel = formatNumericRuleRequirement(incomeEntry, "", true);
    const defaultFail = `Monthly net income of ${formatCurrencyINR(applicant.monthlyNetIncome)} does not satisfy ${rule.operator} ${validation.normalizedThreshold}.`;
    const criterionObj: ExplainedCriterion = {
      criterion: "Minimum Monthly Income",
      applicantValue: formatCurrencyINR(applicant.monthlyNetIncome),
      requiredValue: reqLabel,
      status: passed ? "PASS" : "FAIL",
      explanation: passed
        ? `Monthly net income (${formatCurrencyINR(applicant.monthlyNetIncome)}) satisfies ${rule.name}.`
        : rule.errorMessage?.trim() || defaultFail,
      isMandatory: rule.isMandatory,
      ruleId: rule.id,
      ruleCode: rule.ruleCode,
      category: validation.category,
      operator: rule.operator,
      thresholdValue: validation.normalizedThreshold,
      weight: rule.weight,
    };
    recordRuleOutcome(incomeEntry, criterionObj, defaultFail);
  }

  // CRITERION 3 & 4: MAX_FOIR (if active)
  let totalFoirPassed = true;
  if (foirEntry) {
    const { rule, validation } = foirEntry;
    const existingPassed = evaluateNumericOperator(
      existingFoir,
      validation.operator,
      validation.parsed
    );
    totalFoirPassed = evaluateNumericOperator(
      totalFoir,
      validation.operator,
      validation.parsed
    );

    const reqLabel = formatNumericRuleRequirement(foirEntry, "%");
    const defaultExistingFail = `Existing debt-to-income ratio (FOIR) of ${existingFoir.toFixed(2)}% fails ${rule.operator} ${validation.normalizedThreshold}%.`;

    const existingCriterion: ExplainedCriterion = {
      criterion: "Existing Debt Burden (Existing FOIR)",
      applicantValue: `${existingFoir.toFixed(2)}% (${formatCurrencyINR(applicant.existingMonthlyEmi)} / month)`,
      requiredValue: reqLabel,
      status: existingPassed ? "PASS" : "FAIL",
      explanation: existingPassed
        ? `Existing monthly debt burden (FOIR) of ${existingFoir.toFixed(2)}% satisfies ${rule.name} (${rule.operator} ${validation.normalizedThreshold}%).`
        : rule.errorMessage?.trim() || defaultExistingFail,
      isMandatory: rule.isMandatory,
      ruleId: rule.id,
      ruleCode: rule.ruleCode,
      category: validation.category,
      operator: rule.operator,
      thresholdValue: validation.normalizedThreshold,
      weight: rule.weight,
    };
    recordRuleOutcome(foirEntry, existingCriterion, defaultExistingFail);

    // Total Proposed FOIR (advisory capacity check; not double-counted in rule weight)
    criteria.push({
      criterion: "Total Proposed Debt Burden (Total FOIR)",
      applicantValue: `${totalFoir.toFixed(2)}% (${formatCurrencyINR(applicant.existingMonthlyEmi + proposedEmi)} / month)`,
      requiredValue: `${validation.operator} ${validation.normalizedThreshold}% (after proposed EMI)`,
      status: totalFoirPassed ? "PASS" : "FAIL",
      explanation: totalFoirPassed
        ? `Combined existing and proposed monthly obligations result in a total FOIR of ${totalFoir.toFixed(2)}%, within policy (${validation.operator} ${validation.normalizedThreshold}%).`
        : `Including the proposed monthly EMI of ${formatCurrencyINR(proposedEmi)} brings total FOIR to ${totalFoir.toFixed(2)}%, failing the ${validation.operator} ${validation.normalizedThreshold}% limit.`,
      isMandatory: false,
      ruleId: rule.id,
      ruleCode: rule.ruleCode,
      category: "FOIR_TOTAL",
      operator: rule.operator,
      thresholdValue: validation.normalizedThreshold,
      weight: 0,
    });
  }

  // CRITERION 5: TENURE_RANGE (if active)
  if (tenureEntry) {
    const { rule, validation } = tenureEntry;
    const passed = evaluateNumericOperator(
      requestedTenureMonths,
      validation.operator,
      validation.parsed
    );
    const rangeText =
      validation.parsed.kind === "range"
        ? `${formatTenureYearsLabel(validation.parsed.min, validation.parsed.max)} (${validation.parsed.min}–${validation.parsed.max} months)`
        : `${rule.operator} ${validation.normalizedThreshold} months`;
    const reqLabel = `${rangeText} [${formatRuleThresholdSummary(validation, rule.weight, rule.isMandatory)}]`;
    const defaultFail = `Requested tenure of ${requestedTenureMonths} months does not satisfy ${rule.operator} ${validation.normalizedThreshold} months.`;

    const tenureCriterion: ExplainedCriterion = {
      criterion: "Loan Tenure Range",
      applicantValue: `${requestedTenureMonths} months (${(requestedTenureMonths / 12).toFixed(1)} years)`,
      requiredValue: reqLabel,
      status: passed ? "PASS" : "FAIL",
      explanation: passed
        ? `Requested tenure of ${requestedTenureMonths} months satisfies ${rule.name} (${rangeText}).`
        : rule.errorMessage?.trim() || defaultFail,
      isMandatory: rule.isMandatory,
      ruleId: rule.id,
      ruleCode: rule.ruleCode,
      category: validation.category,
      operator: rule.operator,
      thresholdValue: validation.normalizedThreshold,
      weight: rule.weight,
    };
    recordRuleOutcome(tenureEntry, tenureCriterion, defaultFail);
  }

  // CRITERION 6: EMPLOYMENT_TYPE (if active)
  if (empEntry) {
    const { rule, validation } = empEntry;
    const allowedTokens =
      validation.parsed.kind === "list" ? validation.parsed.tokens : [];
    const passed = evaluateEmploymentOperator(
      applicant.employmentType,
      validation.operator,
      allowedTokens
    );
    const readableAllowed = formatEmploymentTokensLabel(allowedTokens);
    const reqLabel = `${readableAllowed} [${formatRuleThresholdSummary(validation, rule.weight, rule.isMandatory)}]`;
    const defaultFail = `Employment type '${applicant.employmentType}' is not permitted (${rule.operator} ${readableAllowed}).`;

    const empCriterion: ExplainedCriterion = {
      criterion: "Eligible Employment Type",
      applicantValue: applicant.employmentType,
      requiredValue: reqLabel,
      status: passed ? "PASS" : "FAIL",
      explanation: passed
        ? `Applicant employment type '${applicant.employmentType}' satisfies ${rule.name} (${readableAllowed}).`
        : rule.errorMessage?.trim() || defaultFail,
      isMandatory: rule.isMandatory,
      ruleId: rule.id,
      ruleCode: rule.ruleCode,
      category: validation.category,
      operator: rule.operator,
      thresholdValue: validation.normalizedThreshold,
      weight: rule.weight,
    };
    recordRuleOutcome(empEntry, empCriterion, defaultFail);
  }

  // CRITERION 7: MIN_CREDIT_SCORE (only evaluated if active rule exists)
  let creditScoreMissing = false;
  let configuredCreditLimitText = "";
  if (creditEntry) {
    const { rule, validation } = creditEntry;
    const reqLabel = formatNumericRuleRequirement(creditEntry, "");
    configuredCreditLimitText =
      validation.parsed.kind === "range"
        ? `${validation.parsed.min}–${validation.parsed.max}`
        : `${rule.operator} ${validation.normalizedThreshold}`;

    if (applicant.creditScore === undefined || applicant.creditScore === null) {
      creditScoreMissing = true;
      const missingCriterion: ExplainedCriterion = {
        criterion: "Credit Score Requirement",
        applicantValue: "Not provided",
        requiredValue: reqLabel,
        status: "FAIL",
        explanation: `Credit bureau score was not provided. ${product.name} evaluates ${rule.name} (${configuredCreditLimitText}) before confirming full eligibility.`,
        isMandatory: rule.isMandatory,
        ruleId: rule.id,
        ruleCode: rule.ruleCode,
        category: validation.category,
        operator: rule.operator,
        thresholdValue: validation.normalizedThreshold,
        weight: rule.weight,
      };
      criteria.push(missingCriterion);
      activeRuleCriteria.push(missingCriterion);
    } else {
      const passed = evaluateNumericOperator(
        applicant.creditScore,
        validation.operator,
        validation.parsed
      );
      const defaultFail = `Credit score of ${applicant.creditScore} fails ${rule.name} (${configuredCreditLimitText}).`;
      const creditCriterion: ExplainedCriterion = {
        criterion: "Credit Score Requirement",
        applicantValue: `${applicant.creditScore}`,
        requiredValue: reqLabel,
        status: passed ? "PASS" : "FAIL",
        explanation: passed
          ? `Credit score of ${applicant.creditScore} satisfies ${rule.name} (${configuredCreditLimitText}) for ${product.name}.`
          : rule.errorMessage?.trim() || defaultFail,
        isMandatory: rule.isMandatory,
        ruleId: rule.id,
        ruleCode: rule.ruleCode,
        category: validation.category,
        operator: rule.operator,
        thresholdValue: validation.normalizedThreshold,
        weight: rule.weight,
      };
      recordRuleOutcome(creditEntry, creditCriterion, defaultFail);
    }
  }

  // Product-level limits when TENURE_RANGE rule is not active
  if (!tenureEntry) {
    const productTenurePassed =
      requestedTenureMonths >= product.minTenureMonths &&
      requestedTenureMonths <= product.maxTenureMonths;
    criteria.push({
      criterion: "Loan Tenure Range (Product Terms)",
      applicantValue: `${requestedTenureMonths} months (${(requestedTenureMonths / 12).toFixed(1)} years)`,
      requiredValue: `${product.minTenureMonths} to ${product.maxTenureMonths} months (${formatTenureYearsLabel(product.minTenureMonths, product.maxTenureMonths)})`,
      status: productTenurePassed ? "PASS" : "FAIL",
      explanation: productTenurePassed
        ? `Requested tenure of ${requestedTenureMonths} months is within product terms (${product.minTenureMonths}–${product.maxTenureMonths} months).`
        : `Requested tenure of ${requestedTenureMonths} months is outside product terms (${product.minTenureMonths}–${product.maxTenureMonths} months).`,
      isMandatory: true,
      category: "TENURE",
    });
    if (!productTenurePassed) {
      mandatoryFailuresCount += 1;
      reasons.push(
        `Requested tenure of ${requestedTenureMonths} months is outside product limits (${product.minTenureMonths} to ${product.maxTenureMonths} months).`
      );
    }
  }

  // CRITERION 8: Requested Loan Amount vs Product Bounds
  const belowProductMin = requestedAmount < product.minAmount;
  const aboveProductMax = requestedAmount > product.maxAmount;
  const amountWithinProductLimits = !belowProductMin && !aboveProductMax;

  let amountLimitExplanation = `Requested loan amount of ${formatCurrencyINR(requestedAmount)} is within the ${product.name} limits (${formatCurrencyINR(product.minAmount)} to ${formatCurrencyINR(product.maxAmount)}).`;
  if (belowProductMin) {
    amountLimitExplanation = `Requested loan amount of ${formatCurrencyINR(requestedAmount)} is below the product minimum of ${formatCurrencyINR(product.minAmount)} for ${product.name}.`;
  } else if (aboveProductMax) {
    amountLimitExplanation = `Requested loan amount of ${formatCurrencyINR(requestedAmount)} exceeds the maximum product cap of ${formatCurrencyINR(product.maxAmount)} for ${product.name}.`;
  }

  criteria.push({
    criterion: "Requested Loan Amount (Product Limits)",
    applicantValue: formatCurrencyINR(requestedAmount),
    requiredValue: `${formatCurrencyINR(product.minAmount)} to ${formatCurrencyINR(product.maxAmount)}`,
    status: amountWithinProductLimits ? "PASS" : "FAIL",
    explanation: amountLimitExplanation,
    isMandatory: true,
    category: "LOAN_AMOUNT",
  });

  // CRITERION 9: Borrowing Capacity vs Requested Amount
  const withinBorrowingCapacity = maxEligibleAmount > 0 && requestedAmount <= maxEligibleAmount;
  let capacityExplanation = `Requested loan amount of ${formatCurrencyINR(requestedAmount)} is serviceable within the calculated borrowing capacity of ${formatCurrencyINR(maxEligibleAmount)}.`;
  if (maxEligibleAmount <= 0) {
    capacityExplanation =
      availableMonthlyCapacity <= 0
        ? `Calculated borrowing capacity is ₹0 because existing monthly debt obligations (${formatCurrencyINR(applicant.existingMonthlyEmi)}) leave no remaining headroom under the ${capacityFoirLimit.toFixed(2)}% repayment limit.`
        : `Available monthly EMI headroom (${formatCurrencyINR(availableMonthlyCapacity)}) supports less than the ₹5,000 minimum loan sizing unit for this tenure and rate.`;
  } else if (requestedAmount > maxEligibleAmount) {
    capacityExplanation = `Requested loan amount of ${formatCurrencyINR(requestedAmount)} exceeds the calculated maximum borrowing capacity of ${formatCurrencyINR(maxEligibleAmount)} based on income and repayment constraints.`;
  }

  criteria.push({
    criterion: "Repayment & Borrowing Capacity",
    applicantValue: formatCurrencyINR(requestedAmount),
    requiredValue: `Up to ${formatCurrencyINR(maxEligibleAmount)}`,
    status: withinBorrowingCapacity ? "PASS" : "FAIL",
    explanation: capacityExplanation,
    isMandatory: false,
    category: "CAPACITY",
  });

  // Missing Information Detection
  const missingInformation: string[] = [];
  let requiresMoreInformation = false;

  if (creditScoreMissing && creditEntry) {
    requiresMoreInformation = true;
    missingInformation.push(
      `Credit bureau score verification (policy requirement: ${configuredCreditLimitText})`
    );
  }
  if (!applicant.employerName && normalizedEmp === "Salaried") {
    missingInformation.push("Employer organization verification");
  }

  // Overall Eligibility Status Resolution (kept distinct from Risk Tier)
  let overallStatus: EligibilityStatus;
  const nextSteps: string[] = [];

  if (mandatoryFailuresCount > 0) {
    overallStatus = "NOT_ELIGIBLE";
    if (belowProductMin) {
      reasons.push(
        `Requested loan amount (${formatCurrencyINR(requestedAmount)}) is below the product minimum of ${formatCurrencyINR(product.minAmount)}.`
      );
    }
    if (creditScoreMissing && creditEntry) {
      reasons.push(
        `Credit bureau score is missing (policy threshold: ${configuredCreditLimitText}).`
      );
    }
    nextSteps.push(
      "Review the failed mandatory criteria above.",
      "Consider applying with a creditworthy co-applicant or clearing existing EMIs to lower your FOIR.",
      "Re-apply once the failed mandatory eligibility requirement is satisfied."
    );
  } else if (maxEligibleAmount <= 0 || (belowProductMin && maxEligibleAmount < product.minAmount)) {
    overallStatus = "NOT_ELIGIBLE";
    if (belowProductMin) {
      reasons.push(
        `Requested loan amount (${formatCurrencyINR(requestedAmount)}) is below the product minimum of ${formatCurrencyINR(product.minAmount)}, and available repayment capacity (${formatCurrencyINR(maxEligibleAmount)}) cannot support the minimum loan amount.`
      );
    } else {
      reasons.push(
        `Existing debt obligations leave no available monthly capacity for additional loan servicing under the ${capacityFoirLimit.toFixed(2)}% repayment limit.`
      );
    }
    nextSteps.push(
      "Prepay or close existing loans to create monthly EMI headroom.",
      "Apply with a co-borrower to augment eligible household income."
    );
  } else if (
    belowProductMin ||
    aboveProductMax ||
    !withinBorrowingCapacity ||
    !totalFoirPassed ||
    creditScoreMissing ||
    optionalRuleFailures.length > 0
  ) {
    overallStatus = "CONDITIONAL";

    if (belowProductMin) {
      reasons.push(
        `Requested loan amount (${formatCurrencyINR(requestedAmount)}) is below the product minimum limit of ${formatCurrencyINR(product.minAmount)}.`
      );
      nextSteps.push(
        `Increase your requested loan amount to at least ${formatCurrencyINR(product.minAmount)} (within your eligible capacity of ${formatCurrencyINR(maxEligibleAmount)}).`
      );
    }

    if (aboveProductMax || !withinBorrowingCapacity || !totalFoirPassed) {
      if (aboveProductMax && requestedAmount > maxEligibleAmount) {
        reasons.push(
          `Mandatory policy criteria are satisfied, but requested amount (${formatCurrencyINR(requestedAmount)}) exceeds the maximum product limit (${formatCurrencyINR(product.maxAmount)}) and exceeds maximum repayment capacity (${formatCurrencyINR(maxEligibleAmount)}).`
        );
      } else if (aboveProductMax) {
        reasons.push(
          `Mandatory policy criteria are satisfied, but requested amount (${formatCurrencyINR(requestedAmount)}) exceeds the maximum product limit of ${formatCurrencyINR(product.maxAmount)}.`
        );
      } else {
        reasons.push(
          `Mandatory policy criteria are satisfied, but requested amount (${formatCurrencyINR(requestedAmount)}) exceeds maximum repayment capacity (${formatCurrencyINR(maxEligibleAmount)}).`
        );
      }
      nextSteps.push(
        `You may proceed with an adjusted conditional loan amount of up to ${formatCurrencyINR(maxEligibleAmount)}.`,
        "Submit required income proofs (Form 16 / Bank Statements) to verify additional allowances or bonus components.",
        "Consider extending the tenure to reduce the monthly EMI burden, or adding a co-applicant to increase capacity."
      );
    }

    if (creditScoreMissing && creditEntry) {
      reasons.push(
        `Credit bureau score is not yet provided; policy (${configuredCreditLimitText}) must be verified before final eligibility confirmation.`
      );
      nextSteps.push(
        `Provide or verify your credit bureau score (${configuredCreditLimitText}) to confirm full eligibility.`
      );
    }

    if (optionalRuleFailures.length > 0) {
      nextSteps.push(
        "Address or document compensating factors for the optional policy guideline notice(s) noted above during underwriter review."
      );
    }

    nextSteps.push(
      "Complete applicable KYC verification with the lender.",
      "Proceed to lender verification and formal underwriting."
    );
  } else {
    overallStatus = "ELIGIBLE";
    reasons.push(
      "All mandatory eligibility criteria and repayment capacity checks have been successfully satisfied."
    );
    nextSteps.push(
      "Complete applicable KYC verification with the lender.",
      "Upload required proof documents based on your profile.",
      "Proceed to lender verification and formal underwriting."
    );
  }

  const riskAssessment = computeDeterministicRiskAssessment({
    policyValid: true,
    activeRuleCriteria,
    totalFoirPercentage: totalFoir,
    maxFoirLimit: effectiveFoirCeiling,
    creditScore: applicant.creditScore,
    minCreditScoreConfigured: Boolean(creditEntry),
    workExperienceYears: applicant.workExperienceYears,
    employmentType: applicant.employmentType,
    employerName: applicant.employerName,
    mandatoryPolicyFailuresCount:
      mandatoryFailuresCount + (overallStatus === "NOT_ELIGIBLE" && mandatoryFailuresCount === 0 ? 1 : 0),
    requiresMoreInformation,
  });

  return {
    status: overallStatus,
    applicant: {
      firstName: applicant.firstName,
      lastName: applicant.lastName,
      email: applicant.email,
      age: applicant.age,
      employmentType: applicant.employmentType,
      monthlyNetIncome: applicant.monthlyNetIncome,
      existingMonthlyEmi: applicant.existingMonthlyEmi,
      creditScore: applicant.creditScore,
    },
    loanProduct: {
      id: product.id,
      productCode: product.productCode,
      name: product.name,
      minAmount: product.minAmount,
      maxAmount: product.maxAmount,
      minTenureMonths: resolvedMinTenure,
      maxTenureMonths: resolvedMaxTenure,
      indicativeInterestRate: indicativeRate,
      processingFeePercentage: product.processingFeePercentage,
    },
    financialMetrics,
    criteria,
    reasons,
    nextSteps,
    documents: applicableDocuments,
    disclaimer:
      "This is a PRELIMINARY, INDICATIVE eligibility assessment based on demonstration policy rules and self-declared applicant information. It does NOT constitute a final loan sanction, approval, or binding credit commitment. Real disbursement requires physical KYC, underwriting review, and formal sanction letter issuance.",
    evaluatedAt: new Date().toISOString(),
    requiresMoreInformation,
    missingInformation: missingInformation.length > 0 ? missingInformation : undefined,
    optionalRuleFailures: optionalRuleFailures.length > 0 ? optionalRuleFailures : undefined,
    policyConfigurationStatus: {
      isValid: true,
      errors: [],
    },
    riskAssessment,
  };
}
