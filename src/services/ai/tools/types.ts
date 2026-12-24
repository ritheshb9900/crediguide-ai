import crypto from "node:crypto";
import { z } from "zod";
import { UserRole } from "@/generated/prisma/enums";
import type { SessionContext } from "@/lib/auth/types";
import type { DeterministicAssessmentResponse } from "@/types/domain";

if (typeof window !== "undefined") {
  throw new Error(
    "SECURITY_VIOLATION: src/services/ai/tools is strictly server-only and must never run in the browser."
  );
}

export const ALLOWLISTED_TOOL_NAMES = [
  "list_loan_products",
  "get_product_details",
  "calculate_emi_estimate",
  "get_product_document_requirements",
  "explain_application_process",
  "collect_assessment_parameters",
  "get_my_application_statuses",
  "get_my_application_assessment_summary",
] as const;

export type AllowlistedToolName = (typeof ALLOWLISTED_TOOL_NAMES)[number];

export type ToolPermissionScope = "PUBLIC" | "APPLICANT";

export type ToolErrorCode =
  | "UNKNOWN_TOOL"
  | "INVALID_TOOL_ARGUMENTS"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "PRODUCT_NOT_FOUND"
  | "PRODUCT_INACTIVE"
  | "APPLICATION_NOT_FOUND"
  | "VALIDATION_FAILED"
  | "POLICY_CONFIGURATION_INVALID"
  | "FOIR_OUT_OF_RANGE"
  | "TOOL_EXECUTION_ERROR";

/**
 * Trusted server-side execution context derived exclusively from verified sessions.
 * Tool arguments from an AI model must NEVER supply or override userId, role, or applicantId.
 */
export interface ToolExecutionContext {
  readonly isAuthenticated: boolean;
  readonly userId: string | null;
  readonly userRole: UserRole | null;
  readonly applicantId: string | null;
  readonly sessionContext: SessionContext | null;
  readonly correlationId: string;
  readonly onAssessmentComputed?: (assessment: DeterministicAssessmentResponse) => void;
  readonly onToolExecuted?: (result: ToolExecutionResult) => void;
}

export function createToolExecutionContext(
  sessionContext: SessionContext | null | undefined,
  correlationId?: string,
  onAssessmentComputed?: (assessment: DeterministicAssessmentResponse) => void,
  onToolExecuted?: (result: ToolExecutionResult) => void
): ToolExecutionContext {
  const safeCorrelationId =
    typeof correlationId === "string" && correlationId.trim().length > 0
      ? correlationId.trim().slice(0, 64)
      : crypto.randomUUID();

  if (!sessionContext) {
    return {
      isAuthenticated: false,
      userId: null,
      userRole: null,
      applicantId: null,
      sessionContext: null,
      correlationId: safeCorrelationId,
      onAssessmentComputed,
      onToolExecuted,
    };
  }

  return {
    isAuthenticated: true,
    userId: sessionContext.user.id,
    userRole: sessionContext.user.role,
    applicantId: sessionContext.applicantId,
    sessionContext,
    correlationId: safeCorrelationId,
    onAssessmentComputed,
    onToolExecuted,
  };
}

export class ToolExecutionError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: ToolErrorCode,
    message: string,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "ToolExecutionError";
  }
}

export interface ToolSuccessResult<T = unknown> {
  ok: true;
  toolName: AllowlistedToolName;
  correlationId: string;
  data: T;
}

export interface ToolFailureResult {
  ok: false;
  toolName: string;
  correlationId: string;
  error: {
    status: number;
    code: ToolErrorCode;
    message: string;
    details?: Record<string, unknown>;
  };
}

export type ToolExecutionResult<T = unknown> = ToolSuccessResult<T> | ToolFailureResult;

export interface RegisteredToolDefinition<
  TInput extends z.ZodTypeAny = z.ZodTypeAny,
  TOutput extends z.ZodTypeAny = z.ZodTypeAny,
> {
  readonly name: AllowlistedToolName;
  readonly description: string;
  readonly permissionScope: ToolPermissionScope;
  readonly readOnly: boolean;
  readonly inputSchema: TInput;
  readonly outputSchema: TOutput;
  readonly execute: (
    args: z.infer<TInput>,
    context: ToolExecutionContext
  ) => Promise<z.infer<TOutput>>;
}

export interface ExecutableToolDefinition {
  readonly name: AllowlistedToolName;
  readonly description: string;
  readonly permissionScope: ToolPermissionScope;
  readonly readOnly: boolean;
  readonly inputSchema: z.ZodTypeAny;
  readonly outputSchema: z.ZodTypeAny;
  readonly execute: (
    args: unknown,
    context: ToolExecutionContext
  ) => Promise<unknown>;
}
