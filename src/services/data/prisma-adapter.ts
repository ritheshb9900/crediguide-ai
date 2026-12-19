import { prisma } from "@/lib/prisma";
import { toFinancialNumber, toRequiredFinancialNumber } from "@/lib/financial";
import {
  ILoanDataProvider,
  LoanProductData,
  EligibilityRuleData,
  DocumentRequirementData,
  ApplicantRecordData,
  AssessmentRecordData,
} from "./types";
import { SyntheticLoanDataProvider } from "./synthetic-adapter";

export class PrismaLoanDataProvider implements ILoanDataProvider {
  readonly providerName = "POSTGRESQL_PRISMA";
  private fallback = new SyntheticLoanDataProvider();

  async getLoanProducts(): Promise<LoanProductData[]> {
    try {
      const products = await prisma.loanProduct.findMany({
        where: { isActive: true },
        orderBy: { minAmount: "asc" },
      });
      return products.map((p) => ({
        id: p.id,
        productCode: p.productCode,
        name: p.name,
        description: p.description,
        minAmount: toRequiredFinancialNumber(p.minAmount, "minAmount"),
        maxAmount: toRequiredFinancialNumber(p.maxAmount, "maxAmount"),
        minTenureMonths: p.minTenureMonths,
        maxTenureMonths: p.maxTenureMonths,
        minInterestRate: toRequiredFinancialNumber(p.minInterestRate, "minInterestRate"),
        maxInterestRate: toRequiredFinancialNumber(p.maxInterestRate, "maxInterestRate"),
        processingFeePercentage: toRequiredFinancialNumber(p.processingFeePercentage, "processingFeePercentage"),
        isActive: p.isActive,
      }));
    } catch (error) {
      console.warn("⚠️ Prisma DB unavailable, using synthetic catalog:", (error as Error).message);
      return this.fallback.getLoanProducts();
    }
  }

  async getLoanProductByCode(code: string): Promise<LoanProductData | null> {
    try {
      const p = await prisma.loanProduct.findUnique({
        where: { productCode: code },
      });
      if (!p) {
        return null;
      }
      return {
        id: p.id,
        productCode: p.productCode,
        name: p.name,
        description: p.description,
        minAmount: toRequiredFinancialNumber(p.minAmount, "minAmount"),
        maxAmount: toRequiredFinancialNumber(p.maxAmount, "maxAmount"),
        minTenureMonths: p.minTenureMonths,
        maxTenureMonths: p.maxTenureMonths,
        minInterestRate: toRequiredFinancialNumber(p.minInterestRate, "minInterestRate"),
        maxInterestRate: toRequiredFinancialNumber(p.maxInterestRate, "maxInterestRate"),
        processingFeePercentage: toRequiredFinancialNumber(p.processingFeePercentage, "processingFeePercentage"),
        isActive: p.isActive,
      };
    } catch (error) {
      console.warn("⚠️ Prisma DB unavailable, using synthetic product:", (error as Error).message);
      return this.fallback.getLoanProductByCode(code);
    }
  }

  async getEligibilityRules(productId: string): Promise<EligibilityRuleData[]> {
    try {
      const rules = await prisma.eligibilityRule.findMany({
        where: { productId, isActive: true },
        orderBy: { weight: "desc" },
      });
      return rules.map((r) => ({
        id: r.id,
        productId: r.productId,
        ruleCode: r.ruleCode,
        name: r.name,
        description: r.description,
        category: r.category,
        operator: r.operator,
        thresholdValue: r.thresholdValue,
        weight: r.weight,
        isMandatory: r.isMandatory,
        errorMessage: r.errorMessage,
        isActive: r.isActive,
      }));
    } catch (error) {
      console.warn("⚠️ Prisma DB unavailable, using synthetic rules:", (error as Error).message);
      return this.fallback.getEligibilityRules(productId);
    }
  }

  async getDocumentRequirements(productId: string): Promise<DocumentRequirementData[]> {
    try {
      const docs = await prisma.documentRequirement.findMany({
        where: { productId },
      });
      return docs.map((d) => ({
        id: d.id,
        productId: d.productId,
        documentType: d.documentType,
        name: d.name,
        description: d.description,
        isMandatory: d.isMandatory,
        employmentType: d.employmentType,
      }));
    } catch (error) {
      console.warn("⚠️ Prisma DB unavailable, using synthetic documents:", (error as Error).message);
      return this.fallback.getDocumentRequirements(productId);
    }
  }

  async getApplicantById(id: string): Promise<ApplicantRecordData | null> {
    try {
      const a = await prisma.applicant.findUnique({
        where: { id },
      });
      if (a) {
        return {
          id: a.id,
          firstName: a.firstName,
          lastName: a.lastName,
          email: a.email,
          phone: a.phone,
          age: a.age,
          employmentType: a.employmentType,
          employerName: a.employerName,
          monthlyNetIncome: toRequiredFinancialNumber(a.monthlyNetIncome, "monthlyNetIncome"),
          existingMonthlyEmi: toRequiredFinancialNumber(a.existingMonthlyEmi, "existingMonthlyEmi"),
          creditScore: a.creditScore,
          city: a.city,
          state: a.state,
          pincode: a.pincode,
          residenceType: a.residenceType,
          workExperienceYears: a.workExperienceYears,
        };
      }
      return this.fallback.getApplicantById(id);
    } catch (error) {
      console.warn("⚠️ Prisma DB unavailable, using synthetic applicant:", (error as Error).message);
      return this.fallback.getApplicantById(id);
    }
  }

