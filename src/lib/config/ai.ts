import { z } from "zod";

if (typeof window !== "undefined") {
  throw new Error(
    "SECURITY_VIOLATION: src/lib/config/ai.ts is strictly server-only and must never run in the browser."
  );
}

export class AIConfigurationError extends Error {
  readonly status = 503;
  readonly code = "AI_CONFIGURATION_ERROR";

  constructor(message: string) {
    super(message);
    this.name = "AIConfigurationError";
  }
}

export const AI_PROVIDER_VALUES = ["mock", "gemini"] as const;
export type AIProviderType = (typeof AI_PROVIDER_VALUES)[number];

export const DEFAULT_GEMINI_MODEL = "gemini-4-hydrogen";
export const DEFAULT_GEMINI_TIMEOUT_MS = 12_000;
export const DEFAULT_GEMINI_MAX_OUTPUT_TOKENS = 1_024;
export const DEFAULT_GEMINI_MAX_TOOL_ROUNDS = 4;
export const DEFAULT_CHAT_RATE_LIMIT_PER_MINUTE = 20;

const PLACEHOLDER_KEY_VALUES = new Set([
  "your-api-key",
  "your_gemini_api_key",
  "gemini-api-key",
  "placeholder",
  "changeme",
  "replace_me",
  "mock-local-token",
  "test",
  "none",
  "null",
  "undefined",
]);

const AiConfigEnvSchema = z.object({
  AI_PROVIDER: z
    .string()
    .trim()
    .toLowerCase()
    .optional()
    .default("mock")
    .pipe(z.enum(AI_PROVIDER_VALUES)),
  GEMINI_API_KEY: z.string().trim().optional().default(""),
  GEMINI_MODEL: z
    .string()
    .trim()
    .min(3, "GEMINI_MODEL must be at least 3 characters.")
    .max(80, "GEMINI_MODEL must not exceed 80 characters.")
    .regex(
      /^[a-z0-9][a-z0-9._-]*$/i,
      "GEMINI_MODEL contains unsupported characters."
    )
    .optional()
    .default(DEFAULT_GEMINI_MODEL),
  GEMINI_TIMEOUT_MS: z.coerce
    .number()
    .int("GEMINI_TIMEOUT_MS must be an integer.")
    .min(3_000, "GEMINI_TIMEOUT_MS must be at least 3000 ms.")
    .max(30_000, "GEMINI_TIMEOUT_MS must not exceed 30000 ms.")
    .optional()
    .default(DEFAULT_GEMINI_TIMEOUT_MS),
  GEMINI_MAX_OUTPUT_TOKENS: z.coerce
    .number()
    .int("GEMINI_MAX_OUTPUT_TOKENS must be an integer.")
    .min(128, "GEMINI_MAX_OUTPUT_TOKENS must be at least 128.")
    .max(4_096, "GEMINI_MAX_OUTPUT_TOKENS must not exceed 4096.")
    .optional()
    .default(DEFAULT_GEMINI_MAX_OUTPUT_TOKENS),
  GEMINI_MAX_TOOL_ROUNDS: z.coerce
    .number()
    .int("GEMINI_MAX_TOOL_ROUNDS must be an integer.")
    .min(1, "GEMINI_MAX_TOOL_ROUNDS must be at least 1.")
    .max(8, "GEMINI_MAX_TOOL_ROUNDS must not exceed 8.")
    .optional()
    .default(DEFAULT_GEMINI_MAX_TOOL_ROUNDS),
  CHAT_RATE_LIMIT_PER_MINUTE: z.coerce
    .number()
    .int("CHAT_RATE_LIMIT_PER_MINUTE must be an integer.")
    .min(1, "CHAT_RATE_LIMIT_PER_MINUTE must be at least 1.")
    .max(120, "CHAT_RATE_LIMIT_PER_MINUTE must not exceed 120.")
    .optional()
    .default(DEFAULT_CHAT_RATE_LIMIT_PER_MINUTE),
});

/**
 * Redacted server AI configuration safe to inspect or serialize without secret exposure.
 * `GEMINI_API_KEY` is intentionally omitted from this object.
 */
export interface SafeAIConfig {
  provider: AIProviderType;
  model: string;
  timeoutMs: number;
  maxOutputTokens: number;
  maxToolRounds: number;
  chatRateLimitPerMinute: number;
  isProduction: boolean;
  hasValidGeminiApiKey: boolean;
}

