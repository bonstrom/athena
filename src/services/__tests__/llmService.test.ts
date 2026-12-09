// Mock out modules that have heavy side-effects / browser dependencies so that
// the pure filterMessagesForModel function can be tested in isolation.
const mockAuthGetState = jest.fn(() => ({}));
const mockProviderGetState = jest.fn(() => ({}));

jest.mock('../../store/AuthStore', () => ({
  useAuthStore: { getState: (): ReturnType<typeof mockAuthGetState> => mockAuthGetState() },
}));
jest.mock('../../store/ProviderStore', () => ({
  useProviderStore: { getState: (): ReturnType<typeof mockProviderGetState> => mockProviderGetState() },
}));
jest.mock('../../components/ModelSelector', () => ({
  calculateCostUSD: jest.fn(),
  getDefaultModel: jest.fn(),
}));
jest.mock('../estimateTokens', () => ({ estimateTokens: jest.fn() }));

import {
  askLlm,
  askLlmStream,
  computePromptTokenBudget,
  filterMessagesForModel,
  findOldestRemovableUnit,
  LlmMessage,
  orchestrateLlmLoop,
  ThinkTagStreamSplitter,
} from '../llmService';
import { calculateCostUSD } from '../../components/ModelSelector';
import { estimateTokens } from '../estimateTokens';
import { DEFAULT_MODELS, DEFAULT_PROVIDERS, LlmProvider, UserChatModel } from '../../types/provider';
import { useChatStore } from '../../store/ChatStore';
import { createLlmProvider, createUserChatModel, requestBodyText } from '../../testUtils';

const mockEstimateTokens = estimateTokens as jest.MockedFunction<typeof estimateTokens>;
const mockCalculateCostUSD = calculateCostUSD as jest.MockedFunction<typeof calculateCostUSD>;

// ── Helpers ────────────────────────────────────────────────────────────────────

const system = (content: string): LlmMessage => ({ role: 'system', content });
const user = (content: string): LlmMessage => ({ role: 'user', content });
const asst = (content: string): LlmMessage => ({ role: 'assistant', content });

describe.each(['gpt-6.1-sol', 'gpt-6.1-terra'])('%s Responses API', (apiModelId) => {
  const model = createUserChatModel({
    apiModelId,
    supportsTools: true,
    streaming: false,
    reasoningEffort: 'high',
  });
  const provider: LlmProvider = {
    id: model.providerId,
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1/chat/completions',
    messageFormat: 'openai',
    apiKeyEncrypted: '',
    supportsWebSearch: false,
    requiresReasoningFallback: false,
    payloadOverridesJson: '',
    isBuiltIn: true,
  };
  const tool = {
    type: 'function' as const,
    function: { name: 'edit_item', parameters: { type: 'object', properties: {} } },
  };
  const reasoning = { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'opaque' };
  const call = { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'edit_item', arguments: '{}' };
  const finalOutput = [
    { type: 'message', role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text: 'Updated.' }] },
  ];
  const response = (output: unknown[]): Record<string, unknown> => ({
    id: 'resp_1',
    model: model.apiModelId,
    status: 'completed',
    output,
    usage: {
      input_tokens: 10,
      output_tokens: 5,
      input_tokens_details: { cached_tokens: 2 },
      output_tokens_details: { reasoning_tokens: 3 },
    },
  });
  let mockFetch: jest.MockedFunction<typeof fetch>;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    mockEstimateTokens.mockReturnValue({ promptTokens: 0, completionTokens: 0, totalTokens: 0 });
    mockAuthGetState.mockReturnValue({ customInstructions: '', maxContextTokens: 16000 });
    mockProviderGetState.mockReturnValue({
      models: [model],
      getAvailableModels: (): UserChatModel[] => [model],
      getProviderForModel: (): LlmProvider => provider,
    });
    mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    globalThis.fetch = mockFetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  const streamedResponse = (events: unknown[]): Response => {
    const text = events.map((event) => `event: ignored\ndata: ${JSON.stringify(event)}\n\n`).join('');
    return {
      ok: true,
      body: new ReadableStream<Uint8Array>({
        start(controller): void {
          controller.enqueue(new TextEncoder().encode(text.slice(0, 37)));
          controller.enqueue(new TextEncoder().encode(text.slice(37)));
          controller.close();
        },
      }),
    } as Response;
  };

  it('replays encrypted reasoning and function results without disabling reasoning', async () => {
    mockEstimateTokens.mockReturnValue({ promptTokens: 100000, completionTokens: 0, totalTokens: 100000 });
    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        json: (): Promise<unknown> => Promise.resolve(response([reasoning, call])),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: (): Promise<unknown> => Promise.resolve(response(finalOutput)),
      } as Response);
    const execute = jest.fn((): Promise<string> => Promise.resolve('success'));
    const result = await orchestrateLlmLoop(
      model,
      0.2,
      [user('Check the task')],
      undefined,
      undefined,
      undefined,
      execute,
      undefined,
      [tool],
      undefined,
      { toolChoice: 'required' },
    );
    expect(mockFetch).toHaveBeenNthCalledWith(1, 'https://api.openai.com/v1/responses', expect.anything());
    const first: unknown = JSON.parse(requestBodyText(mockFetch.mock.calls[0][1]));
    expect(first).toMatchObject({
      store: false,
      reasoning: { effort: 'high' },
      tool_choice: 'required',
      tools: [{ type: 'function', name: 'edit_item', strict: false }],
    });
    expect(first).not.toHaveProperty('messages');
    expect(first).not.toHaveProperty('reasoning_effort');
    const second: unknown = JSON.parse(requestBodyText(mockFetch.mock.calls[1][1]));
    expect(second).toMatchObject({
      input: [
        user('Check the task'),
        reasoning,
        call,
        { type: 'function_call_output', call_id: 'call_1', output: 'success' },
      ],
    });
    expect(execute).toHaveBeenCalledWith('edit_item', '{}', 1);
    expect(result.finalContent).toBe('Updated.');
    expect(result.totalPromptTokens).toBe(20);
    expect(result.totalCompletionTokens).toBe(10);
  });

  it('streams text and reasoning and executes completed function calls once', async () => {
    const streamingModel = { ...model, streaming: true };
    mockProviderGetState.mockReturnValue({
      models: [streamingModel],
      getAvailableModels: (): UserChatModel[] => [streamingModel],
      getProviderForModel: (): LlmProvider => provider,
    });
    mockFetch
      .mockResolvedValueOnce(
        streamedResponse([
          { type: 'response.reasoning_summary_text.delta', delta: 'Plan' },
          { type: 'response.output_item.added', output_index: 1, item: { ...call, arguments: '' } },
          { type: 'response.function_call_arguments.delta', output_index: 1, delta: '{}' },
          { type: 'response.output_item.done', output_index: 1, item: call },
          {
            type: 'response.completed',
            response: response([{ ...reasoning, summary: [{ type: 'summary_text', text: 'Plan' }] }, call]),
          },
        ]),
      )
      .mockResolvedValueOnce(
        streamedResponse([
          { type: 'response.output_text.delta', delta: 'Updated.' },
          { type: 'response.completed', response: response(finalOutput) },
        ]),
      );
    const onToken = jest.fn((_token: string): void => {});
    const onReasoning = jest.fn((_token: string): void => {});
    const execute = jest.fn((): Promise<string> => Promise.resolve('success'));
    const result = await orchestrateLlmLoop(
      streamingModel,
      0.2,
      [user('Check')],
      onToken,
      onReasoning,
      undefined,
      execute,
      undefined,
      [tool],
    );
    expect(onToken).toHaveBeenCalledTimes(1);
    expect(onToken).toHaveBeenCalledWith('Updated.');
    expect(onReasoning).toHaveBeenCalledWith('Plan');
    expect(execute).toHaveBeenCalledTimes(1);
    expect(result.finalContent).toBe('Updated.');
    expect(result.totalCachedTokens).toBe(4);
    expect(result.lastResult.completionTokensDetails).toEqual({ reasoning_tokens: 3 });
    const second: unknown = JSON.parse(requestBodyText(mockFetch.mock.calls[1][1]));
    expect(second).toMatchObject({
      input: [
        user('Check'),
        expect.objectContaining({ encrypted_content: 'opaque' }),
        call,
        { type: 'function_call_output', call_id: 'call_1', output: 'success' },
      ],
    });
  });

  it('converts images and output limits and preserves custom instructions', async () => {
    mockAuthGetState.mockReturnValue({ customInstructions: 'Be concise.', maxContextTokens: 16000 });
    const limitedModel = { ...model, maxTokensOverride: 5000 };
    mockProviderGetState.mockReturnValue({
      models: [limitedModel],
      getAvailableModels: (): UserChatModel[] => [limitedModel],
      getProviderForModel: (): LlmProvider => provider,
    });
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: (): Promise<unknown> => Promise.resolve(response(finalOutput)),
    } as Response);
    await askLlm(limitedModel, 0.2, [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Inspect' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,abc' } },
        ],
      },
    ]);
    const body: unknown = JSON.parse(requestBodyText(mockFetch.mock.calls[0][1]));
    expect(body).toMatchObject({
      max_output_tokens: 5000,
      input: [
        system('Be concise.'),
        {
          role: 'user',
          content: [
            { type: 'input_text', text: 'Inspect' },
            { type: 'input_image', image_url: 'data:image/png;base64,abc' },
          ],
        },
      ],
    });
    expect(body).not.toHaveProperty('stream_options');
    expect(body).not.toHaveProperty('thinking');
  });

  it('rejects a failed response stream', async () => {
    mockFetch.mockResolvedValueOnce(
      streamedResponse([{ type: 'response.failed', response: { error: { message: 'Tool request failed' } } }]),
    );
    await expect(askLlmStream(model, 0.2, [user('Check')])).rejects.toThrow('Tool request failed');
  });

  it('rejects a truncated stream before tool execution', async () => {
    mockFetch.mockResolvedValueOnce(streamedResponse([{ type: 'response.output_item.done', item: call }]));
    await expect(askLlmStream(model, 0.2, [user('Check')])).rejects.toThrow('stream ended before a complete response');
  });

  it('rejects incomplete function calls', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: (): Promise<unknown> => Promise.resolve({ ...response([call]), status: 'incomplete' }),
    } as Response);
    await expect(askLlm(model, 0.2, [user('Check')], [tool])).rejects.toThrow('incomplete function call');
  });
});

// ── Tests ──────────────────────────────────────────────────────────────────────

describe('filterMessagesForModel — model WITHOUT enforceAlternatingRoles', () => {
  const model = createUserChatModel({ enforceAlternatingRoles: false });

  it('returns messages unchanged', () => {
    const messages = [user('hi'), asst('hello'), user('how are you')];
    expect(filterMessagesForModel(model, messages)).toEqual(messages);
  });

  it('preserves consecutive messages of the same role', () => {
    const messages = [user('first'), user('second'), asst('reply')];
    expect(filterMessagesForModel(model, messages)).toEqual(messages);
  });

  it('preserves system messages in any position', () => {
    const messages = [system('sys'), user('q'), system('mid-sys'), asst('a')];
    expect(filterMessagesForModel(model, messages)).toEqual(messages);
  });

  it('returns an empty array unchanged', () => {
    expect(filterMessagesForModel(model, [])).toEqual([]);
  });
});

