import type { LlmMessage, LlmRequestOptions, LlmResult, LlmTool } from '../llmService';
import type { OperationUsageInput } from '../usageTrackingService';
import type { ChatModel } from '../../components/ModelSelector';
import { createUserChatModel } from '../../testUtils';
import {
  buildMermaidMessages,
  extractMermaidDefinition,
  generateMermaidDiagram,
  MERMAID_GENERATION_TEMPERATURE,
  MERMAID_SYSTEM_PROMPT,
} from '../mermaidAi';

type AskLlmStreamArgs = [
  ChatModel,
  number,
  LlmMessage[],
  ((token: string) => void) | undefined,
  ((token: string) => void) | undefined,
  LlmTool[] | undefined,
  AbortSignal | undefined,
  LlmRequestOptions | undefined,
];

const mockAskLlmStream = jest.fn<Promise<LlmResult>, AskLlmStreamArgs>();
const mockTrackUsage = jest.fn<Promise<void>, [OperationUsageInput]>();
const mockTrackFailure = jest.fn<undefined, [OperationUsageInput]>();

jest.mock('../llmService', () => ({
  askLlmStream: (...args: AskLlmStreamArgs): Promise<LlmResult> => mockAskLlmStream(...args),
}));

jest.mock('../usageTrackingService', () => ({
  trackOperationUsage: (input: OperationUsageInput): Promise<void> => mockTrackUsage(input),
  // Same contract as the real helper: record a failure, then rethrow.
  trackOperationFailure: async <T>(input: OperationUsageInput, request: Promise<T>): Promise<T> => {
    try {
      return await request;
    } catch (error) {
      mockTrackFailure(input);
      throw error;
    }
  },
}));

jest.mock('../../components/ModelSelector', () => ({
  calculateCostUSD: (): number => 0.0042,
  getProviderFormatForModel: (): string => 'openai',
  getRecordedPeakMultiplier: (): number => 1,
}));

const model = createUserChatModel({ id: 'm1', apiModelId: 'api-m1', providerId: 'p1' });

function result(content: string): LlmResult {
  return {
    content,
    rawContent: content,
    promptTokens: 120,
    completionTokens: 40,
    promptTokensDetails: { cached_tokens: 10, cache_creation_tokens: 5 },
    searchCount: 0,
  };
}

describe('buildMermaidMessages', () => {
  it('asks for a new diagram when there is no current definition', () => {
    const messages = buildMermaidMessages('  A login flow ', '  \n ');

    expect(messages).toEqual([
      { role: 'system', content: MERMAID_SYSTEM_PROMPT },
      { role: 'user', content: 'Create a Mermaid diagram:\nA login flow' },
    ]);
  });

  it('sends the current definition with the requested change', () => {
    const messages = buildMermaidMessages('Add a logout step', 'graph TD\n  A --> B\n');

    expect(messages).toHaveLength(2);
    expect(messages[1]).toEqual({
      role: 'user',
      content: 'Current definition:\n\n```mermaid\ngraph TD\n  A --> B\n```\n\nRequested change:\nAdd a logout step',
    });
  });
});

describe('extractMermaidDefinition', () => {
  it('takes the first mermaid block out of surrounding prose', () => {
    expect(extractMermaidDefinition('Sure:\n\n```mermaid\ngraph TD\n  A --> B\n```\n\n```mermaid\ngraph LR\n```')).toBe(
      'graph TD\n  A --> B',
    );
  });

  it('accepts a tilde fence and a fence with extra info', () => {
    expect(extractMermaidDefinition('~~~mermaid title\nflowchart LR\n  A\n~~~')).toBe('flowchart LR\n  A');
  });

  it('removes a generic fence around the whole reply', () => {
    expect(extractMermaidDefinition('\n```\nsequenceDiagram\n  A->>B: hi\n```\n')).toBe('sequenceDiagram\n  A->>B: hi');
  });

  it('uses a bare reply as it is, trimmed', () => {
    expect(extractMermaidDefinition('  graph TD\n  A --> B  \n')).toBe('graph TD\n  A --> B');
  });

  it('returns an empty string for an empty block', () => {
    expect(extractMermaidDefinition('```mermaid\n\n```')).toBe('');
  });
});

