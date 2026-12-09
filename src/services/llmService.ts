import { calculateCostUSD, ChatModel } from '../components/ModelSelector';
import { useAuthStore } from '../store/AuthStore';
import { useProviderStore } from '../store/ProviderStore';
import { useChatStore } from '../store/ChatStore';
import {
  getApiKey as getProviderApiKey,
  getPayloadOverrides,
  resolveReasoningEffort,
  LlmProvider,
} from '../types/provider';
import { estimateTokens } from './estimateTokens';

export type LlmContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };

const MAX_LINE_BUFFER = 1_000_000;

export interface LlmMessage {
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string | LlmContentPart[] | AnthropicContentBlock[] | null;
  reasoning_content?: string;
  tool_calls?: { id: string; type: 'function' | 'builtin_function'; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
  name?: string;
  responsesOutput?: unknown[];
}

export interface LlmResult {
  content: string;
  rawContent: string;
  promptTokens: number;
  completionTokens: number;
  aiNote?: string | null;
  aiNoteAction?: 'append' | 'replace';
  promptTokensDetails?: { cached_tokens?: number; cache_creation_tokens?: number };
  completionTokensDetails?: { reasoning_tokens?: number };
  toolCalls?: { id: string; type: 'function' | 'builtin_function'; function: { name: string; arguments: string } }[];
  searchCount: number;
  finishReason?: string;
  reasoning?: string;
  // Provider metadata
  responseId?: string;
  actualModel?: string;
  systemFingerprint?: string;
  cacheCreationTokens?: number;
  cacheReadTokens?: number;
  responsesOutput?: unknown[];
}

export interface ToolLoopIteration {
  iteration: number;
  llmResponse: {
    content: string;
    reasoning?: string;
    toolCalls?: { id: string; type: 'function' | 'builtin_function'; function: { name: string; arguments: string } }[];
    finishReason?: string;
  };
  toolResults: { toolCallId: string; toolName: string; result: string }[];
}

export interface LlmDebugPayload {
  rawContent: string;
  responseId?: string;
  actualModel?: string;
  systemFingerprint?: string;
  finishReason?: string;
  usageDetails: {
    promptTokens: number;
    completionTokens: number;
    cachedTokens?: number;
    reasoningTokens?: number;
    cacheCreationTokens?: number;
    cacheReadTokens?: number;
  };
  toolLoopTrace: ToolLoopIteration[];
  timestamp: string;
}

/**
 * Optional knobs for individual LLM requests. By default custom instructions
 * are prepended to the system prompt; internal tasks (naming, summarization,
 * suggestions, SVG editing, curator, debate) pass `includeCustomInstructions:
 * false` so user instructions don't break their strict output contracts.
 */
export interface LlmRequestOptions {
  includeCustomInstructions?: boolean;
  toolChoice?: 'auto' | 'required' | 'none';
  /** Disable native thinking mode for every iteration of a tool loop. */
  disableThinking?: boolean;
}

export const TOOL_RESULT_PREVIEW_LIMIT = 500;

export const SCRATCHPAD_TOOL: LlmTool = {
  type: 'function',
  function: {
    name: 'update_scratchpad',
    description: 'Store or update information in your private long-term memory scratchpad.',
    parameters: {
      type: 'object',
      properties: {
        content: { type: 'string', description: 'The information to store.' },
        action: {
          type: 'string',
          enum: ['append', 'replace'],
          description: "'append' to add to existing memory, 'replace' to overwrite everything.",
        },
      },
      required: ['content', 'action'],
    },
  },
};

export const READ_MESSAGES_TOOL: LlmTool = {
  type: 'function',
  function: {
    name: 'read_messages',
    description:
      'Read historical messages by ID, in full or by line range. Use when the needed details are absent from the available summaries or previews.',
    parameters: {
      type: 'object',
      properties: {
        messages: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              messageId: { type: 'string', description: 'The ID of the message to retrieve.' },
              startLine: { type: 'number', description: 'Optional: Start line number (1-indexed).' },
              endLine: { type: 'number', description: 'Optional: End line number.' },
            },
            required: ['messageId'],
          },
        },
      },
      required: ['messages'],
    },
  },
};

export const LIST_MESSAGES_TOOL: LlmTool = {
  type: 'function',
  function: {
    name: 'list_messages',
    description:
      'Get a chronological directory of all messages in this topic (ID, role, and a short snippet). Use this to find relevant message IDs when the recent context is not enough.',
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
};

export const WEB_SEARCH_TOOL: LlmTool = {
  type: 'function',
  function: {
    name: 'web_search',
    description:
      'Search the live web and get ranked results with titles, URLs, dates, and summaries. Supports operators: "exact phrase", site:example.com, -site:example.com, -word, lang:en, after:2025, before:2026.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'The search query (1-128 characters).' },
        count: { type: 'number', description: 'How many results to return (1-10, default 5).' },
      },
      required: ['query'],
    },
  },
};

export const FETCH_URL_TOOL: LlmTool = {
  type: 'function',
  function: {
    name: 'fetch_url',
    description:
      'Fetch a single web page and return its main content as Markdown. Use when a search snippet is not enough.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'The absolute HTTP(S) URL to fetch.' },
      },
      required: ['url'],
    },
  },
};

export interface LlmTool {
  type: 'function' | 'builtin_function';
  function: {
    name: string;
    description?: string;
    parameters?: Record<string, unknown>;
  };
}

interface LlmPayload {
  model: string;
  messages: LlmMessage[];
  temperature?: number;
  stream: boolean;
  stream_options?: { include_usage: boolean };
  tools?: LlmTool[];
  tool_choice?: 'auto' | 'required' | 'none';
  thinking?: { type: 'enabled' | 'disabled' };
  reasoning_effort?: 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  max_tokens?: number;
}

// ── Provider lookup (replaces hardcoded PROVIDERS / MODEL_OVERRIDES) ─────────
export type ProviderId = string;

const MAX_TOOL_LOOP_ITERATIONS = 10;

function resolveProvider(model: ChatModel): LlmProvider {
  const store = useProviderStore.getState();
  const provider = store.getProviderForModel(model);
  if (!provider) throw new Error(`No provider found for model: ${model.id} (providerId: ${model.providerId})`);
  return provider;
}

function resolveModelAndProvider(model: ChatModel): { model: ChatModel; provider: LlmProvider } {
  const store = useProviderStore.getState();
  const availableModels = store.getAvailableModels();
  const byId = store.models.find((m) => m.id === model.id);
  const byApiModelId = byId ? undefined : store.models.find((m) => m.apiModelId === model.apiModelId);
  const fallback = availableModels.at(0);
  const resolvedModel = byId ?? byApiModelId ?? fallback;

  if (resolvedModel && !byId && !byApiModelId) {
    console.warn(
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- defensive against runtime data
      `Model "${model.label ?? model.id ?? model.apiModelId ?? 'unknown'}" not found; falling back to "${resolvedModel.label}".`,
    );
  }

  if (!resolvedModel) {
    throw new Error('No models are available. Add a provider API key in Settings.');
  }

  const provider = store.getProviderForModel(resolvedModel);
  if (!provider) {
    throw new Error(`No provider found for model: ${resolvedModel.id} (providerId: ${resolvedModel.providerId})`);
  }

  return { model: resolvedModel, provider };
}

function buildAuthHeaders(provider: LlmProvider): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const key = getProviderApiKey(provider);
  if (key) {
    headers.Authorization = `Bearer ${key}`;
  }
  return headers;
}

/** Enforce strict user/assistant alternation (for models with enforceAlternatingRoles). */
function filterAlternatingRoles(messages: LlmMessage[]): LlmMessage[] {
  const filtered: LlmMessage[] = [];
  let foundUser = false;
  let lastRole: 'user' | 'assistant' | 'tool' | null = null;

  for (const msg of messages) {
    if (msg.role === 'system') {
      filtered.push(msg);
    } else if (!foundUser && msg.role === 'user') {
      foundUser = true;
      lastRole = 'user';
      filtered.push(msg);
    } else if (foundUser) {
      if (msg.role === lastRole) continue;
      filtered.push(msg);
      if (msg.role === 'user' || msg.role === 'assistant') lastRole = msg.role;
    }
  }

  const firstContent = filtered.find((m) => m.role !== 'system');
  if (!firstContent || firstContent.role !== 'user') {
    throw new Error('Model with enforceAlternatingRoles requires the first non-system message to be from the user.');
  }
  return filtered;
}

// ── Anthropic-format helpers ──────────────────────────────────────────────────

/** Convert internal OpenAI-style tool definitions to Anthropic's schema. */
function toAnthropicTools(
  tools: LlmTool[],
): { name: string; description?: string; input_schema: Record<string, unknown> }[] {
  return tools.map((t) => ({
    name: t.function.name,
    description: t.function.description,
    input_schema: t.function.parameters ?? { type: 'object', properties: {} },
  }));
}

/**
 * Convert messages that contain OpenAI-style tool calls / tool results
 * into the Anthropic content-block format expected by `/anthropic/v1/messages`.
 * Non-system messages that had `role: 'tool'` become `role: 'user'` with a
 * `tool_result` content block; assistant messages with `tool_calls` get their
 * calls expressed as `tool_use` content blocks.
 */