describe('filterMessagesForModel — model WITH enforceAlternatingRoles', () => {
  const model = createUserChatModel({ enforceAlternatingRoles: true });

  it('passes through a clean alternating conversation', () => {
    const result = filterMessagesForModel(model, [user('hi'), asst('hello'), user('bye')]);
    expect(result.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
  });

  it('passes through system messages alongside alternating roles', () => {
    const result = filterMessagesForModel(model, [system('be helpful'), user('hi'), asst('hello')]);
    expect(result.map((m) => m.role)).toEqual(['system', 'user', 'assistant']);
  });

  it('drops consecutive duplicate roles, keeping the first occurrence', () => {
    const result = filterMessagesForModel(model, [user('first'), user('second'), asst('reply')]);
    const nonSystem = result.filter((m) => m.role !== 'system');
    for (let i = 1; i < nonSystem.length; i++) {
      expect(nonSystem[i].role).not.toBe(nonSystem[i - 1].role);
    }
    // The first user message (not the duplicate) must be retained
    expect(result[0].content).toBe('first');
  });

  it('retains all system messages regardless of surrounding roles', () => {
    const result = filterMessagesForModel(model, [system('sys1'), system('sys2'), user('q'), asst('a')]);
    expect(result.filter((m) => m.role === 'system')).toHaveLength(2);
  });

  it('drops leading assistant messages until the first user message', () => {
    const result = filterMessagesForModel(model, [asst('unprompted'), user('hi')]);
    expect(result.map((m) => m.role)).toEqual(['user']);
    expect(result[0].content).toBe('hi');
  });

  it('throws when there are no user messages at all', () => {
    expect(() => filterMessagesForModel(model, [system('sys'), asst('unprompted')])).toThrow();
  });

  it('does not produce adjacent duplicate roles after filtering a noisy conversation', () => {
    const messages = [user('q1'), asst('a1'), asst('a1-duplicate'), user('q2'), user('q2-duplicate'), asst('a2')];
    const result = filterMessagesForModel(model, messages);
    const nonSystem = result.filter((m) => m.role !== 'system');
    for (let i = 1; i < nonSystem.length; i++) {
      expect(nonSystem[i].role).not.toBe(nonSystem[i - 1].role);
    }
  });

  it('preserves message content for retained messages', () => {
    const result = filterMessagesForModel(model, [user('question'), asst('answer'), user('follow-up')]);
    expect(result[0].content).toBe('question');
    expect(result[1].content).toBe('answer');
    expect(result[2].content).toBe('follow-up');
  });
});

describe('orchestrateLlmLoop — tool calls', () => {
  let consoleWarnSpy: jest.SpiedFunction<typeof console.warn>;

  const model: UserChatModel = { ...createUserChatModel({ enforceAlternatingRoles: false }), streaming: false };
  const provider: LlmProvider = {
    id: 'test-provider',
    name: 'Test Provider',
    baseUrl: 'https://example.com/v1/chat/completions',
    messageFormat: 'openai',
    apiKeyEncrypted: '',
    supportsWebSearch: false,
    requiresReasoningFallback: false,
    payloadOverridesJson: '',
    isBuiltIn: false,
  };

  function jsonResponse(data: unknown): Response {
    return {
      ok: true,
      json: (): Promise<unknown> => Promise.resolve(data),
    } as unknown as Response;
  }

  beforeEach(() => {
    consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation((..._args: unknown[]): void => {});

    mockEstimateTokens.mockReturnValue({ promptTokens: 0, completionTokens: 0, totalTokens: 0 });
    mockAuthGetState.mockReturnValue({ customInstructions: '', maxContextTokens: 16000 });
    mockProviderGetState.mockReturnValue({
      models: [model],
      getAvailableModels: (): UserChatModel[] => [model],
      getProviderForModel: (): LlmProvider => provider,
    });
  });

  afterEach(() => {
    consoleWarnSpy.mockRestore();
  });

  it('STR-06 rejects cancellation while a non-streaming response body completes', async () => {
    const controller = new AbortController();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>().mockResolvedValue({
      ok: true,
      json: (): Promise<unknown> => {
        controller.abort();
        return Promise.resolve({
          usage: { prompt_tokens: 1, completion_tokens: 1 },
          choices: [{ message: { content: 'Canceled reply' }, finish_reason: 'stop' }],
        });
      },
    } as Response);
    try {
      await expect(askLlm(model, 0.7, [user('Hi')], undefined, controller.signal)).rejects.toMatchObject({
        name: 'AbortError',
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it.each(['throw', 'return'] as const)(
    'TOOL-01 stops dispatching after cancellation when the first tool callbacks %s',
    async (outcome) => {
      const controller = new AbortController();
      const originalFetch = globalThis.fetch;
      const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
      mockFetch
        .mockResolvedValueOnce(
          jsonResponse({
            usage: { prompt_tokens: 1, completion_tokens: 1 },
            choices: [
              {
                message: {
                  content: '',
                  tool_calls: [
                    { id: 'first', type: 'function', function: { name: 'read_messages', arguments: '{}' } },
                    { id: 'second', type: 'function', function: { name: 'mutate_document', arguments: '{}' } },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          }),
        )
        .mockRejectedValue(new DOMException('Stopped', 'AbortError'));
      globalThis.fetch = mockFetch;
      const execute = jest.fn((): Promise<string> => {
        controller.abort();
        if (outcome === 'throw') return Promise.reject(new DOMException('Stopped', 'AbortError'));
        return Promise.resolve('Error: stopped');
      });
      try {
        await orchestrateLlmLoop(
          model,
          0.7,
          [user('Edit')],
          undefined,
          undefined,
          undefined,
          execute,
          undefined,
          undefined,
          controller.signal,
        ).catch((): undefined => undefined);
        expect(execute).toHaveBeenCalledTimes(1);
        expect(mockFetch).toHaveBeenCalledTimes(1);
      } finally {
        globalThis.fetch = originalFetch;
      }
    },
  );

  it.each([false, true])('TOOL-02 acknowledges only executed scratchpad updates (malformed: %s)', async (malformed) => {
    const originalFetch = globalThis.fetch;
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    const calls = malformed
      ? [{ id: 'invalid', type: 'function', function: { name: 'update_scratchpad', arguments: '{not-json' } }]
      : ['A', 'B'].map((content) => ({
          id: content,
          type: 'function',
          function: { name: 'update_scratchpad', arguments: JSON.stringify({ content, action: 'append' }) },
        }));
    mockFetch
      .mockResolvedValueOnce(
        jsonResponse({
          usage: { prompt_tokens: 1, completion_tokens: 1 },
          choices: [{ message: { content: '', tool_calls: calls }, finish_reason: 'tool_calls' }],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          usage: { prompt_tokens: 1, completion_tokens: 1 },
          choices: [{ message: { content: 'Done' }, finish_reason: 'stop' }],
        }),
      );
    globalThis.fetch = mockFetch;
    const update = jest.fn((): Promise<void> => Promise.resolve());
    try {
      const result = await orchestrateLlmLoop(model, 0.7, [user('Remember')], undefined, undefined, update);
      if (malformed) {
        expect(update).not.toHaveBeenCalled();
        expect(result.toolLoopTrace[0].toolResults[0].result).not.toBe('Updated.');
      } else {
        expect(update).toHaveBeenNthCalledWith(1, 'A', 'append');
        expect(update).toHaveBeenNthCalledWith(2, 'B', 'append');
        expect(result.toolLoopTrace[0].toolResults.map(({ toolCallId }) => toolCallId)).toEqual(['A', 'B']);
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('TOOL-03 preserves Anthropic call/result pairing under budget trimming', async () => {
    mockAuthGetState.mockReturnValue({ customInstructions: '', maxContextTokens: 4098 });
    mockEstimateTokens.mockImplementation((messages): ReturnType<typeof estimateTokens> => {
      const promptTokens = messages.filter((message) => message.role !== 'system').length;
      return { promptTokens, completionTokens: 0, totalTokens: promptTokens };
    });
    mockProviderGetState.mockReturnValue({
      models: [model],
      getAvailableModels: (): UserChatModel[] => [model],
      getProviderForModel: (): LlmProvider => ({ ...provider, messageFormat: 'anthropic' }),
    });
    const originalFetch = globalThis.fetch;
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    mockFetch
      .mockResolvedValueOnce(
        jsonResponse({
          usage: { input_tokens: 1, output_tokens: 1 },
          content: [
            { type: 'tool_use', id: 'call-1', name: 'read_messages', input: { id: 'one' } },
            { type: 'tool_use', id: 'call-2', name: 'read_messages', input: { id: 'two' } },
          ],
          stop_reason: 'tool_use',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          usage: { input_tokens: 1, output_tokens: 1 },
          content: [{ type: 'text', text: 'Done' }],
          stop_reason: 'end_turn',
        }),
      );
    globalThis.fetch = mockFetch;
    try {
      await orchestrateLlmLoop(
        model,
        0.7,
        [user('Read')],
        undefined,
        undefined,
        undefined,
        (): Promise<string> => Promise.resolve('Result'),
      );
      const body: unknown = JSON.parse(requestBodyText(mockFetch.mock.calls[1][1]));
      if (!body || typeof body !== 'object' || !('messages' in body) || !Array.isArray(body.messages))
        throw new Error('Missing wire messages');
      const messages: unknown[] = body.messages;
      const precedingCalls = new Set<string>();
      for (const message of messages) {
        if (!message || typeof message !== 'object' || !('content' in message) || !Array.isArray(message.content))
          continue;
        const blocks: unknown[] = message.content;
        for (const block of blocks) {
          if (!block || typeof block !== 'object' || !('type' in block)) continue;
          if (block.type === 'tool_use' && 'id' in block && typeof block.id === 'string') precedingCalls.add(block.id);
          if (block.type === 'tool_result' && 'tool_use_id' in block)
            expect(precedingCalls.has(String(block.tool_use_id))).toBe(true);
        }
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('executes tool calls and includes tool results in loop trace', async () => {
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    mockFetch
      .mockResolvedValueOnce(
        jsonResponse({
          id: 'resp-1',
          model: model.apiModelId,
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                content: '',
                tool_calls: [
                  {
                    id: 'call-1',
                    type: 'function',
                    function: { name: 'read_messages', arguments: '{"messages":[{"messageId":"abc"}]}' },
                  },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 3 },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          id: 'resp-2',
          model: model.apiModelId,
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: 'Final answer after tool result',
              },
            },
          ],
          usage: { prompt_tokens: 11, completion_tokens: 6 },
        }),
      );

    const onExecuteTool = jest.fn((): Promise<string> => Promise.resolve('Tool output payload'));

    const result = await orchestrateLlmLoop(
      model,
      0.7,
      [user('What did I say earlier?')],
      undefined,
      undefined,
      undefined,
      onExecuteTool,
    );

    expect(onExecuteTool).toHaveBeenCalledWith('read_messages', '{"messages":[{"messageId":"abc"}]}', 1);
    expect(result.finalContent).toBe('Final answer after tool result');
    expect(result.toolLoopTrace).toHaveLength(1);
    expect(result.toolLoopTrace[0].toolResults[0]).toEqual({
      toolCallId: 'call-1',
      toolName: 'read_messages',
      result: 'Tool output payload',
    });
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('accumulates cached tokens across tool-loop iterations', async () => {
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    mockFetch
      .mockResolvedValueOnce(
        jsonResponse({
          id: 'resp-1',
          model: model.apiModelId,
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                content: '',
                tool_calls: [
                  {
                    id: 'call-1',
                    type: 'function',
                    function: { name: 'read_messages', arguments: '{"messages":[{"messageId":"abc"}]}' },
                  },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 60 } },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          id: 'resp-2',
          model: model.apiModelId,
          choices: [
            {
              finish_reason: 'stop',
              message: { content: 'Final answer after tool result' },
            },
          ],
          usage: { prompt_tokens: 11, completion_tokens: 6, prompt_tokens_details: { cached_tokens: 40 } },
        }),
      );

    const onExecuteTool = jest.fn((): Promise<string> => Promise.resolve('Tool output payload'));

    const result = await orchestrateLlmLoop(model, 0.7, [user('Hi')], undefined, undefined, undefined, onExecuteTool);

    expect(result.totalCachedTokens).toBe(100);
    expect(result.totalPromptTokens).toBe(21);
    expect(result.totalCompletionTokens).toBe(9);
  });

  it('keeps thinking disabled across the whole tool loop when disableThinking is set', async () => {
    const thinkingModel = createUserChatModel({ supportsThinking: true, streaming: false, supportsTools: true });
    mockProviderGetState.mockReturnValue({
      models: [thinkingModel],
      getAvailableModels: (): UserChatModel[] => [thinkingModel],
      getProviderForModel: (): LlmProvider => provider,
    });

    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    mockFetch
      .mockResolvedValueOnce(
        jsonResponse({
          id: 'resp-1',
          model: thinkingModel.apiModelId,
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                content: '',
                tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'read_messages', arguments: '{}' } }],
              },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 3 },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          id: 'resp-2',
          model: thinkingModel.apiModelId,
          choices: [{ finish_reason: 'stop', message: { content: 'done' } }],
          usage: { prompt_tokens: 11, completion_tokens: 6 },
        }),
      );

    const onExecuteTool = jest.fn((): Promise<string> => Promise.resolve('result'));

    await orchestrateLlmLoop(
      thinkingModel,
      0.7,
      [user('Hi')],
      undefined,
      undefined,
      undefined,
      onExecuteTool,
      undefined,
      undefined,
      undefined,
      { toolChoice: 'required', disableThinking: true },
    );

    expect(mockFetch).toHaveBeenCalledTimes(2);
    const firstBody = JSON.parse(requestBodyText(mockFetch.mock.calls[0][1])) as Record<string, unknown>;
    const secondBody = JSON.parse(requestBodyText(mockFetch.mock.calls[1][1])) as Record<string, unknown>;
    expect(firstBody.thinking).toEqual({ type: 'disabled' });
    expect(firstBody.tool_choice).toBe('required');
    expect(secondBody.thinking).toEqual({ type: 'disabled' });
    expect(secondBody.tool_choice).toBeUndefined();
    Object.defineProperty(globalThis, 'fetch', { value: globalThis.fetch, writable: true });
  });

  it('caches duplicate tool calls within a single iteration', async () => {
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    mockFetch
      .mockResolvedValueOnce(
        jsonResponse({
          id: 'resp-1',
          model: model.apiModelId,
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                content: '',
                tool_calls: [
                  {
                    id: 'call-1',
                    type: 'function',
                    function: { name: 'read_messages', arguments: '{"messages":[{"messageId":"abc"}]}' },
                  },
                  {
                    id: 'call-2',
                    type: 'function',
                    function: { name: 'read_messages', arguments: '{"messages":[{"messageId":"abc"}]}' },
                  },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 3 },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          id: 'resp-2',
          model: model.apiModelId,
          choices: [{ finish_reason: 'stop', message: { content: 'done' } }],
          usage: { prompt_tokens: 12, completion_tokens: 4 },
        }),
      );

    const onExecuteTool = jest.fn((): Promise<string> => Promise.resolve('shared tool result'));

    const result = await orchestrateLlmLoop(
      model,
      0.7,
      [user('Read message twice')],
      undefined,
      undefined,
      undefined,
      onExecuteTool,
    );

    expect(onExecuteTool).toHaveBeenCalledTimes(1);
    expect(result.toolLoopTrace).toHaveLength(1);
    expect(result.toolLoopTrace[0].toolResults).toHaveLength(2);
    expect(result.toolLoopTrace[0].toolResults[0].result).toBe('shared tool result');
    expect(result.toolLoopTrace[0].toolResults[1].result).toBe('shared tool result');
  });

  it('handles update_scratchpad tool calls via onScratchpadUpdate', async () => {
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    mockFetch
      .mockResolvedValueOnce(
        jsonResponse({
          id: 'resp-1',
          model: model.apiModelId,
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                content: '',
                tool_calls: [
                  {
                    id: 'call-scratchpad',
                    type: 'function',
                    function: { name: 'update_scratchpad', arguments: '{"content":"remember this","action":"append"}' },
                  },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 3 },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          id: 'resp-2',
          model: model.apiModelId,
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: 'Done updating scratchpad',
              },
            },
          ],
          usage: { prompt_tokens: 12, completion_tokens: 5 },
        }),
      );

    const onScratchpadUpdate = jest.fn((): Promise<void> => Promise.resolve());
    const onExecuteTool = jest.fn((): Promise<string> => Promise.resolve('should not be called for scratchpad'));

    const result = await orchestrateLlmLoop(
      model,
      0.7,
      [user('Remember this note')],
      undefined,
      undefined,
      onScratchpadUpdate,
      onExecuteTool,
    );

    expect(onScratchpadUpdate).toHaveBeenCalledWith('remember this', 'append');
    expect(onExecuteTool).not.toHaveBeenCalled();
    expect(result.finalContent).toBe('Done updating scratchpad');
    expect(result.toolLoopTrace).toHaveLength(1);
    expect(result.toolLoopTrace[0].toolResults[0]).toEqual({
      toolCallId: 'call-scratchpad',
      toolName: 'update_scratchpad',
      result: 'Updated.',
    });
  });

  it('executes web_search client tools and feeds the result back to the model', async () => {
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    mockFetch
      .mockResolvedValueOnce(
        jsonResponse({
          id: 'resp-1',
          model: model.apiModelId,
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                content: '',
                tool_calls: [
                  {
                    id: 'call-web',
                    type: 'function',
                    function: { name: 'web_search', arguments: '{"query":"latest ai news","count":3}' },
                  },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 9, completion_tokens: 2 },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          id: 'resp-2',
          model: model.apiModelId,
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: 'Here are the search results summary',
              },
            },
          ],
          usage: { prompt_tokens: 14, completion_tokens: 7 },
        }),
      );

    const onExecuteTool = jest.fn((): Promise<string> => Promise.resolve('WEB SEARCH RESULTS for "latest ai news"'));

    const result = await orchestrateLlmLoop(
      model,
      0.7,
      [user('Find recent AI updates')],
      undefined,
      undefined,
      undefined,
      onExecuteTool,
      undefined,
      [{ type: 'function', function: { name: 'web_search', description: 'search' } }],
    );

    expect(onExecuteTool).toHaveBeenCalledWith('web_search', '{"query":"latest ai news","count":3}', 1);
    expect(result.finalContent).toBe('Here are the search results summary');
    expect(result.toolLoopTrace).toHaveLength(1);
    expect(result.toolLoopTrace[0].toolResults[0]).toEqual({
      toolCallId: 'call-web',
      toolName: 'web_search',
      result: 'WEB SEARCH RESULTS for "latest ai news"',
    });
  });

  it('stops after max tool-loop iterations when model keeps returning tool calls', async () => {
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    const toolResponse = jsonResponse({
      id: 'resp-tool',
      model: model.apiModelId,
      choices: [
        {
          finish_reason: 'tool_calls',
          message: {
            content: '',
            tool_calls: [
              {
                id: 'loop-call',
                type: 'function',
                function: { name: 'read_messages', arguments: '{"messages":[{"messageId":"abc"}]}' },
              },
            ],
          },
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 2 },
    });

    mockFetch.mockResolvedValue(toolResponse);

    const onExecuteTool = jest.fn((): Promise<string> => Promise.resolve('loop result'));
    const result = await orchestrateLlmLoop(
      model,
      0.7,
      [user('Loop test')],
      undefined,
      undefined,
      undefined,
      onExecuteTool,
    );

    expect(mockFetch).toHaveBeenCalledTimes(11);
    expect(result.toolLoopTrace).toHaveLength(10);
    expect(onExecuteTool).toHaveBeenCalledTimes(10);
  });

  it('truncates oversized tool results before adding them to context', async () => {
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    mockFetch
      .mockResolvedValueOnce(
        jsonResponse({
          id: 'resp-1',
          model: model.apiModelId,
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                content: '',
                tool_calls: [
                  {
                    id: 'call-large',
                    type: 'function',
                    function: { name: 'read_messages', arguments: '{"messages":[{"messageId":"abc"}]}' },
                  },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 3 },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          id: 'resp-2',
          model: model.apiModelId,
          choices: [{ finish_reason: 'stop', message: { content: 'ok' } }],
          usage: { prompt_tokens: 12, completion_tokens: 4 },
        }),
      );

    const oversizedResult = 'X'.repeat(10_000);
    const onExecuteTool = jest.fn((): Promise<string> => Promise.resolve(oversizedResult));

    const result = await orchestrateLlmLoop(
      model,
      0.7,
      [user('Get large result')],
      undefined,
      undefined,
      undefined,
      onExecuteTool,
    );
    const tracedResult = result.toolLoopTrace[0].toolResults[0].result;

    expect(tracedResult).toContain('[TRUNCATED: result exceeded 8000 chars]');
    expect(tracedResult.length).toBeGreaterThan(8000);
  });

  it('logs tool execution and truncates long display output in the tool log', async () => {
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    mockFetch
      .mockResolvedValueOnce(
        jsonResponse({
          id: 'resp-1',
          model: model.apiModelId,
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                content: '',
                tool_calls: [
                  {
                    id: 'call-log',
                    type: 'function',
                    function: { name: 'read_messages', arguments: '{"messages":[{"messageId":"abc"}]}' },
                  },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 3 },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          id: 'resp-2',
          model: model.apiModelId,
          choices: [{ finish_reason: 'stop', message: { content: 'ok' } }],
          usage: { prompt_tokens: 11, completion_tokens: 4 },
        }),
      );

    const onExecuteTool = jest.fn((): Promise<string> => Promise.resolve('Y'.repeat(600)));
    const onToolLog = jest.fn((_log: string): void => {});

    await orchestrateLlmLoop(
      model,
      0.7,
      [user('Show logs')],
      undefined,
      undefined,
      undefined,
      onExecuteTool,
      onToolLog,
    );

    expect(onToolLog).toHaveBeenCalledWith(expect.stringContaining('**Executing Tool**: `read_messages`'));
    expect(onToolLog).toHaveBeenCalledWith(
      expect.stringContaining('... *(display truncated — full content sent to LLM)*'),
    );
  });

  it('captures tool execution errors and continues the loop', async () => {
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    mockFetch
      .mockResolvedValueOnce(
        jsonResponse({
          id: 'resp-1',
          model: model.apiModelId,
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                content: '',
                tool_calls: [
                  {
                    id: 'call-error',
                    type: 'function',
                    function: { name: 'read_messages', arguments: '{"messages":[{"messageId":"abc"}]}' },
                  },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 3 },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          id: 'resp-2',
          model: model.apiModelId,
          choices: [{ finish_reason: 'stop', message: { content: 'fallback answer' } }],
          usage: { prompt_tokens: 11, completion_tokens: 4 },
        }),
      );

    const onExecuteTool = jest.fn((): Promise<string> => Promise.reject(new Error('tool failed')));

    const result = await orchestrateLlmLoop(
      model,
      0.7,
      [user('Trigger tool error')],
      undefined,
      undefined,
      undefined,
      onExecuteTool,
    );

    expect(onExecuteTool).toHaveBeenCalledTimes(1);
    expect(result.finalContent).toBe('fallback answer');
    expect(result.toolLoopTrace[0].toolResults[0].toolName).toBe('read_messages');
    expect(result.toolLoopTrace[0].toolResults[0].result).toContain('Error executing tool: tool failed');
  });

  it('does not crash on malformed update_scratchpad arguments and skips scratchpad update callback', async () => {
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    mockFetch
      .mockResolvedValueOnce(
        jsonResponse({
          id: 'resp-1',
          model: model.apiModelId,
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                content: '',
                tool_calls: [
                  {
                    id: 'call-bad-scratchpad',
                    type: 'function',
                    function: { name: 'update_scratchpad', arguments: '{not-json' },
                  },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 9, completion_tokens: 2 },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          id: 'resp-2',
          model: model.apiModelId,
          choices: [{ finish_reason: 'stop', message: { content: 'continue after bad args' } }],
          usage: { prompt_tokens: 12, completion_tokens: 4 },
        }),
      );

    const onScratchpadUpdate = jest.fn((): Promise<void> => Promise.resolve());

    const result = await orchestrateLlmLoop(
      model,
      0.7,
      [user('bad scratchpad args test')],
      undefined,
      undefined,
      onScratchpadUpdate,
    );

    expect(onScratchpadUpdate).not.toHaveBeenCalled();
    expect(result.finalContent).toBe('continue after bad args');
  });

  it('logs and applies scratchpad updates from HTML comment fallback syntax', async () => {
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        id: 'resp-fallback-scratchpad',
        model: model.apiModelId,
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content: 'Visible answer\n<!-- replace: store this memory -->',
            },
          },
        ],
        usage: { prompt_tokens: 9, completion_tokens: 4 },
      }),
    );

    const onScratchpadUpdate = jest.fn((): Promise<void> => Promise.resolve());
    const onToolLog = jest.fn((_log: string): void => {});

    const result = await orchestrateLlmLoop(
      model,
      0.7,
      [user('Remember this with fallback syntax')],
      undefined,
      undefined,
      onScratchpadUpdate,
      undefined,
      onToolLog,
    );

    expect(onScratchpadUpdate).toHaveBeenCalledWith('store this memory', 'replace');
    expect(onToolLog).toHaveBeenCalledWith(
      expect.stringContaining('**Executing Tool**: `update_scratchpad` *(via fallback syntax)*'),
    );
    expect(onToolLog).toHaveBeenCalledWith(expect.stringContaining('"action": "replace"'));
    expect(result.finalContent).toBe('Visible answer');
    expect(result.lastResult.aiNote).toBe('store this memory');
    expect(result.lastResult.aiNoteAction).toBe('replace');
  });

  it('drops oldest non-system messages when token budget is exceeded but preserves last 2', async () => {
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    mockAuthGetState.mockReturnValue({ customInstructions: '', maxContextTokens: 10 });
    mockEstimateTokens.mockReturnValue({ promptTokens: 1000, completionTokens: 0, totalTokens: 1000 });

    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        id: 'resp-1',
        model: model.apiModelId,
        choices: [{ finish_reason: 'stop', message: { content: 'short answer' } }],
        usage: { prompt_tokens: 8, completion_tokens: 4 },
      }),
    );

    await orchestrateLlmLoop(model, 0.7, [
      system('sys instructions'),
      user('old question'),
      asst('old answer'),
      user('newer question'),
      asst('newer answer'),
      user('current question'),
    ]);

    const requestInit = mockFetch.mock.calls[0][1];
    expect(requestInit).toBeDefined();
    const body = JSON.parse(requestBodyText(requestInit)) as { messages: { role: string; content: string | null }[] };

    expect(body.messages).toEqual([
      { role: 'system', content: 'sys instructions' },
      { role: 'assistant', content: 'newer answer' },
      { role: 'user', content: 'current question' },
    ]);
  });
});

