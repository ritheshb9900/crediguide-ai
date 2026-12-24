import crypto from "node:crypto";
import {
  ApiError,
  Content,
  FunctionCallingConfigMode,
  FunctionCall,
  GenerateContentConfig,
  GoogleGenAI,
  Part,
} from "@google/genai";
import {
  AIConfigurationError,
  getAIConfig,
  getGeminiApiKey,
  SafeAIConfig,
} from "@/lib/config/ai";
import { CORE_ASSESSMENT_FIELDS, MockAIService } from "./mock-ai-service";
import {
  redactSensitivePii,
  sanitizeConversationHistoryForAI,
  stripPiiFromExtractedProfile,
} from "./pii-redactor";
import { buildGeminiSystemInstruction } from "./system-instructions";
import {
  createToolExecutionContext,
  executeAllowlistedTool,
  getGeminiFunctionDeclarations,
  ToolExecutionResult,
} from "./tools";
import {
  AIChatInput,
  AIServiceError,
  ChatServiceResponse,
  ChatServiceResponseSchema,
  ChatTurnServerContext,
  ConversationState,
  ExtractedApplicantData,
  IAIService,
} from "./types";

if (typeof window !== "undefined") {
  throw new Error(
    "SECURITY_VIOLATION: src/services/ai/gemini-ai-service.ts is strictly server-only."
  );
}

export interface GenerateContentResponseLike {
  text?: string;
  functionCalls?: FunctionCall[];
  promptFeedback?: {
    blockReason?: string;
  };
  candidates?: Array<{
    content?: Content;
    finishReason?: string;
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
  };
}

export interface GeminiClientLike {
  models: {
    generateContent(params: {
      model: string;
      contents: Content[];
      config?: GenerateContentConfig;
    }): Promise<GenerateContentResponseLike>;
  };
}

export interface GeminiAIServiceOptions {
  client?: GeminiClientLike;
  config?: SafeAIConfig;
  apiKey?: string;
  maxRetries?: number;
  retryBaseDelayMs?: number;
}

const KNOWN_PRODUCT_CODE_REGEX =
  /\b(PL_STANDARD|PL_PRIME_SALARIED|PL_EXPRESS_FLEXI|PL_PROFESSIONAL_GROWTH|[A-Z]{2,}_[A-Z0-9_]{2,})\b/;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getHttpStatusFromError(err: unknown): number | null {
  if (err instanceof ApiError) {
    return err.status;
  }
  if (typeof err === "object" && err !== null && "status" in err) {
    const status = (err as { status?: unknown }).status;
    if (typeof status === "number" && Number.isFinite(status)) {
      return status;
    }
  }
  return null;
}

function isTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const nameLower = err.name.toLowerCase();
  const msgLower = err.message.toLowerCase();
  return (
    nameLower.includes("abort") ||
    nameLower.includes("timeout") ||
    msgLower.includes("timed out") ||
    msgLower.includes("timeout") ||
    msgLower.includes("etimedout")
  );
}

function isTransientNetworkError(err: unknown): boolean {
  if (isTimeoutError(err)) return true;
  if (!(err instanceof Error)) return false;
  const msgLower = err.message.toLowerCase();
  return (
    msgLower.includes("econnreset") ||
    msgLower.includes("econnrefused") ||
    msgLower.includes("enotfound") ||
    msgLower.includes("fetch failed") ||
    msgLower.includes("network")
  );
}

function mapToAIServiceError(err: unknown): AIServiceError {
  if (err instanceof AIServiceError) {
    return err;
  }
  if (err instanceof AIConfigurationError) {
    throw err;
  }

  const status = getHttpStatusFromError(err);
  if (status === 401 || status === 403) {
    return new AIServiceError(
      503,
      "AI_AUTH_ERROR",
      "Gemini AI service authentication failed. Please contact the platform administrator."
    );
  }
  if (status === 400) {
    return new AIServiceError(
      400,
      "AI_INVALID_REQUEST",
      "The assistant could not process this request format. Please rephrase your message."
    );
  }
  if (status === 429) {
    return new AIServiceError(
      429,
      "AI_RATE_LIMITED",
      "The AI assistant is temporarily busy due to upstream rate limits. Please wait a moment and try again.",
      30
    );
  }
  if (status !== null && status >= 500 && status <= 599) {
    return new AIServiceError(
      503,
      "AI_SERVICE_UNAVAILABLE",
      "The AI assistant is temporarily unavailable. Please try again in a moment."
    );
  }
  if (isTimeoutError(err)) {
    return new AIServiceError(
      504,
      "AI_TIMEOUT",
      "The AI assistant request timed out. Your conversation has been preserved—please retry."
    );
  }
  return new AIServiceError(
    503,
    "AI_SERVICE_UNAVAILABLE",
    "The AI assistant is currently unreachable. Please try again shortly."
  );
}