function toAnthropicMessages(messages: LlmMessage[]): { role: 'user' | 'assistant'; content: unknown }[] {
  return messages
    .filter((m) => m.role !== 'system')
    .map((m) => {
      if (m.role === 'tool') {
        return {
          role: 'user' as const,
          content: [
            {
              type: 'tool_result',
              tool_use_id: m.tool_call_id,
              content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
            },
          ],
        };
      }
      if (m.role === 'assistant' && m.tool_calls && m.tool_calls.length > 0) {
        const blocks: unknown[] = [];
        if (m.content) {
          blocks.push({ type: 'text', text: typeof m.content === 'string' ? m.content : JSON.stringify(m.content) });
        }
        for (const tc of m.tool_calls) {
          let input: unknown = {};
          try {
            input = JSON.parse(tc.function.arguments);
          } catch {
            input = {};
          }
          blocks.push({ type: 'tool_use', id: tc.id, name: tc.function.name, input });
        }
        return { role: 'assistant' as const, content: blocks };
      }
      return {
        role: m.role as 'user' | 'assistant',
        content: m.content as string,
      };
    });
}

// ── Message Format Adapters ───────────────────────────────────────────────────
interface ToolCall {
  id: string;
  type: 'function' | 'builtin_function';
  function: { name: string; arguments: string };
}

interface OpenAiStreamChunk {
  id?: string;
  model?: string;
  system_fingerprint?: string;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    prompt_tokens_details?: { cached_tokens?: number };
    completion_tokens_details?: { reasoning_tokens?: number };
  };
  choices?: {
    finish_reason?: string;
    delta?: {
      content?: string;
      reasoning_content?: string;
      reasoning?: string;
      tool_calls?: {
        index?: number;
        id?: string;
        type?: 'function' | 'builtin_function';
        function?: { name?: string; arguments?: string };
      }[];
    };
  }[];
}

interface AnthropicStreamChunk {
  type: string;
  index?: number;
  content_block?: { type: string; id?: string; name?: string };
  delta?: { type: string; text?: string; thinking?: string; partial_json?: string; stop_reason?: string };
  message?: {
    id?: string;
    model?: string;
    usage: { input_tokens: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number };
  };
  usage?: { output_tokens: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number };
}

interface ParsedResponse {
  content: string;
  reasoning: string;
  promptTokens: number;
  completionTokens: number;
  promptTokensDetails?: { cached_tokens?: number; cache_creation_tokens?: number };
  completionTokensDetails?: { reasoning_tokens?: number };
  toolCalls?: ToolCall[];
  finishReason?: string;
  responseId?: string;
  actualModel?: string;
  systemFingerprint?: string;
  cacheCreationTokens?: number;
  cacheReadTokens?: number;
  responsesOutput?: unknown[];
}

interface StreamState {
  accumulated: string;
  reasoning: string;
  promptTokens: number;
  completionTokens: number;
  promptTokensDetails?: { cached_tokens?: number; cache_creation_tokens?: number };
  completionTokensDetails?: { reasoning_tokens?: number };
  toolCalls?: ToolCall[];
  finishReason?: string;
  done: boolean;
  responseId?: string;
  actualModel?: string;
  systemFingerprint?: string;
  cacheCreationTokens?: number;
  cacheReadTokens?: number;
  responsesOutput?: unknown[];
  streamError?: string;
  /** Provider-specific end-of-stream signal (OpenAI [DONE], Anthropic message_stop). */
  sawCompletionMarker?: boolean;
}

interface AnthropicContentBlockText {
  type: 'text';
  text: string;
}

interface AnthropicContentBlockToolUse {
  type: 'tool_use';
  id: string;
  name: string;
  input: unknown;
}

interface AnthropicContentBlockToolResult {
  type: 'tool_result';
  tool_use_id: string;
  content: string;
}

type AnthropicContentBlock = AnthropicContentBlockText | AnthropicContentBlockToolUse | AnthropicContentBlockToolResult;

interface IMessageAdapter {
  buildBody(payload: LlmPayload, stream: boolean): string;
  parseResponse(data: unknown): ParsedResponse;
  handleStreamChunk(
    parsed: unknown,
    state: StreamState,
    onToken?: (t: string) => void,
    onReasoning?: (t: string) => void,
  ): void;
  buildAssistantContextMsg(result: LlmResult, provider: LlmProvider): LlmMessage;
  buildToolResultContextMsg(tc: ToolCall, toolResult: string): LlmMessage;
}

const OpenAiAdapter: IMessageAdapter = {
  buildBody(payload, _stream): string {
    return JSON.stringify(payload);
  },

  parseResponse(data: unknown): ParsedResponse {
    if (typeof data !== 'object' || data === null) {
      throw new Error('OpenAI adapter: expected an object in API response');
    }
    const d = data as {
      id?: string;
      model?: string;
      system_fingerprint?: string;
      choices: {
        finish_reason?: string;
        message?: {
          content?: string | null;
          reasoning_content?: string;
          reasoning?: string;
          tool_calls?: {
            id?: string;
            type?: 'function' | 'builtin_function';
            function: { name: string; arguments: string };
          }[];
        };
      }[];
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        prompt_tokens_details?: { cached_tokens?: number };
        prompt_cache_hit_tokens?: number;
        completion_tokens_details?: { reasoning_tokens?: number };
      };
    };
    if (!Array.isArray(d.choices) || d.choices.length === 0) {
      throw new Error('OpenAI adapter: API response is missing choices array');
    }
    const message = d.choices[0].message;
    const finishReason = d.choices[0].finish_reason;
    const toolCalls = message?.tool_calls?.map((tc, i) => ({
      id: tc.id ?? `call_${i}`,
      type: tc.type ?? 'function',
      function: tc.function,
    }));
    const hasToolCalls = toolCalls !== undefined && toolCalls.length > 0;
    // A reply that only calls tools carries `content: null`; that is valid. Only a
    // reply with neither text nor tool calls is malformed.
    if (!message || (typeof message.content !== 'string' && !hasToolCalls)) {
      throw new Error('OpenAI adapter: API response has unexpected message format');
    }
    const rawContent = typeof message.content === 'string' ? message.content : '';
    const content = hasToolCalls ? rawContent : rawContent.trim();
    const reasoning = (message.reasoning_content ?? message.reasoning ?? '').trim();
    // Some OpenAI-compatible servers omit `usage` on non-streaming replies.
    const usage = d.usage ?? {};
    return {
      content,
      reasoning,
      promptTokens: usage.prompt_tokens ?? 0,
      completionTokens: usage.completion_tokens ?? 0,
      promptTokensDetails:
        usage.prompt_tokens_details ??
        (usage.prompt_cache_hit_tokens != null ? { cached_tokens: usage.prompt_cache_hit_tokens } : undefined),
      completionTokensDetails: usage.completion_tokens_details,
      toolCalls,
      finishReason,
      responseId: d.id,
      actualModel: d.model,
      systemFingerprint: d.system_fingerprint,
    };
  },

  handleStreamChunk(parsed: unknown, state: StreamState, onToken, onReasoning): void {
    const p = parsed as OpenAiStreamChunk;
    if (p.id && !state.responseId) state.responseId = p.id;
    if (p.model && !state.actualModel) state.actualModel = p.model;
    if (p.system_fingerprint && !state.systemFingerprint) state.systemFingerprint = p.system_fingerprint;
    if (p.usage) {
      state.promptTokens = p.usage.prompt_tokens;
      state.completionTokens = p.usage.completion_tokens;
      state.promptTokensDetails = p.usage.prompt_tokens_details;
      state.completionTokensDetails = p.usage.completion_tokens_details;
    }
    const choice = p.choices?.[0];
    if (choice?.finish_reason) state.finishReason = choice.finish_reason;
    const delta = choice?.delta;
    const token = delta?.content ?? '';
    state.accumulated += token;
    if (onToken && token) onToken(token);
    if (delta && (delta.reasoning_content !== undefined || delta.reasoning !== undefined)) {
      const rToken = delta.reasoning_content ?? delta.reasoning ?? '';
      state.reasoning += rToken;
      if (onReasoning && rToken) onReasoning(rToken);
    }
    if (delta?.tool_calls) {
      for (const tc of delta.tool_calls) {
        const idx = tc.index ?? 0;
        if (!state.toolCalls) state.toolCalls = [];
        let existing: ToolCall | undefined = state.toolCalls[idx];
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (!existing) {
          existing = { id: tc.id ?? '', type: tc.type ?? 'function', function: { name: '', arguments: '' } };
          state.toolCalls[idx] = existing;
        }
        if (tc.id) existing.id = tc.id;
        if (tc.type) existing.type = tc.type;
        if (tc.function?.name) existing.function.name += tc.function.name;
        if (tc.function?.arguments) existing.function.arguments += tc.function.arguments;
      }
    }
  },

  buildAssistantContextMsg(result: LlmResult, provider: LlmProvider): LlmMessage {
    return {
      role: 'assistant',
      content: result.content || null,
      reasoning_content:
        result.reasoning ||
        (provider.requiresReasoningFallback ? 'Thinking process hidden or not provided.' : undefined),
      tool_calls: result.toolCalls?.map((tc) => ({ id: tc.id, type: tc.type, function: tc.function })),
    };
  },

  buildToolResultContextMsg(tc: ToolCall, toolResult: string): LlmMessage {
    return { role: 'tool', tool_call_id: tc.id, name: tc.function.name, content: toolResult };
  },
};