describe('askLlm — non-streaming API calls', () => {
  const model: UserChatModel = createUserChatModel({ enforceAlternatingRoles: false });
  const provider: LlmProvider = {
    id: 'test-provider',
    name: 'Test Provider',
    baseUrl: 'https://example.com/v1/chat/completions',
    messageFormat: 'openai',
    apiKeyEncrypted: 'key-encrypted',
    supportsWebSearch: false,
    requiresReasoningFallback: false,
    payloadOverridesJson: '',
    isBuiltIn: false,
  };

  beforeEach(() => {
    mockAuthGetState.mockReturnValue({ customInstructions: '', maxContextTokens: 16000 });
    mockProviderGetState.mockReturnValue({
      models: [model],
      getAvailableModels: (): UserChatModel[] => [model],
      getProviderForModel: (): LlmProvider => provider,
    });
    mockEstimateTokens.mockReturnValue({ promptTokens: 50, completionTokens: 75, totalTokens: 125 });
  });

  it('returns response with message content and token counts', async () => {
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: (): Promise<unknown> =>
        Promise.resolve({
          choices: [{ message: { content: 'Hello there' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 48, completion_tokens: 12 },
        }),
    } as unknown as Response);

    const { askLlm } = await import('../llmService');
    const result = await askLlm(model, 0.7, [user('Hi')]);

    expect(result.content).toBe('Hello there');
    expect(result.promptTokens).toBe(48);
    expect(result.completionTokens).toBe(12);
    expect(result.finishReason).toBe('stop');
  });

  it('throws error when API returns non-OK status', async () => {
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 401,
      text: (): Promise<string> => Promise.resolve('Unauthorized'),
    } as unknown as Response);

    const { askLlm } = await import('../llmService');
    await expect(askLlm(model, 0.7, [user('Test')])).rejects.toThrow('LLM Error 401');
  });

  it('preserves cached token information from API response', async () => {
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: (): Promise<unknown> =>
        Promise.resolve({
          choices: [{ message: { content: 'cached result' }, finish_reason: 'stop' }],
          usage: {
            prompt_tokens: 100,
            completion_tokens: 50,
            prompt_tokens_details: { cached_tokens: 60 },
          },
        }),
    } as unknown as Response);

    const { askLlm } = await import('../llmService');
    const result = await askLlm(model, 0.7, [user('Test')]);

    expect(result.promptTokensDetails?.cached_tokens).toBe(60);
  });

  it('prepends custom instructions by default', async () => {
    mockAuthGetState.mockReturnValue({ customInstructions: 'Be concise.', maxContextTokens: 16000 });

    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: (): Promise<unknown> =>
        Promise.resolve({
          choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }),
    } as unknown as Response);

    const { askLlm } = await import('../llmService');
    await askLlm(model, 0.7, [user('Hi')]);

    const body = JSON.parse(requestBodyText(mockFetch.mock.calls[0][1])) as {
      messages: { role: string; content: string | null }[];
    };
    expect(body.messages[0]).toEqual({ role: 'system', content: 'Be concise.' });
    Object.defineProperty(globalThis, 'fetch', { value: globalThis.fetch, writable: true });
  });

  it('omits custom instructions when includeCustomInstructions is false', async () => {
    mockAuthGetState.mockReturnValue({ customInstructions: 'Be concise.', maxContextTokens: 16000 });

    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: (): Promise<unknown> =>
        Promise.resolve({
          choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }),
    } as unknown as Response);

    const { askLlm } = await import('../llmService');
    await askLlm(model, 0.7, [user('Hi')], undefined, undefined, { includeCustomInstructions: false });

    const body = JSON.parse(requestBodyText(mockFetch.mock.calls[0][1])) as {
      messages: { role: string; content: string | null }[];
    };
    expect(body.messages[0]).toEqual({ role: 'user', content: 'Hi' });
    Object.defineProperty(globalThis, 'fetch', { value: globalThis.fetch, writable: true });
  });
});