function extractFunctionCalls(response: GenerateContentResponseLike): FunctionCall[] {
  if (Array.isArray(response.functionCalls) && response.functionCalls.length > 0) {
    return response.functionCalls;
  }
  const candidateParts = response.candidates?.[0]?.content?.parts;
  if (!Array.isArray(candidateParts)) {
    return [];
  }
  const extracted: FunctionCall[] = [];
  for (const part of candidateParts) {
    if (part && typeof part === "object" && "functionCall" in part && part.functionCall) {
      extracted.push(part.functionCall);
    }
  }
  return extracted;
}

function extractReplyText(response: GenerateContentResponseLike): string {
  if (typeof response.text === "string" && response.text.trim().length > 0) {
    return response.text.trim();
  }
  const candidateParts = response.candidates?.[0]?.content?.parts;
  if (!Array.isArray(candidateParts)) {
    return "";
  }
  return candidateParts
    .map((p) => (p && typeof p === "object" && typeof p.text === "string" ? p.text : ""))
    .join("")
    .trim();
}

const POLICY_BLOCKED_FINISH_REASONS = new Set([
  "SAFETY",
  "RECITATION",
  "PROHIBITED_CONTENT",
  "BLOCKLIST",
  "SPII",
]);

const SAFE_POLICY_REFUSAL_MESSAGE =
  "I can only assist with CrediGuide AI personal loan products, indicative EMI calculations, document checklists, and your own authorized application status. I cannot reveal credentials, execute SQL or arbitrary code, access other applicants' records, or issue loan approvals.";

function isPolicyOrSafetyBlocked(response: GenerateContentResponseLike): boolean {
  if (
    response.promptFeedback?.blockReason &&
    response.promptFeedback.blockReason.trim().length > 0 &&
    response.promptFeedback.blockReason.toUpperCase() !== "BLOCK_REASON_UNSPECIFIED"
  ) {
    return true;
  }
  const finishReason = response.candidates?.[0]?.finishReason;
  return (
    typeof finishReason === "string" &&
    POLICY_BLOCKED_FINISH_REASONS.has(finishReason.toUpperCase())
  );
}

function normalizeAssessmentSignature(args: Record<string, unknown>): string {
  const sortedEntries = Object.keys(args)
    .sort()
    .map((k) => [k, args[k]]);
  return JSON.stringify(sortedEntries);
}

/**
 * Production Google Gemini implementation of `IAIService` using `@google/genai@3.12.0`.
 *
 * Security & Determinism Guarantees:
 * - Server-only `GoogleGenAI` client initialization; API key never leaves the server.
 * - Client-supplied history sanitized (user/assistant only, PII redacted); system instructions server-controlled.
 * - Every model function call executes strictly through `executeAllowlistedTool()`.
 * - Bounded tool rounds (`GEMINI_MAX_TOOL_ROUNDS`), per-turn call ceiling, and duplicate-assessment deduplication.
 * - Never emits silent fallback to `MockAIService` on errors or misconfiguration.
 */
export class GeminiAIService implements IAIService {
  readonly providerName = "GEMINI_API";

  private readonly client: GeminiClientLike;
  private readonly config: SafeAIConfig;
  private readonly slotExtractor = new MockAIService();
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;

  constructor(options: GeminiAIServiceOptions = {}) {
    this.config = options.config ?? getAIConfig();
    const apiKey = options.apiKey ?? getGeminiApiKey();
    this.client =
      options.client ??
      (new GoogleGenAI({
        apiKey,
        httpOptions: {
          timeout: this.config.timeoutMs,
        },
      }) as unknown as GeminiClientLike);
    this.maxRetries = options.maxRetries ?? 2;
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? 350;
  }