const AnthropicAdapter: IMessageAdapter = {
  buildBody(payload, stream): string {
    const anthropicMessages = toAnthropicMessages(payload.messages);
    const mergedSystem = payload.messages
      .filter((m) => m.role === 'system')
      .map((m) => (typeof m.content === 'string' ? m.content : ''))
      .filter(Boolean)
      .join('\n\n');
    return JSON.stringify({
      model: payload.model,
      messages: anthropicMessages,
      system: mergedSystem
        ? [
            {
              type: 'text',
              text: mergedSystem,
              cache_control: { type: 'ephemeral' },
            },
          ]
        : undefined,
      max_tokens: payload.max_tokens ?? 4096,
      temperature: payload.temperature,
      stream,
      ...(payload.thinking && { thinking: payload.thinking }),
      ...(payload.reasoning_effort && { output_config: { effort: payload.reasoning_effort } }),
      ...(payload.tools && payload.tools.length > 0 && { tools: toAnthropicTools(payload.tools) }),
      ...(payload.tool_choice === 'required' && { tool_choice: { type: 'any' } }),
      ...(payload.tool_choice === 'none' && { tool_choice: { type: 'none' } }),
    });
  },

  parseResponse(data: unknown): ParsedResponse {
    if (typeof data !== 'object' || data === null) {
      throw new Error('Anthropic adapter: expected an object in API response');
    }
    const d = data as {
      id?: string;
      model?: string;
      stop_reason?: string;
      content: {
        type: string;
        text?: string;
        thinking?: string;
        id?: string;
        name?: string;
        input?: Record<string, unknown>;
      }[];
      usage: {
        input_tokens: number;
        output_tokens: number;
        cache_creation_input_tokens?: number;
        cache_read_input_tokens?: number;
      };
    };
    if (!Array.isArray(d.content)) {
      throw new Error('Anthropic adapter: API response is missing content array');
    }
    const textBlock = d.content.find((c) => c.type === 'text');
    const thinkingBlock = d.content.find((c) => c.type === 'thinking');
    const toolUseBlocks = d.content.filter((c) => c.type === 'tool_use');
    const toolCalls =
      toolUseBlocks.length > 0
        ? toolUseBlocks.map((b) => ({
            id: b.id ?? '',
            type: 'function' as const,
            function: { name: b.name ?? '', arguments: JSON.stringify(b.input ?? {}) },
          }))
        : undefined;
    const cacheRead = d.usage.cache_read_input_tokens;
    const cacheCreation = d.usage.cache_creation_input_tokens;
    return {
      content: textBlock?.text?.trim() ?? '',
      reasoning: thinkingBlock?.thinking?.trim() ?? '',
      promptTokens: d.usage.input_tokens,
      completionTokens: d.usage.output_tokens,
      promptTokensDetails:
        cacheRead != null || cacheCreation != null
          ? { cached_tokens: cacheRead, cache_creation_tokens: cacheCreation }
          : undefined,
      toolCalls,
      finishReason: d.stop_reason,
      responseId: d.id,
      actualModel: d.model,
      cacheCreationTokens: cacheCreation,
      cacheReadTokens: cacheRead,
    };
  },

  handleStreamChunk(parsed: unknown, state: StreamState, onToken, onReasoning): void {
    const p = parsed as AnthropicStreamChunk;
    const syncCacheDetails = (): void => {
      if (state.cacheReadTokens != null || state.cacheCreationTokens != null) {
        state.promptTokensDetails = {
          cached_tokens: state.cacheReadTokens,
          cache_creation_tokens: state.cacheCreationTokens,
        };
      }
    };
    if (p.type === 'content_block_start') {
      const block = p.content_block;
      if (block?.type === 'tool_use') {
        if (!state.toolCalls) state.toolCalls = [];
        state.toolCalls.push({
          id: block.id ?? '',
          type: 'function',
          function: { name: block.name ?? '', arguments: '' },
        });
      }
    } else if (p.type === 'content_block_delta') {
      const delta = p.delta;
      if (delta?.type === 'text_delta') {
        const token = delta.text ?? '';
        state.accumulated += token;
        if (onToken) onToken(token);
      } else if (delta?.type === 'thinking_delta') {
        const rToken = delta.thinking ?? '';
        state.reasoning += rToken;
        if (onReasoning) onReasoning(rToken);
      } else if (delta?.type === 'input_json_delta') {
        const lastToolCall = state.toolCalls?.[state.toolCalls.length - 1];
        if (lastToolCall) {
          lastToolCall.function.arguments += delta.partial_json ?? '';
        }
      }
    } else if (p.type === 'message_start') {
      state.promptTokens = p.message?.usage.input_tokens ?? 0;
      if (p.message?.id && !state.responseId) state.responseId = p.message.id;
      if (p.message?.model && !state.actualModel) state.actualModel = p.message.model;
      if (p.message?.usage.cache_creation_input_tokens != null)
        state.cacheCreationTokens = p.message.usage.cache_creation_input_tokens;
      if (p.message?.usage.cache_read_input_tokens != null)
        state.cacheReadTokens = p.message.usage.cache_read_input_tokens;
      syncCacheDetails();
    } else if (p.type === 'message_delta') {
      state.completionTokens = p.usage?.output_tokens ?? 0;
      if (p.delta?.stop_reason) state.finishReason = p.delta.stop_reason;
      if (p.usage?.cache_creation_input_tokens != null) state.cacheCreationTokens = p.usage.cache_creation_input_tokens;
      if (p.usage?.cache_read_input_tokens != null) state.cacheReadTokens = p.usage.cache_read_input_tokens;
      syncCacheDetails();
    } else if (p.type === 'message_stop') {
      state.sawCompletionMarker = true;
    }
  },

  buildAssistantContextMsg(result: LlmResult, _provider: LlmProvider): LlmMessage {
    const blocks: AnthropicContentBlock[] = [];
    if (result.content) blocks.push({ type: 'text', text: result.content });
    for (const tc of result.toolCalls ?? []) {
      let input: unknown = {};
      try {
        input = JSON.parse(tc.function.arguments);
      } catch {
        input = {};
      }
      blocks.push({ type: 'tool_use', id: tc.id, name: tc.function.name, input });
    }
    return {
      role: 'assistant',
      content: blocks,
      ...(result.reasoning && { reasoning_content: result.reasoning }),
    };
  },

  buildToolResultContextMsg(tc: ToolCall, toolResult: string): LlmMessage {
    return {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: tc.id, content: toolResult }] as AnthropicContentBlock[],
    };
  },
};

function usesResponsesApi(provider: LlmProvider, model: ChatModel): boolean {
  if (provider.messageFormat !== 'openai') return false;
  if (model.apiModelId === 'gpt-6.1-sol') return true;
  if (model.apiModelId !== 'gpt-6.1-terra') return false;
  try {
    // Compatible gateways may support Chat Completions but not Responses.
    return new URL(provider.baseUrl).origin === 'https://api.openai.com';
  } catch {
    return false;
  }
}

function getRequestUrl(provider: LlmProvider, model: ChatModel): string {
  if (!usesResponsesApi(provider, model)) return provider.baseUrl;
  const url = new URL(provider.baseUrl);
  url.pathname = url.pathname.replace(/\/chat\/completions\/?$/, '/responses');
  return url.toString();
}

function responsesRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function responsesItems(value: unknown): unknown[] {
  return Array.isArray(value) ? (value as unknown[]) : [];
}

function responsesText(value: unknown, type: string): string {
  return responsesItems(value)
    .filter(responsesRecord)
    .filter((part) => part.type === type)
    .map((part) => (typeof part.text === 'string' ? part.text : typeof part.refusal === 'string' ? part.refusal : ''))
    .join('');
}