describe('generateMermaidDiagram', () => {
  it('streams a single-shot request and returns the extracted definition', async () => {
    mockAskLlmStream.mockImplementation((_model, _temperature, _messages, onToken): Promise<LlmResult> => {
      onToken?.('```mermaid\n');
      onToken?.('graph TD\n  A --> B\n```');
      return Promise.resolve(result('```mermaid\ngraph TD\n  A --> B\n```'));
    });
    mockTrackUsage.mockResolvedValue(undefined);
    const tokens: string[] = [];
    const controller = new AbortController();

    const definition = await generateMermaidDiagram({
      model,
      instruction: 'Two boxes',
      currentDefinition: '',
      diagramId: 'diagram-1',
      onToken: (token) => tokens.push(token),
      signal: controller.signal,
    });

    expect(definition).toBe('graph TD\n  A --> B');
    expect(tokens.join('')).toBe('```mermaid\ngraph TD\n  A --> B\n```');
    const [calledModel, temperature, messages, , onReasoning, tools, signal, options] = mockAskLlmStream.mock.calls[0];
    expect(calledModel).toBe(model);
    expect(temperature).toBe(MERMAID_GENERATION_TEMPERATURE);
    expect(messages).toEqual(buildMermaidMessages('Two boxes', ''));
    expect(onReasoning).toBeUndefined();
    expect(tools).toBeUndefined();
    expect(signal).toBe(controller.signal);
    expect(options).toEqual({ includeCustomInstructions: false });
  });

  it('records usage on success', async () => {
    mockAskLlmStream.mockResolvedValue(result('graph TD'));
    mockTrackUsage.mockResolvedValue(undefined);

    await generateMermaidDiagram({ model, instruction: 'x', currentDefinition: 'graph LR', diagramId: 'diagram-1' });

    expect(mockTrackUsage).toHaveBeenCalledTimes(1);
    expect(mockTrackUsage.mock.calls[0][0]).toMatchObject({
      topicId: 'diagram-1',
      operationType: 'mermaid_generate',
      model,
      promptTokens: 120,
      completionTokens: 40,
      cachedTokens: 10,
      cacheCreationTokens: 5,
      totalCost: 0.0042,
      peakMultiplier: 1,
    });
    expect(mockTrackUsage.mock.calls[0][0].latencyMs).toEqual(expect.any(Number));
    expect(mockTrackFailure).not.toHaveBeenCalled();
  });

  it('records a failure and rethrows when the request fails', async () => {
    mockAskLlmStream.mockRejectedValue(new Error('LLM Error 500: boom'));

    await expect(
      generateMermaidDiagram({ model, instruction: 'x', currentDefinition: '', diagramId: 'diagram-1' }),
    ).rejects.toThrow('LLM Error 500: boom');

    expect(mockTrackFailure).toHaveBeenCalledWith({
      topicId: 'diagram-1',
      operationType: 'mermaid_generate',
      model,
    });
    expect(mockTrackUsage).not.toHaveBeenCalled();
  });

  it('propagates an abort', async () => {
    mockAskLlmStream.mockRejectedValue(new DOMException('Request aborted', 'AbortError'));

    await expect(
      generateMermaidDiagram({ model, instruction: 'x', currentDefinition: '', diagramId: 'diagram-1' }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('throws a clear error for an empty reply, after recording its usage', async () => {
    mockAskLlmStream.mockResolvedValue(result('```mermaid\n   \n```'));
    mockTrackUsage.mockResolvedValue(undefined);

    await expect(
      generateMermaidDiagram({ model, instruction: 'x', currentDefinition: '', diagramId: 'diagram-1' }),
    ).rejects.toThrow('The model returned an empty diagram');
    expect(mockTrackUsage).toHaveBeenCalledTimes(1);
  });
});