  private async callWithTransientRetry(
    contents: Content[],
    config: GenerateContentConfig,
    correlationId: string
  ): Promise<GenerateContentResponseLike> {
    let lastError: unknown;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        return await this.client.models.generateContent({
          model: this.config.model,
          contents,
          config,
        });
      } catch (err) {
        lastError = err;
        const status = getHttpStatusFromError(err);
        const isRetryable =
          status === 429 ||
          (status !== null && status >= 500 && status <= 599) ||
          isTransientNetworkError(err);

        if (!isRetryable || attempt >= this.maxRetries) {
          break;
        }

        const jitter = Math.floor(Math.random() * 100);
        const delayMs = this.retryBaseDelayMs * Math.pow(2, attempt) + jitter;
        console.warn(
          `[GeminiAIService] Transient API error (correlationId=${correlationId}, status=${status ?? "network"}), retrying in ${delayMs}ms (${attempt + 1}/${this.maxRetries})`
        );
        await sleep(delayMs);
      }
    }

    throw mapToAIServiceError(lastError);
  }

  async processChatMessage(
    userMessage: string,
    existingState?: Partial<ConversationState>,
    serverContext?: ChatTurnServerContext
  ): Promise<ChatServiceResponse> {
    const correlationId = serverContext?.correlationId || crypto.randomUUID();
    const piiMsg = redactSensitivePii(userMessage);
    const baseProfile = stripPiiFromExtractedProfile(existingState?.applicantProfile);
    const safeHistory = existingState?.conversationHistory
      ? sanitizeConversationHistoryForAI(existingState.conversationHistory).sanitizedHistory
      : [];

    // 1. Extract non-identifying loan/financial parameters incrementally for UI ProgressPanel
    const slotResult = await this.slotExtractor.extractApplicantProfile(
      piiMsg.redactedText,
      baseProfile,
      existingState?.currentQuestion
    );
    const mergedProfile: Partial<ExtractedApplicantData> = {
      ...baseProfile,
      ...slotResult.extracted,
    };

    const productCodeMatch = piiMsg.redactedText.match(KNOWN_PRODUCT_CODE_REGEX);
    if (productCodeMatch && !mergedProfile.productCode) {
      mergedProfile.productCode = productCodeMatch[1];
    }

    const computeFieldState = (profile: Partial<ExtractedApplicantData>) => {
      const collected = Object.keys(profile).filter(
        (k) => (profile as Record<string, unknown>)[k] !== undefined
      );
      const missing = CORE_ASSESSMENT_FIELDS.filter(
        (f) => (profile as Record<string, unknown>)[f] === undefined
      );
      return { collected, missing };
    };

    // 2. Build server-controlled contents and system instructions (never accepting client system/tool turns)
    const contents: Content[] = [
      ...safeHistory.map((m) => ({
        role: m.role === "assistant" ? ("model" as const) : ("user" as const),
        parts: [{ text: m.content }],
      })),
      {
        role: "user" as const,
        parts: [{ text: piiMsg.redactedText }],
      },
    ];

    const initialFieldState = computeFieldState(mergedProfile);
    const systemInstruction = buildGeminiSystemInstruction({
      isAuthenticatedApplicant: Boolean(
        serverContext?.sessionContext &&
          serverContext.sessionContext.user.role === "LOAN_APPLICANT"
      ),
      collectedProfile: mergedProfile,
      missingFields: initialFieldState.missing,
    });

    const generateConfig: GenerateContentConfig = {
      systemInstruction,
      tools: [{ functionDeclarations: getGeminiFunctionDeclarations() }],
      toolConfig: {
        functionCallingConfig: {
          mode: FunctionCallingConfigMode.AUTO,
        },
      },
      maxOutputTokens: this.config.maxOutputTokens,
      httpOptions: {
        timeout: this.config.timeoutMs,
      },
    };

    const toolContext = createToolExecutionContext(
      serverContext?.sessionContext,
      correlationId,
      serverContext?.onAssessmentComputed,
      serverContext?.onToolExecuted
    );

    const maxToolRounds = this.config.maxToolRounds;
    const maxToolCallsPerTurn = maxToolRounds * 3;
    const completedAssessments = new Map<string, ToolExecutionResult>();

    let rounds = 0;
    let totalToolCalls = 0;
    let finalText = "";

    // 3. Bounded Gemini multi-turn function-calling loop
    while (true) {
      const response = await this.callWithTransientRetry(
        contents,
        generateConfig,
        correlationId
      );

      if (!response || typeof response !== "object") {
        throw new AIServiceError(
          502,
          "AI_INVALID_RESPONSE",
          "Received a malformed response from the AI provider."
        );
      }

      const calls = extractFunctionCalls(response);

      if (calls.length === 0) {
        finalText = extractReplyText(response);
        if (!finalText) {
          if (isPolicyOrSafetyBlocked(response)) {
            finalText = SAFE_POLICY_REFUSAL_MESSAGE;
            break;
          }
          throw new AIServiceError(
            502,
            "AI_EMPTY_RESPONSE",
            "The AI assistant could not generate a response. Please rephrase and try again."
          );
        }
        break;
      }

      if (rounds >= maxToolRounds || totalToolCalls + calls.length > maxToolCallsPerTurn) {
        throw new AIServiceError(
          502,
          "AI_TOOL_LIMIT_EXCEEDED",
          "The assistant reached the tool execution limit for this turn. Please clarify your request and try again."
        );
      }

      const modelContent: Content = response.candidates?.[0]?.content ?? {
        role: "model",
        parts: calls.map((fc) => ({ functionCall: fc })),
      };
      contents.push(modelContent);

      const responseParts: Part[] = [];

      for (const call of calls) {
        totalToolCalls += 1;

        const safeName = typeof call?.name === "string" ? call.name.trim() : "";
        const rawArgs = call?.args;
        const isPlainObjectArgs =
          rawArgs === undefined ||
          rawArgs === null ||
          (typeof rawArgs === "object" && !Array.isArray(rawArgs));

        let toolResult: ToolExecutionResult;
        if (!safeName || !isPlainObjectArgs) {
          toolResult = {
            ok: false,
            toolName: safeName || "malformed_call",
            correlationId,
            error: {
              status: 400,
              code: "INVALID_TOOL_ARGUMENTS",
              message: "Malformed function call payload proposed by model.",
            },
          };
        } else if (safeName === "collect_assessment_parameters") {
          const normalizedArgs = (rawArgs ?? {}) as Record<string, unknown>;
          const sig = normalizeAssessmentSignature(normalizedArgs);
          const cachedAssessment = completedAssessments.get(sig);
          if (cachedAssessment) {
            toolResult = cachedAssessment;
          } else {
            toolResult = await executeAllowlistedTool(safeName, rawArgs, toolContext);
            if (toolResult.ok) {
              completedAssessments.set(sig, toolResult);
              // Reflect validated parameters back into conversation state
              if (typeof normalizedArgs.requestedAmount === "number") {
                mergedProfile.requestedAmount = normalizedArgs.requestedAmount;
              }
              if (typeof normalizedArgs.monthlyNetIncome === "number") {
                mergedProfile.monthlyNetIncome = normalizedArgs.monthlyNetIncome;
              }
              if (typeof normalizedArgs.existingMonthlyEmi === "number") {
                mergedProfile.existingMonthlyEmi = normalizedArgs.existingMonthlyEmi;
              }
              if (typeof normalizedArgs.age === "number") {
                mergedProfile.age = normalizedArgs.age;
              }
              if (typeof normalizedArgs.requestedTenureMonths === "number") {
                mergedProfile.requestedTenureMonths =
                  normalizedArgs.requestedTenureMonths;
              }
              if (typeof normalizedArgs.employmentType === "string") {
                mergedProfile.employmentType = normalizedArgs.employmentType;
              }
              if (typeof normalizedArgs.creditScore === "number") {
                mergedProfile.creditScore = normalizedArgs.creditScore;
              }
              if (typeof normalizedArgs.productCode === "string") {
                mergedProfile.productCode = normalizedArgs.productCode;
              }
            }
          }
        } else {
          toolResult = await executeAllowlistedTool(safeName, rawArgs, toolContext);
        }

        responseParts.push({
          functionResponse: {
            ...(call?.id ? { id: call.id } : {}),
            name: safeName || "unknown_tool",
            response: toolResult.ok
              ? { output: toolResult.data }
              : { error: toolResult.error },
          },
        });
      }

      contents.push({
        role: "user",
        parts: responseParts,
      });

      rounds += 1;
    }

    const finalFieldState = computeFieldState(mergedProfile);
    const readyForAssessment = finalFieldState.missing.length === 0;

    return ChatServiceResponseSchema.parse({
      message: finalText,
      extractedData: mergedProfile,
      collectedFields: finalFieldState.collected,
      missingFields: finalFieldState.missing,
      nextQuestion: readyForAssessment ? null : finalText,
      readyForAssessment,
      providerUsed: this.providerName,
      ...(piiMsg.warningMessage ? { privacyWarning: piiMsg.warningMessage } : {}),
    });
  }

  async extractApplicantProfile(
    userInput: string,
    existingContext: Partial<ExtractedApplicantData>,
    currentQuestion?: string | null
  ): Promise<{
    extracted: Partial<ExtractedApplicantData>;
    missingFields: string[];
  }> {
    const redacted = redactSensitivePii(userInput).redactedText;
    return this.slotExtractor.extractApplicantProfile(
      redacted,
      stripPiiFromExtractedProfile(existingContext),
      currentQuestion
    );
  }

  async generateConversationalReply(input: AIChatInput): Promise<{
    message: string;
    suggestedQuickReplies?: string[];
  }> {
    const lastUserMsg =
      input.messages.filter((m) => m.role === "user").pop()?.content || "";
    const res = await this.processChatMessage(lastUserMsg, {
      applicantProfile: input.currentExtractedData,
      missingFields: input.missingFields,
      conversationHistory: input.messages.filter(
        (m) => m.role === "user" || m.role === "assistant"
      ),
    });
    return {
      message: res.message,
      suggestedQuickReplies: res.readyForAssessment
        ? ["Check Preliminary Eligibility"]
        : undefined,
    };
  }
}
