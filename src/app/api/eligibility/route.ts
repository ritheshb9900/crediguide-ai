import { NextResponse } from "next/server";
import { UserRole } from "@/generated/prisma/enums";
import { requireCsrf } from "@/lib/auth/csrf";
import { enforceRouteRateLimit } from "@/lib/auth/rate-limiter";
import {
  extractClientIp,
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
    let authenticatedUserId: string | null = null;
    let authenticatedApplicantContext: SessionContext | null = null;

    if (rawToken) {
      const csrfError = requireCsrf(request);
      if (csrfError) {
        return csrfError;
      }
      const sessionResult = await validateDatabaseSession(rawToken);
      if (sessionResult.isValid) {
        authenticatedUserId = sessionResult.context.user.id;
        if (sessionResult.context.user.role === UserRole.LOAN_APPLICANT) {
          authenticatedApplicantContext = sessionResult.context;
        }
      }
    }

    // Distributed rate limiting (per authenticated user or trusted client IP; fail closed)
    const bucketKey = authenticatedUserId
      ? `eligibility:user:${authenticatedUserId}`
      : `eligibility:ip:${extractClientIp(request)}`;

    const rateLimitError = await enforceRouteRateLimit({
      endpointLabel: "eligibility",
      serviceUnavailableMessage:
        "Eligibility service security rate-limiting infrastructure is temporarily unavailable.",
      buckets: [
        {
          key: bucketKey,
          limit: 30,
          windowMs: 60 * 1000, // 30 assessments per minute per user or IP
          message: "Too many eligibility assessment requests. Please wait before trying again.",
        },
      ],
    });
    if (rateLimitError) {
      return rateLimitError;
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
