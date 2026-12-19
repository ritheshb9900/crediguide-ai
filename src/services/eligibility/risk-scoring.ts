import type {
  DeterministicRiskAssessment,
  ExplainedCriterion,
  RiskFactorBreakdown,
  RiskTier,
} from "@/types/domain";

export const RISK_METHODOLOGY_VERSION = "PHASE_5C_WEIGHTED_V1";

export const RISK_SCORING_DISCLAIMER =
  "Deterministic risk score and tier are internal underwriting decision-support indicators only. Final credit approval or rejection remains exclusively with authorized bank officers.";

export interface DeterministicRiskInput {
  policyValid: boolean;
  policyErrors?: string[];
  activeRuleCriteria: ExplainedCriterion[];
  totalFoirPercentage: number;
  maxFoirLimit: number | null;
  creditScore?: number | null;
  minCreditScoreConfigured: boolean;
  workExperienceYears?: number | null;
  employmentType: string;
  employerName?: string | null;
  mandatoryPolicyFailuresCount: number;
  requiresMoreInformation: boolean;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function roundToTwo(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Computes an explainable deterministic risk assessment (0..100 score + LOW/MODERATE/HIGH tier)
 * from active rule weights, FOIR headroom, credit bureau strength, and employment tenure.
 */
export function computeDeterministicRiskAssessment(
  input: DeterministicRiskInput
): DeterministicRiskAssessment {
  if (!input.policyValid) {
    return {
      score: 0,
      tier: "HIGH",
      confidenceScore: 0,
      methodologyVersion: RISK_METHODOLOGY_VERSION,
      disclaimer: RISK_SCORING_DISCLAIMER,
      factors: [
        {
          factor: "Policy Integrity Guardrail",
          category: "Policy Governance",
          weight: 100,
          maxPoints: 100,
          earnedPoints: 0,
          rationale:
            input.policyErrors && input.policyErrors.length > 0
              ? `Fail-closed risk posture due to invalid policy configuration: ${input.policyErrors.join("; ")}`
              : "Fail-closed risk posture due to invalid policy configuration.",
        },
      ],
    };
  }

  const factors: RiskFactorBreakdown[] = [];

  // Factor 1: Weighted Active Policy Compliance (60 points max)
  const totalRuleWeight = input.activeRuleCriteria.reduce((acc, criterion) => {
    const w = typeof criterion.weight === "number" && criterion.weight > 0 ? criterion.weight : 0;
    return acc + w;
  }, 0);

  let earnedPolicyPoints = 0;
  let passedRuleCount = 0;
  let missingPolicyRules = 0;

  if (totalRuleWeight > 0) {
    const passedWeight = input.activeRuleCriteria.reduce((acc, criterion) => {
      const w = typeof criterion.weight === "number" && criterion.weight > 0 ? criterion.weight : 0;
      if (criterion.status === "PASS") {
        passedRuleCount += 1;
        return acc + w;
      }
      if (criterion.applicantValue === "Not provided") {
        missingPolicyRules += 1;
      }
      return acc;
    }, 0);
    earnedPolicyPoints = roundToTwo((passedWeight / totalRuleWeight) * 60);
  } else if (input.activeRuleCriteria.length > 0) {
    // When all rules carry 0 weight, treat each active rule equally out of 60 pts.
    passedRuleCount = input.activeRuleCriteria.filter((c) => c.status === "PASS").length;
    earnedPolicyPoints = roundToTwo(
      (passedRuleCount / input.activeRuleCriteria.length) * 60
    );
  }

  factors.push({
    factor: "Weighted Policy Rule Compliance",
    category: "Policy Compliance",
    weight: 60,
    maxPoints: 60,
    earnedPoints: earnedPolicyPoints,
    rationale:
      totalRuleWeight > 0
        ? `${passedRuleCount}/${input.activeRuleCriteria.length} active policy rules passed (total active weight ${totalRuleWeight}${missingPolicyRules > 0 ? `; ${missingPolicyRules} missing data scored 0` : ""}).`
        : `${passedRuleCount}/${input.activeRuleCriteria.length} active policy rules passed with uniform weighting.`,
  });

  // Factor 2: Debt-Service / Total FOIR Buffer (20 points max)
  // Note: If an admin disables/omits MAX_FOIR, 50% acts strictly as a risk-scoring
  // reference benchmark (never as an implicit eligibility rule or approval barrier).
  const hasConfiguredFoirRule =
    input.maxFoirLimit !== null && Number.isFinite(input.maxFoirLimit) && input.maxFoirLimit > 0;
  const foirBenchmark = hasConfiguredFoirRule ? (input.maxFoirLimit as number) : 50;
  const benchmarkLabel = hasConfiguredFoirRule
    ? `${foirBenchmark.toFixed(2)}% policy limit`
    : "50.00% risk-scoring reference benchmark (no MAX_FOIR policy rule active)";
  const foirRatioToLimit = input.totalFoirPercentage / foirBenchmark;

  let foirPoints = 0;
  let foirRationale = "";
  if (!Number.isFinite(input.totalFoirPercentage) || input.totalFoirPercentage > foirBenchmark) {
    foirPoints = 0;
    foirRationale = `Total FOIR (${input.totalFoirPercentage.toFixed(2)}%) exceeds the ${benchmarkLabel}.`;
  } else if (foirRatioToLimit <= 0.5) {
    foirPoints = 20;
    foirRationale = `Low total FOIR (${input.totalFoirPercentage.toFixed(2)}% <= 50% of ${benchmarkLabel}) provides strong repayment headroom.`;
  } else if (foirRatioToLimit <= 0.75) {
    foirPoints = 14;
    foirRationale = `Moderate total FOIR (${input.totalFoirPercentage.toFixed(2)}% <= 75% of ${benchmarkLabel}) leaves adequate debt-service capacity.`;
  } else {
    foirPoints = 6;
    foirRationale = `Elevated total FOIR (${input.totalFoirPercentage.toFixed(2)}% within ${benchmarkLabel}) leaves thin repayment buffer.`;
  }

  factors.push({
    factor: "Debt-Service Capacity (Total FOIR Buffer)",
    category: "Financial Stability",
    weight: 20,
    maxPoints: 20,
    earnedPoints: foirPoints,
    rationale: foirRationale,
  });

  // Factor 3: Credit Bureau Score Strength (15 points max)
  let creditPoints = 0;
  let creditRationale = "";
  const score = input.creditScore;

  if (score === undefined || score === null || !Number.isFinite(score)) {
    creditPoints = 0;
    creditRationale =
      "Credit bureau score not provided; scored 0/15 without treating missing data favorably.";
  } else if (score >= 780) {
    creditPoints = 15;
    creditRationale = `Prime credit score (${score} >= 780) indicates strong historical repayment discipline.`;
  } else if (score >= 720) {
    creditPoints = 11;
    creditRationale = `Good credit score (${score} in 720–779 band) reflects reliable credit history.`;
  } else if (score >= 650) {
    creditPoints = 6;
    creditRationale = `Fair credit score (${score} in 650–719 band) carries moderate bureau risk.`;
  } else {
    creditPoints = 0;
    creditRationale = `Sub-threshold credit score (${score} < 650) reflects elevated credit history risk.`;
  }

  factors.push({
    factor: "Credit Bureau Score Strength",
    category: "Credit History",
    weight: 15,
    maxPoints: 15,
    earnedPoints: creditPoints,
    rationale: creditRationale,
  });

  // Factor 4: Borrower Work Experience (5 points max)
  let expPoints = 0;
  let expRationale = "";
  const exp = input.workExperienceYears;

  if (exp === undefined || exp === null || !Number.isFinite(exp)) {
    expPoints = 0;
    expRationale =
      "Work experience duration not provided; scored 0/5 without assuming tenure.";
  } else if (exp >= 5) {
    expPoints = 5;
    expRationale = `${exp.toFixed(1)} years of work experience (>= 5 years) supports income continuity.`;
  } else if (exp >= 2) {
    expPoints = 3;
    expRationale = `${exp.toFixed(1)} years of work experience (2–4.9 years) indicates moderate employment stability.`;
  } else {
    expPoints = 1;
    expRationale = `${exp.toFixed(1)} years of work experience (< 2 years) reflects limited tenure stability.`;
  }

  factors.push({
    factor: "Employment Tenure Stability",
    category: "Employment Stability",
    weight: 5,
    maxPoints: 5,
    earnedPoints: expPoints,
    rationale: expRationale,
  });

  const compositeScore = Math.round(
    clamp(earnedPolicyPoints + foirPoints + creditPoints + expPoints, 0, 100)
  );

  let tier: RiskTier;
  if (compositeScore < 45) {
    tier = "HIGH";
  } else if (compositeScore < 75) {
    tier = "MODERATE";
  } else if (input.mandatoryPolicyFailuresCount > 0 || input.requiresMoreInformation) {
    // Guardrail: never label LOW risk when mandatory policy rules failed or required verification data is missing
    tier = "MODERATE";
  } else {
    tier = "LOW";
  }

  // Data completeness confidence score (0.00 to 1.00)
  let confidence = 1.0;
  if (score === undefined || score === null || !Number.isFinite(score)) {
    confidence -= input.minCreditScoreConfigured ? 0.25 : 0.15;
  }
  if (exp === undefined || exp === null || !Number.isFinite(exp)) {
    confidence -= 0.1;
  }
  const normalizedEmp = input.employmentType.trim().toUpperCase();
  if (normalizedEmp === "SALARIED" && (!input.employerName || !input.employerName.trim())) {
    confidence -= 0.1;
  }

  return {
    score: compositeScore,
    tier,
    confidenceScore: roundToTwo(clamp(confidence, 0.2, 1.0)),
    methodologyVersion: RISK_METHODOLOGY_VERSION,
    disclaimer: RISK_SCORING_DISCLAIMER,
    factors,
  };
}
