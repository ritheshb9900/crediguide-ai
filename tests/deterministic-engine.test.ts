import assert from "node:assert/strict";
import { assessLoanEligibility, evaluateLoanEligibility } from "../src/services/eligibility";
import { computeProductEmiEstimate } from "../src/lib/applicant/client-utils";
import { SYNTHETIC_DOCUMENTS, SYNTHETIC_PRODUCTS, SYNTHETIC_RULES } from "../src/services/data/synthetic-data";
import { EligibilityAssessmentRequest } from "../src/types/domain";

interface TestCase {
  name: string;
  description: string;
  expectedStatus: "ELIGIBLE" | "CONDITIONAL" | "NOT_ELIGIBLE";
  request: EligibilityAssessmentRequest;
}

const TEST_CASES: TestCase[] = [
  {
    name: "TEST 1: Prime Salaried Applicant within all limits",
    description: "Age 28, Income ₹60,000, Existing EMI ₹5,000, Loan ₹8,00,000, 5 years, Salaried",
    expectedStatus: "ELIGIBLE",
    request: {
      applicant: {
        firstName: "Aarav",
        lastName: "Mehta",
        email: "aarav.mehta@example.com",
        phone: "9876543210",
        age: 28,
        employmentType: "Salaried",
        monthlyNetIncome: 60000,
        existingMonthlyEmi: 5000,
        creditScore: 750,
      },
      requestedAmount: 800000,
      requestedTenureMonths: 60, // 5 years
      productCode: "PL_STANDARD",
    },
  },
  {
    name: "TEST 2: Underage Applicant Failure",
    description: "Age 19 (< 21), Income ₹60,000, Existing EMI ₹5,000, Loan ₹8,00,000, 5 years",
    expectedStatus: "NOT_ELIGIBLE",
    request: {
      applicant: {
        firstName: "Karan",
        lastName: "Kapoor",
        email: "karan.k@example.com",
        phone: "9876543211",
        age: 19,
        employmentType: "Salaried",
        monthlyNetIncome: 60000,
        existingMonthlyEmi: 5000,
      },
      requestedAmount: 800000,
      requestedTenureMonths: 60,
      productCode: "PL_STANDARD",
    },
  },
  {
    name: "TEST 3: Below Minimum Income Failure",
    description: "Age 30, Income ₹25,000 (< ₹30,000), Existing EMI ₹2,000, Loan ₹5,00,000, 5 years",
    expectedStatus: "NOT_ELIGIBLE",
    request: {
      applicant: {
        firstName: "Sneha",
        lastName: "Rao",
        email: "sneha.rao@example.com",
        phone: "9876543212",
        age: 30,
        employmentType: "Salaried",
        monthlyNetIncome: 25000,
        existingMonthlyEmi: 2000,
      },
      requestedAmount: 500000,
      requestedTenureMonths: 60,
      productCode: "PL_STANDARD",
    },
  },
  {
    name: "TEST 4: High Debt Burden / FOIR Failure",
    description: "Age 30, Income ₹60,000, Existing EMI ₹40,000 (FOIR 66.67% > 50%), Loan ₹8,00,000, 5 years",
    expectedStatus: "NOT_ELIGIBLE",
    request: {
      applicant: {
        firstName: "Vikram",
        lastName: "Singhania",
        email: "vikram.s@example.com",
        phone: "9876543213",
        age: 30,
        employmentType: "Salaried",
        monthlyNetIncome: 60000,
        existingMonthlyEmi: 40000,
      },
      requestedAmount: 800000,
      requestedTenureMonths: 60,
      productCode: "PL_STANDARD",
    },
  },
  {
    name: "TEST 5: Valid Applicant with Excessively High Loan Request",
    description: "Age 30, Income ₹60,000, Existing EMI ₹5,000, Loan ₹45,00,000 (Exceeds capacity of ~₹11.65L)",
    expectedStatus: "CONDITIONAL",
    request: {
      applicant: {
        firstName: "Deepika",
        lastName: "Nair",
        email: "deepika.n@example.com",
        phone: "9876543214",
        age: 30,
        employmentType: "Salaried",
        monthlyNetIncome: 60000,
        existingMonthlyEmi: 5000,
      },
      requestedAmount: 4500000, // 45 Lakhs requested on 60k salary
      requestedTenureMonths: 60,
      productCode: "PL_STANDARD",
    },
  },
];

