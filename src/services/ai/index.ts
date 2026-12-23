import { IAIService } from "./types";
import { MockAIService } from "./mock-ai-service";
import { GeminiAIService } from "./gemini-ai-service";
import { getAIConfig } from "@/lib/config/ai";

let cachedAIService: IAIService | null = null;
let cachedProviderKey: string | null = null;

/**
 * Returns the configured AI conversational service after validating server configuration.
 *
 * Security Invariants:
 * - Selects `GeminiAIService` when `AI_PROVIDER=gemini` (with verified server API key).
 * - Selects `MockAIService` only when `AI_PROVIDER=mock` in non-production environments.
 * - Fails closed with `AIConfigurationError` in `NODE_ENV=production` on missing/invalid config,
 *   never silently falling back to `MockAIService`.
 */
export function getAIService(): IAIService {
  const config = getAIConfig();
  const nextCacheKey = `${config.provider}:${config.isProduction}:${config.model}`;

  if (
    cachedAIService &&
    (cachedProviderKey === "__TEST_OVERRIDE__" || cachedProviderKey === nextCacheKey)
  ) {
    return cachedAIService;
  }

  if (config.provider === "gemini") {
    cachedAIService = new GeminiAIService({ config });
    cachedProviderKey = nextCacheKey;
    return cachedAIService;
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
export * from "./gemini-ai-service";
export * from "./pii-redactor";
export * from "./system-instructions";
