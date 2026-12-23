import { z } from "zod";
import { UserRole } from "@/generated/prisma/enums";
import { prisma } from "@/lib/prisma";
import { toFinancialNumber, toRequiredFinancialNumber } from "@/lib/financial";
import {
  resolvePersistedAssessmentFoir,
  serializeApplicantApplicationSummary,
} from "@/lib/applicant/applications";
import {
  ApplicationServiceError,
  assertApplicantOwnsRecord,
  resolveAuthenticatedApplicant,
} from "@/lib/applicant/applications-server";
import {
  GetMyApplicationAssessmentSummaryInputSchema,
  GetMyApplicationAssessmentSummaryOutputSchema,
  GetMyApplicationStatusesInputSchema,
  GetMyApplicationStatusesOutputSchema,
} from "./schemas";
import { ToolExecutionContext, ToolExecutionError } from "./types";

const ASSESSMENT_DISCLAIMER =
  "This assessment summary reflects your snapshot preliminary/submitted evaluation and is not a final loan approval or sanction. Final lending decisions are issued exclusively by authorized bank personnel.";

function requireApplicantSession(context: ToolExecutionContext) {
  if (!context.isAuthenticated || !context.sessionContext) {
    throw new ToolExecutionError(
      401,
      "UNAUTHORIZED",
      "Authentication is required to access your loan applications."
    );
  }
  if (context.userRole !== UserRole.LOAN_APPLICANT) {
    throw new ToolExecutionError(
      403,
      "FORBIDDEN",
      "Only authenticated loan applicants may access applicant application records."
    );
  }
  return context.sessionContext;
}

export async function executeGetMyApplicationStatuses(
  input: z.infer<typeof GetMyApplicationStatusesInputSchema>,
  context: ToolExecutionContext
): Promise<z.infer<typeof GetMyApplicationStatusesOutputSchema>> {
  const sessionContext = requireApplicantSession(context);

  try {
    const applicant = await resolveAuthenticatedApplicant(sessionContext);

    const applications = await prisma.loanApplication.findMany({
      where: {
        applicantId: applicant.id,
        isDeleted: false,
      },
      select: {
        id: true,
        applicationNumber: true,
        status: true,
        requestedAmount: true,
        requestedTenureMonths: true,
        purpose: true,
        submissionDate: true,
        decisionDate: true,
        approvedAmount: true,
        approvedInterestRate: true,
        approvedTenureMonths: true,
        createdAt: true,
        updatedAt: true,
        product: {
          select: {
            id: true,
            productCode: true,
            name: true,
            minInterestRate: true,
            maxInterestRate: true,
          },
        },
        _count: {
          select: {
            documents: {
              where: { deletedAt: null },
            },
          },
        },
      },
      orderBy: { updatedAt: "desc" },
      take: input.limit,
    });

    const sanitized = applications.map((app) => {
      const summary = serializeApplicantApplicationSummary(app);
      return {
        applicationNumber: summary.applicationNumber,
        productName: summary.product.name,
        productCode: summary.product.productCode,
        status: summary.status,
        requestedAmount: summary.requestedAmount,
        requestedTenureMonths: summary.requestedTenureMonths,
        submissionDate: summary.submissionDate,
        uploadedDocumentCount: summary.documentCount ?? 0,
      };
    });

    return {
      count: sanitized.length,
      applications: sanitized,
    };
  } catch (err) {
    if (err instanceof ApplicationServiceError) {
      throw new ToolExecutionError(err.status, "FORBIDDEN", err.message);
    }
    throw err;
  }
}

export async function executeGetMyApplicationAssessmentSummary(
  input: z.infer<typeof GetMyApplicationAssessmentSummaryInputSchema>,
  context: ToolExecutionContext
): Promise<z.infer<typeof GetMyApplicationAssessmentSummaryOutputSchema>> {
  const sessionContext = requireApplicantSession(context);

  try {
    const applicant = await resolveAuthenticatedApplicant(sessionContext);

    // Query scoped by both applicationNumber and applicantId, selecting strictly applicant-safe columns
    const application = await prisma.loanApplication.findFirst({
      where: {
        applicationNumber: input.applicationNumber,
        applicantId: applicant.id,
        isDeleted: false,
      },
      select: {
        applicantId: true,
        applicationNumber: true,
        status: true,
        product: {
          select: {
            productCode: true,
            name: true,
          },
        },
        applicant: {
          select: {
            monthlyNetIncome: true,
            existingMonthlyEmi: true,
          },
        },
        assessment: {
          select: {
            status: true,
            requestedAmount: true,
            requestedTenureMonths: true,
            eligibleAmount: true,
            indicativeInterestRate: true,
            indicativeEmi: true,
            foir: true,
            summary: true,
            disclaimer: true,
            createdAt: true,
            criteria: {
              orderBy: { createdAt: "asc" },
              select: {
                criterionName: true,
                criterionCategory: true,
                passed: true,
                actualValue: true,
                expectedValue: true,
                explanation: true,
                isMandatory: true,
              },
            },
          },
        },
      },
    });

    if (!application) {
      throw new ToolExecutionError(
        404,
        "APPLICATION_NOT_FOUND",
        `Loan application '${input.applicationNumber}' was not found or is unavailable.`
      );
    }

    assertApplicantOwnsRecord(sessionContext, applicant.id, application.applicantId);

    if (!application.assessment) {
      return {
        applicationNumber: application.applicationNumber,
        applicationStatus: application.status,
        productName: application.product.name,
        productCode: application.product.productCode,
        hasAssessment: false,
        assessment: null,
        disclaimer: ASSESSMENT_DISCLAIMER,
      };
    }

    const indicativeEmi =
      toFinancialNumber(application.assessment.indicativeEmi) ?? null;
    const resolvedFoir = resolvePersistedAssessmentFoir({
      storedFoir: application.assessment.foir,
      criteria: application.assessment.criteria,
      applicant: application.applicant,
      indicativeEmi,
    });

    return {
      applicationNumber: application.applicationNumber,
      applicationStatus: application.status,
      productName: application.product.name,
      productCode: application.product.productCode,
      hasAssessment: true,
      assessment: {
        status: application.assessment.status,
        requestedAmount: toRequiredFinancialNumber(
          application.assessment.requestedAmount,
          "requestedAmount"
        ),
        requestedTenureMonths: application.assessment.requestedTenureMonths,
        eligibleAmount:
          toFinancialNumber(application.assessment.eligibleAmount) ?? null,
        indicativeInterestRate:
          toFinancialNumber(application.assessment.indicativeInterestRate) ?? null,
        indicativeEmi,
        existingFoirPercentage: resolvedFoir.existingFoirPercentage,
        totalFoirPercentage: resolvedFoir.totalFoirPercentage,
        summary: application.assessment.summary.replace(
          /^\[Risk Score:[^\]]+\]\s*/i,
          ""
        ),
        evaluatedAt: application.assessment.createdAt.toISOString(),
        criteria: application.assessment.criteria.map((c) => ({
          criterionName: c.criterionName,
          criterionCategory: c.criterionCategory,
          passed: c.passed,
          actualValue: c.actualValue,
          expectedValue: c.expectedValue,
          explanation: c.explanation,
          isMandatory: c.isMandatory,
        })),
      },
      disclaimer: application.assessment.disclaimer || ASSESSMENT_DISCLAIMER,
    };
  } catch (err) {
    if (err instanceof ApplicationServiceError) {
      throw new ToolExecutionError(err.status, "APPLICATION_NOT_FOUND", err.message);
    }
    throw err;
  }
}
