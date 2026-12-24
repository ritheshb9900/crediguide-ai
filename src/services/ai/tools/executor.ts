import { UserRole } from "@/generated/prisma/enums";
import { getAllowlistedToolDefinition } from "./registry";
import {
  ToolExecutionContext,
  ToolExecutionError,
  ToolExecutionResult,
  ToolPermissionScope,
} from "./types";

function authorizeToolScope(
  scope: ToolPermissionScope,
  context: ToolExecutionContext
): ToolExecutionError | null {
  if (scope === "PUBLIC") {
    return null;
  }

  if (
    !context.isAuthenticated ||
    !context.sessionContext ||
    !context.userId ||
    context.sessionContext.user.id !== context.userId
  ) {
    return new ToolExecutionError(
      401,
      "UNAUTHORIZED",
      "Authentication is required before accessing applicant application data."
    );
  }

  if (context.userRole !== UserRole.LOAN_APPLICANT) {
    return new ToolExecutionError(
      403,
      "FORBIDDEN",
      "Forbidden: This action is restricted to authenticated loan applicants."
    );
  }

  return null;
}

/**
 * Authoritative 9-step backend tool execution pipeline:
 * 1. Validate requested tool name against the explicit allowlist.
 * 2. Check required authentication and role from server-side context.
 * 3. Enforce verified session identity when authenticated.
 * 4. Validate tool arguments against its `.strict()` Zod schema.
 * 5. Reject unknown keys or injected identity parameters.
 * 6. Execute approved service / deterministic helper.
 * 7. Sanitize & project output.
 * 8. Validate output against the registered `.strict()` output Zod schema.
 * 9. Return predictable structured result without leaking internal details.
 */
export async function executeAllowlistedTool<T = unknown>(
  toolName: string,
  rawArgs: unknown,
  context: ToolExecutionContext
): Promise<ToolExecutionResult<T>> {
  const correlationId = context.correlationId;
  const finalize = <R extends ToolExecutionResult<T>>(res: R): R => {
    context.onToolExecuted?.(res);
    return res;
  };

  // 1. Validate requested tool name against explicit allowlist
  const definition = getAllowlistedToolDefinition(toolName);
  if (!definition) {
    return finalize({
      ok: false,
      toolName,
      correlationId,
      error: {
        status: 400,
        code: "UNKNOWN_TOOL",
        message: `Tool '${toolName}' is not an allowlisted CrediGuide backend tool.`,
      },
    });
  }

  // 2 & 3. Enforce server-derived authentication, role, and identity before executing
  const authError = authorizeToolScope(definition.permissionScope, context);
  if (authError) {
    return finalize({
      ok: false,
      toolName: definition.name,
      correlationId,
      error: {
        status: authError.status,
        code: authError.code,
        message: authError.message,
      },
    });
  }

  // 4. Strictly validate arguments (normalize undefined/null to {} for parameterless-optional tools)
  const normalizedInput = rawArgs === undefined || rawArgs === null ? {} : rawArgs;
  const parsedArgs = definition.inputSchema.safeParse(normalizedInput);
  if (!parsedArgs.success) {
    const issue = parsedArgs.error.issues[0];
    return finalize({
      ok: false,
      toolName: definition.name,
      correlationId,
      error: {
        status: 400,
        code: "INVALID_TOOL_ARGUMENTS",
        message:
          issue?.message || "Tool arguments failed strict schema validation.",
        details: {
          fieldErrors: parsedArgs.error.flatten().fieldErrors,
        },
      },
    });
  }

  // 5-9. Execute tool, sanitize, validate output schema, and trap errors safely
  try {
    const rawOutput = await definition.execute(parsedArgs.data, context);
    const validatedOutput = definition.outputSchema.parse(rawOutput) as T;

    return finalize({
      ok: true,
      toolName: definition.name,
      correlationId,
      data: validatedOutput,
    });
  } catch (err) {
    if (err instanceof ToolExecutionError) {
      return finalize({
        ok: false,
        toolName: definition.name,
        correlationId,
        error: {
          status: err.status,
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
        },
      });
    }

    // Log strictly correlationId + toolName + Error class (never raw args or PII)
    console.error(
      `[AI Tool Executor] Error in '${definition.name}' (correlationId=${correlationId}):`,
      err instanceof Error ? err.name : "UnknownError"
    );

    return finalize({
      ok: false,
      toolName: definition.name,
      correlationId,
      error: {
        status: 500,
        code: "TOOL_EXECUTION_ERROR",
        message:
          "Unable to complete the requested banking lookup right now. Please try again later.",
      },
    });
  }
}
