import { encode } from 'gpt-tokenizer';
import { LlmMessage } from './llmService';

const promptCache = new Map<string, number>();

/** Clears the internal token cache. Intended for use in tests only. */
export function clearTokenCacheForTesting(): void {
  promptCache.clear();
}

export function estimateTokens(
  messages: LlmMessage[],
  reply?: string,
): {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
} {
  // Tool traffic is part of the prompt: a tool loop's calls and results are
  // often most of what is sent, so they must count towards the context budget.
  const partToString = (part: unknown): string => {
    if (typeof part !== 'object' || part === null) return '';
    const { type, text, content, input } = part as {
      type?: unknown;
      text?: unknown;
      content?: unknown;
      input?: unknown;
    };
    if (type === 'text') return typeof text === 'string' ? text : '';
    if (type === 'tool_result') return typeof content === 'string' ? content : JSON.stringify(content ?? '');
    if (type === 'tool_use') return JSON.stringify(input ?? {});
    return '';
  };

  const contentToString = (content: LlmMessage['content']): string => {
    if (content === null) return '';
    if (typeof content === 'string') return content;
    return (content as unknown[])
      .map(partToString)
      .filter((text) => text !== '')
      .join(' ');
  };

  const messageToString = (m: LlmMessage): string => {
    const toolCalls = (m.tool_calls ?? []).map((call) => `${call.function.name} ${call.function.arguments}`).join(' ');
    return [contentToString(m.content), toolCalls].filter((text) => text !== '').join(' ');
  };

  const promptKey = messages.map((m) => `${m.role}:${messageToString(m)}:${m.reasoning_content ?? ''}`).join('|');
  let promptTokens = promptCache.get(promptKey);
  if (promptTokens === undefined) {
    const prompt = messages
      .map((m) => `${m.role}: ${messageToString(m)}${m.reasoning_content ? `\nreasoning: ${m.reasoning_content}` : ''}`)
      .join('\n');
    promptTokens = encode(prompt).length;

    // Limit cache size to 100 entries (LRU: evict least-recently-used first)
    if (promptCache.size >= 100) {
      const firstKey = promptCache.keys().next().value;
      if (firstKey !== undefined) promptCache.delete(firstKey);
    }
    promptCache.set(promptKey, promptTokens);
  } else {
    // Refresh LRU position: remove and re-insert to mark as recently used
    promptCache.delete(promptKey);
    promptCache.set(promptKey, promptTokens);
  }
  const completionTokens = reply ? encode(reply).length : 0;

  return {
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
  };
}
