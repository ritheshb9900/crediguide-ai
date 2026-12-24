import {
  getAIService,
  redactSensitivePii,
  sanitizeConversationHistoryForAI,
  stripPiiFromExtractedProfile,
} from "@/services/ai";
import {
  ConversationState,
  ChatServiceResponse,
  ChatServiceResponseSchema,
} from "@/services/ai/types";
import {
  DeterministicAssessmentResponse,
  EligibilityAssessmentRequest,
  EligibilityAssessmentRequestSchema,
  EmploymentType,
} from "@/types/domain";
import {
  assessLoanEligibility,
  AssessLoanEligibilityOptions,
} from "@/services/eligibility";

/**
 * Orchestrates the end-to-end conversational AI & deterministic eligibility flow:
 *
 * 1. Redact sensitive PII & sanitize client-submitted conversation state
 * 2. Dispatch to configured provider (`MockAIService` in offline/mock mode or `GeminiAIService` with allowlisted tools)
 * 3. Execute deterministic `assessLoanEligibility()` at most once when all core fields are ready
 * 4. Strip internal officer risk intelligence & attach verified backend assessment metrics + non-sanction disclaimers
 */
export interface OrchestrateChatOptions extends AssessLoanEligibilityOptions {
  onToolExecuted?: (result: { ok: boolean; toolName: string; data?: unknown; error?: unknown }) => void;
}

export async function orchestrateChatAssessment(
  userMessage: string,
  conversationState?: Partial<ConversationState>,
  options?: OrchestrateChatOptions
): Promise<ChatServiceResponse> {
  // 1. Redact sensitive identifiers and strip identifying profile attributes before AI processing
  const piiResult = redactSensitivePii(userMessage);
  const sanitizedHistoryResult = conversationState?.conversationHistory
    ? sanitizeConversationHistoryForAI(conversationState.conversationHistory)
    : null;

  const sanitizedStateForAI: Partial<ConversationState> | undefined = conversationState
    ? {
        ...conversationState,
        applicantProfile: stripPiiFromExtractedProfile(
          conversationState.applicantProfile
        ),
        conversationHistory: sanitizedHistoryResult?.sanitizedHistory ?? [],
      }
    : undefined;

  let capturedToolAssessment: DeterministicAssessmentResponse | null = null;

  // 2. Invoke configured AI Service (fails closed in production or misconfigured Gemini)
  const aiService = getAIService();
  const chatResponse = await aiService.processChatMessage(
    piiResult.redactedText,
    sanitizedStateForAI,
    {
      sessionContext: options?.sessionContext ?? null,
      onAssessmentComputed: (computed) => {
        capturedToolAssessment = computed;
      },
      onToolExecuted: options?.onToolExecuted,
    }
  );

  // 3. If required core fields are still missing and no tool ran an assessment, return conversational reply
  if (!chatResponse.readyForAssessment && !capturedToolAssessment) {
    return ChatServiceResponseSchema.parse({
      ...chatResponse,
      providerUsed: chatResponse.providerUsed ?? aiService.providerName,
      ...(piiResult.warningMessage
        ? { privacyWarning: piiResult.warningMessage }
        : {}),
    });
  }

  // 4. Obtain authoritative deterministic assessment (reuse tool-computed result if present to avoid duplicate DB writes)
  const profile = chatResponse.extractedData;
  let safeAssessment: DeterministicAssessmentResponse;

  if (capturedToolAssessment !== null) {
    const toolAssessment: DeterministicAssessmentResponse = capturedToolAssessment;
    safeAssessment = { ...toolAssessment };
    delete safeAssessment.riskAssessment;
  } else {
    const assessmentPayload: EligibilityAssessmentRequest = {
      applicant: {
        firstName: "Applicant",
        lastName: "Preview",
        email: "applicant@preview.invalid",
        phone: "9876543210",
        age: profile.age!,
        employmentType: profile.employmentType as EmploymentType,
        employerName: "Not Disclosed",
        monthlyNetIncome: profile.monthlyNetIncome!,
        existingMonthlyEmi: profile.existingMonthlyEmi ?? 0,
        creditScore: profile.creditScore,
      },
      requestedAmount: profile.requestedAmount!,
      requestedTenureMonths: profile.requestedTenureMonths!,
      productCode: profile.productCode || "PL_STANDARD",
    };

    const validatedRequest = EligibilityAssessmentRequestSchema.parse(assessmentPayload);
    const rawAssessment = await assessLoanEligibility(validatedRequest, {
      ...options,
      source: options?.source ?? "CHATBOT",
    });

    safeAssessment = { ...rawAssessment };
    delete safeAssessment.riskAssessment;
  }

  // 5. Preserve grounded Gemini explanation when available, or deterministic explanation for MockAIService
  const isGeminiProvider =
    (chatResponse.providerUsed ?? aiService.providerName) === "GEMINI_API";

  let explanationMessage = "";
  if (isGeminiProvider && chatResponse.message.trim().length > 0) {
    explanationMessage = chatResponse.message.trim();
    if (
      !explanationMessage.toLowerCase().includes("not a final loan") &&
      !explanationMessage.toLowerCase().includes("preliminary")
    ) {
      explanationMessage = `${explanationMessage}\n\nNote: ${safeAssessment.disclaimer}`;
    }
  } else if (safeAssessment.status === "ELIGIBLE") {
    explanationMessage = `Preliminary Assessment Complete: ELIGIBLE. Based on your declared monthly income of ₹${profile.monthlyNetIncome?.toLocaleString("en-IN")} and existing EMI of ₹${(profile.existingMonthlyEmi ?? 0).toLocaleString("en-IN")}, your estimated monthly EMI for ₹${profile.requestedAmount?.toLocaleString("en-IN")} over ${profile.requestedTenureMonths} months is ₹${safeAssessment.financialMetrics.proposedMonthlyEmi.toLocaleString("en-IN")} (Total FOIR: ${safeAssessment.financialMetrics.totalFoirPercentage.toFixed(2)}%). Complete applicable KYC verification with the lender. Proceed to lender verification and formal underwriting.`;
  } else if (safeAssessment.status === "CONDITIONAL") {
    const primaryNextStep =
      safeAssessment.nextSteps[0] ?? "Complete applicable KYC verification with the lender.";
    explanationMessage = `Preliminary Assessment Complete: CONDITIONAL. ${safeAssessment.reasons.join(" ")} ${primaryNextStep} Complete applicable KYC verification with the lender.`;
  } else {
    explanationMessage = `Preliminary Assessment Complete: NOT ELIGIBLE. ${safeAssessment.reasons.join(" ")} Review the criteria breakdown and next steps below.`;
  }

  // 6. Return combined structured response with authoritative backend metrics
  return ChatServiceResponseSchema.parse({
    ...chatResponse,
    message: explanationMessage,
    providerUsed: chatResponse.providerUsed ?? aiService.providerName,
    ...(piiResult.warningMessage
      ? { privacyWarning: piiResult.warningMessage }
      : {}),
    assessment: safeAssessment,
    status: safeAssessment.status,
    financialMetrics: safeAssessment.financialMetrics,
    criteria: safeAssessment.criteria,
    reasons: safeAssessment.reasons,
    documents: safeAssessment.documents,
    nextSteps: safeAssessment.nextSteps,
  });
}