describe('askLlmStream — streaming API calls', () => {
  const model: UserChatModel = createUserChatModel({ enforceAlternatingRoles: false });
  const provider: LlmProvider = {
    id: 'test-provider',
    name: 'Test Provider',
    baseUrl: 'https://example.com/v1/chat/completions',
    messageFormat: 'openai',
    apiKeyEncrypted: 'key-encrypted',
    supportsWebSearch: false,
    requiresReasoningFallback: false,
    payloadOverridesJson: '',
    isBuiltIn: false,
  };

  beforeEach(() => {
    mockAuthGetState.mockReturnValue({ customInstructions: '', maxContextTokens: 16000 });
    mockProviderGetState.mockReturnValue({
      models: [model],
      getAvailableModels: (): UserChatModel[] => [model],
      getProviderForModel: (): LlmProvider => provider,
    });
    mockEstimateTokens.mockReturnValue({ promptTokens: 50, completionTokens: 75, totalTokens: 125 });
  });

  it('STR-03 preserves UTF-8 text across every byte split', async () => {
    const text = 'caf\u00e9 \u4e2d\u6587 \ud83d\ude80';
    const bytes = new TextEncoder().encode(
      `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
    );
    const originalFetch = globalThis.fetch;
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    globalThis.fetch = mockFetch;
    try {
      for (let split = 1; split < bytes.length; split++) {
        mockFetch.mockResolvedValueOnce({
          ok: true,
          body: new ReadableStream<Uint8Array>({
            start(controller): void {
              controller.enqueue(bytes.slice(0, split));
              controller.enqueue(bytes.slice(split));
              controller.close();
            },
          }),
        } as Response);
        const onToken = jest.fn((_token: string): void => {});
        const result = await askLlmStream(model, 0.7, [user('Hi')], onToken);
        expect({ split, content: result.content }).toEqual({ split, content: text });
        expect(onToken.mock.calls.map(([token]) => token).join('')).toBe(text);
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it.each(['openai', 'anthropic'] as const)('STR-04 rejects premature EOF for %s streams', async (messageFormat) => {
    mockProviderGetState.mockReturnValue({
      models: [model],
      getAvailableModels: (): UserChatModel[] => [model],
      getProviderForModel: (): LlmProvider => ({ ...provider, messageFormat }),
    });
    const delta =
      messageFormat === 'openai'
        ? { choices: [{ delta: { content: 'partial' } }] }
        : { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'partial' } };
    const originalFetch = globalThis.fetch;
    globalThis.fetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>().mockResolvedValue({
      ok: true,
      body: new ReadableStream<Uint8Array>({
        start(controller): void {
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(delta)}\n\n`));
          controller.close();
        },
      }),
    } as Response);
    try {
      await expect(
        askLlmStream(
          model,
          0.7,
          [user('Hi')],
          jest.fn((_token: string): void => {}),
        ),
      ).rejects.toThrow();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it.each(['request', 'orchestration'] as const)(
    'STR-06 rejects cancellation when a pending stream read resolves as EOF (%s)',
    async (path) => {
      const streamingModel = { ...model, streaming: true };
      mockProviderGetState.mockReturnValue({
        models: [streamingModel],
        getAvailableModels: (): UserChatModel[] => [streamingModel],
        getProviderForModel: (): LlmProvider => provider,
      });
      const originalFetch = globalThis.fetch;
      const abortController = new AbortController();
      let reading!: () => void;
      const pendingRead = new Promise<void>((resolve) => {
        reading = resolve;
      });
      let pulls = 0;
      const cancelled = jest.fn((): void => undefined);
      const stream = new ReadableStream<Uint8Array>(
        {
          pull(controller): void {
            if (pulls++ === 0) {
              controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'));
            } else {
              reading();
            }
          },
          cancel: cancelled,
        },
        { highWaterMark: 0 },
      );
      globalThis.fetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>().mockResolvedValue({
        ok: true,
        body: stream,
      } as Response);
      const onToken = jest.fn();
      try {
        const request =
          path === 'request'
            ? askLlmStream(streamingModel, 0.7, [user('Hi')], onToken, undefined, undefined, abortController.signal)
            : orchestrateLlmLoop(
                streamingModel,
                0.7,
                [user('Hi')],
                onToken,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                abortController.signal,
              );
        const outcome = expect(request).rejects.toMatchObject({ name: 'AbortError' });
        await pendingRead;
        expect(onToken).toHaveBeenCalledWith('partial');
        abortController.abort();
        await outcome;
        expect(cancelled).toHaveBeenCalledTimes(1);
        expect(stream.locked).toBe(false);
      } finally {
        globalThis.fetch = originalFetch;
      }
    },
  );

  it('streams tokens, assembles the final content, and uses usage from the stream', async () => {
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    const streamPayload = [
      'data: {"id":"resp-stream","model":"test-model","choices":[{"delta":{"content":"Hello "}}]}',
      'data: {"choices":[{"delta":{"content":"world"},"finish_reason":"stop"}],"usage":{"prompt_tokens":21,"completion_tokens":7}}',
      'data: [DONE]',
      '',
    ].join('\n');

    let readCount = 0;
    const reader = {
      read: jest.fn((): Promise<ReadableStreamReadResult<Uint8Array>> => {
        if (readCount === 0) {
          readCount += 1;
          return Promise.resolve({ done: false, value: Buffer.from(streamPayload, 'utf8') });
        }
        return Promise.resolve({ done: true, value: undefined });
      }),
      releaseLock: jest.fn((): void => undefined),
      cancel: jest.fn((): Promise<void> => Promise.resolve()),
    };

    mockFetch.mockResolvedValueOnce({
      ok: true,
      body: {
        getReader: (): typeof reader => reader,
      },
    } as unknown as Response);

    const onToken = jest.fn((_token: string): void => {});

    const { askLlmStream } = await import('../llmService');
    const result = await askLlmStream(model, 0.7, [user('Hi')], onToken);

    expect(onToken).toHaveBeenNthCalledWith(1, 'Hello ');
    expect(onToken).toHaveBeenNthCalledWith(2, 'world');
    expect(result.content).toBe('Hello world');
    expect(result.promptTokens).toBe(21);
    expect(result.completionTokens).toBe(7);
    expect(result.finishReason).toBe('stop');
    expect(result.responseId).toBe('resp-stream');
    expect(result.actualModel).toBe('test-model');
    expect(mockEstimateTokens).not.toHaveBeenCalled();
    expect(reader.releaseLock).toHaveBeenCalledTimes(1);
  });

  it('reassembles SSE data lines split across reader chunks', async () => {
    const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation((..._args: unknown[]): void => {});

    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    // First chunk ends mid-JSON on the model field: "model":"test-  (line not finished)
    const chunk1 = 'data: {"id":"resp-stream","model":"test-';
    const chunk2 = [
      'model","choices":[{"delta":{"content":"Hello "}}]}',
      'data: {"choices":[{"delta":{"content":"world"},"finish_reason":"stop"}],"usage":{"prompt_tokens":21,"completion_tokens":7}}',
      'data: [DONE]',
      '',
    ].join('\n');

    let readCount = 0;
    const reader = {
      read: jest.fn((): Promise<ReadableStreamReadResult<Uint8Array>> => {
        if (readCount === 0) {
          readCount += 1;
          return Promise.resolve({ done: false, value: Buffer.from(chunk1, 'utf8') });
        }
        if (readCount === 1) {
          readCount += 1;
          return Promise.resolve({ done: false, value: Buffer.from(chunk2, 'utf8') });
        }
        return Promise.resolve({ done: true, value: undefined });
      }),
      releaseLock: jest.fn((): void => undefined),
      cancel: jest.fn((): Promise<void> => Promise.resolve()),
    };

    mockFetch.mockResolvedValueOnce({
      ok: true,
      body: {
        getReader: (): typeof reader => reader,
      },
    } as unknown as Response);

    const onToken = jest.fn((_token: string): void => {});

    const { askLlmStream } = await import('../llmService');
    const result = await askLlmStream(model, 0.7, [user('Hi')], onToken);

    expect(consoleWarnSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('Invalid stream chunk'),
      expect.anything(),
      expect.anything(),
    );
    expect(onToken).toHaveBeenNthCalledWith(1, 'Hello ');
    expect(onToken).toHaveBeenNthCalledWith(2, 'world');
    expect(result.content).toBe('Hello world');
    expect(result.promptTokens).toBe(21);
    expect(result.completionTokens).toBe(7);
    expect(result.finishReason).toBe('stop');

    consoleWarnSpy.mockRestore();
    Object.defineProperty(globalThis, 'fetch', { value: globalThis.fetch, writable: true });
  });
});

describe('buildPayload — reasoning_effort and tools', () => {
  const provider: LlmProvider = {
    id: 'test-provider',
    name: 'Test Provider',
    baseUrl: 'https://example.com/v1/chat/completions',
    messageFormat: 'openai',
    apiKeyEncrypted: 'key-encrypted',
    supportsWebSearch: false,
    requiresReasoningFallback: false,
    payloadOverridesJson: '',
    isBuiltIn: false,
  };

  const streamResponse = (responses = false): ReadableStream<Uint8Array> =>
    new ReadableStream({
      start(controller): void {
        controller.enqueue(
          new TextEncoder().encode(
            responses
              ? 'data: {"type":"response.completed","response":{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"ok"}]}],"usage":{"input_tokens":1,"output_tokens":1}}}\n\n'
              : 'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":1}}\n\ndata: [DONE]\n\n',
          ),
        );
        controller.close();
      },
    });

  beforeEach(() => {
    mockAuthGetState.mockReturnValue({ customInstructions: '', maxContextTokens: 16000 });
    mockEstimateTokens.mockReturnValue({ promptTokens: 1, completionTokens: 1, totalTokens: 2 });
  });

  it('forces reasoning_effort to "none" for GPT-6 models when tools are present', async () => {
    const model = createUserChatModel({
      apiModelId: 'gpt-6-luna',
      reasoningEffort: 'high',
      streaming: true,
    });
    mockProviderGetState.mockReturnValue({
      models: [model],
      getAvailableModels: (): UserChatModel[] => [model],
      getProviderForModel: (): LlmProvider => provider,
    });

    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });
    mockFetch.mockResolvedValueOnce({ ok: true, body: streamResponse() } as unknown as Response);

    const { orchestrateLlmLoop } = await import('../llmService');
    await orchestrateLlmLoop(model, 0.7, [user('Hi')], () => {
      /* noop */
    });

    const body = JSON.parse(requestBodyText(mockFetch.mock.calls[0][1])) as Record<string, unknown>;
    expect(body.reasoning_effort).toBe('none');
    expect(body.tools).toBeDefined();
    Object.defineProperty(globalThis, 'fetch', { value: globalThis.fetch, writable: true });
  });

  it('sends medium by default for models with configurable reasoning effort', async () => {
    const model = createUserChatModel({
      reasoningEffort: null,
      reasoningEfforts: ['none', 'low', 'medium', 'high'],
      supportsThinking: true,
      supportsTools: false,
      streaming: true,
    });
    mockProviderGetState.mockReturnValue({
      models: [model],
      getAvailableModels: (): UserChatModel[] => [model],
      getProviderForModel: (): LlmProvider => provider,
    });
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });
    mockFetch.mockResolvedValueOnce({ ok: true, body: streamResponse() } as unknown as Response);
    await askLlmStream(model, 0.7, [user('Hi')], (): void => undefined);
    const body = JSON.parse(requestBodyText(mockFetch.mock.calls[0][1])) as Record<string, unknown>;
    expect(body.reasoning_effort).toBe('medium');
  });

  it('omits function tools when disabled for Sol and keeps a supported Responses effort', async () => {
    const model = createUserChatModel({
      apiModelId: 'gpt-6.1-sol',
      supportsTools: false,
      reasoningEffort: 'high',
      streaming: true,
    });
    mockProviderGetState.mockReturnValue({
      models: [model],
      getAvailableModels: (): UserChatModel[] => [model],
      getProviderForModel: (): LlmProvider => provider,
    });

    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });
    mockFetch.mockResolvedValueOnce({ ok: true, body: streamResponse(true) } as unknown as Response);

    const { orchestrateLlmLoop } = await import('../llmService');
    await orchestrateLlmLoop(model, 0.7, [user('Hi')], () => {
      /* noop */
    });

    const body = JSON.parse(requestBodyText(mockFetch.mock.calls[0][1])) as Record<string, unknown>;
    expect(body.tools).toBeUndefined();
    expect(body.reasoning).toMatchObject({ effort: 'high' });
    Object.defineProperty(globalThis, 'fetch', { value: globalThis.fetch, writable: true });
  });

  it('sends Terra tool calls through Responses while preserving reasoning effort none', async () => {
    const model = createUserChatModel({
      apiModelId: 'gpt-6.1-terra',
      supportsTools: true,
      reasoningEffort: 'none',
      streaming: true,
    });
    mockProviderGetState.mockReturnValue({
      models: [model],
      getAvailableModels: (): UserChatModel[] => [model],
      getProviderForModel: (): LlmProvider => ({ ...provider, baseUrl: 'https://api.openai.com/v1/chat/completions' }),
    });
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });
    mockFetch.mockResolvedValueOnce({ ok: true, body: streamResponse(true) } as unknown as Response);
    await orchestrateLlmLoop(model, 0.7, [user('Hi')], (): void => undefined);
    expect(mockFetch.mock.calls[0][0]).toBe('https://api.openai.com/v1/responses');
    const body = JSON.parse(requestBodyText(mockFetch.mock.calls[0][1])) as Record<string, unknown>;
    expect(body.reasoning).toMatchObject({ effort: 'none' });
    expect(body.tools).toBeDefined();
  });

  it('keeps Terra on Chat Completions for an OpenAI-compatible gateway', async () => {
    const model = createUserChatModel({ apiModelId: 'gpt-6.1-terra', streaming: true });
    mockProviderGetState.mockReturnValue({
      models: [model],
      getAvailableModels: (): UserChatModel[] => [model],
      getProviderForModel: (): LlmProvider => provider,
    });
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });
    mockFetch.mockResolvedValueOnce({ ok: true, body: streamResponse() } as unknown as Response);
    await askLlmStream(model, 0.7, [user('Hi')], (): void => undefined);
    expect(mockFetch.mock.calls[0][0]).toBe(provider.baseUrl);
    const body = JSON.parse(requestBodyText(mockFetch.mock.calls[0][1])) as Record<string, unknown>;
    expect(body.messages).toBeDefined();
    expect(body.input).toBeUndefined();
  });

  it('clamps reasoning_effort "none" to a supported level for GPT-6.1 Sol without tools', async () => {
    const model = createUserChatModel({
      apiModelId: 'gpt-6.1-sol',
      reasoningEffort: 'none',
      streaming: true,
    });
    mockProviderGetState.mockReturnValue({
      models: [model],
      getAvailableModels: (): UserChatModel[] => [model],
      getProviderForModel: (): LlmProvider => provider,
    });

    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });
    mockFetch.mockResolvedValueOnce({ ok: true, body: streamResponse(true) } as unknown as Response);

    const { askLlmStream } = await import('../llmService');
    await askLlmStream(model, 0.7, [user('Hi')], () => {
      /* noop */
    });

    const body = JSON.parse(requestBodyText(mockFetch.mock.calls[0][1])) as Record<string, unknown>;
    expect(body.reasoning).toMatchObject({ effort: 'low' });
    expect(body.tools).toBeUndefined();
    Object.defineProperty(globalThis, 'fetch', { value: globalThis.fetch, writable: true });
  });

  it('sends reasoning_effort for non-GPT-6 models with tools when configured', async () => {
    const model = createUserChatModel({
      apiModelId: 'deepseek-v4-flash',
      reasoningEffort: 'high',
      streaming: true,
    });
    mockProviderGetState.mockReturnValue({
      models: [model],
      getAvailableModels: (): UserChatModel[] => [model],
      getProviderForModel: (): LlmProvider => provider,
    });

    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });
    mockFetch.mockResolvedValueOnce({ ok: true, body: streamResponse() } as unknown as Response);

    const { orchestrateLlmLoop } = await import('../llmService');
    await orchestrateLlmLoop(model, 0.7, [user('Hi')], () => {
      /* noop */
    });

    const body = JSON.parse(requestBodyText(mockFetch.mock.calls[0][1])) as Record<string, unknown>;
    expect(body.tools).toBeDefined();
    expect(body.reasoning_effort).toBe('high');
    Object.defineProperty(globalThis, 'fetch', { value: globalThis.fetch, writable: true });
  });

  it('sends reasoning_effort "high" for Kimi K3.1 Pro model with tools', async () => {
    const model = createUserChatModel({
      apiModelId: 'kimi-k3.1-pro',
      reasoningEffort: 'high',
      streaming: true,
    });
    mockProviderGetState.mockReturnValue({
      models: [model],
      getAvailableModels: (): UserChatModel[] => [model],
      getProviderForModel: (): LlmProvider => provider,
    });

    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });
    mockFetch.mockResolvedValueOnce({ ok: true, body: streamResponse() } as unknown as Response);

    const { orchestrateLlmLoop } = await import('../llmService');
    await orchestrateLlmLoop(model, 0.7, [user('Hi')], () => {
      /* noop */
    });

    const body = JSON.parse(requestBodyText(mockFetch.mock.calls[0][1])) as Record<string, unknown>;
    expect(body.tools).toBeDefined();
    expect(body.reasoning_effort).toBe('high');
    Object.defineProperty(globalThis, 'fetch', { value: globalThis.fetch, writable: true });
  });
});

