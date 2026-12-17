import { SecurityUtils } from '../utils/security';

// ── Types ─────────────────────────────────────────────────────────────────────

export type ReasoningEffort = 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export type ProviderMessageFormat = 'openai' | 'anthropic';

/**
 * Provider identity captured alongside a usage record. Persisting the values at
 * write time keeps analytics stable when a model is renamed, moved to another
 * provider, or deleted later.
 */
export interface ProviderAttribution {
  providerId: string;
  providerName: string;
  providerFormat: ProviderMessageFormat;
}

export interface LlmProvider {
  id: string;
  name: string;
  baseUrl: string;
  messageFormat: 'openai' | 'anthropic';
  /** Encrypted API key (use SecurityUtils.decode before sending). */
  apiKeyEncrypted: string;
  /** Whether this provider's key can be used to run web search (DeepSeek Search API). */
  supportsWebSearch: boolean;
  requiresReasoningFallback: boolean;
  /** Extra payload fields merged in on every request, serialized as JSON string. */
  payloadOverridesJson: string;
  /** Whether this provider was shipped as a built-in default. */
  isBuiltIn: boolean;
}

export interface UserChatModel {
  id: string;
  label: string;
  /** The model string sent to the API (e.g. "gpt-5.4-nano"). */
  apiModelId: string;
  providerId: string;
  input: number;
  cachedInput: number;
  output: number;
  streaming: boolean;
  /**
   * Whether requests carry a `temperature`. False for models whose provider fixes or rejects it
   * (the provider default then applies) — the composer hides the temperature presets for those.
   */
  supportsTemperature: boolean;
  supportsTools: boolean;
  supportsVision: boolean;
  supportsFiles: boolean;
  supportsThinking: boolean;
  contextWindow: number;
  /** Enforce strict user/assistant alternation after the first system messages (for DeepSeek Reasoner). */
  enforceAlternatingRoles: boolean;
  /** For models that support toggling thinking mode natively. */
  thinkingToggle?: 'enabled' | 'disabled' | null;
  /** For models that support configurable thinking effort (e.g. 'high', 'max', 'low', 'medium'). */
  reasoningEffort?: ReasoningEffort | null;
  /**
   * Reasoning effort levels accepted by the model, in ascending order. When set, the UI only
   * offers these values and requests are clamped to them (e.g. GPT-6.2 Sol rejects 'none').
   */
  reasoningEfforts?: ReasoningEffort[];
  /** Override max_tokens in the payload (null = provider/model default). */
  maxTokensOverride: number | null;
  /** Whether this model was shipped as a built-in default. */
  isBuiltIn: boolean;
  /** Whether this model is selectable in the chat. Defaults to true. */
  enabled: boolean;
  /**
   * Controls how thinking/reasoning content is extracted from the model's output.
   * - 'api-native' (default): Use the adapter's built-in extraction (reasoning_content / thinking blocks).
   * - 'tag-based': Strip configurable inline tags (e.g. <think>...</think>) from text content.
   * - 'none': Never extract reasoning; treat all output as regular content.
   */
  thinkingParseMode?: 'api-native' | 'tag-based' | 'none';
  /** Opening tag for 'tag-based' mode. Defaults to '<think>'. */
  thinkingOpenTag?: string;
  /** Closing tag for 'tag-based' mode. Defaults to '</think>'. */
  thinkingCloseTag?: string;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

export function getApiKey(provider: LlmProvider): string {
  return SecurityUtils.decode(provider.apiKeyEncrypted);
}

export function encodeApiKey(rawKey: string): string {
  return SecurityUtils.encode(rawKey);
}

export function getPayloadOverrides(provider: LlmProvider): Record<string, unknown> {
  if (!provider.payloadOverridesJson) return {};
  try {
    const parsed: unknown = JSON.parse(provider.payloadOverridesJson);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {};
    }
    return parsed as Record<string, unknown>;
  } catch {
    return {};
  }
}

// ── Default Providers ─────────────────────────────────────────────────────────