function isUsableGeminiApiKey(rawKey: string): boolean {
  const trimmed = rawKey.trim();
  if (trimmed.length < 10) {
    return false;
  }
  if (PLACEHOLDER_KEY_VALUES.has(trimmed.toLowerCase())) {
    return false;
  }
  return !/\s/.test(trimmed);
}

function emptyToUndefined(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

/**
 * Validates and parses server-side AI environment variables using Zod.
 *
 * Security invariants:
 * - Rejects any non-empty `NEXT_PUBLIC_GEMINI_API_KEY` so credentials are never bundled client-side.
 * - Requires a valid `GEMINI_API_KEY` whenever `AI_PROVIDER === "gemini"`.
 * - Fails closed in `NODE_ENV === "production"` so production never silently falls back to mock AI.
 */
export function parseAIConfig(
  env: Record<string, string | undefined> = process.env
): SafeAIConfig {
  if (env.NEXT_PUBLIC_GEMINI_API_KEY && env.NEXT_PUBLIC_GEMINI_API_KEY.trim() !== "") {
    throw new AIConfigurationError(
      "SECURITY_VIOLATION: NEXT_PUBLIC_GEMINI_API_KEY is forbidden. Configure GEMINI_API_KEY as a server-only environment variable."
    );
  }

  const parsed = AiConfigEnvSchema.safeParse({
    AI_PROVIDER: emptyToUndefined(env.AI_PROVIDER),
    GEMINI_API_KEY: env.GEMINI_API_KEY,
    GEMINI_MODEL: emptyToUndefined(env.GEMINI_MODEL),
    GEMINI_TIMEOUT_MS: emptyToUndefined(env.GEMINI_TIMEOUT_MS),
    GEMINI_MAX_OUTPUT_TOKENS: emptyToUndefined(env.GEMINI_MAX_OUTPUT_TOKENS),
    GEMINI_MAX_TOOL_ROUNDS: emptyToUndefined(env.GEMINI_MAX_TOOL_ROUNDS),
    CHAT_RATE_LIMIT_PER_MINUTE: emptyToUndefined(env.CHAT_RATE_LIMIT_PER_MINUTE),
  });

  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new AIConfigurationError(
      `Invalid AI configuration (${issue?.path.join(".") || "env"}): ${issue?.message || "validation failed."}`
    );
  }

  const isProduction = env.NODE_ENV === "production";
  const provider = parsed.data.AI_PROVIDER;
  const hasValidGeminiApiKey = isUsableGeminiApiKey(parsed.data.GEMINI_API_KEY);

  if (isProduction && provider === "mock") {
    throw new AIConfigurationError(
      "CRITICAL AI CONFIGURATION ERROR: Mock AI provider is forbidden in production. Configure AI_PROVIDER=gemini with valid server credentials."
    );
  }

  if (provider === "gemini" && !hasValidGeminiApiKey) {
    throw new AIConfigurationError(
      "CRITICAL AI CONFIGURATION ERROR: AI_PROVIDER=gemini requires a valid server-side GEMINI_API_KEY."
    );
  }

  return {
    provider,
    model: parsed.data.GEMINI_MODEL,
    timeoutMs: parsed.data.GEMINI_TIMEOUT_MS,
    maxOutputTokens: parsed.data.GEMINI_MAX_OUTPUT_TOKENS,
    maxToolRounds: parsed.data.GEMINI_MAX_TOOL_ROUNDS,
    chatRateLimitPerMinute: parsed.data.CHAT_RATE_LIMIT_PER_MINUTE,
    isProduction,
    hasValidGeminiApiKey,
  };
}

/**
 * Returns the validated non-secret AI configuration for the current process environment.
 */
export function getAIConfig(): SafeAIConfig {
  return parseAIConfig(process.env);
}

/**
 * Validates AI configuration and returns the server-only Gemini API key.
 * Never logs or includes the key in error messages.
 */
export function getGeminiApiKey(
  env: Record<string, string | undefined> = process.env
): string {
  const safeConfig = parseAIConfig(env);
  if (safeConfig.provider !== "gemini") {
    throw new AIConfigurationError(
      "Gemini API key cannot be accessed while AI_PROVIDER is set to mock."
    );
  }
  const key = (env.GEMINI_API_KEY || "").trim();
  if (!isUsableGeminiApiKey(key)) {
    throw new AIConfigurationError(
      "CRITICAL AI CONFIGURATION ERROR: Server-side GEMINI_API_KEY is missing or invalid."
    );
  }
  return key;
}