describe('buildPayload — thinking modes', () => {
  const provider: LlmProvider = {
    id: 'test-provider',
    name: 'Test Provider',
    baseUrl: 'https://example.com/v1/chat/completions',
    messageFormat: 'openai',
    apiKeyEncrypted: 'key-encrypted',
    supportsWebSearch: false,
    requiresReasoningFallback: false,
    payloadOverridesJson: '',
    isBuiltIn: false,
  };

  beforeEach(() => {
    mockAuthGetState.mockReturnValue({ customInstructions: '', maxContextTokens: 16000 });
    mockEstimateTokens.mockReturnValue({ promptTokens: 1, completionTokens: 1, totalTokens: 2 });
  });

  it('sends thinking enabled by default', async () => {
    const model = createUserChatModel({ thinkingToggle: 'enabled', streaming: true });
    mockProviderGetState.mockReturnValue({
      models: [model],
      getAvailableModels: (): UserChatModel[] => [model],
      getProviderForModel: (): LlmProvider => provider,
    });

    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });
    mockFetch.mockResolvedValueOnce({
      ok: true,
      body: new ReadableStream({
        start(controller): void {
          controller.enqueue(
            new TextEncoder().encode(
              'data: {"choices":[{"delta":{"content":"ok"}}],"usage":{"prompt_tokens":1,"completion_tokens":1}}\n\ndata: [DONE]\n\n',
            ),
          );
          controller.close();
        },
      }),
    } as unknown as Response);

    const { orchestrateLlmLoop } = await import('../llmService');
    await orchestrateLlmLoop(model, 0.7, [user('Hi')], () => {
      /* noop */
    });

    const body = JSON.parse(requestBodyText(mockFetch.mock.calls[0][1])) as Record<string, unknown>;
    expect(body.thinking).toEqual({ type: 'enabled' });
    Object.defineProperty(globalThis, 'fetch', { value: globalThis.fetch, writable: true });
  });

  it('disables thinking and forces tool_choice when toolChoice is required', async () => {
    const model = createUserChatModel({
      thinkingToggle: 'enabled',
      streaming: true,
      supportsTools: true,
      supportsThinking: true,
    });
    mockProviderGetState.mockReturnValue({
      models: [model],
      getAvailableModels: (): UserChatModel[] => [model],
      getProviderForModel: (): LlmProvider => provider,
    });

    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });
    mockFetch.mockResolvedValueOnce({
      ok: true,
      body: new ReadableStream({
        start(controller): void {
          controller.enqueue(
            new TextEncoder().encode(
              'data: {"choices":[{"delta":{"content":"ok"}}],"usage":{"prompt_tokens":1,"completion_tokens":1}}\n\ndata: [DONE]\n\n',
            ),
          );
          controller.close();
        },
      }),
    } as unknown as Response);

    const { orchestrateLlmLoop } = await import('../llmService');
    await orchestrateLlmLoop(
      model,
      0.7,
      [user('Hi')],
      () => {
        /* noop */
      },
      undefined,
      undefined,
      undefined,
      undefined,
      [{ type: 'builtin_function', function: { name: 'test', description: 'test' } }],
      undefined,
      { toolChoice: 'required' },
    );

    const body = JSON.parse(requestBodyText(mockFetch.mock.calls[0][1])) as Record<string, unknown>;
    expect(body.thinking).toEqual({ type: 'disabled' });
    expect(body.tool_choice).toBe('required');
    Object.defineProperty(globalThis, 'fetch', { value: globalThis.fetch, writable: true });
  });

  it('does not disable thinking when a web search tool is registered', async () => {
    const model = createUserChatModel({ thinkingToggle: 'enabled', streaming: true, supportsTools: true });
    mockProviderGetState.mockReturnValue({
      models: [model],
      getAvailableModels: (): UserChatModel[] => [model],
      getProviderForModel: (): LlmProvider => provider,
    });

    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });
    mockFetch.mockResolvedValueOnce({
      ok: true,
      body: new ReadableStream({
        start(controller): void {
          controller.enqueue(
            new TextEncoder().encode(
              'data: {"choices":[{"delta":{"content":"ok"}}],"usage":{"prompt_tokens":1,"completion_tokens":1}}\n\ndata: [DONE]\n\n',
            ),
          );
          controller.close();
        },
      }),
    } as unknown as Response);

    const { orchestrateLlmLoop } = await import('../llmService');
    await orchestrateLlmLoop(
      model,
      0.7,
      [user('Hi')],
      () => {
        /* noop */
      },
      undefined,
      undefined,
      undefined,
      undefined,
      [{ type: 'function', function: { name: 'web_search', description: 'search' } }],
    );

    const body = JSON.parse(requestBodyText(mockFetch.mock.calls[0][1])) as Record<string, unknown>;
    expect(body.thinking).toEqual({ type: 'enabled' });
    Object.defineProperty(globalThis, 'fetch', { value: globalThis.fetch, writable: true });
  });
});

describe('buildPayload — Anthropic adapter output_config', () => {
  const provider: LlmProvider = {
    id: 'test-anthropic',
    name: 'Test Anthropic',
    baseUrl: 'https://example.com/v1/messages',
    messageFormat: 'anthropic',
    apiKeyEncrypted: 'key-encrypted',
    supportsWebSearch: false,
    requiresReasoningFallback: false,
    payloadOverridesJson: '',
    isBuiltIn: false,
  };

  beforeEach(() => {
    mockAuthGetState.mockReturnValue({ customInstructions: '', maxContextTokens: 16000 });
    mockEstimateTokens.mockReturnValue({ promptTokens: 1, completionTokens: 1, totalTokens: 2 });
  });

  it('maps reasoning_effort to output_config.effort in Anthropic requests', async () => {
    const model = createUserChatModel({ reasoningEffort: 'high', streaming: true });
    mockProviderGetState.mockReturnValue({
      models: [model],
      getAvailableModels: (): UserChatModel[] => [model],
      getProviderForModel: (): LlmProvider => provider,
    });

    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });
    mockFetch.mockResolvedValueOnce({
      ok: true,
      body: new ReadableStream({
        start(controller): void {
          controller.enqueue(
            new TextEncoder().encode(
              'event: message_start\ndata: {"type":"message_start","message":{"id":"x","model":"t","usage":{"input_tokens":1,"output_tokens":1}}}\n\nevent: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"ok"}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n',
            ),
          );
          controller.close();
        },
      }),
    } as unknown as Response);

    const { askLlmStream } = await import('../llmService');
    await askLlmStream(model, 0.7, [user('Hi')], () => {
      /* noop */
    });

    const body = JSON.parse(requestBodyText(mockFetch.mock.calls[0][1])) as Record<string, unknown>;
    expect(body.output_config).toEqual({ effort: 'high' });
    Object.defineProperty(globalThis, 'fetch', { value: globalThis.fetch, writable: true });
  });

  it('sends output_config.effort for non-GPT-6 models with tools in Anthropic requests when configured', async () => {
    const model = createUserChatModel({ reasoningEffort: 'high', streaming: true });
    mockProviderGetState.mockReturnValue({
      models: [model],
      getAvailableModels: (): UserChatModel[] => [model],
      getProviderForModel: (): LlmProvider => provider,
    });

    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });
    mockFetch.mockResolvedValueOnce({
      ok: true,
      body: new ReadableStream({
        start(controller): void {
          controller.enqueue(
            new TextEncoder().encode(
              'event: message_start\ndata: {"type":"message_start","message":{"id":"x","model":"t","usage":{"input_tokens":1,"output_tokens":1}}}\n\nevent: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"ok"}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n',
            ),
          );
          controller.close();
        },
      }),
    } as unknown as Response);

    const { askLlmStream } = await import('../llmService');
    await askLlmStream(
      model,
      0.7,
      [user('Hi')],
      () => {
        /* noop */
      },
      undefined,
      [{ type: 'builtin_function', function: { name: 'test', description: 'test' } }],
    );

    const body = JSON.parse(requestBodyText(mockFetch.mock.calls[0][1])) as Record<string, unknown>;
    expect(body.output_config).toEqual({ effort: 'high' });
    Object.defineProperty(globalThis, 'fetch', { value: globalThis.fetch, writable: true });
  });

  it('forces output_config.effort to none for GPT-6 models with tools in Anthropic requests', async () => {
    const model = createUserChatModel({
      apiModelId: 'gpt-6-luna',
      reasoningEffort: 'high',
      streaming: true,
    });
    mockProviderGetState.mockReturnValue({
      models: [model],
      getAvailableModels: (): UserChatModel[] => [model],
      getProviderForModel: (): LlmProvider => provider,
    });

    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });
    mockFetch.mockResolvedValueOnce({
      ok: true,
      body: new ReadableStream({
        start(controller): void {
          controller.enqueue(
            new TextEncoder().encode(
              'event: message_start\ndata: {"type":"message_start","message":{"id":"x","model":"t","usage":{"input_tokens":1,"output_tokens":1}}}\n\nevent: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"ok"}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n',
            ),
          );
          controller.close();
        },
      }),
    } as unknown as Response);

    const { askLlmStream } = await import('../llmService');
    await askLlmStream(
      model,
      0.7,
      [user('Hi')],
      () => {
        /* noop */
      },
      undefined,
      [{ type: 'builtin_function', function: { name: 'test', description: 'test' } }],
    );

    const body = JSON.parse(requestBodyText(mockFetch.mock.calls[0][1])) as Record<string, unknown>;
    expect(body.output_config).toEqual({ effort: 'none' });
    Object.defineProperty(globalThis, 'fetch', { value: globalThis.fetch, writable: true });
  });
});