export const DEFAULT_PROVIDERS: Omit<LlmProvider, 'apiKeyEncrypted'>[] = [
  {
    id: 'builtin-openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1/chat/completions',
    messageFormat: 'openai',
    supportsWebSearch: false,
    requiresReasoningFallback: false,
    payloadOverridesJson: '',
    isBuiltIn: true,
  },
  {
    id: 'builtin-deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1/chat/completions',
    messageFormat: 'openai',
    supportsWebSearch: true,
    requiresReasoningFallback: false,
    payloadOverridesJson: '',
    isBuiltIn: true,
  },
  {
    id: 'builtin-google',
    name: 'Google',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    messageFormat: 'openai',
    supportsWebSearch: false,
    requiresReasoningFallback: false,
    payloadOverridesJson: '',
    isBuiltIn: true,
  },
  {
    id: 'builtin-moonshot',
    name: 'Moonshot',
    baseUrl: 'https://api.moonshot.ai/v1/chat/completions',
    messageFormat: 'openai',
    supportsWebSearch: false,
    requiresReasoningFallback: true,
    payloadOverridesJson: '',
    isBuiltIn: true,
  },
  {
    id: 'builtin-minimax',
    name: 'MiniMax',
    baseUrl: 'https://api.minimax.io/anthropic/v1/messages',
    messageFormat: 'anthropic',
    supportsWebSearch: false,
    requiresReasoningFallback: false,
    payloadOverridesJson: JSON.stringify({ max_tokens: 4096 }),
    isBuiltIn: true,
  },
  {
    id: 'builtin-mistral',
    name: 'Mistral',
    baseUrl: 'https://api.mistral.ai/v1/chat/completions',
    messageFormat: 'openai',
    supportsWebSearch: false,
    requiresReasoningFallback: false,
    payloadOverridesJson: '',
    isBuiltIn: true,
  },
];

// ── Default Models ────────────────────────────────────────────────────────────

