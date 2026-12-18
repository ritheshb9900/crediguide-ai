import { NextResponse } from "next/server";
import { UserRole } from "@/generated/prisma/enums";
import { requireCsrf } from "@/lib/auth/csrf";
import {
  extractSessionTokenFromRequest,
  validateDatabaseSession,
} from "@/lib/auth/session";
import { SessionContext } from "@/lib/auth/types";
import { EligibilityAssessmentRequestSchema } from "@/types/domain";
import {
  assessLoanEligibility,
  EligibilityServiceError,
} from "@/services/eligibility";

export async function POST(request: Request) {
  try {
    const rawToken = extractSessionTokenFromRequest(request);
    let authenticatedApplicantContext: SessionContext | null = null;

    if (rawToken) {
      const csrfError = requireCsrf(request);
      if (csrfError) {
        return csrfError;
      }
      const sessionResult = await validateDatabaseSession(rawToken);
      if (
        sessionResult.isValid &&
        sessionResult.context.user.role === UserRole.LOAN_APPLICANT
      ) {
        authenticatedApplicantContext = sessionResult.context;
      }
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        {
          success: false,
          error: "Invalid JSON in request payload.",
        },
        { status: 400 }
      );
    }

    // 1. Strict Server-Side Input Validation with Zod
    const validationResult = EligibilityAssessmentRequestSchema.safeParse(body);

    if (!validationResult.success) {
      return NextResponse.json(
        {
          success: false,
          error: "Input validation failed. Please check applicant details and loan parameters.",
          details: validationResult.error.flatten(),
        },
        { status: 400 }
      );
    }

    // 2. Perform Deterministic Assessment (stateless for anonymous; applicant-scoped assessment-only if authenticated LOAN_APPLICANT)
    const assessment = await assessLoanEligibility(validationResult.data, {
      sessionContext: authenticatedApplicantContext,
      persistAssessment: Boolean(authenticatedApplicantContext),
      source: "DETERMINISTIC_API",
    });

    // 3. Return Structured Explainable Assessment
    return NextResponse.json(
      {
        success: true,
        assessment,
      },
      { status: 200 }
    );
  } catch (error) {
    if (error instanceof EligibilityServiceError) {
      return NextResponse.json(
        {
          success: false,
          code: error.code,
          error: error.message,
          ...(error.details ? { details: error.details } : {}),
        },
        { status: error.status }
      );
    }

    console.error("Error executing loan eligibility assessment:", error);
    return NextResponse.json(
      {
        success: false,
        error: "Internal server error occurred while processing loan eligibility assessment.",
      },
      { status: 500 }
    );
  }
}