describe('Anthropic streaming — tool_use after thinking block', () => {
  const provider: LlmProvider = {
    id: 'test-anthropic',
    name: 'Test Anthropic',
    baseUrl: 'https://example.com/v1/messages',
    messageFormat: 'anthropic',
    apiKeyEncrypted: 'key-encrypted',
    supportsWebSearch: false,
    requiresReasoningFallback: false,
    payloadOverridesJson: '',
    isBuiltIn: false,
  };

  beforeEach(() => {
    mockAuthGetState.mockReturnValue({ customInstructions: '', maxContextTokens: 16000 });
    mockEstimateTokens.mockReturnValue({ promptTokens: 1, completionTokens: 1, totalTokens: 2 });
  });

  it('assembles tool calls densely when a thinking block precedes the tool_use block', async () => {
    const model = createUserChatModel({ streaming: true, supportsThinking: true });
    mockProviderGetState.mockReturnValue({
      models: [model],
      getAvailableModels: (): UserChatModel[] => [model],
      getProviderForModel: (): LlmProvider => provider,
    });

    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    const dataLine = (obj: unknown): string => `data: ${JSON.stringify(obj)}`;
    const sse = [
      'event: message_start',
      dataLine({
        type: 'message_start',
        message: { id: 'msg_1', model: 'mini-max', usage: { input_tokens: 20, output_tokens: 0 } },
      }),
      '',
      'event: content_block_start',
      dataLine({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }),
      '',
      'event: content_block_delta',
      dataLine({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Let me think.' } }),
      '',
      'event: content_block_stop',
      dataLine({ type: 'content_block_stop', index: 0 }),
      '',
      'event: content_block_start',
      dataLine({
        type: 'content_block_start',
        index: 1,
        content_block: { type: 'tool_use', id: 'toolu_1', name: 'read_messages' },
      }),
      '',
      'event: content_block_delta',
      dataLine({
        type: 'content_block_delta',
        index: 1,
        delta: { type: 'input_json_delta', partial_json: '{"messages":[{"messageId":"abc"}]}' },
      }),
      '',
      'event: content_block_stop',
      dataLine({ type: 'content_block_stop', index: 1 }),
      '',
      'event: message_delta',
      dataLine({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 15 } }),
      '',
      'event: message_stop',
      dataLine({ type: 'message_stop' }),
      '',
      '',
    ].join('\n');

    mockFetch.mockResolvedValueOnce({
      ok: true,
      body: new ReadableStream({
        start(controller): void {
          controller.enqueue(new TextEncoder().encode(sse));
          controller.close();
        },
      }),
    } as unknown as Response);

    const { askLlmStream } = await import('../llmService');
    const result = await askLlmStream(model, 0.7, [user('Hi')]);

    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls?.[0].id).toBe('toolu_1');
    expect(result.toolCalls?.[0].function.name).toBe('read_messages');
    expect(result.toolCalls?.[0].function.arguments).toBe('{"messages":[{"messageId":"abc"}]}');
    expect(result.finishReason).toBe('tool_use');
    expect(result.reasoning).toBe('Let me think.');
    expect(result.promptTokens).toBe(20);
    expect(result.completionTokens).toBe(15);

    Object.defineProperty(globalThis, 'fetch', { value: globalThis.fetch, writable: true });
  });
});

describe('resolveModelAndProvider — fallback and error paths', () => {
  const provider: LlmProvider = {
    id: 'test-provider',
    name: 'Test Provider',
    baseUrl: 'https://example.com/v1/chat/completions',
    messageFormat: 'openai',
    apiKeyEncrypted: 'key-encrypted',
    supportsWebSearch: false,
    requiresReasoningFallback: false,
    payloadOverridesJson: '',
    isBuiltIn: false,
  };

  beforeEach(() => {
    mockAuthGetState.mockReturnValue({ customInstructions: '', maxContextTokens: 16000 });
    mockEstimateTokens.mockReturnValue({ promptTokens: 1, completionTokens: 1, totalTokens: 2 });
  });

  it('falls back to first available model when requested model is not in store', async () => {
    const fallbackModel = createUserChatModel({ id: 'fallback-model', apiModelId: 'fallback-api', streaming: true });
    const requestedModel = createUserChatModel({ id: 'unknown-model', apiModelId: 'unknown-api', streaming: true });

    mockProviderGetState.mockReturnValue({
      models: [fallbackModel],
      getAvailableModels: (): UserChatModel[] => [fallbackModel],
      getProviderForModel: (): LlmProvider => provider,
    });

    const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation((): void => undefined);

    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });
    mockFetch.mockResolvedValueOnce({
      ok: true,
      body: new ReadableStream({
        start(controller): void {
          controller.enqueue(
            new TextEncoder().encode(
              'data: {"choices":[{"delta":{"content":"ok"}}],"usage":{"prompt_tokens":1,"completion_tokens":1}}\n\ndata: [DONE]\n\n',
            ),
          );
          controller.close();
        },
      }),
    } as unknown as Response);

    const { askLlmStream } = await import('../llmService');
    await askLlmStream(requestedModel, 0.7, [user('Hi')], () => {
      /* noop */
    });

    const body = JSON.parse(requestBodyText(mockFetch.mock.calls[0][1])) as Record<string, unknown>;
    expect(body.model).toBe('fallback-api');
    expect(consoleWarnSpy).toHaveBeenCalledWith(expect.stringContaining('not found'));
    consoleWarnSpy.mockRestore();
    Object.defineProperty(globalThis, 'fetch', { value: globalThis.fetch, writable: true });
  });

  it('throws when no models are configured at all', async () => {
    mockProviderGetState.mockReturnValue({
      models: [],
      getAvailableModels: (): UserChatModel[] => [],
      getProviderForModel: (): LlmProvider => provider,
    });

    const { askLlmStream } = await import('../llmService');
    await expect(askLlmStream(createUserChatModel(), 0.7, [user('Hi')])).rejects.toThrow('No models are available');
  });

  it('throws when provider is not found for the resolved model', async () => {
    const model = createUserChatModel({ streaming: true });
    mockProviderGetState.mockReturnValue({
      models: [model],
      getAvailableModels: (): UserChatModel[] => [model],
      getProviderForModel: (): undefined => undefined,
    });

    const { askLlmStream } = await import('../llmService');
    await expect(askLlmStream(model, 0.7, [user('Hi')])).rejects.toThrow('No provider found');
  });
});

describe('buildPayload — Anthropic max_tokens default', () => {
  const provider: LlmProvider = {
    id: 'test-anthropic',
    name: 'Test Anthropic',
    baseUrl: 'https://example.com/v1/messages',
    messageFormat: 'anthropic',
    apiKeyEncrypted: 'key-encrypted',
    supportsWebSearch: false,
    requiresReasoningFallback: false,
    payloadOverridesJson: '',
    isBuiltIn: false,
  };

  beforeEach(() => {
    mockAuthGetState.mockReturnValue({ customInstructions: '', maxContextTokens: 16000 });
    mockEstimateTokens.mockReturnValue({ promptTokens: 1, completionTokens: 1, totalTokens: 2 });
  });

  it('defaults to 4096 max_tokens when model has no override', async () => {
    const model = createUserChatModel({ maxTokensOverride: null, streaming: true });
    mockProviderGetState.mockReturnValue({
      models: [model],
      getAvailableModels: (): UserChatModel[] => [model],
      getProviderForModel: (): LlmProvider => provider,
    });

    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });
    mockFetch.mockResolvedValueOnce({
      ok: true,
      body: new ReadableStream({
        start(controller): void {
          controller.enqueue(
            new TextEncoder().encode(
              'event: message_start\ndata: {"type":"message_start","message":{"id":"x","model":"t","usage":{"input_tokens":1,"output_tokens":1}}}\n\nevent: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"ok"}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n',
            ),
          );
          controller.close();
        },
      }),
    } as unknown as Response);

    const { askLlmStream } = await import('../llmService');
    await askLlmStream(model, 0.7, [user('Hi')], () => {
      /* noop */
    });

    const body = JSON.parse(requestBodyText(mockFetch.mock.calls[0][1])) as Record<string, unknown>;
    expect(body.max_tokens).toBe(4096);
    Object.defineProperty(globalThis, 'fetch', { value: globalThis.fetch, writable: true });
  });

  it('uses model maxTokensOverride in Anthropic requests', async () => {
    const model = createUserChatModel({ maxTokensOverride: 32768, streaming: true });
    mockProviderGetState.mockReturnValue({
      models: [model],
      getAvailableModels: (): UserChatModel[] => [model],
      getProviderForModel: (): LlmProvider => provider,
    });

    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });
    mockFetch.mockResolvedValueOnce({
      ok: true,
      body: new ReadableStream({
        start(controller): void {
          controller.enqueue(
            new TextEncoder().encode(
              'event: message_start\ndata: {"type":"message_start","message":{"id":"x","model":"t","usage":{"input_tokens":1,"output_tokens":1}}}\n\nevent: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"ok"}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n',
            ),
          );
          controller.close();
        },
      }),
    } as unknown as Response);

    const { askLlmStream } = await import('../llmService');
    await askLlmStream(model, 0.7, [user('Hi')], () => {
      /* noop */
    });

    const body = JSON.parse(requestBodyText(mockFetch.mock.calls[0][1])) as Record<string, unknown>;
    expect(body.max_tokens).toBe(32768);
    Object.defineProperty(globalThis, 'fetch', { value: globalThis.fetch, writable: true });
  });
});

describe('estimateStreamedTokens', () => {
  it('uses estimated tokens and calculateCostUSD to build the result', async () => {
    const model = createUserChatModel({ enforceAlternatingRoles: false });
    mockEstimateTokens.mockReturnValue({ promptTokens: 123, completionTokens: 45, totalTokens: 168 });
    mockCalculateCostUSD.mockReturnValue(1.75);

    const { estimateStreamedTokens } = await import('../llmService');
    const result = estimateStreamedTokens(model, [user('hello')], 'streamed response');

    expect(mockEstimateTokens).toHaveBeenCalledWith([user('hello')], 'streamed response');
    expect(mockCalculateCostUSD).toHaveBeenCalledWith(model, 123, 45);
    expect(result).toEqual({ promptTokens: 123, completionTokens: 45, costUsd: 1.75 });
  });
});

describe('getMoonshotBalance', () => {
  const moonshotProvider: LlmProvider = {
    id: 'builtin-moonshot',
    name: 'Moonshot',
    baseUrl: 'https://api.moonshot.ai/v1/chat/completions',
    messageFormat: 'openai',
    apiKeyEncrypted: 'moonshot-key',
    supportsWebSearch: true,
    requiresReasoningFallback: false,
    payloadOverridesJson: '',
    isBuiltIn: true,
  };

  beforeEach(() => {
    mockProviderGetState.mockReturnValue({ providers: [moonshotProvider] });
  });

  it('returns the available balance on success', async () => {
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: (): Promise<unknown> =>
        Promise.resolve({
          status: true,
          data: { available_balance: 42.5, voucher_balance: 0, cash_balance: 42.5 },
        }),
    } as unknown as Response);

    const { getMoonshotBalance } = await import('../llmService');
    const result = await getMoonshotBalance();

    expect(mockFetch).toHaveBeenCalledWith('https://api.moonshot.ai/v1/users/me/balance', {
      headers: {
        Authorization: 'Bearer moonshot-key',
      },
    });
    expect(result).toEqual({ available_balance: 42.5, voucher_balance: 0, cash_balance: 42.5 });
  });

  it('returns null when no Moonshot key is configured', async () => {
    mockProviderGetState.mockReturnValue({
      providers: [{ ...moonshotProvider, apiKeyEncrypted: '' }],
    });

    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    const { getMoonshotBalance } = await import('../llmService');
    const result = await getMoonshotBalance();

    expect(result).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('returns null for non-OK responses and failed payloads', async () => {
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    mockFetch.mockResolvedValueOnce({ ok: false } as Response).mockResolvedValueOnce({
      ok: true,
      json: (): Promise<unknown> =>
        Promise.resolve({
          status: false,
          data: { available_balance: 99, voucher_balance: 0, cash_balance: 99 },
        }),
    } as unknown as Response);

    const { getMoonshotBalance } = await import('../llmService');

    await expect(getMoonshotBalance()).resolves.toBeNull();
    await expect(getMoonshotBalance()).resolves.toBeNull();
  });

  it('returns null and logs when fetching the balance throws', async () => {
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation((..._args: unknown[]): void => {});
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    mockFetch.mockRejectedValueOnce(new Error('network down'));

    const { getMoonshotBalance } = await import('../llmService');
    const result = await getMoonshotBalance();

    expect(result).toBeNull();
    expect(consoleErrorSpy).toHaveBeenCalledWith('Failed to fetch Moonshot balance:', expect.any(Error));
    consoleErrorSpy.mockRestore();
  });
});