export const DEFAULT_MODELS: UserChatModel[] = [
  {
    id: 'builtin-deepseek-v4-flash',
    label: 'DeepSeek V4.1 Flash 1214',
    apiModelId: 'deepseek-flash',
    providerId: 'builtin-deepseek',
    input: 0.15,
    cachedInput: 0.003,
    output: 0.6,
    streaming: true,
    supportsTemperature: true,
    supportsTools: true,
    supportsVision: true,
    supportsFiles: false,
    supportsThinking: true,
    contextWindow: 1_000_000,
    enforceAlternatingRoles: false,
    maxTokensOverride: null,
    isBuiltIn: true,
    enabled: true,
  },
  {
    id: 'builtin-deepseek-v4-pro',
    label: 'DeepSeek V4 Pro',
    apiModelId: 'deepseek-v4-pro',
    providerId: 'builtin-deepseek',
    input: 0.66,
    cachedInput: 0.022,
    output: 1.98,
    streaming: true,
    supportsTemperature: true,
    supportsTools: true,
    supportsVision: false,
    supportsFiles: false,
    supportsThinking: true,
    contextWindow: 1_000_000,
    enforceAlternatingRoles: false,
    maxTokensOverride: null,
    isBuiltIn: true,
    enabled: true,
  },
  {
    id: 'builtin-gpt-6-2-sol',
    label: 'GPT-6.2 Sol',
    apiModelId: 'gpt-6.2-sol',
    providerId: 'builtin-openai',
    input: 2,
    cachedInput: 0.1,
    output: 10,
    streaming: true,
    supportsTemperature: false,
    supportsTools: true,
    supportsVision: true,
    supportsFiles: true,
    supportsThinking: true,
    thinkingToggle: null,
    reasoningEffort: null,
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    thinkingParseMode: 'api-native',
    contextWindow: 1_050_000,
    enforceAlternatingRoles: false,
    maxTokensOverride: null,
    isBuiltIn: true,
    enabled: true,
  },
  {
    id: 'builtin-gpt-6-1-terra',
    label: 'GPT-6.1 Terra',
    apiModelId: 'gpt-6.1-terra',
    providerId: 'builtin-openai',
    input: 1,
    cachedInput: 0.05,
    output: 5,
    streaming: true,
    supportsTemperature: false,
    supportsTools: true,
    supportsVision: true,
    supportsFiles: false,
    supportsThinking: true,
    thinkingToggle: null,
    reasoningEffort: null,
    reasoningEfforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
    thinkingParseMode: 'api-native',
    contextWindow: 1_050_000,
    enforceAlternatingRoles: false,
    maxTokensOverride: null,
    isBuiltIn: true,
    enabled: true,
  },
  {
    id: 'builtin-gpt-6-luna',
    label: 'GPT-6 Luna',
    apiModelId: 'gpt-6-luna',
    providerId: 'builtin-openai',
    input: 0.1,
    cachedInput: 0.005,
    output: 0.5,
    streaming: true,
    supportsTemperature: false,
    supportsTools: true,
    supportsVision: true,
    supportsFiles: true,
    supportsThinking: true,
    thinkingToggle: null,
    reasoningEffort: null,
    reasoningEfforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
    thinkingParseMode: 'api-native',
    contextWindow: 1_050_000,
    enforceAlternatingRoles: false,
    maxTokensOverride: null,
    isBuiltIn: true,
    enabled: true,
  },
  {
    id: 'builtin-gemini-3-7-flash',
    label: 'Gemini 3.7 Flash',
    apiModelId: 'gemini-3.7-flash',
    providerId: 'builtin-google',
    input: 0.75,
    cachedInput: 0.075,
    output: 3.75,
    streaming: true,
    supportsTemperature: true,
    supportsTools: true,
    supportsVision: true,
    supportsFiles: true,
    supportsThinking: true,
    thinkingToggle: null,
    reasoningEffort: 'medium',
    contextWindow: 1_000_000,
    enforceAlternatingRoles: false,
    maxTokensOverride: null,
    isBuiltIn: true,
    enabled: true,
  },
  {
    id: 'builtin-kimi-k2-6',
    label: 'Kimi 2.6',
    apiModelId: 'kimi-k2.6',
    providerId: 'builtin-moonshot',
    input: 0.95,
    cachedInput: 0.16,
    output: 4.0,
    streaming: true,
    supportsTemperature: false,
    supportsTools: true,
    supportsVision: true,
    supportsFiles: true,
    supportsThinking: true,
    thinkingToggle: null,
    contextWindow: 262_144,
    enforceAlternatingRoles: false,
    maxTokensOverride: null,
    isBuiltIn: true,
    enabled: true,
  },
  {
    id: 'builtin-kimi-k2-7-code',
    label: 'Kimi 2.7 Code',
    apiModelId: 'kimi-k2.7-code',
    providerId: 'builtin-moonshot',
    input: 0.95,
    cachedInput: 0.19,
    output: 4.0,
    streaming: true,
    supportsTemperature: false,
    supportsTools: true,
    supportsVision: true,
    supportsFiles: true,
    supportsThinking: true,
    thinkingToggle: null,
    contextWindow: 262_144,
    enforceAlternatingRoles: false,
    maxTokensOverride: 32768,
    isBuiltIn: true,
    enabled: true,
  },
  {
    id: 'builtin-kimi-k2-5',
    label: 'Kimi 2.5',
    apiModelId: 'kimi-k2.5',
    providerId: 'builtin-moonshot',
    input: 0.6,
    cachedInput: 0.1,
    output: 3,
    streaming: true,
    supportsTemperature: false,
    supportsTools: true,
    supportsVision: true,
    supportsFiles: true,
    supportsThinking: true,
    thinkingToggle: null,
    contextWindow: 128_000,
    enforceAlternatingRoles: false,
    maxTokensOverride: null,
    isBuiltIn: true,
    enabled: true,
  },
  {
    id: 'builtin-kimi-k2-turbo',
    label: 'Kimi K2 Turbo Preview',
    apiModelId: 'kimi-k2-turbo-preview',
    providerId: 'builtin-moonshot',
    input: 1.15,
    cachedInput: 0.15,
    output: 8,
    streaming: true,
    supportsTemperature: false,
    supportsTools: true,
    supportsVision: true,
    supportsFiles: true,
    supportsThinking: true,
    thinkingToggle: null,
    contextWindow: 128_000,
    enforceAlternatingRoles: false,
    maxTokensOverride: null,
    isBuiltIn: true,
    enabled: true,
  },
  {
    id: 'builtin-moonshot-v1-8k',
    label: 'Kimi v1 8k',
    apiModelId: 'moonshot-v1-8k',
    providerId: 'builtin-moonshot',
    input: 0.15,
    cachedInput: 0.015,
    output: 0.3,
    streaming: true,
    supportsTemperature: false,
    supportsTools: true,
    supportsVision: false,
    supportsFiles: false,
    supportsThinking: false,
    contextWindow: 8_000,
    enforceAlternatingRoles: false,
    maxTokensOverride: null,
    isBuiltIn: true,
    enabled: true,
  },
  {
    id: 'builtin-minimax-m2-7',
    label: 'MiniMax M2.7',
    apiModelId: 'MiniMax-M2.7',
    providerId: 'builtin-minimax',
    input: 0.3,
    cachedInput: 0.06,
    output: 1.2,
    streaming: true,
    supportsTemperature: true,
    supportsTools: true,
    supportsVision: false,
    supportsFiles: false,
    supportsThinking: false,
    contextWindow: 128_000,
    enforceAlternatingRoles: false,
    maxTokensOverride: null,
    isBuiltIn: true,
    enabled: true,
  },
  {
    id: 'builtin-minimax-m4',
    label: 'MiniMax M4',
    apiModelId: 'MiniMax-M4',
    providerId: 'builtin-minimax',
    input: 0.8,
    cachedInput: 0.05,
    output: 3.1,
    streaming: true,
    // M4 always thinks (adaptive) and rejects temperature/top_p.
    supportsTemperature: false,
    supportsTools: true,
    supportsVision: false,
    supportsFiles: false,
    supportsThinking: false,
    contextWindow: 1_000_000,
    enforceAlternatingRoles: false,
    maxTokensOverride: null,
    isBuiltIn: true,
    enabled: true,
  },
  {
    id: 'builtin-kimi-k3-1-pro',
    label: 'Kimi K3.1 Pro',
    apiModelId: 'kimi-k3.1-pro',
    providerId: 'builtin-moonshot',
    input: 2.0,
    cachedInput: 0.2,
    output: 10.0,
    streaming: true,
    supportsTemperature: false,
    supportsTools: true,
    supportsVision: true,
    supportsFiles: true,
    supportsThinking: true,
    thinkingToggle: null,
    reasoningEffort: 'high',
    contextWindow: 1_048_576,
    enforceAlternatingRoles: false,
    maxTokensOverride: null,
    isBuiltIn: true,
    enabled: true,
  },
  {
    id: 'builtin-mistral-5-flash',
    label: 'Mistral 5 Flash',
    apiModelId: 'mistral-5-flash',
    providerId: 'builtin-mistral',
    input: 0.21,
    cachedInput: 0.025,
    output: 0.6,
    streaming: true,
    supportsTemperature: true,
    supportsTools: true,
    supportsVision: true,
    supportsFiles: false,
    supportsThinking: false,
    contextWindow: 1_000_000,
    enforceAlternatingRoles: false,
    maxTokensOverride: null,
    isBuiltIn: true,
    enabled: true,
  },
  {
    id: 'builtin-mistral-large-4',
    label: 'Mistral Large 4',
    apiModelId: 'mistral-large-4-0',
    providerId: 'builtin-mistral',
    input: 0.7,
    cachedInput: 0.07,
    output: 2.1,
    streaming: true,
    supportsTemperature: true,
    supportsTools: true,
    supportsVision: true,
    supportsFiles: false,
    supportsThinking: false,
    contextWindow: 1_000_000,
    enforceAlternatingRoles: false,
    maxTokensOverride: null,
    isBuiltIn: true,
    enabled: true,
  },
  {
    id: 'builtin-mistral-small-4',
    label: 'Mistral Small 4',
    apiModelId: 'mistral-small-2603',
    providerId: 'builtin-mistral',
    input: 0.15,
    cachedInput: 0.15,
    output: 0.6,
    streaming: true,
    supportsTemperature: true,
    supportsTools: true,
    supportsVision: true,
    supportsFiles: false,
    supportsThinking: false,
    contextWindow: 256_000,
    enforceAlternatingRoles: false,
    maxTokensOverride: null,
    isBuiltIn: true,
    enabled: true,
  },
  {
    id: 'builtin-mistral-large-2512',
    label: 'Mistral Large 3',
    apiModelId: 'mistral-large-2512',
    providerId: 'builtin-mistral',
    input: 0.5,
    cachedInput: 0.05,
    output: 1.5,
    streaming: true,
    supportsTemperature: true,
    supportsTools: true,
    supportsVision: true,
    supportsFiles: false,
    supportsThinking: false,
    contextWindow: 128_000,
    enforceAlternatingRoles: false,
    maxTokensOverride: null,
    isBuiltIn: true,
    enabled: true,
  },
  {
    id: 'builtin-mistral-medium-3-5',
    label: 'Mistral Medium 3.5',
    apiModelId: 'mistral-medium-3-5',
    providerId: 'builtin-mistral',
    input: 1.5,
    cachedInput: 0.15,
    output: 7.5,
    streaming: true,
    supportsTemperature: true,
    supportsTools: true,
    supportsVision: false,
    supportsFiles: false,
    supportsThinking: false,
    contextWindow: 256_000,
    enforceAlternatingRoles: false,
    maxTokensOverride: null,
    isBuiltIn: true,
    enabled: true,
  },
];

