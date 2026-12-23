import { NextResponse } from "next/server";
import { UserRole } from "@/generated/prisma/enums";
import {
  CsrfConfigurationError,
  requireCsrf,
  validateContentType,
  validateCsrfOrigin,
} from "@/lib/auth/csrf";
import {
  getRateLimiter,
  RateLimiterConfigurationError,
} from "@/lib/auth/rate-limiter";
import {
  extractClientIp,
  extractSessionTokenFromRequest,
  validateDatabaseSession,
} from "@/lib/auth/session";
import { SessionContext } from "@/lib/auth/types";
import { AIConfigurationError, getAIConfig } from "@/lib/config/ai";
import {
  AIServiceError,
  ChatApiRequestSchema,
  ChatServiceResponseSchema,
  MAX_CHAT_REQUEST_BYTES,
} from "@/services/ai/types";
import { EligibilityServiceError } from "@/services/eligibility";
import { orchestrateChatAssessment } from "@/services/orchestration";

const CHAT_RATE_LIMIT_WINDOW_MS = 60_000;

function validateAnonymousSameOriginBrowserRequest(request: Request): NextResponse | null {
  const ctResult = validateContentType(request);
  if (!ctResult.isValid) {
    return NextResponse.json(
      {
        success: false,
        error: ctResult.error,
        message: ctResult.message,
      },
      { status: ctResult.status }
    );
  }

  // Block cross-site / cross-origin browser requests using Fetch Metadata when provided
  const secFetchSite = request.headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (
    secFetchSite &&
    secFetchSite !== "same-origin" &&
    secFetchSite !== "none"
  ) {
    return NextResponse.json(
      {
        success: false,
        error: "CSRF_VIOLATION",
        message: "Cross-origin browser request rejected for chat endpoint.",
      },
      { status: 403 }
    );
  }

  const originHeader = request.headers.get("origin");
  const refererHeader = request.headers.get("referer");
  const hasOriginOrReferer =
    (originHeader && originHeader.trim().length > 0) ||
    (refererHeader && refererHeader.trim().length > 0);

  const secFetchMode = request.headers.get("sec-fetch-mode")?.trim().toLowerCase();
  if (secFetchMode && !hasOriginOrReferer) {
    return NextResponse.json(
      {
        success: false,
        error: "CSRF_VIOLATION",
        message: "Browser mutation request rejected: missing Origin/Referer headers.",
      },
      { status: 403 }
    );
  }

  if (hasOriginOrReferer) {
    try {
      const originResult = validateCsrfOrigin(request);
      if (!originResult.isValid) {
        return NextResponse.json(
          {
            success: false,
            error: originResult.error,
            message: originResult.message,
          },
          { status: originResult.status }
        );
      }
    } catch (err) {
      if (err instanceof CsrfConfigurationError) {
        return NextResponse.json(
          {
            success: false,
            error: "SERVER_CONFIGURATION_ERROR",
            message: "Server security configuration error.",
          },
          { status: 500 }
        );
      }
      throw err;
    }
  }

  return null;
}