describe('getDeepSeekBalance', () => {
  const deepseekProvider: LlmProvider = {
    id: 'builtin-deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1/chat/completions',
    messageFormat: 'openai',
    apiKeyEncrypted: 'deepseek-key',
    supportsWebSearch: false,
    requiresReasoningFallback: false,
    payloadOverridesJson: '',
    isBuiltIn: true,
  };

  beforeEach(() => {
    mockProviderGetState.mockReturnValue({ providers: [deepseekProvider] });
  });

  it('returns the parsed balance and currency on success', async () => {
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: (): Promise<unknown> =>
        Promise.resolve({
          is_available: true,
          balance_infos: [
            { currency: 'USD', total_balance: '12.34', granted_balance: '0', topped_up_balance: '12.34' },
          ],
        }),
    } as unknown as Response);

    const { getDeepSeekBalance } = await import('../llmService');
    const result = await getDeepSeekBalance();

    expect(mockFetch).toHaveBeenCalledWith('https://api.deepseek.com/user/balance', {
      headers: {
        Authorization: 'Bearer deepseek-key',
        Accept: 'application/json',
      },
    });
    expect(result).toEqual({ balance: 12.34, currency: 'USD' });
  });

  it('returns null when no DeepSeek key is configured', async () => {
    mockProviderGetState.mockReturnValue({
      providers: [{ ...deepseekProvider, apiKeyEncrypted: '' }],
    });

    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    const { getDeepSeekBalance } = await import('../llmService');
    const result = await getDeepSeekBalance();

    expect(result).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('returns null for unavailable, empty, or non-OK DeepSeek balance responses', async () => {
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        json: (): Promise<unknown> => Promise.resolve({ is_available: false, balance_infos: [] }),
      } as unknown as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: (): Promise<unknown> => Promise.resolve({ is_available: true, balance_infos: [] }),
      } as unknown as Response)
      .mockResolvedValueOnce({ ok: false } as Response);

    const { getDeepSeekBalance } = await import('../llmService');

    await expect(getDeepSeekBalance()).resolves.toBeNull();
    await expect(getDeepSeekBalance()).resolves.toBeNull();
    await expect(getDeepSeekBalance()).resolves.toBeNull();
  });

  it('logs errors only in development when fetch throws', async () => {
    const previousEnv = process.env;
    process.env = { ...previousEnv, NODE_ENV: 'development' };

    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation((..._args: unknown[]): void => {});
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    mockFetch.mockRejectedValueOnce(new Error('timeout'));

    try {
      const { getDeepSeekBalance } = await import('../llmService');
      const result = await getDeepSeekBalance();

      expect(result).toBeNull();
      expect(consoleErrorSpy).toHaveBeenCalledWith('Failed to fetch DeepSeek balance:', expect.any(Error));
    } finally {
      consoleErrorSpy.mockRestore();
      process.env = previousEnv;
    }
  });
});
describe('askLlm — temperature resolution', () => {
  const model: UserChatModel = {
    id: 'kimi-fixed',
    label: 'Kimi Fixed',
    apiModelId: 'kimi-k2.5',
    providerId: 'test-provider',
    input: 0,
    cachedInput: 0,
    output: 0,
    streaming: true,
    supportsTemperature: false, // the provider rejects a temperature for this model
    supportsTools: true,
    supportsVision: false,
    supportsFiles: false,
    supportsThinking: false,
    contextWindow: 128000,
    enforceAlternatingRoles: false,
    maxTokensOverride: null,
    isBuiltIn: false,
    enabled: true,
  };

  const provider: LlmProvider = {
    id: 'test-provider',
    name: 'Test Provider',
    baseUrl: 'https://example.com/v1/chat/completions',
    messageFormat: 'openai',
    apiKeyEncrypted: 'key-encrypted',
    supportsWebSearch: false,
    requiresReasoningFallback: false,
    payloadOverridesJson: '',
    isBuiltIn: false,
  };

  beforeEach(() => {
    mockAuthGetState.mockReturnValue({ customInstructions: '', maxContextTokens: 16000 });
    mockProviderGetState.mockReturnValue({
      models: [model],
      getAvailableModels: (): UserChatModel[] => [model],
      getProviderForModel: (): LlmProvider => provider,
    });
    mockEstimateTokens.mockReturnValue({ promptTokens: 50, completionTokens: 75, totalTokens: 125 });
  });

  it('sends no temperature when the model does not accept one (askLlm)', async () => {
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: (): Promise<unknown> =>
        Promise.resolve({
          choices: [{ message: { content: 'forced temp response' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        }),
    } as unknown as Response);

    const { askLlm } = await import('../llmService');
    // We request 0.7, but the model takes no temperature: the provider default applies.
    await askLlm(model, 0.7, [user('Hi')]);

    const requestInit = mockFetch.mock.calls[0][1];
    const body = JSON.parse(requestBodyText(requestInit)) as Record<string, unknown>;
    expect(body).not.toHaveProperty('temperature');
  });

  it('sends no temperature in streaming requests when the model does not accept one (orchestrateLlmLoop)', async () => {
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    const mockStream = new ReadableStream({
      start(controller): void {
        controller.enqueue(
          new TextEncoder().encode(
            'data: {"choices":[{"delta":{"content":"streaming response"}}]}\n\ndata: [DONE]\n\n',
          ),
        );
        controller.close();
      },
    });

    mockFetch.mockResolvedValueOnce({
      ok: true,
      body: mockStream,
    } as unknown as Response);

    const { orchestrateLlmLoop } = await import('../llmService');
    await orchestrateLlmLoop(model, 0.5, [user('Hi')], () => {
      /* no-op */
    });

    const requestInit = mockFetch.mock.calls[0][1];
    const body = JSON.parse(requestBodyText(requestInit)) as Record<string, unknown>;
    expect(body).not.toHaveProperty('temperature');
  });

  it('sends the requested temperature when the model accepts one', async () => {
    const adjustable: UserChatModel = { ...model, id: 'adjustable', supportsTemperature: true };
    mockProviderGetState.mockReturnValue({
      models: [adjustable],
      getAvailableModels: (): UserChatModel[] => [adjustable],
      getProviderForModel: (): LlmProvider => provider,
    });
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: (): Promise<unknown> =>
        Promise.resolve({
          choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        }),
    } as unknown as Response);

    const { askLlm } = await import('../llmService');
    await askLlm(adjustable, 0.7, [user('Hi')]);

    const body = JSON.parse(requestBodyText(mockFetch.mock.calls[0][1])) as { temperature?: number };
    expect(body.temperature).toBe(0.7);
  });
});

describe('generateMinimaxImage', () => {
  beforeEach(() => {
    mockProviderGetState.mockReturnValue({
      providers: [{ id: 'builtin-minimax', apiKeyEncrypted: 'minimax-key' }],
    });
  });

  it('returns base64 image data on success', async () => {
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: (): Promise<unknown> =>
        Promise.resolve({
          data: { image_base64: ['base64-image-data-here'] },
        }),
    } as unknown as Response);

    const { generateMinimaxImage } = await import('../llmService');
    const result = await generateMinimaxImage('a cute cat');

    expect(result.base64).toBe('base64-image-data-here');
    expect(mockFetch).toHaveBeenCalledWith(
      expect.stringContaining('image_generation'),
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('throws when API returns an error', async () => {
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 400,
    } as unknown as Response);

    const { generateMinimaxImage } = await import('../llmService');
    await expect(generateMinimaxImage('test')).rejects.toThrow();
  });
});

describe('generateMinimaxMusic', () => {
  beforeEach(() => {
    jest.spyOn(console, 'debug').mockImplementation((..._args: unknown[]): void => {});
    mockProviderGetState.mockReturnValue({
      providers: [{ id: 'builtin-minimax', apiKeyEncrypted: 'minimax-key' }],
    });
  });

  it('returns audioHex on success', async () => {
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: (): Promise<unknown> =>
        Promise.resolve({
          base_resp: { status_code: 0, status_msg: 'success' },
          data: { audio: 'deadbeef1234' },
        }),
    } as unknown as Response);

    const { generateMinimaxMusic } = await import('../llmService');
    const result = await generateMinimaxMusic('jazz melody', 'lyrics here');

    expect(result.audioHex).toBe('deadbeef1234');
    expect(mockFetch).toHaveBeenCalledWith(
      expect.stringContaining('music'),
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('throws when API returns an error', async () => {
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    mockFetch.mockResolvedValueOnce({ ok: false, status: 500 } as unknown as Response);

    const { generateMinimaxMusic } = await import('../llmService');
    await expect(generateMinimaxMusic('test')).rejects.toThrow();
  });
});

describe('generateMinimaxSpeech', () => {
  beforeEach(() => {
    mockProviderGetState.mockReturnValue({
      providers: [{ id: 'builtin-minimax', apiKeyEncrypted: 'minimax-key' }],
    });
  });

  it('returns audioHex on success', async () => {
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: (): Promise<unknown> =>
        Promise.resolve({
          base_resp: { status_code: 0, status_msg: 'success' },
          data: { audio: 'cafebabe5678' },
        }),
    } as unknown as Response);

    const { generateMinimaxSpeech } = await import('../llmService');
    const result = await generateMinimaxSpeech('Hello world', 'English_Graceful_Lady');

    expect(result.audioHex).toBe('cafebabe5678');
  });

  it('sends correct payload to MiniMax speech API', async () => {
    const mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    Object.defineProperty(globalThis, 'fetch', { value: mockFetch, writable: true });

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: (): Promise<unknown> => Promise.resolve({ base_resp: { status_code: 0 }, data: { audio: 'test' } }),
    } as unknown as Response);

    const { generateMinimaxSpeech } = await import('../llmService');
    await generateMinimaxSpeech('Hello', 'English_Graceful_Lady');

    const requestBody = mockFetch.mock.calls[0][1]?.body;
    if (typeof requestBody !== 'string') throw new Error('Expected a JSON request body');
    const callBody = JSON.parse(requestBody) as {
      voice_setting: { voice_id: string; speed: number; vol: number };
    };
    expect(callBody.voice_setting.voice_id).toBe('English_Graceful_Lady');
    expect(callBody.voice_setting.speed).toBe(1);
    expect(callBody.voice_setting.vol).toBe(1);
  });
});

describe('estimateStreamedTokens — with cost calculation', () => {
  it('returns costUsd when calculateCostUSD succeeds', async () => {
    const model = createUserChatModel({ enforceAlternatingRoles: false });
    mockEstimateTokens.mockReturnValue({ promptTokens: 100, completionTokens: 50, totalTokens: 150 });
    mockCalculateCostUSD.mockReturnValue(2.5);

    const { estimateStreamedTokens } = await import('../llmService');
    const result = estimateStreamedTokens(model, [user('hi')], 'short answer');

    expect(result.costUsd).toBe(2.5);
  });
});

describe('findOldestRemovableUnit', () => {
  const systemMessage: LlmMessage = { role: 'system', content: 'system' };
  const userMessage: LlmMessage = { role: 'user', content: 'hi' };
  const toolCallAssistant: LlmMessage = {
    role: 'assistant',
    content: null,
    tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'pixel_edit', arguments: '{}' } }],
  };
  const toolResult: LlmMessage = { role: 'tool', tool_call_id: 'call-1', name: 'pixel_edit', content: 'ok' };

  it('takes an assistant tool call together with all of its results', () => {
    const messages = [systemMessage, toolCallAssistant, toolResult, toolResult, userMessage];

    expect(findOldestRemovableUnit(messages, 10, 0)).toEqual({ start: 1, count: 3 });
  });

  it('removes a plain message on its own', () => {
    const messages = [systemMessage, userMessage, userMessage];

    expect(findOldestRemovableUnit(messages, 10, 0)).toEqual({ start: 1, count: 1 });
  });

  it('refuses to split a tool group to fit the budget', () => {
    const messages = [systemMessage, toolCallAssistant, toolResult, toolResult, userMessage];

    expect(findOldestRemovableUnit(messages, 2, 0)).toBeNull();
  });

  it('returns null when only system messages remain', () => {
    const messages: LlmMessage[] = [systemMessage, { role: 'system', content: 'another' }];

    expect(findOldestRemovableUnit(messages, 10, 0)).toBeNull();
  });
});

// ── Audit bug fixes, phase 3: LLM requests ─────────────────────────────────────

/** Counts one token per character of string content so tests can size a history exactly. */
const charCountEstimate = (messages: LlmMessage[]): ReturnType<typeof estimateTokens> => {
  const promptTokens = messages.reduce(
    (total, message) => total + (typeof message.content === 'string' ? message.content.length : 0),
    0,
  );
  return { promptTokens, completionTokens: 0, totalTokens: promptTokens };
};

const OVER_ANY_BUDGET = { promptTokens: 10_000_000, completionTokens: 0, totalTokens: 10_000_000 };

interface SentBody {
  messages: { role: string; content: unknown; tool_calls?: unknown[] }[];
  thinking?: unknown;
  reasoning_effort?: unknown;
  output_config?: unknown;
}

/** Sends one non-streaming request and returns the JSON body that reached `fetch`. */
async function sendAndCaptureBody(
  model: UserChatModel,
  provider: LlmProvider,
  messages: LlmMessage[],
  maxContextTokens = 16000,
): Promise<SentBody> {
  const requestModel = { ...model, streaming: false };
  mockAuthGetState.mockReturnValue({ customInstructions: '', maxContextTokens });
  mockProviderGetState.mockReturnValue({
    models: [requestModel],
    getAvailableModels: (): UserChatModel[] => [requestModel],
    getProviderForModel: (): LlmProvider => provider,
  });
  // One reply that each adapter (Chat Completions, Anthropic Messages, Responses) can parse.
  const reply: unknown = {
    choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
    content: [{ type: 'text', text: 'ok' }],
    status: 'completed',
    output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }],
    usage: { prompt_tokens: 1, completion_tokens: 1, input_tokens: 1, output_tokens: 1 },
  };
  const originalFetch = globalThis.fetch;
  const mockFetch = jest
    .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
    .mockResolvedValue({ ok: true, json: (): Promise<unknown> => Promise.resolve(reply) } as Response);
  globalThis.fetch = mockFetch;
  try {
    await askLlm(requestModel, 0.7, messages);
  } finally {
    globalThis.fetch = originalFetch;
  }
  return JSON.parse(requestBodyText(mockFetch.mock.calls[0][1])) as SentBody;
}

