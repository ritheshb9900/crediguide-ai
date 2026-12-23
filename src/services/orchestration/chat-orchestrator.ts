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
  EligibilityAssessmentRequest,
  EligibilityAssessmentRequestSchema,
  EmploymentType,
} from "@/types/domain";
import {
  assessLoanEligibility,
  AssessLoanEligibilityOptions,
} from "@/services/eligibility";

/**
 * Orchestrates the end-to-end conversational eligibility assessment flow:
 * 
 * 1. User message -> server-side PII detection & redaction + history sanitization
 *    ↓
 * 2. Configured AI provider natural language extraction & normalization
 *    ↓
 * 3. Update conversation state & check required fields
 *    ↓
 * 4. If missing fields: return conversational next question (DO NOT call engine)
 *    ↓
 * 5. If all required fields present:
 *      - Construct EligibilityAssessmentRequest
 *      - Validate strictly via Zod
 *      - Call deterministic eligibility engine (assessLoanEligibility)
 *      - Return full explainable assessment alongside conversational explanation
 */
export async function orchestrateChatAssessment(
  userMessage: string,
  conversationState?: Partial<ConversationState>,
  options?: AssessLoanEligibilityOptions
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

  // 2. Invoke configured AI Service (fails closed in production or misconfigured Gemini)
  const aiService = getAIService();
  const chatResponse = await aiService.processChatMessage(
    piiResult.redactedText,
    sanitizedStateForAI
  );

  // 3. If required core fields are still missing, return next question immediately
  // CRITICAL RULE: Never call the eligibility engine until all parameters are collected.
  if (!chatResponse.readyForAssessment) {
    return ChatServiceResponseSchema.parse({
      ...chatResponse,
      ...(piiResult.warningMessage ? { privacyWarning: piiResult.warningMessage } : {}),
    });
  }

  // 4. All required fields are present -> Assemble and validate eligibility request
  const profile = chatResponse.extractedData;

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
    productCode: "PL_STANDARD",
  };

  // Strict server-side Zod validation
  const validatedRequest = EligibilityAssessmentRequestSchema.parse(assessmentPayload);

  // 5. Call Deterministic Eligibility Engine (The ONLY source of truth for eligibility)
  // Standalone chat calculations never upsert/overwrite Applicant records.
  const assessment = await assessLoanEligibility(validatedRequest, {
    ...options,
    source: options?.source ?? "CHATBOT",
  });

  // 6. Generate conversational explanation reflecting deterministic output
  // The AI wording NEVER alters or overrides the deterministic calculations
  let explanationMessage = "";
  if (assessment.status === "ELIGIBLE") {
    explanationMessage = `Preliminary Assessment Complete: ELIGIBLE. Based on your declared monthly income of ₹${profile.monthlyNetIncome?.toLocaleString("en-IN")} and existing EMI of ₹${profile.existingMonthlyEmi?.toLocaleString("en-IN")}, your estimated monthly EMI for ₹${profile.requestedAmount?.toLocaleString("en-IN")} over ${profile.requestedTenureMonths} months is ₹${assessment.financialMetrics.proposedMonthlyEmi.toLocaleString("en-IN")} (Total FOIR: ${assessment.financialMetrics.totalFoirPercentage.toFixed(2)}%). Complete applicable KYC verification with the lender. Proceed to lender verification and formal underwriting.`;
  } else if (assessment.status === "CONDITIONAL") {
    const primaryNextStep = assessment.nextSteps[0] ?? "Complete applicable KYC verification with the lender.";
    explanationMessage = `Preliminary Assessment Complete: CONDITIONAL. ${assessment.reasons.join(" ")} ${primaryNextStep} Complete applicable KYC verification with the lender.`;
  } else {
    explanationMessage = `Preliminary Assessment Complete: NOT ELIGIBLE. ${assessment.reasons.join(" ")} Review the criteria breakdown and next steps below.`;
  }

  // 7. Return combined structured response
  const orchestratedResponse: ChatServiceResponse = {
    ...chatResponse,
    message: explanationMessage,
    ...(piiResult.warningMessage ? { privacyWarning: piiResult.warningMessage } : {}),
    assessment,
    status: assessment.status,
    financialMetrics: assessment.financialMetrics,
    criteria: assessment.criteria,
    reasons: assessment.reasons,
    documents: assessment.documents,
    nextSteps: assessment.nextSteps,
  };

  return ChatServiceResponseSchema.parse(orchestratedResponse);
}