  async getApplicantByEmail(email: string): Promise<ApplicantRecordData | null> {
    try {
      const a = await prisma.applicant.findUnique({
        where: { email },
      });
      if (a) {
        return {
          id: a.id,
          firstName: a.firstName,
          lastName: a.lastName,
          email: a.email,
          phone: a.phone,
          age: a.age,
          employmentType: a.employmentType,
          employerName: a.employerName,
          monthlyNetIncome: toRequiredFinancialNumber(a.monthlyNetIncome, "monthlyNetIncome"),
          existingMonthlyEmi: toRequiredFinancialNumber(a.existingMonthlyEmi, "existingMonthlyEmi"),
          creditScore: a.creditScore,
          city: a.city,
          state: a.state,
          pincode: a.pincode,
          residenceType: a.residenceType,
          workExperienceYears: a.workExperienceYears,
        };
      }
      return this.fallback.getApplicantByEmail(email);
    } catch (error) {
      console.warn("⚠️ Prisma DB unavailable, using synthetic applicant:", (error as Error).message);
      return this.fallback.getApplicantByEmail(email);
    }
  }

  async saveApplicant(
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    data: Omit<ApplicantRecordData, "id"> & { id?: string }
  ): Promise<ApplicantRecordData> {
    throw new Error(
      "APPLICANT_UPSERT_FORBIDDEN: Direct applicant upsert via PrismaLoanDataProvider is disabled. Use authenticated applicant profile APIs."
    );
  }

  async saveAssessment(data: AssessmentRecordData): Promise<AssessmentRecordData> {
    if (!Number.isFinite(data.requestedAmount) || data.requestedAmount <= 0) {
      throw new Error("INVALID_FINANCIAL_VALUE: requestedAmount must be a finite positive number.");
    }
    if (
      data.foir !== undefined &&
      data.foir !== null &&
      (!Number.isFinite(data.foir) || data.foir < 0 || data.foir > 999.99)
    ) {
      throw new Error("FOIR_OUT_OF_RANGE: foir exceeds supported Decimal(5,2) bounds [0, 999.99].");
    }
    if (
      (data.eligibleAmount !== undefined && data.eligibleAmount !== null && !Number.isFinite(data.eligibleAmount)) ||
      (data.indicativeInterestRate !== undefined &&
        data.indicativeInterestRate !== null &&
        !Number.isFinite(data.indicativeInterestRate)) ||
      (data.indicativeEmi !== undefined && data.indicativeEmi !== null && !Number.isFinite(data.indicativeEmi))
    ) {
      throw new Error("INVALID_FINANCIAL_VALUE: Assessment financial metrics must be finite numbers.");
    }

    try {
      const created = await prisma.eligibilityAssessment.create({
        data: {
          applicantId: data.applicantId ?? null,
          productId: data.productId,
          requestedAmount: data.requestedAmount,
          requestedTenureMonths: data.requestedTenureMonths,
          status: data.status,
          eligibleAmount: data.eligibleAmount ?? null,
          indicativeInterestRate: data.indicativeInterestRate ?? null,
          indicativeEmi: data.indicativeEmi ?? null,
          foir: data.foir ?? null,
          confidenceScore: data.confidenceScore ?? null,
          riskTier: data.riskTier ?? null,
          summary: data.summary,
          disclaimer: data.disclaimer,
          source: data.source,
          criteria: data.criteria
            ? {
                create: data.criteria.map((c) => ({
                  ...(c.ruleId ? { ruleId: c.ruleId } : {}),
                  criterionName: c.criterionName,
                  criterionCategory: c.criterionCategory,
                  passed: c.passed,
                  actualValue: c.actualValue,
                  expectedValue: c.expectedValue,
                  explanation: c.explanation,
                  isMandatory: c.isMandatory,
                })),
              }
            : undefined,
        },
        include: {
          criteria: true,
        },
      });

      return {
        id: created.id,
        applicantId: created.applicantId,
        productId: created.productId,
        requestedAmount: toRequiredFinancialNumber(created.requestedAmount, "requestedAmount"),
        requestedTenureMonths: created.requestedTenureMonths,
        status: created.status,
        eligibleAmount: toFinancialNumber(created.eligibleAmount),
        indicativeInterestRate: toFinancialNumber(created.indicativeInterestRate),
        indicativeEmi: toFinancialNumber(created.indicativeEmi),
        foir: toFinancialNumber(created.foir),
        confidenceScore: created.confidenceScore,
        riskTier: created.riskTier,
        summary: created.summary,
        disclaimer: created.disclaimer,
        source: created.source,
        criteria: created.criteria.map((c) => ({
          criterionName: c.criterionName,
          criterionCategory: c.criterionCategory,
          passed: c.passed,
          actualValue: c.actualValue,
          expectedValue: c.expectedValue,
          explanation: c.explanation,
          isMandatory: c.isMandatory,
        })),
      };
    } catch (error) {
      console.warn("⚠️ Prisma DB unavailable, saving assessment to synthetic store:", (error as Error).message);
      return this.fallback.saveAssessment(data);
    }
  }
}