describe('context budget', () => {
  const provider = createLlmProvider();
  const turns = (count: number, tokensEach: number): LlmMessage[] =>
    Array.from({ length: count }, (_, index) => {
      const content = `turn-${index} `.padEnd(tokensEach, '.');
      return index % 2 === 0 ? user(content) : asst(content);
    });

  beforeEach(() => {
    mockEstimateTokens.mockImplementation(charCountEstimate);
  });

  it('keeps as much of a 3,000-token history as a 4,000-token budget allows', async () => {
    // Budget is 4,000 with at most half of it reserved for the reply: 2,000 prompt tokens.
    const history = [...turns(5, 500), user('question '.padEnd(500, '.'))];

    const body = await sendAndCaptureBody(createUserChatModel(), provider, history, 4000);

    expect(body.messages.map((message) => message.content)).toEqual(history.slice(2).map((m) => m.content));
  });

  it('keeps more than two messages when the reply reserve is larger than the budget', async () => {
    const model = createUserChatModel({ maxTokensOverride: 32768 });
    const history = [...turns(9, 500), user('question '.padEnd(500, '.'))];

    const body = await sendAndCaptureBody(model, provider, history, 16000);

    expect(body.messages).toHaveLength(10);
  });

  it('caps the reply reserve at half of the usable context', () => {
    expect(computePromptTokenBudget({ contextWindow: 128000, maxTokensOverride: null }, 16000)).toBe(16000 - 4096);
    expect(computePromptTokenBudget({ contextWindow: 128000, maxTokensOverride: null }, 4000)).toBe(2000);
    expect(computePromptTokenBudget({ contextWindow: 128000, maxTokensOverride: 32768 }, 16000)).toBe(8000);
    expect(computePromptTokenBudget({ contextWindow: 8000, maxTokensOverride: null }, 64000)).toBe(3600);
  });

  // The context-size options offered in Settings ("Context Size" select).
  const settingsContextSizes = [4000, 8000, 16000, 32000, 64000];
  it.each(DEFAULT_MODELS.map((model): [string, UserChatModel] => [model.label, model]))(
    'leaves %s a prompt budget of at least 1,000 tokens at every context size',
    (_label, model) => {
      for (const contextSize of settingsContextSizes) {
        expect(computePromptTokenBudget(model, contextSize)).toBeGreaterThanOrEqual(1000);
      }
    },
  );
});

describe('context trimming keeps the current question', () => {
  const toolCall = (id: string): NonNullable<LlmMessage['tool_calls']>[number] => ({
    id,
    type: 'function',
    function: { name: 'web_search', arguments: '{"query":"x"}' },
  });
  const formats: {
    format: 'openai' | 'anthropic';
    assistantToolCall: (id: string) => LlmMessage;
    toolResult: (id: string) => LlmMessage;
  }[] = [
    {
      format: 'openai',
      assistantToolCall: (id): LlmMessage => ({ role: 'assistant', content: null, tool_calls: [toolCall(id)] }),
      toolResult: (id): LlmMessage => ({ role: 'tool', tool_call_id: id, name: 'web_search', content: `result ${id}` }),
    },
    {
      format: 'anthropic',
      assistantToolCall: (id): LlmMessage => ({
        role: 'assistant',
        content: [{ type: 'tool_use', id, name: 'web_search', input: { query: 'x' } }],
      }),
      toolResult: (id): LlmMessage => ({
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: id, content: `result ${id}` }],
      }),
    },
  ];

  /** Reduces each sent message to a short label so the surviving sequence is readable. */
  const shape = (body: SentBody): string[] =>
    body.messages.map((message) => {
      const blocks = Array.isArray(message.content) ? (message.content as { type?: string }[]) : [];
      if (message.role === 'tool' || blocks.some((block) => block.type === 'tool_result')) return 'tool-result';
      if (message.tool_calls || blocks.some((block) => block.type === 'tool_use')) return 'tool-call';
      return `${message.role}:${typeof message.content === 'string' ? message.content : ''}`;
    });

  beforeEach(() => {
    mockEstimateTokens.mockReturnValue(OVER_ANY_BUDGET);
  });

  describe.each(formats)('$format format', ({ format, assistantToolCall, toolResult }) => {
    const provider = createLlmProvider({ messageFormat: format });
    const model = createUserChatModel();
    // The Anthropic body carries the system prompt outside `messages`.
    const systemShape = format === 'openai' ? ['system:rules'] : [];

    it('keeps the user message when an over-budget request is in a tool loop', async () => {
      const body = await sendAndCaptureBody(model, provider, [
        system('rules'),
        asst('earlier answer'),
        user('current question'),
        assistantToolCall('call-1'),
        toolResult('call-1'),
      ]);

      expect(shape(body)).toEqual([...systemShape, 'user:current question', 'tool-call', 'tool-result']);
    });

    it('drops whole earlier tool rounds after the question but never the last one', async () => {
      const body = await sendAndCaptureBody(model, provider, [
        system('rules'),
        user('current question'),
        assistantToolCall('call-1'),
        toolResult('call-1'),
        assistantToolCall('call-2'),
        toolResult('call-2'),
      ]);

      expect(shape(body)).toEqual([...systemShape, 'user:current question', 'tool-call', 'tool-result']);
      expect(JSON.stringify(body.messages)).toContain('call-2');
      expect(JSON.stringify(body.messages)).not.toContain('call-1');
    });

    it('does not offer the current question or the only tool round for removal', () => {
      const messages = [system('rules'), user('current question'), assistantToolCall('call-1'), toolResult('call-1')];

      expect(findOldestRemovableUnit(messages, 10, 0)).toBeNull();
    });

    it('offers the oldest whole tool round after the question when a later round exists', () => {
      const messages = [
        system('rules'),
        user('current question'),
        assistantToolCall('call-1'),
        toolResult('call-1'),
        toolResult('call-1'),
        assistantToolCall('call-2'),
        toolResult('call-2'),
      ];

      expect(findOldestRemovableUnit(messages, 10, 0)).toEqual({ start: 2, count: 3 });
    });
  });
});

describe('ThinkTagStreamSplitter', () => {
  const run = (chunks: string[], open = '<think>', close = '</think>'): { content: string; reasoning: string } => {
    let content = '';
    let reasoning = '';
    const splitter = new ThinkTagStreamSplitter(
      open,
      close,
      (token: string): void => {
        content += token;
      },
      (token: string): void => {
        reasoning += token;
      },
    );
    for (const chunk of chunks) splitter.handleToken(chunk);
    splitter.flush();
    expect(splitter.contentAccumulated).toBe(content);
    expect(splitter.reasoningAccumulated).toBe(reasoning);
    return { content, reasoning };
  };

  it('keeps a "<" that ends a chunk but does not start a tag', () => {
    expect(run(['if (a <', ' b) {'])).toEqual({ content: 'if (a < b) {', reasoning: '' });
  });

  it('switches to the closing tag within a single chunk', () => {
    expect(run(['<think>abc</think>hello'])).toEqual({ content: 'hello', reasoning: 'abc' });
  });

  it('recognises a closing tag split across chunks', () => {
    expect(run(['<think>a', 'bc</th', 'ink>hello'])).toEqual({ content: 'hello', reasoning: 'abc' });
  });

  it('recognises tags delivered one character per chunk', () => {
    expect(run([...'pre<think>abc</think>hello'])).toEqual({ content: 'prehello', reasoning: 'abc' });
  });

  it('flushes a trailing "<" at the very end of the stream', () => {
    expect(run(['a <'])).toEqual({ content: 'a <', reasoning: '' });
    expect(run(['<think>x <'])).toEqual({ content: '', reasoning: 'x <' });
  });

  it('matches tags regardless of case', () => {
    expect(run(['<THINK>abc</Think>hello'])).toEqual({ content: 'hello', reasoning: 'abc' });
    expect(run(['<TH', 'INK>abc</THI', 'NK>hello'])).toEqual({ content: 'hello', reasoning: 'abc' });
  });

  it('handles several thinking sections in one stream', () => {
    expect(run(['a<think>1</think>b<think>2</think>c'])).toEqual({ content: 'abc', reasoning: '12' });
  });
});

describe('non-streaming replies with tool calls', () => {
  const model = createUserChatModel({ streaming: false, supportsTools: true });
  const provider = createLlmProvider();
  const tool = { type: 'function' as const, function: { name: 'lookup', parameters: { type: 'object' } } };
  const originalFetch = globalThis.fetch;
  let mockFetch: jest.MockedFunction<typeof fetch>;
  const jsonReply = (data: unknown): Response =>
    ({ ok: true, json: (): Promise<unknown> => Promise.resolve(data) }) as Response;

  beforeEach(() => {
    mockEstimateTokens.mockReturnValue({ promptTokens: 0, completionTokens: 0, totalTokens: 0 });
    mockAuthGetState.mockReturnValue({ customInstructions: '', maxContextTokens: 16000 });
    mockProviderGetState.mockReturnValue({
      models: [model],
      getAvailableModels: (): UserChatModel[] => [model],
      getProviderForModel: (): LlmProvider => provider,
    });
    mockFetch = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    globalThis.fetch = mockFetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  const toolCallReply = {
    choices: [
      {
        finish_reason: 'tool_calls',
        message: {
          content: null,
          tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'lookup', arguments: '{"q":"x"}' } }],
        },
      },
    ],
    usage: { prompt_tokens: 7, completion_tokens: 3 },
  };

  it('parses a reply with null content and a tool call to empty content plus the call', async () => {
    mockFetch.mockResolvedValueOnce(jsonReply(toolCallReply));

    const result = await askLlm(model, 0.7, [user('Hi')], [tool]);

    expect(result.content).toBe('');
    expect(result.rawContent).toBe('');
    expect(result.toolCalls).toEqual([
      { id: 'call-1', type: 'function', function: { name: 'lookup', arguments: '{"q":"x"}' } },
    ]);
    expect(result.promptTokens).toBe(7);
  });

  it('parses a reply without usage with zero token counts', async () => {
    mockFetch.mockResolvedValueOnce(jsonReply({ choices: [{ message: { content: 'Hello' }, finish_reason: 'stop' }] }));

    const result = await askLlm(model, 0.7, [user('Hi')]);

    expect(result.content).toBe('Hello');
    expect(result.promptTokens).toBe(0);
    expect(result.completionTokens).toBe(0);
  });

  it('still rejects a reply that has neither content nor tool calls', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonReply({ choices: [{ message: { content: null } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }),
    );

    await expect(askLlm(model, 0.7, [user('Hi')])).rejects.toThrow('unexpected message format');
  });

  it('runs the tool loop from a null-content tool call to the final answer', async () => {
    mockFetch.mockResolvedValueOnce(jsonReply(toolCallReply)).mockResolvedValueOnce(
      jsonReply({
        choices: [{ message: { content: 'Done' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 9, completion_tokens: 2 },
      }),
    );
    const execute = jest.fn((): Promise<string> => Promise.resolve('found it'));

    const result = await orchestrateLlmLoop(
      model,
      0.7,
      [user('Hi')],
      undefined,
      undefined,
      undefined,
      execute,
      undefined,
      [tool],
    );

    expect(execute).toHaveBeenCalledWith('lookup', '{"q":"x"}', 1);
    expect(result.finalContent).toBe('Done');
    expect(result.toolLoopTrace[0].llmResponse.content).toBe('');
    expect(result.totalPromptTokens).toBe(16);
    const second = JSON.parse(requestBodyText(mockFetch.mock.calls[1][1])) as SentBody;
    expect(second.messages.map((message) => message.role)).toEqual(['user', 'assistant', 'tool']);
    expect(second.messages[2].content).toBe('found it');
  });
});

describe('thinking and effort fields follow the model', () => {
  const openAiProvider = createLlmProvider();
  const anthropicProvider = createLlmProvider({ messageFormat: 'anthropic' });

  beforeEach(() => {
    mockEstimateTokens.mockReturnValue({ promptTokens: 1, completionTokens: 1, totalTokens: 2 });
    // What the composer leaves behind after the user picked "Off" / "High" on a thinking model.
    useChatStore.setState({ thinkingMode: 'disabled', reasoningEffort: 'high' });
  });

  afterEach(() => {
    useChatStore.setState({ thinkingMode: null, reasoningEffort: null });
  });

  it('sends neither field to an OpenAI-format model that does not support thinking', async () => {
    const body = await sendAndCaptureBody(createUserChatModel({ supportsThinking: false }), openAiProvider, [
      user('Hi'),
    ]);

    expect(body).not.toHaveProperty('thinking');
    expect(body).not.toHaveProperty('reasoning_effort');
  });

  it('sends neither field to an Anthropic-format model that does not support thinking', async () => {
    const body = await sendAndCaptureBody(createUserChatModel({ supportsThinking: false }), anthropicProvider, [
      user('Hi'),
    ]);

    expect(body).not.toHaveProperty('thinking');
    expect(body).not.toHaveProperty('output_config');
  });

  it('still sends the composer choices to a model that supports thinking', async () => {
    const body = await sendAndCaptureBody(createUserChatModel({ supportsThinking: true }), openAiProvider, [
      user('Hi'),
    ]);

    expect(body.thinking).toEqual({ type: 'disabled' });
    expect(body.reasoning_effort).toBe('high');
  });

  it("still sends a model's own thinking toggle and effort when it does not support thinking", async () => {
    const model = createUserChatModel({ supportsThinking: false, thinkingToggle: 'enabled', reasoningEffort: 'low' });

    const body = await sendAndCaptureBody(model, openAiProvider, [user('Hi')]);

    expect(body.thinking).toEqual({ type: 'enabled' });
    expect(body.reasoning_effort).toBe('low');
  });

  /** The thinking and effort fields of a request body, wherever the wire format puts them. */
  const thinkingFields = (body: SentBody): Record<string, unknown> => {
    const raw = body as unknown as Record<string, unknown>;
    return {
      thinking: raw.thinking,
      reasoning_effort: raw.reasoning_effort,
      output_config: raw.output_config,
      reasoning: raw.reasoning,
    };
  };

  it.each(DEFAULT_MODELS.map((model): [string, UserChatModel] => [model.label, model]))(
    'built-in %s receives the composer choices only if it supports thinking',
    async (_label, model) => {
      const providerDefinition = DEFAULT_PROVIDERS.find((candidate) => candidate.id === model.providerId);
      if (!providerDefinition) throw new Error(`No built-in provider for ${model.id}`);
      const provider: LlmProvider = { ...providerDefinition, apiKeyEncrypted: '' };

      const withChoices = thinkingFields(await sendAndCaptureBody(model, provider, [user('Hi')]));
      useChatStore.setState({ thinkingMode: null, reasoningEffort: null });
      const withoutChoices = thinkingFields(await sendAndCaptureBody(model, provider, [user('Hi')]));

      // A model without thinking support must send exactly what it sends when the composer was never touched.
      expect(model.supportsThinking || JSON.stringify(withChoices) === JSON.stringify(withoutChoices)).toBe(true);
    },
  );
});