/**
 * Resolves the reasoning effort levels a model accepts, falling back to the shipped
 * built-in definition when a persisted model predates the `reasoningEfforts` field.
 */
export function getReasoningEfforts(
  model: Pick<UserChatModel, 'id' | 'apiModelId' | 'reasoningEfforts'>,
): ReasoningEffort[] | undefined {
  if (model.reasoningEfforts) return model.reasoningEfforts;
  const def = DEFAULT_MODELS.find((m) => m.id === model.id || m.apiModelId === model.apiModelId);
  return def?.reasoningEfforts;
}

/** Shared by the effort picker and payload builder so their defaults agree. */
export function resolveReasoningEffort(
  model: Pick<UserChatModel, 'id' | 'apiModelId' | 'reasoningEfforts' | 'reasoningEffort'>,
  preference: ReasoningEffort | null | undefined,
): ReasoningEffort | null {
  const supported = getReasoningEfforts(model);
  // Native-thinking models without an effort setting retain their provider default.
  const defaultEffort = model.reasoningEffort === null || supported ? 'medium' : null;
  const effort = model.reasoningEffort ?? preference ?? defaultEffort;
  return effort && supported && !supported.includes(effort) ? (supported[0] ?? null) : effort;
}

/**
 * API model IDs that were shipped by a built-in provider but no longer appear
 * in DEFAULT_MODELS. Used only as a best-effort attribution fallback for records
 * written before provider attribution was persisted. Custom model IDs are not
 * included, so this cannot recover attribution for user-defined models.
 */
