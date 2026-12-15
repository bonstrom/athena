import { calculateCostUSD, getProviderFormatForModel, getRecordedPeakMultiplier } from '../components/ModelSelector';
import type { ChatModel } from '../components/ModelSelector';
import { askLlmStream } from './llmService';
import type { LlmMessage } from './llmService';
import { trackOperationFailure, trackOperationUsage } from './usageTrackingService';

export const MERMAID_GENERATION_TEMPERATURE = 0.2;

export const MERMAID_SYSTEM_PROMPT = `You write Mermaid diagram definitions.
Reply with exactly one complete Mermaid definition inside a single \`\`\`mermaid fenced code block, and nothing else: no explanation before or after it.
When you are given a current definition, apply the requested change to it and return the whole updated definition, keeping everything the request does not ask to change.
The definition must be valid for Mermaid 12. Quote node labels that contain special characters.`;

export interface GenerateMermaidOptions {
  model: ChatModel;
  instruction: string;
  /** The diagram as it is now; blank means "start from scratch". */
  currentDefinition: string;
  /** Used as the analytics record's `topicId`: operation analytics never join it to topics. */
  diagramId: string;
  onToken?: (token: string) => void;
  signal?: AbortSignal;
}

/** The messages sent for one single-shot request: no history, only the instruction and the current definition. */
export function buildMermaidMessages(instruction: string, currentDefinition: string): LlmMessage[] {
  const current = currentDefinition.trim();
  const user = current
    ? `Current definition:\n\n\`\`\`mermaid\n${current}\n\`\`\`\n\nRequested change:\n${instruction.trim()}`
    : `Create a Mermaid diagram:\n${instruction.trim()}`;
  return [
    { role: 'system', content: MERMAID_SYSTEM_PROMPT },
    { role: 'user', content: user },
  ];
}

/**
 * The definition in a model reply: the first ```mermaid fenced block, else the
 * whole reply with any generic fence removed. Trimmed.
 */
export function extractMermaidDefinition(reply: string): string {
  const mermaidBlock = /^[ \t]*(`{3,}|~{3,})[ \t]*mermaid[^\n]*\n([\s\S]*?)\n?[ \t]*\1[ \t]*$/im.exec(reply);
  if (mermaidBlock) return mermaidBlock[2].trim();
  const trimmed = reply.trim();
  const genericFence = /^(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\n?\1$/.exec(trimmed);
  return (genericFence ? genericFence[2] : trimmed).trim();
}

/** Asks the model for a new or changed diagram and returns the new definition. */
export async function generateMermaidDiagram({
  model,
  instruction,
  currentDefinition,
  diagramId,
  onToken,
  signal,
}: GenerateMermaidOptions): Promise<string> {
  const startedAt = Date.now();
  const result = await trackOperationFailure(
    { topicId: diagramId, operationType: 'mermaid_generate', model },
    askLlmStream(
      model,
      MERMAID_GENERATION_TEMPERATURE,
      buildMermaidMessages(instruction, currentDefinition),
      onToken,
      undefined,
      undefined,
      signal,
      { includeCustomInstructions: false },
    ),
  );

  const peakMultiplier = getRecordedPeakMultiplier(model);
  void trackOperationUsage({
    topicId: diagramId,
    operationType: 'mermaid_generate',
    model,
    promptTokens: result.promptTokens,
    completionTokens: result.completionTokens,
    cachedTokens: result.promptTokensDetails?.cached_tokens ?? 0,
    cacheCreationTokens: result.promptTokensDetails?.cache_creation_tokens ?? 0,
    totalCost: calculateCostUSD(
      model,
      result.promptTokens,
      result.completionTokens,
      result.promptTokensDetails,
      peakMultiplier,
      getProviderFormatForModel(model),
    ),
    latencyMs: Date.now() - startedAt,
    peakMultiplier,
  });

  const definition = extractMermaidDefinition(result.content);
  if (!definition) throw new Error('The model returned an empty diagram. Try rephrasing the request.');
  return definition;
}
