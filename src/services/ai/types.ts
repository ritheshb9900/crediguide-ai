import { z } from "zod";
import type { SessionContext } from "@/lib/auth/types";
import {
  PreliminaryAssessmentResult,
  DeterministicAssessmentResponse,
  EligibilityStatus,
  EligibilityStatusEnum,
  FinancialMetrics,
  ExplainedCriterion,
  DocumentItem,
} from "@/types/domain";

export class AIServiceError extends Error {
  constructor(
    public readonly status: number,
    public readonly code:
      | "AI_RATE_LIMITED"
      | "AI_AUTH_ERROR"
      | "AI_TIMEOUT"
      | "AI_SERVICE_UNAVAILABLE"
      | "AI_INVALID_REQUEST"
      | "AI_EMPTY_RESPONSE"
      | "AI_INVALID_RESPONSE"
      | "AI_TOOL_LIMIT_EXCEEDED",
    message: string,
    public readonly retryAfterSeconds?: number
  ) {
    super(message);
    this.name = "AIServiceError";
  }
}

export const MAX_CHAT_MESSAGE_LENGTH = 1_000;
export const MAX_CONVERSATION_HISTORY_MESSAGES = 16;
export const MAX_TOTAL_CHAT_HISTORY_CHARS = 16_000;
export const MAX_CHAT_REQUEST_BYTES = 32_768;

/**
 * Message in conversation history (client input strictly permits only 'user' or 'assistant')
 */
export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: string;
}

export const ChatMessageSchema = z
  .object({
    id: z
      .string()
      .trim()
      .min(1, "History message id is required.")
      .max(80, "History message id exceeds 80 characters."),
    role: z.enum(["user", "assistant"], {
      message: "Only 'user' and 'assistant' message roles are permitted.",
    }),
    content: z
      .string()
      .trim()
      .min(1, "History message content cannot be empty.")
      .max(
        MAX_CHAT_MESSAGE_LENGTH,
        `History message must not exceed ${MAX_CHAT_MESSAGE_LENGTH} characters.`
      ),
    timestamp: z
      .string()
      .trim()
      .min(1, "History message timestamp is required.")
      .max(64, "History message timestamp is too long."),
  })
  .strict();

/**
 * Extracted Partial Applicant Data from free-text user messages
 */
export interface ExtractedApplicantData {
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
  age?: number;
  employmentType?: string;
  employerName?: string;
  monthlyNetIncome?: number;
  existingMonthlyEmi?: number;
  creditScore?: number;
  city?: string;
  requestedAmount?: number;
  requestedTenureMonths?: number;
  workExperienceYears?: number;
  productCode?: string;
  confidence?: number;
}

export const ExtractedApplicantDataSchema = z
  .object({
    firstName: z.string().max(100).optional(),
    lastName: z.string().max(100).optional(),
    email: z.string().max(254).optional(),
    phone: z.string().max(32).optional(),
    age: z.number().int().min(0).max(120).optional(),
    employmentType: z.string().max(64).optional(),
    employerName: z.string().max(150).optional(),
    monthlyNetIncome: z.number().finite().min(0).max(100_000_000).optional(),
    existingMonthlyEmi: z.number().finite().min(0).max(100_000_000).optional(),
    creditScore: z.number().int().min(300).max(900).optional(),
    city: z.string().max(100).optional(),
    requestedAmount: z.number().finite().min(0).max(100_000_000).optional(),
    requestedTenureMonths: z.number().int().min(1).max(360).optional(),
    workExperienceYears: z.number().finite().min(0).max(80).optional(),
    productCode: z
      .string()
      .trim()
      .min(2)
      .max(64)
      .regex(/^[A-Za-z0-9_-]+$/)
      .optional(),
    confidence: z.number().finite().min(0).max(1).optional(),
  })
  .strict();

/**
 * Conversation State persisted across chat turns
 */
export interface ConversationState {
  applicantProfile: Partial<ExtractedApplicantData>;
  collectedFields: string[];
  missingFields: string[];
  currentQuestion: string | null;
  conversationHistory: ChatMessage[];
}