const ResponsesAdapter: IMessageAdapter = {
  buildBody(payload, stream): string {
    const input: unknown[] = [];
    for (const message of payload.messages) {
      if (message.responsesOutput) {
        input.push(...message.responsesOutput);
        continue;
      }
      if (message.role === 'tool') {
        input.push({ type: 'function_call_output', call_id: message.tool_call_id, output: message.content ?? '' });
        continue;
      }
      if (message.content !== null) {
        const content =
          typeof message.content === 'string'
            ? message.content
            : message.content.map((part) => {
                if (part.type === 'image_url') return { type: 'input_image', image_url: part.image_url.url };
                if (part.type === 'text') return { type: 'input_text', text: part.text };
                throw new Error('Unsupported Responses message content');
              });
        input.push({ role: message.role, content });
      }
      for (const call of message.tool_calls ?? []) {
        input.push({
          type: 'function_call',
          call_id: call.id,
          name: call.function.name,
          arguments: call.function.arguments,
        });
      }
    }
    return JSON.stringify({
      model: payload.model,
      input,
      stream,
      store: false,
      include: ['reasoning.encrypted_content'],
      reasoning: { ...(payload.reasoning_effort && { effort: payload.reasoning_effort }), summary: 'auto' },
      ...(payload.temperature !== undefined && { temperature: payload.temperature }),
      ...(payload.max_tokens !== undefined && { max_output_tokens: payload.max_tokens }),
      ...(payload.tool_choice && { tool_choice: payload.tool_choice }),
      ...(payload.tools && {
        tools: payload.tools.map((tool) => {
          if (tool.type !== 'function') throw new Error('Responses adapter only supports function tools');
          return { type: 'function', ...tool.function, strict: false };
        }),
      }),
    });
  },

  parseResponse(data): ParsedResponse {
    if (!responsesRecord(data) || !Array.isArray(data.output)) throw new Error('Responses API: missing output array');
    if (data.status === 'failed' || data.error) {
      const error =
        responsesRecord(data.error) && typeof data.error.message === 'string' ? data.error.message : 'Response failed';
      throw new Error(`Responses API: ${error}`);
    }
    const output: unknown[] = responsesItems(data.output);
    const items = output.filter(responsesRecord);
    const toolCalls: ToolCall[] = [];
    for (const item of items) {
      if (item.type !== 'function_call') continue;
      if (
        data.status === 'incomplete' ||
        typeof item.call_id !== 'string' ||
        typeof item.name !== 'string' ||
        typeof item.arguments !== 'string'
      ) {
        throw new Error('Responses API: incomplete function call');
      }
      toolCalls.push({ id: item.call_id, type: 'function', function: { name: item.name, arguments: item.arguments } });
    }
    const usage = responsesRecord(data.usage) ? data.usage : {};
    const inputDetails = responsesRecord(usage.input_tokens_details) ? usage.input_tokens_details : {};
    const outputDetails = responsesRecord(usage.output_tokens_details) ? usage.output_tokens_details : {};
    return {
      content: items
        .filter((item) => item.type === 'message')
        .map((item) => responsesText(item.content, 'output_text') || responsesText(item.content, 'refusal'))
        .join(''),
      reasoning: items
        .filter((item) => item.type === 'reasoning')
        .map((item) => responsesText(item.summary, 'summary_text'))
        .join('\n'),
      promptTokens: typeof usage.input_tokens === 'number' ? usage.input_tokens : 0,
      completionTokens: typeof usage.output_tokens === 'number' ? usage.output_tokens : 0,
      promptTokensDetails: {
        cached_tokens: typeof inputDetails.cached_tokens === 'number' ? inputDetails.cached_tokens : 0,
      },
      completionTokensDetails: {
        reasoning_tokens: typeof outputDetails.reasoning_tokens === 'number' ? outputDetails.reasoning_tokens : 0,
      },
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      finishReason: data.status === 'incomplete' ? 'length' : toolCalls.length > 0 ? 'tool_calls' : 'stop',
      responseId: typeof data.id === 'string' ? data.id : undefined,
      actualModel: typeof data.model === 'string' ? data.model : undefined,
      responsesOutput: output,
    };
  },

  handleStreamChunk(data, state, onToken, onReasoning): void {
    if (!responsesRecord(data)) return;
    if (data.type === 'response.output_text.delta' && typeof data.delta === 'string') {
      state.accumulated += data.delta;
      onToken?.(data.delta);
    } else if (data.type === 'response.reasoning_summary_text.delta' && typeof data.delta === 'string') {
      state.reasoning += data.delta;
      onReasoning?.(data.delta);
    } else if (data.type === 'error' || data.type === 'response.failed') {
      const response = responsesRecord(data.response) ? data.response : data;
      const error = responsesRecord(response.error) ? response.error : data;
      state.streamError = typeof error.message === 'string' ? error.message : 'Response failed';
      state.done = true;
    } else if (data.type === 'response.completed' || data.type === 'response.incomplete') {
      try {
        const result = ResponsesAdapter.parseResponse(data.response);
        if (!state.accumulated && result.content) onToken?.(result.content);
        if (!state.reasoning && result.reasoning) onReasoning?.(result.reasoning);
        Object.assign(state, result, { accumulated: result.content, done: true });
      } catch (error) {
        state.streamError = error instanceof Error ? error.message : 'Invalid Responses result';
        state.done = true;
      }
    }
  },

  buildAssistantContextMsg(result, provider): LlmMessage {
    return { ...OpenAiAdapter.buildAssistantContextMsg(result, provider), responsesOutput: result.responsesOutput };
  },

  buildToolResultContextMsg(tc, toolResult): LlmMessage {
    return OpenAiAdapter.buildToolResultContextMsg(tc, toolResult);
  },
};

function getAdapter(provider: LlmProvider, model: ChatModel): IMessageAdapter {
  if (usesResponsesApi(provider, model)) return ResponsesAdapter;
  return provider.messageFormat === 'anthropic' ? AnthropicAdapter : OpenAiAdapter;
}

// ─────────────────────────────────────────────────────────────────────────────

/**
 * Locate the oldest chunk of context that may be dropped.
 *
 * A message and its tool results must move together: removing an assistant
 * message that carries `tool_calls` while leaving the following `tool` messages
 * produces a payload that stricter APIs (DeepSeek) reject outright. The whole
 * group is therefore returned as one unit.
 */
function contentBlockType(value: unknown): unknown {
  return typeof value === 'object' && value !== null ? (value as { type?: unknown }).type : undefined;
}

function isAnthropicToolUseMessage(message: LlmMessage): boolean {
  if (message.role !== 'assistant' || !Array.isArray(message.content)) return false;
  const blocks = message.content as unknown[];
  return blocks.some((block): boolean => contentBlockType(block) === 'tool_use');
}

function isAnthropicToolResultMessage(message: LlmMessage): boolean {
  if (message.role !== 'user' || !Array.isArray(message.content)) return false;
  const blocks = message.content as unknown[];
  return blocks.length > 0 && blocks.every((block): boolean => contentBlockType(block) === 'tool_result');
}

function isToolResultMessage(message: LlmMessage | undefined): boolean {
  return message !== undefined && (message.role === 'tool' || isAnthropicToolResultMessage(message));
}

/** Index of the most recent message the user wrote (tool results in Anthropic format are `user` too). */
function findCurrentQuestionIndex(messages: LlmMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === 'user' && !isAnthropicToolResultMessage(messages[index])) return index;
  }
  return -1;
}

/**
 * The current question (the most recent user message) is never offered. Once
 * everything older is gone, the only thing left to drop is a whole earlier
 * tool round of the running tool loop, and never the last round: the model
 * needs the results it has just been given, and a request must not start with
 * a tool call that answers nothing.
 */
export function findOldestRemovableUnit(
  messages: LlmMessage[],
  maxRemovable: number,
  removedSoFar: number,
): { start: number; count: number } | null {
  const oldest = messages.findIndex((message) => message.role !== 'system');
  if (oldest === -1) return null;

  const questionIndex = findCurrentQuestionIndex(messages);
  const afterQuestion = oldest === questionIndex;
  let start = oldest;
  if (afterQuestion) {
    start = messages.findIndex((message, index) => index > questionIndex && message.role !== 'system');
    if (start === -1) return null;
  }

  const first = messages[start];
  let end = start;
  if (first.role === 'assistant' && ((first.tool_calls?.length ?? 0) > 0 || isAnthropicToolUseMessage(first))) {
    while (isToolResultMessage(messages[end + 1])) {
      end += 1;
    }
  } else if (afterQuestion && isToolResultMessage(first)) {
    // A tool result with no call before it cannot be dropped as a unit.
    return null;
  }

  // After the question, the last round stays.
  if (afterQuestion && !messages.slice(end + 1).some((message) => message.role !== 'system')) return null;

  const removable = messages.slice(start, end + 1).filter((message) => message.role !== 'system').length;
  if (removable === 0) return null;
  if (removedSoFar + removable > maxRemovable) return null;

  return { start, count: end - start + 1 };
}

/** Completion tokens reserved when the model does not set `maxTokensOverride`. */
const DEFAULT_RESERVED_COMPLETION_TOKENS = 4096;

/**
 * Prompt tokens a request may carry: the user's context-size setting, capped by
 * the model's context window, minus room for the reply. The reply reserve is
 * capped at half of that limit, so a small context setting or a large
 * `maxTokensOverride` can never shrink the prompt budget to nothing.
 */
export function computePromptTokenBudget(
  model: Pick<ChatModel, 'contextWindow' | 'maxTokensOverride'>,
  userTokenBudget: number,
): number {
  const limit = Math.min(userTokenBudget, Math.floor(model.contextWindow * 0.9));
  const reservedCompletionTokens = Math.min(
    model.maxTokensOverride ?? DEFAULT_RESERVED_COMPLETION_TOKENS,
    Math.floor(limit / 2),
  );
  // Floor at 1 so a single message always fits, whatever the inputs.
  return Math.max(1, limit - reservedCompletionTokens);
}

