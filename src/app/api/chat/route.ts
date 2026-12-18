import { NextResponse } from "next/server";
import { UserRole } from "@/generated/prisma/enums";
import { requireCsrf } from "@/lib/auth/csrf";
import {
  extractSessionTokenFromRequest,
  validateDatabaseSession,
} from "@/lib/auth/session";
import { SessionContext } from "@/lib/auth/types";
import { ChatApiRequestSchema, ChatServiceResponseSchema } from "@/services/ai/types";
import { EligibilityServiceError } from "@/services/eligibility";
import { orchestrateChatAssessment } from "@/services/orchestration";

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

    // 1. Validate request payload using Zod
    const validationResult = ChatApiRequestSchema.safeParse(body);
    if (!validationResult.success) {
      return NextResponse.json(
        {
          success: false,
          error: "Validation error: Message is required and conversationState must be valid.",
          details: validationResult.error.flatten(),
        },
        { status: 400 }
      );
    }

    const { message, conversationState } = validationResult.data;

    // 2. Invoke chat orchestrator
    // (MockAIService extraction -> state check -> deterministic eligibility engine if ready)
    // Anonymous chat never upserts or modifies Applicant records.
    const chatResponse = await orchestrateChatAssessment(
      message,
      conversationState,
      {
        sessionContext: authenticatedApplicantContext,
        persistAssessment: Boolean(authenticatedApplicantContext),
        source: "CHATBOT",
      }
    );

    // 3. Strictly validate orchestrated response using Zod before returning
    const validatedResponse = ChatServiceResponseSchema.parse(chatResponse);

    return NextResponse.json(
      {
        success: true,
        ...validatedResponse,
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

    console.error("Error in /api/chat handler:", error);
    return NextResponse.json(
      {
        success: false,
        error: "Internal server error in conversational AI processing.",
      },
      { status: 500 }
    );
  }
}
