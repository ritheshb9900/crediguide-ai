# Phase 5C — Deterministic Policy Evaluation & Risk Scoring Methodology

## 1. Policy Rule Evaluation Architecture

All eligibility decisions are strictly deterministic and computed exclusively by `evaluateLoanEligibility()` in `src/services/eligibility/engine.ts` using shared operator validation in `src/services/eligibility/policy-rules.ts`. AI providers (including Gemini or `MockAIService`) never compute or override eligibility or risk scores.

### Supported Rule Codes & Operators
- `AGE_RANGE`: `BETWEEN`, `GTE`, `LTE`, `EQ` (integer age `18..100`)
- `MIN_INCOME`: `GTE`, `LTE`, `EQ`, `BETWEEN` (finite non-negative monthly net income)
- `MAX_FOIR`: `LTE`, `GTE`, `EQ`, `BETWEEN` (percentage `(0..100]`)
- `TENURE_RANGE`: `BETWEEN`, `GTE`, `LTE`, `EQ` (integer months `1..360`)
- `EMPLOYMENT_TYPE`: `IN`, `EQ` (tokens: `SALARIED`, `SELF_EMPLOYED`, `BUSINESS`, `PROFESSIONAL`)
- `MIN_CREDIT_SCORE`: `GTE`, `LTE`, `EQ`, `BETWEEN` (integer score `300..900`)

### Policy Safety Rules
1. **No Silent Defaults on Disabled Rules:** When an administrator deactivates a rule (`isActive: false`) or omits an optional rule, the engine does not invent a hardcoded default for that rule.
2. **Fail-Closed Validation:** Zero active rules, duplicate active rules for the same `ruleCode`, unsupported operators, or malformed thresholds immediately fail closed (`NOT_ELIGIBLE`, `HIGH` risk, `policyConfigurationStatus.isValid = false`).
3. **Mandatory vs. Optional Rules:**
   - Failed `isMandatory: true` rules produce `NOT_ELIGIBLE` (except missing `creditScore` when `MIN_CREDIT_SCORE` is active, which flags incomplete data and forces `CONDITIONAL` unless another mandatory criterion fails).
   - Failed `isMandatory: false` rules do not force `NOT_ELIGIBLE`; they are reported separately in `optionalRuleFailures` and result in `CONDITIONAL` (if all mandatory checks and capacity pass).

---

## 2. Deterministic Risk Scoring Methodology (`PHASE_5C_WEIGHTED_V1`)

The risk score (`0` to `100`, where higher score indicates lower underwriting risk) is purely a decision-support indicator for authorized bank personnel. It **never** automatically approves or rejects a loan.

### Score Components (100 Points Total)
1. **Weighted Policy Compliance (60 pts max):**
   - Total weight $W = \sum_{r \in \text{activeRules}} r.\text{weight}$.
   - Each passing active rule earns $60 \times (r.\text{weight} / W)$ points.
   - Failing rules or rules with missing data earn `0` points.
2. **Debt-Service / Total FOIR Buffer (20 pts max):**
   - Against active `MAX_FOIR` threshold $F_{\max}$ — or a `50%` advisory risk-scoring reference benchmark when an administrator has disabled/omitted `MAX_FOIR` (note: this `50%` risk benchmark is **only** for proportional risk scoring and **never** acts as an implicit eligibility rule or overrides administrator policy):
     - `totalFoir <= 0.50 * F_max`: `20` pts
     - `totalFoir <= 0.75 * F_max`: `14` pts
     - `totalFoir <= 1.00 * F_max`: `6` pts
     - `totalFoir > F_max`: `0` pts
3. **Credit Bureau Score Strength (15 pts max):**
   - `>= 780`: `15` pts | `720–779`: `11` pts | `650–719`: `6` pts | `< 650` or missing (`null`): `0` pts.
4. **Borrower Work Experience (5 pts max):**
   - `>= 5` years: `5` pts | `2–4.9` years: `3` pts | `0–1.9` years: `1` pt | missing (`null`): `0` pts.

### Risk Tier Boundaries & Guardrails
- `LOW`: `score >= 75` (requires no missing required credit data and zero mandatory policy failures).
- `MODERATE`: `45 <= score < 75`, or capped down from `LOW` when required info is missing or a mandatory rule failed while `score >= 45`.
- `HIGH`: `score < 45` or invalid/conflicting policy configuration.

### Data Completeness Confidence (`confidenceScore`, `0.00–1.00`)
- Starts at `1.00`: deducts `0.25` for missing credit score (`0.15` when `MIN_CREDIT_SCORE` is not configured), `0.10` for missing `workExperienceYears`, and `0.10` for salaried applicants missing `employerName` (`0.00` on invalid policy configuration). Missing data is never treated favorably.

---

## 3. Historical Assessment Provenance

Persisted `EligibilityAssessment` and `AssessmentCriterion` records snapshot:
- `ruleId` (FK with `onDelete: SetNull`)
- `criterionName` (rule name at evaluation time)
- `criterionCategory`
- `isMandatory` (boolean snapshot)
- `actualValue` & `expectedValue` (preserving `[OPERATOR THRESHOLD • Wt WEIGHT • Mandatory/Optional]`)
- `explanation` (preserving rule failure message or pass detail)
- `riskTier`, `confidenceScore`, and `summary` (embedding `[Risk Score: X/100 • Tier: Y]`)

Subsequent administrator modifications to `EligibilityRule` or `LoanProduct` apply only to future evaluations and never mutate historical snapshots.