export async function POST(request: Request) {
  try {
    const rawToken = extractSessionTokenFromRequest(request);
    let authenticatedContext: SessionContext | null = null;
    let authenticatedApplicantContext: SessionContext | null = null;

    // 1. CSRF / Same-Origin & Content-Type perimeter check
    if (rawToken) {
      const csrfError = requireCsrf(request);
      if (csrfError) {
        return csrfError;
      }
      const sessionResult = await validateDatabaseSession(rawToken);
      if (sessionResult.isValid) {
        authenticatedContext = sessionResult.context;
        if (sessionResult.context.user.role === UserRole.LOAN_APPLICANT) {
          authenticatedApplicantContext = sessionResult.context;
        }
      }
    } else {
      const browserOriginError = validateAnonymousSameOriginBrowserRequest(request);
      if (browserOriginError) {
        return browserOriginError;
      }
    }

    // 2. Validate AI configuration & fail closed before parsing payloads or serving requests
    const aiConfig = getAIConfig();

    // 3. Apply shared rate limiter BEFORE expensive AI/orchestration work
    try {
      const rateLimiter = getRateLimiter();
      const bucketKey = authenticatedContext
        ? `chat:user:${authenticatedContext.user.id}`
        : `chat:ip:${extractClientIp(request)}`;

      const rateLimitResult = await rateLimiter.consume(
        bucketKey,
        aiConfig.chatRateLimitPerMinute,
        CHAT_RATE_LIMIT_WINDOW_MS
      );

      if (!rateLimitResult.allowed) {
        const retryAfterSeconds = rateLimitResult.retryAfterSeconds ?? 60;
        return NextResponse.json(
          {
            success: false,
            code: "RATE_LIMIT_EXCEEDED",
            error: "Too many chat requests. Please wait before sending another message.",
            retryAfterSeconds,
          },
          {
            status: 429,
            headers: {
              "Retry-After": String(retryAfterSeconds),
            },
          }
        );
      }
    } catch (rateLimitErr) {
      if (rateLimitErr instanceof RateLimiterConfigurationError) {
        console.error("CRITICAL CHAT RATE LIMITER ERROR:", rateLimitErr.message);
        return NextResponse.json(
          {
            success: false,
            code: "SERVICE_UNAVAILABLE",
            error: "Chat service security rate-limiting infrastructure is unconfigured.",
          },
          { status: 503 }
        );
      }
      throw rateLimitErr;
    }

    // 4. Enforce total raw payload byte ceiling before JSON parsing
    const contentLengthHeader = request.headers.get("content-length");
    if (contentLengthHeader) {
      const declaredLength = Number(contentLengthHeader);
      if (Number.isFinite(declaredLength) && declaredLength > MAX_CHAT_REQUEST_BYTES) {
        return NextResponse.json(
          {
            success: false,
            code: "PAYLOAD_TOO_LARGE",
            error: `Chat request payload exceeds maximum allowed size of ${MAX_CHAT_REQUEST_BYTES} bytes.`,
          },
          { status: 413 }
        );
      }
    }

    const rawBodyText = await request.text();
    if (Buffer.byteLength(rawBodyText, "utf8") > MAX_CHAT_REQUEST_BYTES) {
      return NextResponse.json(
        {
          success: false,
          code: "PAYLOAD_TOO_LARGE",
          error: `Chat request payload exceeds maximum allowed size of ${MAX_CHAT_REQUEST_BYTES} bytes.`,
        },
        { status: 413 }
      );
    }

    let body: unknown;
    try {
      body = JSON.parse(rawBodyText);
    } catch {
      return NextResponse.json(
        {
          success: false,
          error: "Invalid JSON in request payload.",
        },
        { status: 400 }
      );
    }

    // 5. Strict Zod validation of message & hardened conversation history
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

    // 6. Invoke chat orchestrator
    // Anonymous chat never upserts or modifies Applicant records.
    const chatResponse = await orchestrateChatAssessment(
      message,
      conversationState,
      {
        sessionContext: authenticatedContext,
        persistAssessment: Boolean(authenticatedApplicantContext),
        source: "CHATBOT",
      }
    );

    // 7. Strictly validate orchestrated response using Zod before returning
    const validatedResponse = ChatServiceResponseSchema.parse(chatResponse);

    return NextResponse.json(
      {
        success: true,
        ...validatedResponse,
      },
      { status: 200 }
    );
  } catch (error) {
    if (error instanceof AIServiceError) {
      return NextResponse.json(
        {
          success: false,
          code: error.code,
          error: error.message,
        },
        {
          status: error.status,
          ...(error.retryAfterSeconds
            ? { headers: { "Retry-After": String(error.retryAfterSeconds) } }
            : {}),
        }
      );
    }

    if (error instanceof AIConfigurationError) {
      return NextResponse.json(
        {
          success: false,
          code: error.code,
          error: "AI service configuration is invalid or unavailable.",
        },
        { status: error.status }
      );
    }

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

    console.error("Error in /api/chat handler:", error instanceof Error ? error.name : "UnknownError");
    return NextResponse.json(
      {
        success: false,
        error: "Internal server error in conversational AI processing.",
      },
      { status: 500 }
    );
  }
}