function buildPayload(
  model: ChatModel,
  messages: LlmMessage[],
  stream: boolean,
  temperature: number,
  tools?: LlmTool[],
  options?: LlmRequestOptions,
): LlmPayload {
  const { model: resolvedModel, provider: providerConfig } = resolveModelAndProvider(model);
  const filtered = resolvedModel.enforceAlternatingRoles ? filterAlternatingRoles(messages) : messages;
  const auth = useAuthStore.getState();
  const customInstructions = auth.customInstructions.trim();

  const finalMessages = filtered.map((msg) => ({ ...msg }));

  if (options?.includeCustomInstructions !== false && customInstructions) {
    if (finalMessages.length > 0 && finalMessages[0].role === 'system') {
      finalMessages[0] = {
        ...finalMessages[0],
        content: `${customInstructions}\n\n${typeof finalMessages[0].content === 'string' ? finalMessages[0].content : ''}`,
      };
    } else {
      finalMessages.unshift({ role: 'system', content: customInstructions });
    }
  }

  // Safety cap: drop oldest non-system messages until tokens fit within the user's max context budget
  // Also respects the hard model context window (whichever is smaller)
  const tokenBudget = computePromptTokenBudget(resolvedModel, useAuthStore.getState().maxContextTokens);
  // Always keep at least 2 non-system messages (current user query + one prior turn)
  // so the model has conversation context even when the budget is tight.
  // findOldestRemovableUnit additionally never offers the current question.
  const totalNonSystem = finalMessages.filter((m) => m.role !== 'system').length;
  const maxRemovable = Math.max(0, totalNonSystem - 2);
  let removedNonSystem = 0;
  while (finalMessages.length > 1) {
    const { promptTokens } = estimateTokens(finalMessages);
    if (promptTokens <= tokenBudget) break;
    const oldestNonSystemIndex = finalMessages.findIndex((m) => m.role !== 'system');
    if (oldestNonSystemIndex === -1) break; // all system messages — nothing safe to drop
    if (
      usesResponsesApi(providerConfig, resolvedModel) &&
      !finalMessages.slice(oldestNonSystemIndex + 1).some((message) => message.role === 'user')
    )
      break;
    if (removedNonSystem >= maxRemovable) break;

    // Drop the oldest message, or the whole assistant-tool-call group it starts.
    const unit = findOldestRemovableUnit(finalMessages, maxRemovable, removedNonSystem);
    if (!unit) break; // preserve last 2 non-system messages
    finalMessages.splice(unit.start, unit.count);
    removedNonSystem += unit.count;
  }

  const finalTools = [...(tools ?? [])];

  // The composer's Thinking and Effort choices are global and outlive a model
  // switch. They apply only to models that support thinking; a model without it
  // gets just what its own definition sets (`thinkingToggle`, `reasoningEffort`).
  const chatState = useChatStore.getState();
  const chatStoreReasoningEffort = resolvedModel.supportsThinking ? chatState.reasoningEffort : null;
  const effectiveReasoningEffort = resolveReasoningEffort(resolvedModel, chatStoreReasoningEffort);
  const chatStoreThinkingMode = resolvedModel.supportsThinking ? chatState.thinkingMode : null;
  const defaultThinkingMode =
    resolvedModel.thinkingToggle != null ? resolvedModel.thinkingToggle : chatStoreThinkingMode;
  // Forcing a tool call (checklist edits) is incompatible with native-thinking
  // models — DeepSeek rejects `tool_choice: 'required'` while thinking is on, and it
  // defaults to thinking even when no `thinking` field is sent. Disabling thinking
  // must persist for the whole tool loop, or DeepSeek errors that `reasoning_content`
  // was not passed back once a later iteration re-enables thinking.
  const forceToolCall = options?.toolChoice === 'required';
  const disableThinking = options?.disableThinking === true || forceToolCall;
  const usesNativeThinking = resolvedModel.supportsThinking && resolvedModel.reasoningEffort === undefined;
  const resolvedThinkingMode = disableThinking && usesNativeThinking ? 'disabled' : defaultThinkingMode;

  const payloadOverrides = getPayloadOverrides(providerConfig);

  const toolsIncluded = resolvedModel.supportsTools && finalTools.length > 0;

  const payload: LlmPayload = {
    model: resolvedModel.apiModelId,
    messages: finalMessages.map((m) => ({
      role: m.role,
      content: m.content,
      ...(m.role === 'assistant' && m.reasoning_content && { reasoning_content: m.reasoning_content }),
      ...(m.role !== 'assistant' && m.reasoning_content !== undefined && { reasoning_content: m.reasoning_content }),
      ...(m.tool_calls && { tool_calls: m.tool_calls }),
      ...(m.tool_call_id && { tool_call_id: m.tool_call_id }),
      ...(m.name && { name: m.name }),
      ...(m.responsesOutput && { responsesOutput: m.responsesOutput }),
    })),
    stream,
    ...(resolvedModel.supportsTemperature && { temperature }),
    ...(stream && { stream_options: { include_usage: true } }),
    ...(resolvedThinkingMode && { thinking: { type: resolvedThinkingMode } }),
    ...payloadOverrides,
    ...(toolsIncluded && { tools: finalTools }),
    ...(toolsIncluded && options?.toolChoice && { tool_choice: options.toolChoice }),
    ...(resolvedModel.maxTokensOverride != null && { max_tokens: resolvedModel.maxTokensOverride }),
  };

  if (toolsIncluded) {
    if (resolvedModel.apiModelId.startsWith('gpt-6') && !usesResponsesApi(providerConfig, resolvedModel)) {
      payload.reasoning_effort = 'none';
    } else if (effectiveReasoningEffort) {
      payload.reasoning_effort = effectiveReasoningEffort;
    }
  } else if (effectiveReasoningEffort) {
    payload.reasoning_effort = effectiveReasoningEffort;
  }

  return payload;
}

export function filterMessagesForModel(model: ChatModel, messages: LlmMessage[]): LlmMessage[] {
  return model.enforceAlternatingRoles ? filterAlternatingRoles(messages) : messages;
}

export async function generateMinimaxImage(
  prompt: string,
  aspectRatio = '1:1',
  signal?: AbortSignal,
): Promise<{ base64: string }> {
  const url = 'https://api.minimax.io/v1/image_generation';
  const minimaxProvider = useProviderStore.getState().providers.find((p) => p.id === 'builtin-minimax');
  const key = minimaxProvider ? getProviderApiKey(minimaxProvider) : '';

  const payload = {
    model: 'image-01',
    prompt: prompt,
    aspect_ratio: aspectRatio,
    response_format: 'base64',
  };

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal,
  });

  if (!res.ok) {
    const text = await res.text().catch(() => 'Unknown error');
    throw new Error(`Minimax Image Error ${res.status}: ${text}`);
  }

  const data = (await res.json()) as { data: { image_base64: string[] } };
  return { base64: data.data.image_base64[0] };
}

export async function generateMinimaxMusic(
  prompt: string,
  lyrics = '',
  signal?: AbortSignal,
): Promise<{ audioHex: string }> {
  const url = 'https://api.minimax.io/v1/music_generation';
  const minimaxProvider = useProviderStore.getState().providers.find((p) => p.id === 'builtin-minimax');
  const key = minimaxProvider ? getProviderApiKey(minimaxProvider) : '';

  const payload = {
    model: 'music-2.6',
    prompt: prompt,
    lyrics: lyrics,
    audio_setting: {
      sample_rate: 44100,
      bitrate: 256000,
      format: 'mp3',
    },
    output_format: 'hex',
  };

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal,
  });

  if (!res.ok) {
    const text = await res.text().catch(() => 'Unknown error');
    throw new Error(`Minimax Music Error ${res.status}: ${text}`);
  }

  const data = (await res.json()) as {
    base_resp?: { status_code: number; status_msg?: string };
    data?: { audio?: string };
    audio?: string;
  };

  if (data.base_resp?.status_code !== 0) {
    throw new Error(`Minimax API Error: ${String(data.base_resp?.status_msg ?? 'Unknown error')}`);
  }

  const audioHex = data.data?.audio ?? data.audio;

  if (!audioHex) {
    throw new Error(`Minimax Music Error: No audio data found in response. Data: ${JSON.stringify(data)}`);
  }

  return { audioHex };
}

export async function generateMinimaxSpeech(
  text: string,
  voiceId: string,
  signal?: AbortSignal,
): Promise<{ audioHex: string }> {
  const url = 'https://api.minimax.io/v1/t2a_v2';
  const minimaxProvider = useProviderStore.getState().providers.find((p) => p.id === 'builtin-minimax');
  const key = minimaxProvider ? getProviderApiKey(minimaxProvider) : '';

  if (!key) {
    throw new Error('MiniMax API key not configured');
  }

  const payload = {
    model: 'speech-2.8-turbo',
    text,
    stream: false,
    voice_setting: {
      voice_id: voiceId,
      speed: 1,
      vol: 1,
      pitch: 0,
    },
    audio_setting: {
      sample_rate: 32000,
      bitrate: 128000,
      format: 'mp3',
      channel: 1,
    },
  };

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal,
  });

  if (!res.ok) {
    const text = await res.text().catch(() => 'Unknown error');
    throw new Error(`Minimax Speech Error ${res.status}: ${text}`);
  }

  const data = (await res.json()) as {
    base_resp?: { status_code: number; status_msg?: string };
    data?: { audio?: string };
    audio?: string;
  };

  if (data.base_resp?.status_code !== 0) {
    throw new Error(`Minimax Speech API Error: ${String(data.base_resp?.status_msg ?? 'Unknown error')}`);
  }

  const audioHex = data.data?.audio ?? data.audio;

  if (!audioHex) {
    throw new Error(`Minimax Speech Error: No audio data found. Data: ${JSON.stringify(data)}`);
  }

  return { audioHex };
}