export const ConversationStateSchema = z
  .object({
    applicantProfile: ExtractedApplicantDataSchema.default({}),
    collectedFields: z
      .array(z.string().trim().min(1).max(64))
      .max(20, "Too many collectedFields entries.")
      .default([]),
    missingFields: z
      .array(z.string().trim().min(1).max(64))
      .max(20, "Too many missingFields entries.")
      .default([]),
    currentQuestion: z
      .string()
      .max(500, "currentQuestion exceeds maximum length.")
      .nullable()
      .default(null),
    conversationHistory: z
      .array(ChatMessageSchema)
      .max(
        MAX_CONVERSATION_HISTORY_MESSAGES,
        `Conversation history must not exceed ${MAX_CONVERSATION_HISTORY_MESSAGES} messages.`
      )
      .default([]),
  })
  .strict()
  .refine(
    (state) =>
      state.conversationHistory.reduce((sum, msg) => sum + msg.content.length, 0) <=
      MAX_TOTAL_CHAT_HISTORY_CHARS,
    {
      message: `Total conversation history length must not exceed ${MAX_TOTAL_CHAT_HISTORY_CHARS} characters.`,
      path: ["conversationHistory"],
    }
  );

/**
 * Structured Chat Service Output validated by Zod
 */
export interface ChatServiceResponse {
  message: string;
  extractedData: Partial<ExtractedApplicantData>;
  collectedFields: string[];
  missingFields: string[];
  nextQuestion: string | null;
  readyForAssessment: boolean;
  providerUsed?: string;
  privacyWarning?: string;
  assessment?: DeterministicAssessmentResponse;
  status?: EligibilityStatus;
  financialMetrics?: FinancialMetrics;
  criteria?: ExplainedCriterion[];
  reasons?: string[];
  nextSteps?: string[];
  documents?: DocumentItem[];
}

export const ChatServiceResponseSchema = z.object({
  message: z.string(),
  extractedData: ExtractedApplicantDataSchema,
  collectedFields: z.array(z.string()),
  missingFields: z.array(z.string()),
  nextQuestion: z.string().nullable(),
  readyForAssessment: z.boolean(),
  providerUsed: z.string().optional(),
  privacyWarning: z.string().optional(),
  assessment: z.any().optional(),
  status: EligibilityStatusEnum.optional(),
  financialMetrics: z.any().optional(),
  criteria: z.array(z.any()).optional(),
  reasons: z.array(z.string()).optional(),
  nextSteps: z.array(z.string()).optional(),
  documents: z.array(z.any()).optional(),
});

/**
 * Request payload for POST /api/chat
 */
export const ChatApiRequestSchema = z
  .object({
    message: z
      .string()
      .trim()
      .min(1, "Message cannot be empty.")
      .max(
        MAX_CHAT_MESSAGE_LENGTH,
        `Message must not exceed ${MAX_CHAT_MESSAGE_LENGTH} characters.`
      ),
    conversationState: ConversationStateSchema.optional(),
  })
  .strict();

export type ChatApiRequest = z.infer<typeof ChatApiRequestSchema>;

/**
 * AI Response Generation Input (backward compatibility)
 */
export interface AIChatInput {
  messages: ChatMessage[];
  currentExtractedData: Partial<ExtractedApplicantData>;
  missingFields: string[];
  preliminaryAssessment?: PreliminaryAssessmentResult;
}

/**
 * AI Service Contract
 * 
 * IMPORTANT ARCHITECTURE PRINCIPLE:
 * The AI Service is solely responsible for:
 * 1. Conversational dialogue & polite customer engagement
 * 2. Natural language entity extraction into structured data
 * 3. Explaining missing parameters required to complete an assessment
 * 
 * The AI MUST NEVER independently compute or decide final preliminary eligibility.
 * All eligibility calculations and determinations are strictly owned by the Deterministic Engine.
 */
export interface ChatTurnServerContext {
  sessionContext?: SessionContext | null;
  correlationId?: string;
  onAssessmentComputed?: (assessment: DeterministicAssessmentResponse) => void;
  onToolExecuted?: (result: { ok: boolean; toolName: string; data?: unknown; error?: unknown }) => void;
}

export interface IAIService {
  readonly providerName: string;

  /**
   * Processes a user chat message within the conversation state,
   * performs extraction & normalization, and determines the next question.
   */
  processChatMessage(
    userMessage: string,
    state?: Partial<ConversationState>,
    serverContext?: ChatTurnServerContext
  ): Promise<ChatServiceResponse>;

  /**
   * Identifies and extracts applicant financial profile parameters from free-form chat.
   */
  extractApplicantProfile(
    userInput: string,
    existingContext: Partial<ExtractedApplicantData>,
    currentQuestion?: string | null
  ): Promise<{
    extracted: Partial<ExtractedApplicantData>;
    missingFields: string[];
  }>;

  /**
   * Generates a conversational reply based on chat input context.
   */
  generateConversationalReply(input: AIChatInput): Promise<{
    message: string;
    suggestedQuickReplies?: string[];
  }>;
}