async function runDeterministicTests() {
  console.log("================================================================================");
  console.log("🏦 CrediGuide AI - Deterministic Policy Engine Test Suite");
  console.log("================================================================================\n");

  let passedTests = 0;

  for (let i = 0; i < TEST_CASES.length; i++) {
    const tc = TEST_CASES[i];
    console.log(`--------------------------------------------------------------------------------`);
    console.log(`RUNNING ${tc.name}`);
    console.log(`Scenario: ${tc.description}`);
    console.log(`Expected Status: [${tc.expectedStatus}]`);
    console.log(`--------------------------------------------------------------------------------`);

    const result = await assessLoanEligibility(tc.request);

    console.log(`\n  Calculated Financial Metrics:`);
    console.log(`    - Monthly Income: ₹${result.financialMetrics.monthlyIncome.toLocaleString("en-IN")}`);
    console.log(`    - Existing EMI: ₹${result.financialMetrics.existingEmi.toLocaleString("en-IN")}`);
    console.log(`    - Existing FOIR: ${result.financialMetrics.existingFoirPercentage.toFixed(2)}% (Max threshold: 50.00%)`);
    console.log(`    - Proposed Loan EMI: ₹${result.financialMetrics.proposedMonthlyEmi.toLocaleString("en-IN")}`);
    console.log(`    - Total Proposed FOIR: ${result.financialMetrics.totalFoirPercentage.toFixed(2)}%`);
    console.log(`    - Calculated Max Eligible Capacity: ₹${result.financialMetrics.maxEligibleAmount.toLocaleString("en-IN")}`);

    console.log(`\n  Evaluated Criteria:`);
    result.criteria.forEach((c) => {
      const icon = c.status === "PASS" ? "✅ PASS" : "❌ FAIL";
      console.log(`    ${icon} | ${c.criterion.padEnd(45)} | Value: ${c.applicantValue.padEnd(20)} | Req: ${c.requiredValue}`);
      console.log(`         Explanation: ${c.explanation}`);
    });

    console.log(`\n  Outcome Decision:`);
    console.log(`    Status: ${result.status}`);
    console.log(`    Reasons: ${result.reasons.join(" ")}`);
    console.log(`    Next Steps:`);
    result.nextSteps.forEach((step) => console.log(`      • ${step}`));

    const isMatch = result.status === tc.expectedStatus;
    if (isMatch) {
      console.log(`\n>>> RESULT: SUCCESS (Matches expected status ${tc.expectedStatus})\n`);
      passedTests++;
    } else {
      console.error(`\n>>> RESULT: FAILED (Expected ${tc.expectedStatus}, got ${result.status})\n`);
    }
  }

  // ===========================================================================
  // PHASE 5B ENGINE ACCURACY, CREDIT SCORE, ZERO-RATE & EXPLANATION TESTS
  // ===========================================================================
  const stdProduct = SYNTHETIC_PRODUCTS[0];
  const stdRules = SYNTHETIC_RULES.filter((r) => r.productId === stdProduct.id);
  const stdDocs = SYNTHETIC_DOCUMENTS.filter((d) => d.productId === stdProduct.id);
  const baseApplicant = {
    firstName: "Neha",
    lastName: "Verma",
    email: "neha.verma@example.org",
    age: 30,
    employmentType: "Salaried" as const,
    monthlyNetIncome: 60000,
    existingMonthlyEmi: 5000,
    creditScore: 750,
  };

  let unitPassed = 0;
  let unitTotal = 0;
  function runUnit(name: string, fn: () => void) {
    unitTotal++;
    fn();
    unitPassed++;
    console.log(`  ✅ [PASS] ${name}`);
  }

  console.log("▶ PHASE 5B ENGINE UNIT VERIFICATION");
  console.log("--------------------------------------------------------------------------------");

  runUnit("5B.1 Genuine 0% interest rate uses principal / tenure and matches frontend EMI estimator", () => {
    const zeroProduct = { ...stdProduct, minInterestRate: 0, maxInterestRate: 5 };
    const engineRes = evaluateLoanEligibility({
      applicant: baseApplicant,
      requestedAmount: 120000,
      requestedTenureMonths: 12,
      product: zeroProduct,
      rules: stdRules,
      documents: stdDocs,
    });
    assert.strictEqual(engineRes.financialMetrics.indicativeInterestRate, 0);
    assert.strictEqual(engineRes.financialMetrics.proposedMonthlyEmi, 10000);

    const feEst = computeProductEmiEstimate({
      amount: 120000,
      annualRatePercent: 0,
      tenureMonths: 12,
      product: zeroProduct,
    });
    assert.strictEqual(feEst.isValid, true);
    assert.strictEqual(feEst.monthlyEmi, engineRes.financialMetrics.proposedMonthlyEmi);
  });

  runUnit("5B.2 Missing/null product minInterestRate falls back to 10.5% and negative/NaN rates throw", () => {
    const nullRateRes = evaluateLoanEligibility({
      applicant: baseApplicant,
      requestedAmount: 120000,
      requestedTenureMonths: 12,
      product: { ...stdProduct, minInterestRate: null as unknown as number },
      rules: stdRules,
      documents: stdDocs,
    });
    assert.strictEqual(nullRateRes.financialMetrics.indicativeInterestRate, 10.5);

    assert.throws(
      () =>
        evaluateLoanEligibility({
          applicant: baseApplicant,
          requestedAmount: 120000,
          requestedTenureMonths: 12,
          product: { ...stdProduct, minInterestRate: -2 },
          rules: stdRules,
          documents: stdDocs,
        }),
      /INVALID_INTEREST_RATE/
    );
    assert.throws(
      () =>
        evaluateLoanEligibility({
          applicant: baseApplicant,
          requestedAmount: 120000,
          requestedTenureMonths: 12,
          product: { ...stdProduct, minInterestRate: Number.NaN },
          rules: stdRules,
          documents: stdDocs,
        }),
      /INVALID_INTEREST_RATE/
    );
  });

  runUnit("5B.3 Missing credit score on product with MIN_CREDIT_SCORE is CONDITIONAL + FAIL criterion", () => {
    const missingScoreRes = evaluateLoanEligibility({
      applicant: { ...baseApplicant, creditScore: undefined },
      requestedAmount: 300000,
      requestedTenureMonths: 36,
      product: stdProduct,
      rules: stdRules,
      documents: stdDocs,
    });
    assert.strictEqual(missingScoreRes.status, "CONDITIONAL");
    assert.strictEqual(missingScoreRes.requiresMoreInformation, true);
    const creditCrit = missingScoreRes.criteria.find((c) => c.criterion === "Credit Score Requirement");
    assert.ok(creditCrit);
    assert.strictEqual(creditCrit.status, "FAIL");
    assert.strictEqual(creditCrit.applicantValue, "Not provided");
  });

  runUnit("5B.4 Product without MIN_CREDIT_SCORE does not invent a credit score requirement", () => {
    const rulesNoScore = stdRules.filter((r) => r.ruleCode !== "MIN_CREDIT_SCORE");
    const resNoScore = evaluateLoanEligibility({
      applicant: { ...baseApplicant, creditScore: undefined },
      requestedAmount: 300000,
      requestedTenureMonths: 36,
      product: stdProduct,
      rules: rulesNoScore,
      documents: stdDocs,
    });
    assert.strictEqual(resNoScore.status, "ELIGIBLE");
    assert.strictEqual(
      resNoScore.criteria.some((c) => c.criterion === "Credit Score Requirement"),
      false
    );
  });

  runUnit("5B.5 Credit score exact (650), below (649), and above (700) thresholds evaluate accurately", () => {
    const exact = evaluateLoanEligibility({
      applicant: { ...baseApplicant, creditScore: 650 },
      requestedAmount: 300000,
      requestedTenureMonths: 36,
      product: stdProduct,
      rules: stdRules,
      documents: stdDocs,
    });
    assert.strictEqual(exact.status, "ELIGIBLE");

    const below = evaluateLoanEligibility({
      applicant: { ...baseApplicant, creditScore: 649 },
      requestedAmount: 300000,
      requestedTenureMonths: 36,
      product: stdProduct,
      rules: stdRules,
      documents: stdDocs,
    });
    assert.strictEqual(below.status, "NOT_ELIGIBLE");

    const above = evaluateLoanEligibility({
      applicant: { ...baseApplicant, creditScore: 700 },
      requestedAmount: 300000,
      requestedTenureMonths: 36,
      product: stdProduct,
      rules: stdRules,
      documents: stdDocs,
    });
    assert.strictEqual(above.status, "ELIGIBLE");
  });

  runUnit("5B.6 Separated criteria distinguish Loan Limits, Borrowing Capacity, Existing FOIR, Total FOIR, and Credit Score", () => {
    const res = evaluateLoanEligibility({
      applicant: baseApplicant,
      requestedAmount: 300000,
      requestedTenureMonths: 36,
      product: stdProduct,
      rules: stdRules,
      documents: stdDocs,
    });
    const names = res.criteria.map((c) => c.criterion);
    assert.ok(names.includes("Existing Debt Burden (Existing FOIR)"));
    assert.ok(names.includes("Total Proposed Debt Burden (Total FOIR)"));
    assert.ok(names.includes("Credit Score Requirement"));
    assert.ok(names.includes("Requested Loan Amount (Product Limits)"));
    assert.ok(names.includes("Repayment & Borrowing Capacity"));
    assert.strictEqual(res.criteria.length, 9);
  });

  runUnit("5B.7 Dynamic tenure explanation uses actual product/rule range (never hardcoded 1 to 7 years)", () => {
    const flexiProduct = SYNTHETIC_PRODUCTS[2]; // 6 to 36 months
    const flexiRules = SYNTHETIC_RULES.filter((r) => r.productId === flexiProduct.id);
    const flexiDocs = SYNTHETIC_DOCUMENTS.filter((d) => d.productId === flexiProduct.id);
    const res = evaluateLoanEligibility({
      applicant: baseApplicant,
      requestedAmount: 150000,
      requestedTenureMonths: 24,
      product: flexiProduct,
      rules: flexiRules,
      documents: flexiDocs,
    });
    const tenureCrit = res.criteria.find((c) => c.criterion === "Loan Tenure Range");
    assert.ok(tenureCrit);
    assert.strictEqual(tenureCrit.explanation.includes("1 to 7 years"), false);
    assert.ok(tenureCrit.explanation.includes("6–36 months"));
  });

  runUnit("5B.8 Requested amount below min, above max, and above capacity produce distinct accurate explanations", () => {
    const belowMin = evaluateLoanEligibility({
      applicant: baseApplicant,
      requestedAmount: 10000, // minAmount is 50000
      requestedTenureMonths: 36,
      product: stdProduct,
      rules: stdRules,
      documents: stdDocs,
    });
    assert.strictEqual(belowMin.status, "CONDITIONAL");
    const limitCrit = belowMin.criteria.find((c) => c.criterion === "Requested Loan Amount (Product Limits)");
    const capCrit = belowMin.criteria.find((c) => c.criterion === "Repayment & Borrowing Capacity");
    assert.strictEqual(limitCrit?.status, "FAIL");
    assert.ok(limitCrit?.explanation.includes("below the product minimum"));
    assert.strictEqual(capCrit?.status, "PASS");
    assert.ok(belowMin.reasons.some((r) => r.includes("below the product minimum")));

    const aboveCapWithinMax = evaluateLoanEligibility({
      applicant: baseApplicant,
      requestedAmount: 1800000, // <= 25L product max, > ~11.6L capacity
      requestedTenureMonths: 60,
      product: stdProduct,
      rules: stdRules,
      documents: stdDocs,
    });
    assert.strictEqual(aboveCapWithinMax.status, "CONDITIONAL");
    const limitCrit2 = aboveCapWithinMax.criteria.find((c) => c.criterion === "Requested Loan Amount (Product Limits)");
    const capCrit2 = aboveCapWithinMax.criteria.find((c) => c.criterion === "Repayment & Borrowing Capacity");
    assert.strictEqual(limitCrit2?.status, "PASS");
    assert.strictEqual(capCrit2?.status, "FAIL");
    assert.ok(capCrit2?.explanation.includes("exceeds the calculated maximum borrowing capacity"));
  });

  console.log("================================================================================");
  console.log(`🏁 TEST SUMMARY: ${passedTests}/${TEST_CASES.length} Scenarios + ${unitPassed}/${unitTotal} Unit Checks Passed`);
  console.log("================================================================================");

  if (passedTests !== TEST_CASES.length || unitPassed !== unitTotal) {
    process.exit(1);
  }
}

runDeterministicTests().catch((err) => {
  console.error("Test execution failed with error:", err);
  process.exit(1);
});