// ── Think-tag stream splitter ──────────────────────────────────────────────────
/**
 * Wraps onToken/onReasoning callbacks to intercept inline think tags (e.g. <think>…</think>)
 * streamed as part of regular content. Characters before/between tags go to onToken; characters
 * inside tags go to onReasoning. Handles tags split across chunk boundaries via a lookahead buffer.
 *
 * Usage:
 *   const splitter = new ThinkTagStreamSplitter('<think>', '</think>', onToken, onReasoning);
 *   // replace onToken / onReasoning with:
 *   //   splitter.handleToken   and   undefined (reasoning is routed internally)
 *   // After stream ends, call splitter.flush() to drain any buffered content.
 *   // Then read splitter.contentAccumulated and splitter.reasoningAccumulated for the final split.
 */
export class ThinkTagStreamSplitter {
  private readonly openTag: string;
  private readonly closeTag: string;
  private readonly onContent: (t: string) => void;
  private readonly onReasoning: ((t: string) => void) | undefined;

  private inThinking = false;
  /** Partial-match lookahead buffer — holds characters that might be the start of a tag. */
  private buffer = '';

  contentAccumulated = '';
  reasoningAccumulated = '';

  constructor(openTag: string, closeTag: string, onContent: (t: string) => void, onReasoning?: (t: string) => void) {
    this.openTag = openTag.toLowerCase();
    this.closeTag = closeTag.toLowerCase();
    this.onContent = onContent;
    this.onReasoning = onReasoning;
  }

  /** Feed raw incoming text tokens from the adapter. */
  handleToken(token: string): void {
    // Take the buffer first: processChunk refills it with any new partial tag.
    const text = this.buffer + token;
    this.buffer = '';
    this.processChunk(text);
  }

  /** Call once after the stream ends to flush any remaining buffered characters. */
  flush(): void {
    if (this.buffer) {
      this.emit(this.buffer);
      this.buffer = '';
    }
  }

  // ── internals ──────────────────────────────────────────────────────────────

  private emit(text: string): void {
    if (!text) return;
    if (this.inThinking) {
      this.reasoningAccumulated += text;
      if (this.onReasoning) this.onReasoning(text);
    } else {
      this.contentAccumulated += text;
      this.onContent(text);
    }
  }

  private processChunk(text: string): void {
    let pos = 0;

    while (pos < text.length) {
      // The active tag changes each time one is matched, so resolve it per pass.
      const tag = this.inThinking ? this.closeTag : this.openTag;
      const remaining = text.slice(pos);
      const lowerRemaining = remaining.toLowerCase();

      // Look for an exact match of the active tag
      const matchIdx = lowerRemaining.indexOf(tag);

      if (matchIdx === -1) {
        // Tag not found — but the tail of remaining might be a partial tag prefix.
        const partialLen = this.longestPrefixMatch(lowerRemaining, tag);
        if (partialLen > 0) {
          // Emit everything before the potential partial prefix, then buffer the rest.
          this.emit(remaining.slice(0, remaining.length - partialLen));
          this.buffer = remaining.slice(remaining.length - partialLen);
        } else {
          this.emit(remaining);
        }
        return;
      }

      // Emit content before the tag
      this.emit(remaining.slice(0, matchIdx));
      // Skip past the tag, toggle mode, continue
      pos += matchIdx + tag.length;
      this.inThinking = !this.inThinking;
    }
  }

  /** Returns the length of the longest suffix of `text` that is a prefix of `tag`. */
  private longestPrefixMatch(text: string, tag: string): number {
    for (let len = Math.min(tag.length - 1, text.length); len > 0; len--) {
      if (text.endsWith(tag.slice(0, len))) return len;
    }
    return 0;
  }
}

/**
 * Post-process a completed (non-streaming) response to extract tag-based thinking.
 * Strips all open/close tag pairs from content and concatenates the inner text as reasoning.
 */
function extractThinkTags(content: string, openTag: string, closeTag: string): { content: string; reasoning: string } {
  const open = openTag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const close = closeTag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`${open}([\\s\\S]*?)(?:${close}|$)`, 'gi');
  const reasoningParts: string[] = [];
  const strippedContent = content.replace(regex, (_match, inner: string) => {
    reasoningParts.push(inner.trim());
    return '';
  });
  return {
    content: strippedContent.trim(),
    reasoning: reasoningParts.join('\n\n').trim(),
  };
}

// ── Shared result builder ─────────────────────────────────────────────────────
function buildLlmResult(parsed: ParsedResponse): LlmResult {
  let aiNote: string | null = null;
  let aiNoteAction: 'append' | 'replace' | undefined;
  const toolCalls = parsed.toolCalls;

  if (toolCalls && toolCalls.length > 0) {
    const scratchpadTool = toolCalls.find((tc) => tc.function.name === 'update_scratchpad');
    if (scratchpadTool) {
      try {
        const args = JSON.parse(scratchpadTool.function.arguments) as { content: string; action: 'append' | 'replace' };
        aiNote = args.content;
        aiNoteAction = args.action;
      } catch (e) {
        console.warn('Failed to parse tool call arguments:', e);
      }
    }
  }

  const persistMatch = /<!--\s*persist:\s*([\s\S]*?)\s*-->/i.exec(parsed.content);
  const replaceMatch = /<!--\s*replace:\s*([\s\S]*?)\s*-->/i.exec(parsed.content);

  if (!aiNote) {
    if (replaceMatch) {
      aiNote = replaceMatch[1].trim();
      aiNoteAction = 'replace';
    } else if (persistMatch) {
      aiNote = persistMatch[1].trim();
      aiNoteAction = 'append';
    }
  } else if (persistMatch || replaceMatch) {
    console.warn('[buildLlmResult] Scratchpad updated via native tool call; HTML comment fallback was ignored.');
  }

  const strippedContent = parsed.content
    .replace(/<!--\s*persist:\s*[\s\S]*?\s*-->/gi, '')
    .replace(/<!--\s*replace:\s*[\s\S]*?(-->|$)/gi, '')
    .trim();

  return {
    content: strippedContent,
    rawContent: parsed.content,
    promptTokens: parsed.promptTokens,
    completionTokens: parsed.completionTokens,
    promptTokensDetails: parsed.promptTokensDetails,
    completionTokensDetails: parsed.completionTokensDetails,
    reasoning: parsed.reasoning.trim(),
    aiNote,
    aiNoteAction,
    toolCalls,
    searchCount: toolCalls?.filter((tc) => tc.function.name === 'web_search').length ?? 0, // toolCalls may be undefined
    finishReason: parsed.finishReason,
    responseId: parsed.responseId,
    actualModel: parsed.actualModel,
    systemFingerprint: parsed.systemFingerprint,
    cacheCreationTokens: parsed.cacheCreationTokens,
    cacheReadTokens: parsed.cacheReadTokens,
    responsesOutput: parsed.responsesOutput,
  };
}

function throwIfRequestAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new DOMException('Request aborted', 'AbortError');
}

