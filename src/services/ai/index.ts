import { IAIService } from "./types";
import { MockAIService } from "./mock-ai-service";
import { AIConfigurationError, getAIConfig } from "@/lib/config/ai";

let cachedAIService: IAIService | null = null;
let cachedProviderKey: string | null = null;

/**
 * Returns the configured AI conversational service after validating server configuration.
 *
 * Security Invariants:
 * - Never returns MockAIService silently when `AI_PROVIDER=gemini` or in `NODE_ENV=production`.
 * - Fails closed with `AIConfigurationError` on missing/invalid Gemini credentials or unimplemented Gemini runtime.
 */
export function getAIService(): IAIService {
  const config = getAIConfig();
  const nextCacheKey = `${config.provider}:${config.isProduction}`;

  if (
    cachedAIService &&
    (cachedProviderKey === "__TEST_OVERRIDE__" || cachedProviderKey === nextCacheKey)
  ) {
    return cachedAIService;
  }

  if (config.provider === "gemini") {
    throw new AIConfigurationError(
      "Gemini conversational service runtime is pending Phase 8B.2/8B.3 activation. Refusing silent fallback to MockAIService."
    );
  }

  cachedAIService = new MockAIService();
  cachedProviderKey = nextCacheKey;
  return cachedAIService;
}

/**
 * Resets cached AI provider instance (useful for isolated tests).
 */
export function resetAIServiceInstance(instance?: IAIService): void {
  cachedAIService = instance ?? null;
  cachedProviderKey = instance ? "__TEST_OVERRIDE__" : null;
}

export * from "./types";
export * from "./mock-ai-service";
export * from "./pii-redactor";