export const LEGACY_BUILTIN_MODEL_PROVIDER_IDS: Readonly<Record<string, string>> = {
  // DeepSeek
  'deepseek-chat': 'builtin-deepseek',
  'deepseek-reasoner': 'builtin-deepseek',
  'deepseek-v4-flash': 'builtin-deepseek',
  // OpenAI
  'gpt-4o': 'builtin-openai',
  'gpt-4o-mini': 'builtin-openai',
  'gpt-5.3-codex': 'builtin-openai',
  'gpt-5.4': 'builtin-openai',
  'gpt-5.4-nano': 'builtin-openai',
  'gpt-5.6-sol': 'builtin-openai',
  'gpt-5.6-terra': 'builtin-openai',
  'gpt-5.6-luna': 'builtin-openai',
  'gpt-6.1-sol': 'builtin-openai',
  // Google
  'gemini-2.5-flash': 'builtin-google',
  'gemini-2.5-pro': 'builtin-google',
  'gemini-3-flash': 'builtin-google',
  // Moonshot
  'kimi-k3': 'builtin-moonshot',
  'kimi-k3-turbo': 'builtin-moonshot',
  // MiniMax
  'MiniMax-Text-01': 'builtin-minimax',
  'MiniMax-M2': 'builtin-minimax',
  'MiniMax-M3': 'builtin-minimax',
  'image-01': 'builtin-minimax',
  'music-2.6': 'builtin-minimax',
  'speech-2.8-turbo': 'builtin-minimax',
  // Mistral (also hosts ZAI GLM)
  'glm-4.6': 'builtin-mistral',
  'glm-5': 'builtin-mistral',
  'mistral-large-latest': 'builtin-mistral',
  'mistral-medium-latest': 'builtin-mistral',
};

/**
 * Best-effort attribution for an API model ID that maps to a shipped built-in
 * model, including retired built-in IDs. Returns null for unknown/custom IDs.
 */
export function getLegacyBuiltInAttribution(apiModelId: string | undefined): ProviderAttribution | null {
  if (!apiModelId) return null;
  const currentModel = DEFAULT_MODELS.find((model) => model.apiModelId === apiModelId);
  const providerId = currentModel?.providerId ?? LEGACY_BUILTIN_MODEL_PROVIDER_IDS[apiModelId];
  if (!providerId) return null;
  const provider = DEFAULT_PROVIDERS.find((candidate) => candidate.id === providerId);
  if (!provider) return null;
  return {
    providerId: provider.id,
    providerName: provider.name,
    providerFormat: provider.messageFormat,
  };
}

/** Resolve attribution for a configured provider ID (the authoritative path). */
export function getProviderAttribution(
  providerId: string | undefined,
  providers: LlmProvider[],
): ProviderAttribution | null {
  if (!providerId) return null;
  const provider = providers.find((candidate) => candidate.id === providerId);
  if (!provider) return null;
  return {
    providerId: provider.id,
    providerName: provider.name,
    providerFormat: provider.messageFormat,
  };
}