export async function askLlm(
  model: ChatModel,
  temperature: number,
  messages: LlmMessage[],
  tools?: LlmTool[],
  signal?: AbortSignal,
  options?: LlmRequestOptions,
): Promise<LlmResult> {
  throwIfRequestAborted(signal);
  const { provider: providerConfig, model: resolvedModel } = resolveModelAndProvider(model);
  const payload = buildPayload(model, messages, false, temperature, tools, options);
  const adapter = getAdapter(providerConfig, resolvedModel);

  const res = await fetch(getRequestUrl(providerConfig, resolvedModel), {
    method: 'POST',
    headers: buildAuthHeaders(providerConfig),
    body: adapter.buildBody(payload, false),
    signal,
  });

  if (!res.ok) {
    const text = await res.text().catch(() => 'Unknown error');
    throw new Error(`LLM Error ${res.status}: ${text}`);
  }

  const parsed = adapter.parseResponse(await res.json());
  throwIfRequestAborted(signal);

  const parseMode = resolvedModel.thinkingParseMode ?? 'api-native';
  if (parseMode === 'tag-based') {
    const open = resolvedModel.thinkingOpenTag ?? '<think>';
    const close = resolvedModel.thinkingCloseTag ?? '</think>';
    const extracted = extractThinkTags(parsed.content, open, close);
    parsed.content = extracted.content;
    parsed.reasoning = extracted.reasoning;
  } else if (parseMode === 'none') {
    parsed.reasoning = '';
  }

  return buildLlmResult(parsed);
}
export async function askLlmStream(
  model: ChatModel,
  temperature: number,
  messages: LlmMessage[],
  onToken?: (token: string) => void,
  onReasoning?: (token: string) => void,
  tools?: LlmTool[],
  signal?: AbortSignal,
  options?: LlmRequestOptions,
): Promise<LlmResult> {
  throwIfRequestAborted(signal);
  const { provider: providerConfig, model: resolvedModel } = resolveModelAndProvider(model);
  const payload = buildPayload(model, messages, true, temperature, tools, options);
  const adapter = getAdapter(providerConfig, resolvedModel);

  const res = await fetch(getRequestUrl(providerConfig, resolvedModel), {
    method: 'POST',
    headers: buildAuthHeaders(providerConfig),
    body: adapter.buildBody(payload, true),
    signal,
  });

  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => 'Unknown error');
    throw new Error(`LLM Error ${res.status}: ${text}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');

  // Set up think-tag splitting for tag-based mode
  const parseMode = resolvedModel.thinkingParseMode ?? 'api-native';
  let splitter: ThinkTagStreamSplitter | null = null;
  let activeOnToken = onToken;
  let activeOnReasoning = onReasoning;

  if (parseMode === 'tag-based' && onToken) {
    const open = resolvedModel.thinkingOpenTag ?? '<think>';
    const close = resolvedModel.thinkingCloseTag ?? '</think>';
    const streamSplitter = new ThinkTagStreamSplitter(open, close, onToken, onReasoning);
    splitter = streamSplitter;
    // Route all raw tokens through the splitter; it calls onToken/onReasoning internally.
    activeOnToken = (t: string): void => streamSplitter.handleToken(t);
    activeOnReasoning = undefined; // splitter handles routing
  } else if (parseMode === 'none') {
    activeOnReasoning = undefined;
  }

  const state: StreamState = { accumulated: '', reasoning: '', promptTokens: 0, completionTokens: 0, done: false };

  // Buffer for partial SSE lines that may be split across reader chunks
  let lineBuffer = '';

  const onAbort = (): void => {
    reader.cancel().catch((err) => {
      console.warn('Reader cancel failed:', err);
    });
  };
  signal?.addEventListener('abort', onAbort);
  if (signal?.aborted) onAbort();

  const consumeChunk = (chunk: string): void => {
    // Prepend any partial line from the previous chunk
    const lines = (lineBuffer + chunk).split('\n');
    // The last element may be incomplete; save it for the next chunk
    lineBuffer = lines.pop() ?? '';

    // Prevent unbounded growth from a stream that never emits newlines
    if (lineBuffer.length > MAX_LINE_BUFFER) {
      console.warn('[llmService] Line buffer exceeded 1 MB — flushing and resetting');
      lineBuffer = '';
    }

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data: ')) continue;
      const json = trimmed.slice(6);
      if (json === '[DONE]') {
        state.done = true;
        state.sawCompletionMarker = true;
        break;
      }
      try {
        adapter.handleStreamChunk(JSON.parse(json) as unknown, state, activeOnToken, activeOnReasoning);
      } catch (e) {
        console.warn('Invalid stream chunk:', trimmed.slice(0, 80), e);
      }
    }
  };

  try {
    while (!state.done) {
      if (signal?.aborted) break;
      const { done: readerDone, value } = await reader.read();
      if (readerDone) break;
      if (signal?.aborted) break;

      // Decode incrementally so multibyte characters split across network
      // reads are reassembled instead of becoming replacement characters.
      consumeChunk(decoder.decode(value, { stream: true }));
      if (signal?.aborted) break;
    }
    if (!state.done && !signal?.aborted) {
      const remaining = decoder.decode();
      if (remaining) consumeChunk(remaining);
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
    reader.releaseLock();
  }

  // reader.cancel() can resolve a pending read as EOF rather than reject it.
  // Cancellation must not turn the accumulated partial text into a success.
  throwIfRequestAborted(signal);
  if (state.streamError) throw new Error(`Responses API: ${state.streamError}`);
  if (usesResponsesApi(providerConfig, resolvedModel) && !state.responsesOutput && !signal?.aborted) {
    throw new Error('Responses API: stream ended before a complete response');
  }
  if (
    !usesResponsesApi(providerConfig, resolvedModel) &&
    !state.finishReason &&
    !state.sawCompletionMarker &&
    !signal?.aborted
  ) {
    throw new Error('Stream ended before the provider signalled completion');
  }

  // Flush any buffered partial-tag characters and reconcile split state with stream state
  if (splitter) {
    splitter.flush();
    // The adapter accumulated raw text (including tags) in state.accumulated.
    // Replace with the splitter's clean content/reasoning split.
    state.accumulated = splitter.contentAccumulated;
    state.reasoning = splitter.reasoningAccumulated;
  } else if (parseMode === 'none') {
    state.reasoning = '';
  }

  // Fallback to estimation if usage was not provided in the stream
  if (state.promptTokens === 0 && state.completionTokens === 0) {
    const estimated = estimateStreamedTokens(model, messages, state.accumulated);
    state.promptTokens = estimated.promptTokens;
    state.completionTokens = estimated.completionTokens;
  }

  return buildLlmResult({
    content: state.accumulated,
    reasoning: state.reasoning,
    promptTokens: state.promptTokens,
    completionTokens: state.completionTokens,
    promptTokensDetails: state.promptTokensDetails,
    completionTokensDetails: state.completionTokensDetails,
    toolCalls: state.toolCalls,
    finishReason: state.finishReason,
    responseId: state.responseId,
    actualModel: state.actualModel,
    systemFingerprint: state.systemFingerprint,
    cacheCreationTokens: state.cacheCreationTokens,
    cacheReadTokens: state.cacheReadTokens,
    responsesOutput: state.responsesOutput,
  });
}

export interface OrchestrateResult {
  finalContent: string;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalCachedTokens: number;
  totalCacheCreationTokens: number;
  totalSearchCount: number;
  lastResult: LlmResult;
  toolLoopTrace: ToolLoopIteration[];
}

export async function orchestrateLlmLoop(
  model: ChatModel,
  temperature: number,
  messages: LlmMessage[],
  onToken?: (token: string) => void,
  onReasoning?: (token: string) => void,
  onScratchpadUpdate?: (content: string, action: 'append' | 'replace') => Promise<void>,
  onExecuteTool?: (toolName: string, args: string, iteration: number) => Promise<string>,
  onToolLog?: (log: string) => void,
  tools: LlmTool[] = [SCRATCHPAD_TOOL],
  signal?: AbortSignal,
  options?: LlmRequestOptions,
  cacheToolResults = true,
): Promise<OrchestrateResult> {
  const { model: resolvedModel } = resolveModelAndProvider(model);
  const llmContext = [...messages];
  let loopCount = 0;
  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;
  let totalCachedTokens = 0;
  let totalCacheCreationTokens = 0;
  let totalSearchCount = 0;
  let finalContent = '';
  let lastResult: LlmResult | null = null;
  let exhaustedWithPendingToolCalls = false;
  const toolLoopTrace: ToolLoopIteration[] = [];

  while (loopCount < MAX_TOOL_LOOP_ITERATIONS) {
    throwIfRequestAborted(signal);
    loopCount++;
    // Cache tool results within a single iteration to avoid calling the same tool twice
    // in one round-trip. A fresh cache each iteration ensures state changes between
    // iterations are not masked by a stale result.
    const toolResultCache = new Map<string, string>();
    // Force tool choice only on the first iteration; subsequent turns fall back to
    // auto so the model can conclude with a plain text summary once it is done.
    const iterationOptions =
      loopCount === 1 ? options : options?.toolChoice ? { ...options, toolChoice: undefined } : options;
    const result = resolvedModel.streaming
      ? await askLlmStream(
          resolvedModel,
          temperature,
          llmContext,
          onToken,
          onReasoning,
          tools,
          signal,
          iterationOptions,
        )
      : await askLlm(resolvedModel, temperature, llmContext, tools, signal, iterationOptions);
    throwIfRequestAborted(signal);

    if (!resolvedModel.streaming && result.reasoning && onReasoning) {
      onReasoning(result.reasoning);
    }
    throwIfRequestAborted(signal);

    lastResult = result;
    totalPromptTokens += result.promptTokens;
    totalCompletionTokens += result.completionTokens;
    totalCachedTokens += result.promptTokensDetails?.cached_tokens ?? result.cacheReadTokens ?? 0;
    totalCacheCreationTokens += result.promptTokensDetails?.cache_creation_tokens ?? result.cacheCreationTokens ?? 0;
    totalSearchCount += result.searchCount;

    if (loopCount === 1) {
      finalContent = result.content;
    } else if (result.content) {
      finalContent = finalContent ? `${finalContent}\n\n${result.content}` : result.content;
    } // Process AI Note (Scratchpad)
    if (result.aiNote && onScratchpadUpdate) {
      // Native scratchpad calls are executed individually in the tool dispatch
      // loop below. Only the legacy HTML-comment fallback is applied here.
      const isNativeToolCall = result.toolCalls?.some((tc) => tc.function.name === 'update_scratchpad');
      if (!isNativeToolCall) {
        if (onToolLog) {
          onToolLog(
            `\n\n**Executing Tool**: \`update_scratchpad\` *(via fallback syntax)*\n> \`\`\`json\n> ${JSON.stringify({ content: result.aiNote, action: result.aiNoteAction ?? 'append' }, null, 2).replace(/\n/g, '\n> ')}\n> \`\`\`\n`,
          );
        }
        await onScratchpadUpdate(result.aiNote, result.aiNoteAction ?? 'append');
        throwIfRequestAborted(signal);
      }
    }

    // Handle Tool Calls Loop
    if (result.toolCalls && result.toolCalls.length > 0) {
      const providerConfig = resolveProvider(resolvedModel);
      const adapter = getAdapter(providerConfig, resolvedModel);

      // Streaming providers occasionally omit ids. A tool result without an id
      // cannot be paired with its call, which stricter APIs reject.
      result.toolCalls.forEach((toolCall, index): void => {
        if (!toolCall.id) toolCall.id = `call_${loopCount}_${index}`;
      });

      // Add assistant tool calls to context
      llmContext.push(adapter.buildAssistantContextMsg(result, providerConfig));

      // Collect tool results for this iteration's trace
      const iterationToolResults: ToolLoopIteration['toolResults'] = [];

      // Add tool results to context
      for (const tc of result.toolCalls) {
        // Cancellation must stop not-yet-started tools in the same batch.
        throwIfRequestAborted(signal);

        const isScratchpad = tc.function.name === 'update_scratchpad';
        let toolResult = '';

        if (onToolLog) {
          onToolLog(
            `\n\n**Executing Tool**: \`${tc.function.name}\`\n> \`\`\`json\n> ${tc.function.arguments}\n> \`\`\`\n`,
          );
        }

        if (isScratchpad) {
          if (!onScratchpadUpdate) {
            toolResult = 'Error: Scratchpad handler is unavailable.';
          } else {
            try {
              const parsed: unknown = JSON.parse(tc.function.arguments);
              if (typeof parsed !== 'object' || parsed === null) {
                throw new Error('Arguments must be an object.');
              }
              const { content, action } = parsed as { content?: unknown; action?: unknown };
              if (typeof content !== 'string' || content.trim().length === 0) {
                throw new Error('Content must be a non-empty string.');
              }
              if (action !== 'append' && action !== 'replace') {
                throw new Error('Action must be "append" or "replace".');
              }
              await onScratchpadUpdate(content, action);
              toolResult = 'Updated.';
            } catch (e) {
              throwIfRequestAborted(signal);
              if (e instanceof Error && e.name === 'AbortError') throw e;
              toolResult = `Error updating scratchpad: ${e instanceof Error ? e.message : String(e)}`;
            }
          }
        } else if (onExecuteTool) {
          const cacheKey = `${tc.function.name}:${tc.function.arguments}`;
          const cached = cacheToolResults ? toolResultCache.get(cacheKey) : undefined;
          if (cached !== undefined) {
            toolResult = cached;
          } else {
            try {
              toolResult = await onExecuteTool(tc.function.name, tc.function.arguments, loopCount);
              if (cacheToolResults) toolResultCache.set(cacheKey, toolResult);
            } catch (e) {
              throwIfRequestAborted(signal);
              if (e instanceof Error && e.name === 'AbortError') throw e;
              toolResult = `Error executing tool: ${e instanceof Error ? e.message : String(e)}`;
            }
          }
        } else {
          toolResult = 'Error: Tool handler is unavailable.';
        }

        throwIfRequestAborted(signal);
        // Cap tool result size to prevent tool output from crowding out conversation context
        const TOOL_RESULT_CHAR_LIMIT = 8000;
        if (toolResult.length > TOOL_RESULT_CHAR_LIMIT) {
          toolResult =
            toolResult.slice(0, TOOL_RESULT_CHAR_LIMIT) +
            `\n\n[TRUNCATED: result exceeded ${TOOL_RESULT_CHAR_LIMIT} chars]`;
        }

        if (onToolLog) {
          const summary =
            toolResult.length > TOOL_RESULT_PREVIEW_LIMIT
              ? toolResult.slice(0, TOOL_RESULT_PREVIEW_LIMIT) + '... *(display truncated — full content sent to LLM)*'
              : toolResult;
          onToolLog(`**Tool Result**: \`${tc.function.name}\`\n> ${summary.replace(/\n/g, '\n> ')}\n\n`);
        }

        iterationToolResults.push({ toolCallId: tc.id, toolName: tc.function.name, result: toolResult });
        llmContext.push(adapter.buildToolResultContextMsg(tc, toolResult));
      }

      toolLoopTrace.push({
        iteration: loopCount,
        llmResponse: {
          content: result.content,
          reasoning: result.reasoning,
          toolCalls: result.toolCalls,
          finishReason: result.finishReason,
        },
        toolResults: iterationToolResults,
      });

      // If we've hit the iteration cap, break out to avoid an infinite loop.
      // The fallback below will fire a final tool-free call so the model can
      // synthesise a text answer from all the context accumulated so far.
      if (loopCount >= MAX_TOOL_LOOP_ITERATIONS) {
        exhaustedWithPendingToolCalls = true;
        break;
      }

      continue;
    }
    break;
  }

  // ── Forced final call ────────────────────────────────────────────────────────
  // If the loop exhausted its budget with pending tool calls, make one more
  // tool-free request so partial text is not presented as a completed answer.
  if (exhaustedWithPendingToolCalls) {
    throwIfRequestAborted(signal);
    console.warn('[orchestrateLlmLoop] Loop exhausted with pending tools — firing forced final call without tools.');
    const finalResult = resolvedModel.streaming
      ? await askLlmStream(resolvedModel, temperature, llmContext, onToken, onReasoning, undefined, signal, options)
      : await askLlm(resolvedModel, temperature, llmContext, undefined, signal, options);
    throwIfRequestAborted(signal);

    if (!resolvedModel.streaming && finalResult.reasoning && onReasoning) {
      onReasoning(finalResult.reasoning);
    }

    totalPromptTokens += finalResult.promptTokens;
    totalCompletionTokens += finalResult.completionTokens;
    totalCachedTokens += finalResult.promptTokensDetails?.cached_tokens ?? finalResult.cacheReadTokens ?? 0;
    totalCacheCreationTokens +=
      finalResult.promptTokensDetails?.cache_creation_tokens ?? finalResult.cacheCreationTokens ?? 0;
    totalSearchCount += finalResult.searchCount;
    finalContent = finalResult.content;
    lastResult = finalResult;
  }

  throwIfRequestAborted(signal);
  if (!lastResult) throw new Error('No result from LLM');

  return {
    finalContent,
    totalPromptTokens,
    totalCompletionTokens,
    totalCachedTokens,
    totalCacheCreationTokens,
    totalSearchCount,
    lastResult,
    toolLoopTrace,
  };
}

export function estimateStreamedTokens(
  model: ChatModel,
  messages: LlmMessage[],
  response: string,
): Pick<LlmResult, 'promptTokens' | 'completionTokens'> & { costUsd: number } {
  const { promptTokens, completionTokens } = estimateTokens(messages, response);
  const costUsd = calculateCostUSD(model, promptTokens, completionTokens);
  return { promptTokens, completionTokens, costUsd };
}

interface MoonshotBalanceResponse {
  status: boolean;
  data: {
    available_balance: number;
    voucher_balance: number;
    cash_balance: number;
  };
}

export async function getMoonshotBalance(): Promise<{ available_balance: number } | null> {
  const moonshotProvider = useProviderStore.getState().providers.find((p) => p.id === 'builtin-moonshot');
  const key = moonshotProvider ? getProviderApiKey(moonshotProvider) : '';
  if (!key) return null;

  try {
    const res = await fetch('https://api.moonshot.ai/v1/users/me/balance', {
      headers: {
        Authorization: `Bearer ${key}`,
      },
    });

    if (!res.ok) return null;
    const data = (await res.json()) as MoonshotBalanceResponse;
    if (data.status) {
      return data.data;
    }
    return null;
  } catch (e) {
    console.error('Failed to fetch Moonshot balance:', e);
    return null;
  }
}

interface DeepSeekBalanceResponse {
  is_available: boolean;
  balance_infos: {
    currency: string;
    total_balance: string;
    granted_balance: string;
    topped_up_balance: string;
  }[];
}

export async function getDeepSeekBalance(): Promise<{ balance: number; currency: string } | null> {
  const deepseekProvider = useProviderStore.getState().providers.find((p) => p.id === 'builtin-deepseek');
  const key = deepseekProvider ? getProviderApiKey(deepseekProvider) : '';
  if (!key) return null;

  try {
    const res = await fetch('https://api.deepseek.com/user/balance', {
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: 'application/json',
      },
    });

    if (!res.ok) return null;
    const data = (await res.json()) as DeepSeekBalanceResponse;
    if (data.is_available && data.balance_infos.length > 0) {
      const info = data.balance_infos[0];
      return {
        balance: parseFloat(info.total_balance),
        currency: info.currency,
      };
    }
    return null;
  } catch (e) {
    if (process.env.NODE_ENV === 'development') {
      console.error('Failed to fetch DeepSeek balance:', e);
    }
    return null;
  }
}
