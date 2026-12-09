import { MESSAGE_PREVIEW_LIMIT, SCRATCHPAD_LIMIT } from '../../constants';
import { Message, Topic } from '../../database/AthenaDb';
import { createTopic, createMessage } from '../../testUtils';
import { DEFAULT_MODELS } from '../../types/provider';
import { encode } from 'gpt-tokenizer';
import { askLlm } from '../../services/llmService';
import { getDefaultTopicNameModel } from '../../components/ModelSelector';

let mockDbMessages: Message[] = [];
let lastBulkAddedMessages: Message[] = [];

const mockAuthGetState = jest.fn();
const mockHasAnyApiKey = jest.fn<boolean, []>();
const mockAddNotification = jest.fn((_title: string, _message?: string): undefined => {
  return undefined;
});
const mockTopicsToArray = jest.fn<Promise<Topic[]>, []>();
const mockTopicsAdd = jest.fn<Promise<void>, [Topic]>();
const mockTopicsDelete = jest.fn<Promise<void>, [string]>();
const mockTopicsBulkDelete = jest.fn<Promise<void>, [string[]]>();
const mockDbBulkAdd = jest.fn<Promise<void>, [Message[]]>();
const mockMessagesDelete = jest.fn<Promise<number>, [Message[]]>();
const mockMessagesAnyOfDelete = jest.fn<Promise<number>, [string[]]>();
const mockTopicsUpdate = jest.fn<Promise<number>, [string, Partial<Topic>]>();
const mockDbTransaction = jest.fn<Promise<void>, [string, unknown[], () => Promise<void>]>();
const mockMessagesToArray = jest.fn<Promise<Message[]>, []>();
const mockChecklistGroupsPrimaryKeys = jest.fn<Promise<string[]>, [string[]]>();
const mockChecklistTabsAnyOfDelete = jest.fn<Promise<number>, [string[]]>();
const mockChecklistGroupsAnyOfDelete = jest.fn<Promise<number>, [string[]]>();
const mockChecklistItemsAnyOfDelete = jest.fn<Promise<number>, [string[]]>();
const mockChecklistHistoryAnyOfDelete = jest.fn<Promise<number>, [string[]]>();
const mockLlmOperationUsagesAnyOfDelete = jest.fn<Promise<number>, [string[]]>();
const mockLlmOperationUsagesAdd = jest.fn<Promise<void>, [unknown]>();
const mockOperationLeasesAnyOfDelete = jest.fn<Promise<number>, [string[]]>();
const mockLearningCyclesPrimaryKeys = jest.fn<Promise<string[]>, [string[]]>().mockResolvedValue([]);
const mockLearningCyclesAnyOfDelete = jest.fn<Promise<number>, [string[]]>().mockResolvedValue(0);
const mockLearningDaysAnyOfDelete = jest.fn<Promise<number>, [string[]]>().mockResolvedValue(0);
const mockMessagesGet = jest.fn<Promise<Message | undefined>, [string]>();
const mockMessagesUpdate = jest.fn<Promise<number>, [string, Partial<Message>]>();
const mockRequestLazySummary = jest.fn<undefined, [string, string]>();
const mockFetchMessages = jest.fn<Promise<void>, [string, string?]>();

jest.mock('gpt-tokenizer', () => ({
  encode: jest.fn((text: string): number[] => new Array<number>(text.length).fill(0)),
}));

jest.mock('../../store/AuthStore', () => ({
  useAuthStore: {
    getState: (): ReturnType<typeof mockAuthGetState> => mockAuthGetState(),
  },
}));

jest.mock('../../store/NotificationStore', () => ({
  useNotificationStore: {
    getState: (): { addNotification: (title: string, message?: string) => void } => ({
      addNotification: (...args: [string, string?]): void => {
        mockAddNotification(...args);
      },
    }),
  },
}));

jest.mock('../../store/ProviderStore', () => ({
  useProviderStore: {
    getState: (): { hasAnyApiKey: () => boolean; providers: [] } => ({
      hasAnyApiKey: (): boolean => mockHasAnyApiKey(),
      providers: [],
    }),
  },
}));

jest.mock('../../store/ChatStore', () => ({
  useChatStore: {
    getState: (): { fetchMessages: (topicId: string, forkId?: string) => Promise<void> } => ({
      fetchMessages: (...args: [string, string?]): Promise<void> => mockFetchMessages(...args),
    }),
  },
}));

jest.mock('../../services/llmService', () => ({
  askLlm: jest.fn(),
}));

jest.mock('../../services/summaryScheduler', () => ({
  requestLazySummary: (...args: [string, string]): void => {
    mockRequestLazySummary(...args);
  },
}));

// Deleting a topic first records its usage in the analytics ledger. That needs
// a real database (see analyticsRetention.integration.test.ts), not this mock.
jest.mock('../../services/analyticsRollupService', () => ({
  ...jest.requireActual<typeof import('../../services/analyticsRollupService')>(
    '../../services/analyticsRollupService',
  ),
  rollupBeforeDelete: (): Promise<void> => Promise.resolve(),
}));

jest.mock('../../components/ModelSelector', () => ({
  getDefaultTopicNameModel: jest.fn(),
  calculateCostUSD: jest.fn((): number => 0),
  getProviderFormatForModel: jest.fn((): string => 'openai'),
  getRecordedPeakMultiplier: jest.fn((): undefined => undefined),
}));

jest.mock('../../database/AthenaDb', () => ({
  athenaDb: {
    topics: {
      orderBy: (_field: string): { reverse: () => { toArray: (...args: []) => Promise<Topic[]> } } => ({
        reverse: (): { toArray: (...args: []) => Promise<Topic[]> } => ({
          toArray: (...args: []): Promise<Topic[]> => mockTopicsToArray(...args),
        }),
      }),
      add: (...args: [Topic]): Promise<void> => mockTopicsAdd(...args),
      delete: (...args: [string]): Promise<void> => mockTopicsDelete(...args),
      bulkDelete: (...args: [string[]]): Promise<void> => mockTopicsBulkDelete(...args),
      update: (...args: [string, Partial<Topic>]): Promise<number> => mockTopicsUpdate(...args),
    },
    messages: {
      where: (
        field: string,
      ): {
        equals: (topicId: string) => {
          and: (predicate: (message: Message) => boolean) => {
            toArray: () => Promise<Message[]>;
            delete: () => Promise<number>;
          };
        };
        anyOf: (ids: string[]) => { delete: () => Promise<number> };
      } => ({
        equals: (
          topicId: string,
        ): {
          toArray: () => Promise<Message[]>;
          and: (predicate: (message: Message) => boolean) => {
            toArray: () => Promise<Message[]>;
            delete: () => Promise<number>;
          };
        } => ({
          toArray: (): Promise<Message[]> => {
            if (field !== 'topicId') {
              return Promise.resolve([]);
            }
            return Promise.resolve(mockDbMessages.filter((m) => m.topicId === topicId));
          },
          and: (
            predicate: (message: Message) => boolean,
          ): { toArray: () => Promise<Message[]>; delete: () => Promise<number> } => ({
            toArray: (): Promise<Message[]> => {
              if (field !== 'topicId') {
                return Promise.resolve([]);
              }
              return Promise.resolve(mockDbMessages.filter((m) => m.topicId === topicId).filter(predicate));
            },
            delete: (): Promise<number> => {
              if (field !== 'topicId') {
                return Promise.resolve(0);
              }
              const matching = mockDbMessages.filter((m) => m.topicId === topicId).filter(predicate);
              return mockMessagesDelete(matching);
            },
          }),
        }),
        anyOf: (ids: string[]): { delete: () => Promise<number> } => ({
          delete: (): Promise<number> => mockMessagesAnyOfDelete(ids),
        }),
      }),
      bulkAdd: (...args: [Message[]]): Promise<void> => mockDbBulkAdd(...args),
      toArray: (): Promise<Message[]> => mockMessagesToArray(),
      get: (...args: [string]): Promise<Message | undefined> => mockMessagesGet(...args),
      update: (...args: [string, Partial<Message>]): Promise<number> => mockMessagesUpdate(...args),
    },
    checklistGroups: {
      where: (): {
        anyOf: (ids: string[]) => { primaryKeys: () => Promise<string[]>; delete: () => Promise<number> };
      } => ({
        anyOf: (ids: string[]): { primaryKeys: () => Promise<string[]>; delete: () => Promise<number> } => ({
          primaryKeys: (): Promise<string[]> => mockChecklistGroupsPrimaryKeys(ids),
          delete: (): Promise<number> => mockChecklistGroupsAnyOfDelete(ids),
        }),
      }),
    },
    checklistTabs: {
      where: (): { anyOf: (ids: string[]) => { delete: () => Promise<number> } } => ({
        anyOf: (ids: string[]): { delete: () => Promise<number> } => ({
          delete: (): Promise<number> => mockChecklistTabsAnyOfDelete(ids),
        }),
      }),
    },
    checklistItems: {
      where: (): { anyOf: (ids: string[]) => { delete: () => Promise<number> } } => ({
        anyOf: (ids: string[]): { delete: () => Promise<number> } => ({
          delete: (): Promise<number> => mockChecklistItemsAnyOfDelete(ids),
        }),
      }),
    },
    checklistHistory: {
      where: (): { anyOf: (ids: string[]) => { delete: () => Promise<number> } } => ({
        anyOf: (ids: string[]): { delete: () => Promise<number> } => ({
          delete: (): Promise<number> => mockChecklistHistoryAnyOfDelete(ids),
        }),
      }),
    },
    llmOperationUsages: {
      add: (usage: unknown): Promise<void> => mockLlmOperationUsagesAdd(usage),
      where: (): { anyOf: (ids: string[]) => { delete: () => Promise<number> } } => ({
        anyOf: (ids: string[]): { delete: () => Promise<number> } => ({
          delete: (): Promise<number> => mockLlmOperationUsagesAnyOfDelete(ids),
        }),
      }),
    },
    operationLeases: {
      where: (): { anyOf: (ids: string[]) => { delete: () => Promise<number> } } => ({
        anyOf: (ids: string[]): { delete: () => Promise<number> } => ({
          delete: (): Promise<number> => mockOperationLeasesAnyOfDelete(ids),
        }),
      }),
    },
    learningCycles: {
      where: (): {
        anyOf: (ids: string[]) => { primaryKeys: () => Promise<string[]>; delete: () => Promise<number> };
      } => ({
        anyOf: (ids: string[]): { primaryKeys: () => Promise<string[]>; delete: () => Promise<number> } => ({
          primaryKeys: (): Promise<string[]> => mockLearningCyclesPrimaryKeys(ids),
          delete: (): Promise<number> => mockLearningCyclesAnyOfDelete(ids),
        }),
      }),
    },
    learningDays: {
      where: (): { anyOf: (ids: string[]) => { delete: () => Promise<number> } } => ({
        anyOf: (ids: string[]): { delete: () => Promise<number> } => ({
          delete: (): Promise<number> => mockLearningDaysAnyOfDelete(ids),
        }),
      }),
    },
    transaction: (...args: [string, unknown[], () => Promise<void>]): Promise<void> => mockDbTransaction(...args),
  },
}));

import { onTopicsDeleted, useTopicStore } from '../../store/TopicStore';

const mockEncode = encode as jest.MockedFunction<typeof encode>;
const mockAskLlm = askLlm as jest.MockedFunction<typeof askLlm>;
const mockGetDefaultTopicNameModel = getDefaultTopicNameModel as jest.MockedFunction<typeof getDefaultTopicNameModel>;

describe('TopicStore.getTopicContext', () => {
  beforeEach(() => {
    mockDbMessages = [];
    lastBulkAddedMessages = [];
    mockAddNotification.mockReset();
    mockTopicsToArray.mockReset();
    mockTopicsAdd.mockReset();
    mockTopicsDelete.mockReset();
    mockTopicsBulkDelete.mockReset();
    mockDbBulkAdd.mockReset();
    mockMessagesDelete.mockReset();
    mockMessagesAnyOfDelete.mockReset();
    mockTopicsUpdate.mockReset();
    mockDbTransaction.mockReset();
    mockMessagesToArray.mockReset();
    mockChecklistGroupsPrimaryKeys.mockReset();
    mockChecklistTabsAnyOfDelete.mockReset();
    mockChecklistGroupsAnyOfDelete.mockReset();
    mockChecklistItemsAnyOfDelete.mockReset();
    mockChecklistHistoryAnyOfDelete.mockReset();
    mockLlmOperationUsagesAnyOfDelete.mockReset();
    mockOperationLeasesAnyOfDelete.mockReset();
    mockMessagesGet.mockReset();
    mockMessagesUpdate.mockReset();
    mockRequestLazySummary.mockReset();
    mockHasAnyApiKey.mockReset();
    mockAskLlm.mockReset();
    mockGetDefaultTopicNameModel.mockReset();
    mockEncode.mockImplementation((text: string): number[] => new Array<number>(text.length).fill(0));

    mockDbBulkAdd.mockImplementation((messages: Message[]): Promise<void> => {
      lastBulkAddedMessages = messages;
      return Promise.resolve();
    });
    mockTopicsToArray.mockResolvedValue([]);
    mockTopicsAdd.mockResolvedValue();
    mockTopicsDelete.mockResolvedValue();
    mockTopicsBulkDelete.mockResolvedValue();
    mockMessagesDelete.mockResolvedValue(0);
    mockMessagesAnyOfDelete.mockResolvedValue(0);
    mockTopicsUpdate.mockResolvedValue(1);
    mockHasAnyApiKey.mockReturnValue(false);
    mockDbTransaction.mockImplementation(
      async (_mode: string, _tables: unknown[], callback: () => Promise<void>): Promise<void> => {
        await callback();
      },
    );
    mockMessagesToArray.mockResolvedValue([]);
    mockChecklistGroupsPrimaryKeys.mockResolvedValue([]);
    mockChecklistTabsAnyOfDelete.mockResolvedValue(0);
    mockChecklistGroupsAnyOfDelete.mockResolvedValue(0);
    mockChecklistItemsAnyOfDelete.mockResolvedValue(0);
    mockChecklistHistoryAnyOfDelete.mockResolvedValue(0);
    mockLlmOperationUsagesAnyOfDelete.mockResolvedValue(0);
    mockLlmOperationUsagesAdd.mockResolvedValue(undefined);
    mockOperationLeasesAnyOfDelete.mockResolvedValue(0);
    mockLearningCyclesPrimaryKeys.mockReset().mockResolvedValue([]);
    mockLearningCyclesAnyOfDelete.mockReset().mockResolvedValue(0);
    mockLearningDaysAnyOfDelete.mockReset().mockResolvedValue(0);
    mockMessagesGet.mockImplementation((id: string): Promise<Message | undefined> => {
      return Promise.resolve(mockDbMessages.find((m) => m.id === id));
    });
    mockMessagesUpdate.mockImplementation((id: string, patch: Partial<Message>): Promise<number> => {
      const index = mockDbMessages.findIndex((m) => m.id === id);
      if (index >= 0) {
        mockDbMessages[index] = { ...mockDbMessages[index], ...patch };
      }
      return Promise.resolve(index >= 0 ? 1 : 0);
    });

    const uuidSequence = ['uuid-default-1', 'uuid-default-2', 'uuid-default-3'];
    let uuidIndex = 0;
    Object.defineProperty(globalThis, 'crypto', {
      value: {
        randomUUID: jest.fn(() => uuidSequence[uuidIndex++] ?? `uuid-default-${uuidIndex}`),
      },
      configurable: true,
    });

    mockAuthGetState.mockReturnValue({
      defaultMaxContextMessages: 4,
      maxContextTokens: 10000,
      contextWindowRatio: 0.75,
      messageRetrievalEnabled: true,
    });

    useTopicStore.setState({ topics: [createTopic({ id: 'topic-1', name: 'Topic', activeForkId: 'main' })] });
  });

  it.each(['deleted-active', 'missing-active', 'deleted-latest'] as const)(
    'CTX-01 retains a surviving answer with %s response selection',
    async (selection) => {
      mockDbMessages = [
        createMessage({
          id: 'question',
          topicId: 'topic-1',
          activeResponseId: selection === 'deleted-latest' ? undefined : 'removed',
          created: '2024-01-01T00:00:00Z',
        }),
        createMessage({
          id: 'surviving',
          topicId: 'topic-1',
          type: 'assistant',
          parentMessageId: 'question',
          content: 'Valid answer',
          created: '2024-01-01T00:01:00Z',
        }),
      ];
      if (selection !== 'missing-active') {
        mockDbMessages.push(
          createMessage({
            id: 'removed',
            topicId: 'topic-1',
            type: 'assistant',
            parentMessageId: 'question',
            isDeleted: true,
            created: '2024-01-01T00:02:00Z',
          }),
        );
      }
      const context = await useTopicStore.getState().getTopicContext('topic-1');
      expect(context.map(({ id }) => id)).toContain('surviving');
      expect(context.map(({ id }) => id)).not.toContain('removed');
    },
  );

  it('merges clarification messages into the preceding assistant turn', async () => {
    mockAuthGetState.mockReturnValue({
      defaultMaxContextMessages: 20,
      maxContextTokens: 100000,
      contextWindowRatio: 0.75,
      messageRetrievalEnabled: false,
    });

    const u1 = createMessage({
      topicId: 'topic-1',
      forkId: 'main',
      id: 'u1',
      type: 'user',
      content: 'Original question',
      created: '2024-01-01T00:00:00.000Z',
    });
    const a1 = createMessage({
      topicId: 'topic-1',
      forkId: 'main',
      id: 'a1',
      type: 'assistant',
      content: 'Part 1 answer',
      created: '2024-01-01T00:01:00.000Z',
      parentMessageId: 'u1',
    });
    const c1 = createMessage({
      topicId: 'topic-1',
      forkId: 'main',
      id: 'c1',
      type: 'assistant',
      content: 'Which framework do you use?',
      created: '2024-01-01T00:02:00.000Z',
      isClarification: true,
    });
    const u2 = createMessage({
      topicId: 'topic-1',
      forkId: 'main',
      id: 'u2',
      type: 'user',
      content: 'React',
      created: '2024-01-01T00:03:00.000Z',
    });
    const a2 = createMessage({
      topicId: 'topic-1',
      forkId: 'main',
      id: 'a2',
      type: 'assistant',
      content: 'Part 2 answer',
      created: '2024-01-01T00:04:00.000Z',
      parentMessageId: 'u2',
    });

    mockDbMessages = [u1, a1, c1, u2, a2];

    const context = await useTopicStore.getState().getTopicContext('topic-1');

    expect(context.some((m) => m.isClarification)).toBe(false);
    const part1 = context.find((m) => m.id === 'a1');
    expect(part1?.content).toContain('Part 1 answer');
    expect(part1?.content).toContain('Which framework do you use?');
    const part2 = context.find((m) => m.id === 'a2');
    expect(part2?.content).toBe('Part 2 answer');
  });

  it('always keeps at least the previous Q&A pair in context even with a low message cap', async () => {
    useTopicStore.setState({
      topics: [createTopic({ id: 'topic-1', name: 'Topic', activeForkId: 'main', maxContextMessages: 1 })],
    });

    const u1 = createMessage({
      topicId: 'topic-1',
      forkId: 'main',
      id: 'u1',
      type: 'user',
      content: 'Question 1',
      created: '2024-01-01T00:00:00.000Z',
    });
    const a1 = createMessage({
      topicId: 'topic-1',
      forkId: 'main',
      id: 'a1',
      type: 'assistant',
      content: 'Answer 1',
      created: '2024-01-01T00:01:00.000Z',
      parentMessageId: 'u1',
    });
    const u2 = createMessage({
      topicId: 'topic-1',
      forkId: 'main',
      id: 'u2',
      type: 'user',
      content: 'Question 2',
      created: '2024-01-01T00:02:00.000Z',
    });
    const a2 = createMessage({
      topicId: 'topic-1',
      forkId: 'main',
      id: 'a2',
      type: 'assistant',
      content: 'Answer 2',
      created: '2024-01-01T00:03:00.000Z',
      parentMessageId: 'u2',
    });

    mockDbMessages = [u1, a1, u2, a2];

    const context = await useTopicStore.getState().getTopicContext('topic-1');
    const ids = context.map((m) => m.id);

    expect(ids).toContain('u2');
    expect(ids).toContain('a2');
  });

  it('keeps pinned messages full and truncates old non-pinned long messages', async () => {
    useTopicStore.setState({
      topics: [createTopic({ id: 'topic-1', name: 'Topic', activeForkId: 'main', maxContextMessages: 5 })],
    });
    const longContent = 'L'.repeat(MESSAGE_PREVIEW_LIMIT + 40);

    const pinnedOld = createMessage({
      topicId: 'topic-1',
      forkId: 'main',
      id: 'old-user-message',
      type: 'user',
      content: longContent,
      summary: 'Key details from old message',
      includeInContext: true,
      created: '2024-01-01T00:00:00.000Z',
    });
    // Add enough messages to push old messages outside the keep-full window
    const extraMessages = Array.from({ length: 6 }, (_, i) => [
      createMessage({
        topicId: 'topic-1',
        forkId: 'main',
        id: `extra-u-${i}`,
        type: 'user',
        content: `Extra user ${i}`,
        created: new Date(`2024-01-01T00:0${i + 1}:00.000Z`).toISOString(),
      }),
      createMessage({
        topicId: 'topic-1',
        forkId: 'main',
        id: `extra-a-${i}`,
        type: 'assistant',
        content: 'L'.repeat(MESSAGE_PREVIEW_LIMIT + 10), // long content to trigger truncation
        created: new Date(`2024-01-01T00:0${i + 1}:30.000Z`).toISOString(),
        parentMessageId: `extra-u-${i}`,
      }),
    ]).flat();

    const recentUser = createMessage({
      topicId: 'topic-1',
      forkId: 'main',
      id: 'recent-user',
      type: 'user',
      content: 'Recent user message',
      created: '2024-01-02T00:00:00.000Z',
    });
    const recentAssistant = createMessage({
      topicId: 'topic-1',
      forkId: 'main',
      id: 'recent-assistant',
      type: 'assistant',
      content: 'Recent assistant message',
      created: '2024-01-02T00:01:00.000Z',
      parentMessageId: 'recent-user',
    });

    mockDbMessages = [pinnedOld, ...extraMessages, recentUser, recentAssistant];

    const context = await useTopicStore.getState().getTopicContext('topic-1');
    const pinnedInContext = context.find((m) => m.id === 'old-user-message');

    // Pinned messages are never truncated — should have full original content
    expect(pinnedInContext).toBeDefined();
    expect(pinnedInContext?.content).not.toContain('[TRUNCATED:');
    expect(pinnedInContext?.content).toBe(longContent);

    // Old non-pinned messages outside the keep-full window should be truncated
    const oldNonPinned = context.find((m) => m.id === 'extra-a-4');
    expect(oldNonPinned).toBeDefined();
    expect(oldNonPinned?.content).toContain("[TRUNCATED: Use 'read_messages'");
  });

  it('excludes messages at and after excludeAfterId', async () => {
    const u1 = createMessage({
      topicId: 'topic-1',
      forkId: 'main',
      id: 'u1',
      type: 'user',
      content: 'Question 1',
      created: '2024-01-01T00:00:00.000Z',
    });
    const a1 = createMessage({
      topicId: 'topic-1',
      forkId: 'main',
      id: 'a1',
      type: 'assistant',
      content: 'Answer 1',
      created: '2024-01-01T00:01:00.000Z',
      parentMessageId: 'u1',
    });
    const u2 = createMessage({
      topicId: 'topic-1',
      forkId: 'main',
      id: 'u2',
      type: 'user',
      content: 'Question 2',
      created: '2024-01-01T00:02:00.000Z',
    });
    const a2 = createMessage({
      topicId: 'topic-1',
      forkId: 'main',
      id: 'a2',
      type: 'assistant',
      content: 'Answer 2',
      created: '2024-01-01T00:03:00.000Z',
      parentMessageId: 'u2',
    });
    const u3 = createMessage({
      topicId: 'topic-1',
      forkId: 'main',
      id: 'u3',
      type: 'user',
      content: 'Question 3',
      created: '2024-01-01T00:04:00.000Z',
    });
    const a3 = createMessage({
      topicId: 'topic-1',
      forkId: 'main',
      id: 'a3',
      type: 'assistant',
      content: 'Answer 3',
      created: '2024-01-01T00:05:00.000Z',
      parentMessageId: 'u3',
    });

    mockDbMessages = [u1, a1, u2, a2, u3, a3];

    const context = await useTopicStore.getState().getTopicContext('topic-1', 'u3');
    const ids = context.map((m) => m.id);

    expect(ids).toContain('u2');
    expect(ids).toContain('a2');
    expect(ids).not.toContain('u3');
    expect(ids).not.toContain('a3');
  });

  it('uses only the active assistant version for a user message', async () => {
    mockAuthGetState.mockReturnValue({
      defaultMaxContextMessages: 10,
      maxContextTokens: 10000,
      messageRetrievalEnabled: false,
    });

    const u1 = createMessage({
      topicId: 'topic-1',
      forkId: 'main',
      id: 'u1',
      type: 'user',
      content: 'Question with multiple assistant versions',
      created: '2024-01-01T00:00:00.000Z',
      activeResponseId: 'a1-v2',
    });
    const a1v1 = createMessage({
      topicId: 'topic-1',
      forkId: 'main',
      id: 'a1-v1',
      type: 'assistant',
      content: 'Old assistant response',
      created: '2024-01-01T00:01:00.000Z',
      parentMessageId: 'u1',
    });
    const a1v2 = createMessage({
      topicId: 'topic-1',
      forkId: 'main',
      id: 'a1-v2',
      type: 'assistant',
      content: 'Active assistant response',
      created: '2024-01-01T00:02:00.000Z',
      parentMessageId: 'u1',
    });

    mockDbMessages = [u1, a1v1, a1v2];

    const context = await useTopicStore.getState().getTopicContext('topic-1');
    const ids = context.map((m) => m.id);

    expect(ids).toContain('u1');
    expect(ids).toContain('a1-v2');
    expect(ids).not.toContain('a1-v1');
  });

  it('adds a history directory message when retrieval is enabled and older messages are outside context', async () => {
    useTopicStore.setState({
      topics: [createTopic({ id: 'topic-1', name: 'Topic', activeForkId: 'main', maxContextMessages: 2 })],
    });
    mockAuthGetState.mockReturnValue({
      defaultMaxContextMessages: 2,
      maxContextTokens: 10000,
      messageRetrievalEnabled: true,
    });

    const u1 = createMessage({
      topicId: 'topic-1',
      forkId: 'main',
      id: 'u1',
      type: 'user',
      content: 'Question 1',
      created: '2024-01-01T00:00:00.000Z',
    });
    const a1 = createMessage({
      topicId: 'topic-1',
      forkId: 'main',
      id: 'a1',
      type: 'assistant',
      content: 'Answer 1',
      created: '2024-01-01T00:01:00.000Z',
      parentMessageId: 'u1',
    });
    const u2 = createMessage({
      topicId: 'topic-1',
      forkId: 'main',
      id: 'u2',
      type: 'user',
      content: 'Question 2',
      created: '2024-01-01T00:02:00.000Z',
    });
    const a2 = createMessage({
      topicId: 'topic-1',
      forkId: 'main',
      id: 'a2',
      type: 'assistant',
      content: 'Answer 2',
      created: '2024-01-01T00:03:00.000Z',
      parentMessageId: 'u2',
    });
    const u3 = createMessage({
      topicId: 'topic-1',
      forkId: 'main',
      id: 'u3',
      type: 'user',
      content: 'Question 3',
      created: '2024-01-01T00:04:00.000Z',
    });
    const a3 = createMessage({
      topicId: 'topic-1',
      forkId: 'main',
      id: 'a3',
      type: 'assistant',
      content: 'Answer 3',
      created: '2024-01-01T00:05:00.000Z',
      parentMessageId: 'u3',
    });

    mockDbMessages = [u1, a1, u2, a2, u3, a3];

    const context = await useTopicStore.getState().getTopicContext('topic-1');
    const directory = context.find((m) => m.id === '__history_directory__');

    expect(directory).toBeDefined();
    expect(directory?.content).toContain('Historical messages outside context');
    expect(directory?.content).toContain('u1|U|');
    expect(directory?.content).toContain('a1|A|');
  });

  it('history directory shows only last 30 missing messages and includes a truncation note', async () => {
    useTopicStore.setState({
      topics: [createTopic({ id: 'topic-1', name: 'Topic', activeForkId: 'main', maxContextMessages: 2 })],
    });
    mockAuthGetState.mockReturnValue({
      defaultMaxContextMessages: 2,
      maxContextTokens: 10000,
      messageRetrievalEnabled: true,
    });

    const generated: Message[] = [];
    for (let i = 1; i <= 17; i++) {
      const idx = String(i).padStart(2, '0');
      const userId = `u${idx}`;
      const assistantId = `a${idx}`;
      generated.push(
        createMessage({
          topicId: 'topic-1',
          forkId: 'main',
          id: userId,
          type: 'user',
          content: `Question ${i}`,
          created: `2024-01-01T00:${idx}:00.000Z`,
        }),
        createMessage({
          topicId: 'topic-1',
          forkId: 'main',
          id: assistantId,
          type: 'assistant',
          content: `Answer ${i}`,
          created: `2024-01-01T00:${idx}:30.000Z`,
          parentMessageId: userId,
        }),
      );
    }
    mockDbMessages = generated;

    const context = await useTopicStore.getState().getTopicContext('topic-1');
    const directory = context.find((m) => m.id === '__history_directory__');

    expect(directory).toBeDefined();
    expect(directory?.content).toContain("(last 30/32; use 'list_messages' for full list)");
    expect(directory?.content).not.toContain('u01|U|');
    expect(directory?.content).not.toContain('a01|A|');
    expect(directory?.content).toContain('u02|U|');
    expect(directory?.content).toContain('a16|A|');
    expect(directory?.content).not.toContain('u17|U|');
    expect(directory?.content).not.toContain('a17|A|');
    expect(context.map((m) => m.id)).toEqual(['u17', 'a17', '__history_directory__']);
  });

  it('counts a history-directory summary as a tracked retrieval only for prompt builds', async () => {
    useTopicStore.setState({
      topics: [createTopic({ id: 'topic-1', name: 'Topic', activeForkId: 'main', maxContextMessages: 2 })],
    });
    mockAuthGetState.mockReturnValue({
      defaultMaxContextMessages: 2,
      maxContextTokens: 10000,
      contextWindowRatio: 0.75,
      messageRetrievalEnabled: true,
      aiSummaryEnabled: true,
    });

    mockDbMessages = [
      createMessage({
        topicId: 'topic-1',
        forkId: 'main',
        id: 'u1',
        type: 'user',
        content: 'Question 1',
        summary: 'Stored summary for question 1',
        created: '2024-01-01T00:00:00.000Z',
      }),
      createMessage({
        topicId: 'topic-1',
        forkId: 'main',
        id: 'a1',
        type: 'assistant',
        content: 'Answer 1',
        created: '2024-01-01T00:01:00.000Z',
        parentMessageId: 'u1',
      }),
      createMessage({
        topicId: 'topic-1',
        forkId: 'main',
        id: 'u2',
        type: 'user',
        content: 'Question 2',
        created: '2024-01-01T00:02:00.000Z',
      }),
      createMessage({
        topicId: 'topic-1',
        forkId: 'main',
        id: 'a2',
        type: 'assistant',
        content: 'Answer 2',
        created: '2024-01-01T00:03:00.000Z',
        parentMessageId: 'u2',
      }),
      createMessage({
        topicId: 'topic-1',
        forkId: 'main',
        id: 'u3',
        type: 'user',
        content: 'Question 3',
        created: '2024-01-01T00:04:00.000Z',
      }),
      createMessage({
        topicId: 'topic-1',
        forkId: 'main',
        id: 'a3',
        type: 'assistant',
        content: 'Answer 3',
        created: '2024-01-01T00:05:00.000Z',
        parentMessageId: 'u3',
      }),
    ];

    const context = await useTopicStore.getState().getTopicContext('topic-1');
    expect(context.find((m) => m.id === '__history_directory__')?.content).toContain('[S] Stored summary');
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(mockMessagesUpdate).not.toHaveBeenCalled();

    await useTopicStore.getState().getTopicContext('topic-1', undefined, true);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    expect(mockMessagesUpdate).toHaveBeenCalledWith('u1', { summaryReadCount: 1 });
  });

  it('requests a lazy summary for a long directory message only when building a prompt', async () => {
    useTopicStore.setState({
      topics: [createTopic({ id: 'topic-1', name: 'Topic', activeForkId: 'main', maxContextMessages: 2 })],
    });
    mockAuthGetState.mockReturnValue({
      defaultMaxContextMessages: 2,
      maxContextTokens: 10000,
      contextWindowRatio: 0.75,
      messageRetrievalEnabled: true,
      aiSummaryEnabled: true,
    });

    const longContent = 'L'.repeat(600);
    mockDbMessages = [
      createMessage({
        topicId: 'topic-1',
        forkId: 'main',
        id: 'u1',
        type: 'user',
        content: longContent,
        created: '2024-01-01T00:00:00.000Z',
      }),
      createMessage({
        topicId: 'topic-1',
        forkId: 'main',
        id: 'a1',
        type: 'assistant',
        content: 'Answer 1',
        created: '2024-01-01T00:01:00.000Z',
        parentMessageId: 'u1',
      }),
      createMessage({
        topicId: 'topic-1',
        forkId: 'main',
        id: 'u2',
        type: 'user',
        content: 'Question 2',
        created: '2024-01-01T00:02:00.000Z',
      }),
      createMessage({
        topicId: 'topic-1',
        forkId: 'main',
        id: 'a2',
        type: 'assistant',
        content: 'Answer 2',
        created: '2024-01-01T00:03:00.000Z',
        parentMessageId: 'u2',
      }),
      createMessage({
        topicId: 'topic-1',
        forkId: 'main',
        id: 'u3',
        type: 'user',
        content: 'Question 3',
        created: '2024-01-01T00:04:00.000Z',
      }),
      createMessage({
        topicId: 'topic-1',
        forkId: 'main',
        id: 'a3',
        type: 'assistant',
        content: 'Answer 3',
        created: '2024-01-01T00:05:00.000Z',
        parentMessageId: 'u3',
      }),
    ];

    await useTopicStore.getState().getTopicContext('topic-1');
    expect(mockRequestLazySummary).not.toHaveBeenCalled();

    await useTopicStore.getState().getTopicContext('topic-1', undefined, true);
    expect(mockRequestLazySummary).toHaveBeenCalledTimes(1);
    expect(mockRequestLazySummary).toHaveBeenCalledWith('u1', longContent);
  });

  it('counts truncated summaries and requests lazy summaries for long truncated messages', async () => {
    useTopicStore.setState({
      topics: [createTopic({ id: 'topic-1', name: 'Topic', activeForkId: 'main', maxContextMessages: 10 })],
    });
    mockAuthGetState.mockReturnValue({
      defaultMaxContextMessages: 10,
      maxContextTokens: 10000,
      contextWindowRatio: 0.75,
      messageRetrievalEnabled: true,
      aiSummaryEnabled: true,
    });

    const summaryContent = 'S'.repeat(MESSAGE_PREVIEW_LIMIT + 40);
    const longContent = 'L'.repeat(MESSAGE_PREVIEW_LIMIT + 40);
    mockDbMessages = [
      createMessage({
        topicId: 'topic-1',
        forkId: 'main',
        id: 'u1',
        type: 'user',
        content: summaryContent,
        summary: 'Stored summary for the long message',
        created: '2024-01-01T00:00:00.000Z',
      }),
      createMessage({
        topicId: 'topic-1',
        forkId: 'main',
        id: 'a1',
        type: 'assistant',
        content: longContent,
        created: '2024-01-01T00:01:00.000Z',
        parentMessageId: 'u1',
      }),
      createMessage({
        topicId: 'topic-1',
        forkId: 'main',
        id: 'u2',
        type: 'user',
        content: 'Question 2',
        created: '2024-01-01T00:02:00.000Z',
      }),
      createMessage({
        topicId: 'topic-1',
        forkId: 'main',
        id: 'a2',
        type: 'assistant',
        content: 'Answer 2',
        created: '2024-01-01T00:03:00.000Z',
        parentMessageId: 'u2',
      }),
      createMessage({
        topicId: 'topic-1',
        forkId: 'main',
        id: 'u3',
        type: 'user',
        content: 'Question 3',
        created: '2024-01-01T00:04:00.000Z',
      }),
      createMessage({
        topicId: 'topic-1',
        forkId: 'main',
        id: 'a3',
        type: 'assistant',
        content: 'Answer 3',
        created: '2024-01-01T00:05:00.000Z',
        parentMessageId: 'u3',
      }),
      createMessage({
        topicId: 'topic-1',
        forkId: 'main',
        id: 'u4',
        type: 'user',
        content: 'Question 4',
        created: '2024-01-01T00:06:00.000Z',
      }),
      createMessage({
        topicId: 'topic-1',
        forkId: 'main',
        id: 'a4',
        type: 'assistant',
        content: 'Answer 4',
        created: '2024-01-01T00:07:00.000Z',
        parentMessageId: 'u4',
      }),
    ];

    await useTopicStore.getState().getTopicContext('topic-1', undefined, true);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    expect(mockMessagesUpdate).toHaveBeenCalledWith('u1', { summaryReadCount: 1 });
    expect(mockRequestLazySummary).toHaveBeenCalledWith('a1', longContent);
  });

  it('getTopicContext respects window token budget beyond the always-kept last pair', async () => {
    useTopicStore.setState({
      topics: [createTopic({ id: 'topic-1', name: 'Topic', activeForkId: 'main', maxContextMessages: 10 })],
    });
    mockAuthGetState.mockReturnValue({
      defaultMaxContextMessages: 10,
      maxContextTokens: 20,
      messageRetrievalEnabled: false,
    });

    mockDbMessages = [
      createMessage({
        topicId: 'topic-1',
        forkId: 'main',
        id: 'u1',
        type: 'user',
        content: 'x'.repeat(90),
        created: '2024-01-01T00:00:00.000Z',
      }),
      createMessage({
        topicId: 'topic-1',
        forkId: 'main',
        id: 'a1',
        type: 'assistant',
        content: 'x'.repeat(90),
        created: '2024-01-01T00:01:00.000Z',
        parentMessageId: 'u1',
      }),
      createMessage({
        topicId: 'topic-1',
        forkId: 'main',
        id: 'u2',
        type: 'user',
        content: 'x'.repeat(90),
        created: '2024-01-01T00:02:00.000Z',
      }),
      createMessage({
        topicId: 'topic-1',
        forkId: 'main',
        id: 'a2',
        type: 'assistant',
        content: 'x'.repeat(90),
        created: '2024-01-01T00:03:00.000Z',
        parentMessageId: 'u2',
      }),
      createMessage({
        topicId: 'topic-1',
        forkId: 'main',
        id: 'u3',
        type: 'user',
        content: 'x'.repeat(90),
        created: '2024-01-01T00:04:00.000Z',
      }),
      createMessage({
        topicId: 'topic-1',
        forkId: 'main',
        id: 'a3',
        type: 'assistant',
        content: 'x'.repeat(90),
        created: '2024-01-01T00:05:00.000Z',
        parentMessageId: 'u3',
      }),
    ];

    const context = await useTopicStore.getState().getTopicContext('topic-1');

    expect(context.map((m) => m.id)).toEqual(['u3', 'a3']);
  });

  it('forkTopic copies messages up to the selected message and remaps IDs/references', async () => {
    const uuidSequence = ['fork-1', 'copy-u1', 'copy-a1', 'copy-u2'];
    let uuidIndex = 0;
    Object.defineProperty(globalThis, 'crypto', {
      value: {
        randomUUID: jest.fn(() => uuidSequence[uuidIndex++] ?? `uuid-${uuidIndex}`),
      },
      configurable: true,
    });

    useTopicStore.setState({
      topics: [createTopic({ id: 'topic-1', name: 'Topic', forks: [], activeForkId: 'main' })],
    });

    const u1 = createMessage({
      topicId: 'topic-1',
      forkId: 'main',
      id: 'u1',
      type: 'user',
      content: 'Q1',
      created: '2024-01-01T00:00:00.000Z',
      activeResponseId: 'a1',
    });
    const a1 = createMessage({
      topicId: 'topic-1',
      forkId: 'main',
      id: 'a1',
      type: 'assistant',
      content: 'A1',
      created: '2024-01-01T00:01:00.000Z',
      parentMessageId: 'u1',
    });
    const u2 = createMessage({
      topicId: 'topic-1',
      forkId: 'main',
      id: 'u2',
      type: 'user',
      content: 'Q2',
      created: '2024-01-01T00:02:00.000Z',
    });
    const a2 = createMessage({
      topicId: 'topic-1',
      forkId: 'main',
      id: 'a2',
      type: 'assistant',
      content: 'A2',
      created: '2024-01-01T00:03:00.000Z',
      parentMessageId: 'u2',
    });
    mockDbMessages = [u1, a1, u2, a2];

    await useTopicStore.getState().forkTopic('topic-1', 'u2');

    expect(mockDbBulkAdd).toHaveBeenCalledTimes(1);
    expect(lastBulkAddedMessages).toHaveLength(3);

    const copiedUser1 = lastBulkAddedMessages.find((m) => m.id === 'copy-u1');
    const copiedAssistant1 = lastBulkAddedMessages.find((m) => m.id === 'copy-a1');
    const copiedUser2 = lastBulkAddedMessages.find((m) => m.id === 'copy-u2');

    expect(copiedUser1).toBeDefined();
    expect(copiedAssistant1).toBeDefined();
    expect(copiedUser2).toBeDefined();

    expect(copiedUser1?.forkId).toBe('fork-1');
    expect(copiedUser1?.activeResponseId).toBe('copy-a1');
    expect(copiedAssistant1?.forkId).toBe('fork-1');
    expect(copiedAssistant1?.parentMessageId).toBe('copy-u1');
    expect(copiedUser2?.forkId).toBe('fork-1');

    expect(mockTopicsUpdate).toHaveBeenCalledTimes(1);
    const topicUpdateCall = mockTopicsUpdate.mock.calls[0];
    const updatedTopicPatch = topicUpdateCall[1] as Partial<Topic> | undefined;
    expect(topicUpdateCall[0]).toBe('topic-1');
    expect(updatedTopicPatch?.activeForkId).toBe('fork-1');
    expect(updatedTopicPatch?.forks?.some((f) => f.id === 'main' && f.name === 'Main')).toBe(true);
    expect(updatedTopicPatch?.forks?.some((f) => f.id === 'fork-1' && f.name === 'Fork 1')).toBe(true);

    expect(useTopicStore.getState().topics.find((t) => t.id === 'topic-1')?.activeForkId).toBe('fork-1');
    expect(
      useTopicStore
        .getState()
        .topics.find((t) => t.id === 'topic-1')
        ?.forks?.some((f) => f.id === 'fork-1'),
    ).toBe(true);
  });

  it('forkTopic exits without writes when selected message is not found', async () => {
    useTopicStore.setState({
      topics: [createTopic({ id: 'topic-1', name: 'Topic', forks: [], activeForkId: 'main' })],
    });
    mockDbMessages = [
      createMessage({
        topicId: 'topic-1',
        forkId: 'main',
        id: 'u1',
        type: 'user',
        content: 'Q1',
        created: '2024-01-01T00:00:00.000Z',
      }),
    ];

    await useTopicStore.getState().forkTopic('topic-1', 'missing-message-id');

    expect(mockDbBulkAdd).not.toHaveBeenCalled();
    expect(mockTopicsUpdate).not.toHaveBeenCalled();
    expect(mockDbTransaction).not.toHaveBeenCalled();
  });

  /** U1 A1 U2 A2 in creation order; `extra` rows are appended after them. */
  const twoTurns = (extra: Message[] = [], u1Patch: Partial<Message> = {}): Message[] => [
    createMessage({
      id: 'u1',
      topicId: 'topic-1',
      type: 'user',
      content: 'Q1',
      created: '2024-01-01T00:00:00.000Z',
      activeResponseId: 'a1',
      ...u1Patch,
    }),
    createMessage({
      id: 'a1',
      topicId: 'topic-1',
      type: 'assistant',
      content: 'A1',
      created: '2024-01-01T00:01:00.000Z',
      parentMessageId: 'u1',
    }),
    createMessage({
      id: 'u2',
      topicId: 'topic-1',
      type: 'user',
      content: 'Q2',
      created: '2024-01-01T00:02:00.000Z',
      activeResponseId: 'a2',
    }),
    createMessage({
      id: 'a2',
      topicId: 'topic-1',
      type: 'assistant',
      content: 'A2',
      created: '2024-01-01T00:03:00.000Z',
      parentMessageId: 'u2',
    }),
    ...extra,
  ];

  describe('forking reloads the message list', () => {
    it('loads the new fork into the chat once its rows are written', async () => {
      const uuidSequence = ['fork-1', 'copy-u1', 'copy-a1'];
      let uuidIndex = 0;
      Object.defineProperty(globalThis, 'crypto', {
        value: { randomUUID: jest.fn(() => uuidSequence[uuidIndex++] ?? `uuid-${uuidIndex}`) },
        configurable: true,
      });
      useTopicStore.setState({
        topics: [createTopic({ id: 'topic-1', name: 'Topic', forks: [], activeForkId: 'main' })],
      });
      mockDbMessages = twoTurns();
      // What the chat would read from the database at the moment it is asked to reload.
      const rowsWhenReloaded: Message[] = [];
      let activeForkWhenReloaded: string | undefined;
      mockFetchMessages.mockImplementation((): Promise<void> => {
        rowsWhenReloaded.push(...lastBulkAddedMessages);
        activeForkWhenReloaded = mockTopicsUpdate.mock.calls.at(-1)?.[1].activeForkId;
        return Promise.resolve();
      });

      await useTopicStore.getState().forkTopic('topic-1', 'a1');

      expect(mockFetchMessages).toHaveBeenCalledTimes(1);
      expect(mockFetchMessages).toHaveBeenCalledWith('topic-1', 'fork-1');
      expect(activeForkWhenReloaded).toBe('fork-1');
      expect(rowsWhenReloaded.map((m) => [m.id, m.forkId, m.content])).toEqual([
        ['copy-u1', 'fork-1', 'Q1'],
        ['copy-a1', 'fork-1', 'A1'],
      ]);
    });

    it('does not reload the chat when the fork could not be written', async () => {
      const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation((..._args: unknown[]): void => {});
      try {
        useTopicStore.setState({
          topics: [createTopic({ id: 'topic-1', name: 'Topic', forks: [], activeForkId: 'main' })],
        });
        mockDbMessages = twoTurns();
        mockDbTransaction.mockRejectedValueOnce(new Error('write failed'));

        await useTopicStore.getState().forkTopic('topic-1', 'a1');

        expect(mockFetchMessages).not.toHaveBeenCalled();
        expect(mockAddNotification).toHaveBeenCalledWith('Failed to fork topic', 'write failed');
      } finally {
        consoleErrorSpy.mockRestore();
      }
    });
  });

  describe('context order with a regenerated answer', () => {
    // A1b answers U1 but was created after the second turn.
    const regenerated = createMessage({
      id: 'a1b',
      topicId: 'topic-1',
      type: 'assistant',
      content: 'A1 regenerated',
      created: '2024-01-01T00:04:00.000Z',
      parentMessageId: 'u1',
    });

    beforeEach(() => {
      mockAuthGetState.mockReturnValue({
        defaultMaxContextMessages: 10,
        maxContextTokens: 10000,
        contextWindowRatio: 0.75,
        messageRetrievalEnabled: false,
      });
      mockDbMessages = twoTurns([regenerated], { activeResponseId: 'a1b' });
    });

    it('places the regenerated answer directly after its question', async () => {
      const context = await useTopicStore.getState().getTopicContext('topic-1');

      expect(context.map((m) => m.id)).toEqual(['u1', 'a1b', 'u2', 'a2']);
    });

    it('keeps that order when the answer is found only through the newest-version fallback', async () => {
      mockDbMessages = twoTurns([regenerated], { activeResponseId: undefined });

      const context = await useTopicStore.getState().getTopicContext('topic-1');

      expect(context.map((m) => m.id)).toEqual(['u1', 'a1b', 'u2', 'a2']);
    });

    it('keeps the regenerated answer to an earlier question when a later question is retried', async () => {
      const context = await useTopicStore.getState().getTopicContext('topic-1', 'u2');

      expect(context.map((m) => m.id)).toEqual(['u1', 'a1b']);
    });

    it('sends nothing from the question being regenerated onwards', async () => {
      const context = await useTopicStore.getState().getTopicContext('topic-1', 'u1');

      expect(context).toEqual([]);
    });

    it('lists the regenerated answer in conversation order in the history directory', async () => {
      mockAuthGetState.mockReturnValue({
        defaultMaxContextMessages: 2,
        maxContextTokens: 10000,
        contextWindowRatio: 0.75,
        messageRetrievalEnabled: true,
      });

      const context = await useTopicStore.getState().getTopicContext('topic-1');

      expect(context.filter((m) => m.id !== '__history_directory__').map((m) => m.id)).toEqual(['u2', 'a2']);
      const directory = context.find((m) => m.id === '__history_directory__')?.content ?? '';
      expect(directory.indexOf('|U|')).toBeLessThan(directory.indexOf('|A|'));
      expect(directory).toContain('A1 regenerated');
    });
  });
});

describe('TopicStore actions', () => {
  let consoleErrorSpy: jest.SpiedFunction<typeof console.error>;
  let consoleDebugSpy: jest.SpiedFunction<typeof console.debug>;

  beforeEach(() => {
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation((..._args: unknown[]): void => {});
    consoleDebugSpy = jest.spyOn(console, 'debug').mockImplementation((..._args: unknown[]): void => {});

    mockDbMessages = [];
    lastBulkAddedMessages = [];
    mockAddNotification.mockReset();
    mockTopicsToArray.mockReset();
    mockTopicsAdd.mockReset();
    mockTopicsDelete.mockReset();
    mockTopicsBulkDelete.mockReset();
    mockTopicsUpdate.mockReset();
    mockMessagesDelete.mockReset();
    mockMessagesAnyOfDelete.mockReset();
    mockDbBulkAdd.mockReset();
    mockDbTransaction.mockReset();
    mockMessagesToArray.mockReset();
    mockChecklistGroupsPrimaryKeys.mockReset();
    mockChecklistTabsAnyOfDelete.mockReset();
    mockChecklistGroupsAnyOfDelete.mockReset();
    mockChecklistItemsAnyOfDelete.mockReset();
    mockChecklistHistoryAnyOfDelete.mockReset();
    mockHasAnyApiKey.mockReset();
    mockAskLlm.mockReset();
    mockGetDefaultTopicNameModel.mockReset();
    mockEncode.mockImplementation((text: string): number[] => new Array<number>(text.length).fill(0));
    mockDbBulkAdd.mockImplementation((messages: Message[]): Promise<void> => {
      lastBulkAddedMessages = messages;
      return Promise.resolve();
    });
    mockTopicsToArray.mockResolvedValue([]);
    mockTopicsAdd.mockResolvedValue();
    mockTopicsDelete.mockResolvedValue();
    mockTopicsBulkDelete.mockResolvedValue();
    mockTopicsUpdate.mockResolvedValue(1);
    mockMessagesDelete.mockResolvedValue(0);
    mockMessagesAnyOfDelete.mockResolvedValue(0);
    mockHasAnyApiKey.mockReturnValue(false);
    mockDbTransaction.mockImplementation(
      async (_mode: string, _tables: unknown[], callback: () => Promise<void>): Promise<void> => {
        await callback();
      },
    );
    mockMessagesToArray.mockResolvedValue([]);
    mockChecklistGroupsPrimaryKeys.mockResolvedValue([]);
    mockChecklistTabsAnyOfDelete.mockResolvedValue(0);
    mockChecklistGroupsAnyOfDelete.mockResolvedValue(0);
    mockChecklistItemsAnyOfDelete.mockResolvedValue(0);
    mockChecklistHistoryAnyOfDelete.mockResolvedValue(0);
    mockLearningCyclesPrimaryKeys.mockReset().mockResolvedValue([]);
    mockLearningCyclesAnyOfDelete.mockReset().mockResolvedValue(0);
    mockLearningDaysAnyOfDelete.mockReset().mockResolvedValue(0);

    useTopicStore.setState({
      topics: [createTopic({ id: 'topic-1', name: 'Topic', activeForkId: 'main' })],
      loading: false,
      error: null,
    });
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
    consoleDebugSpy.mockRestore();
  });

  it('loadTopics sets error and notifies when DB query fails', async () => {
    mockTopicsToArray.mockRejectedValueOnce(new Error('db down'));

    await useTopicStore.getState().loadTopics();

    expect(useTopicStore.getState().loading).toBe(false);
    expect(useTopicStore.getState().error).toBe('Failed to load topics');
    expect(mockAddNotification).toHaveBeenCalledWith('Failed to load topics', 'db down');
  });

  it('createTopic returns null and notifies when DB insert fails', async () => {
    mockTopicsAdd.mockRejectedValueOnce(new Error('insert failed'));

    const created = await useTopicStore.getState().createTopic();

    expect(created).toBeNull();
    expect(mockAddNotification).toHaveBeenCalledWith('Failed to create topic', 'insert failed');
  });

  it('renameTopic notifies when DB update fails', async () => {
    mockTopicsUpdate.mockRejectedValueOnce(new Error('update failed'));

    await useTopicStore.getState().renameTopic('topic-1', 'Renamed topic');

    expect(mockAddNotification).toHaveBeenCalledWith('Failed to rename topic', 'update failed');
  });

  it('loadTopics populates topics and clears loading/error flags on success', async () => {
    const loadedTopics: Topic[] = [
      createTopic({
        activeForkId: 'main',
        id: 'newer',
        name: 'Newer',
        updatedOn: '2024-01-03T00:00:00.000Z',
      }),
      createTopic({
        activeForkId: 'main',
        id: 'older',
        name: 'Older',
        updatedOn: '2024-01-01T00:00:00.000Z',
      }),
    ];
    mockTopicsToArray.mockResolvedValueOnce(loadedTopics);

    useTopicStore.setState({ loading: false, error: 'previous error', topics: [] });

    await useTopicStore.getState().loadTopics();

    const state = useTopicStore.getState();
    expect(state.loading).toBe(false);
    expect(state.error).toBeNull();
    expect(state.topics).toEqual(loadedTopics);
    expect(mockAddNotification).not.toHaveBeenCalled();
  });

  it('loadTopics does not scan messages for the legacy modelId backfill', async () => {
    const loadedTopics: Topic[] = [createTopic({ id: 'topic-1', name: 'Topic', activeForkId: 'main' })];
    mockTopicsToArray.mockResolvedValueOnce(loadedTopics);

    await useTopicStore.getState().loadTopics();

    expect(mockMessagesToArray).not.toHaveBeenCalled();
    expect(mockTopicsUpdate).not.toHaveBeenCalled();
  });

  it('createTopic persists and prepends the new topic to state', async () => {
    Object.defineProperty(globalThis, 'crypto', {
      value: {
        randomUUID: jest.fn(() => 'new-topic-id'),
      },
      configurable: true,
    });

    const existingTopic = createTopic({
      activeForkId: 'main',
      id: 'existing',
      name: 'Existing',
      updatedOn: '2024-01-01T00:00:00.000Z',
    });
    useTopicStore.setState({ topics: [existingTopic] });

    const created = await useTopicStore.getState().createTopic();

    expect(created).not.toBeNull();
    expect(created?.id).toBe('new-topic-id');
    expect(created?.name).toBe('New Topic');
    expect(mockTopicsAdd).toHaveBeenCalledTimes(1);

    const topics = useTopicStore.getState().topics;
    expect(topics[0].id).toBe('new-topic-id');
    expect(topics[1].id).toBe('existing');
    expect(mockAddNotification).not.toHaveBeenCalled();
  });

  describe('createTopic with settings chosen before the topic existed', () => {
    it('stores the prompt selection and context limit on the new topic', async () => {
      const created = await useTopicStore
        .getState()
        .createTopic('topic', { selectedPromptIds: ['prompt-1'], maxContextMessages: 5 });

      expect(created?.selectedPromptIds).toEqual(['prompt-1']);
      expect(created?.maxContextMessages).toBe(5);
      expect(mockTopicsAdd).toHaveBeenCalledWith(
        expect.objectContaining({ selectedPromptIds: ['prompt-1'], maxContextMessages: 5, mode: 'topic' }),
      );
      expect(useTopicStore.getState().topics[0].selectedPromptIds).toEqual(['prompt-1']);
    });

    it('leaves both unset when nothing was chosen', async () => {
      const created = await useTopicStore.getState().createTopic('topic', {});

      expect(created).not.toBeNull();
      expect(created).not.toHaveProperty('selectedPromptIds');
      expect(created).not.toHaveProperty('maxContextMessages');
    });
  });

  it('renameTopic updates target name and sorts topics by updatedOn desc', async () => {
    const t1 = createTopic({
      activeForkId: 'main',
      id: 't1',
      name: 'First',
      updatedOn: '2024-01-01T00:00:00.000Z',
    });
    const t2 = createTopic({
      activeForkId: 'main',
      id: 't2',
      name: 'Second',
      updatedOn: '2024-01-02T00:00:00.000Z',
    });
    useTopicStore.setState({ topics: [t1, t2] });

    await useTopicStore.getState().renameTopic('t1', 'Renamed First');

    expect(mockTopicsUpdate).toHaveBeenCalledTimes(1);
    expect(mockTopicsUpdate.mock.calls[0][0]).toBe('t1');
    expect(mockTopicsUpdate.mock.calls[0][1]).toMatchObject({ name: 'Renamed First' });

    const topics = useTopicStore.getState().topics;
    expect(topics[0].id).toBe('t1');
    expect(topics[0].name).toBe('Renamed First');
    expect(topics[1].id).toBe('t2');
    expect(mockAddNotification).not.toHaveBeenCalled();
  });

  it('generateTopicName exits when topic is missing', async () => {
    await useTopicStore.getState().generateTopicName('missing-topic', 'hello world');

    expect(mockTopicsUpdate).not.toHaveBeenCalled();
    expect(mockAskLlm).not.toHaveBeenCalled();
  });

  it('generateTopicName bumps timestamp but skips rename for already named topic', async () => {
    useTopicStore.setState({
      topics: [
        createTopic({
          activeForkId: 'main',
          id: 't1',
          name: 'Existing Name',
          updatedOn: '2024-01-01T00:00:00.000Z',
        }),
      ],
    });

    await useTopicStore.getState().generateTopicName('t1', 'hello world');

    expect(mockTopicsUpdate).toHaveBeenCalledTimes(1);
    expect(mockTopicsUpdate.mock.calls[0][0]).toBe('t1');
    expect(Object.prototype.hasOwnProperty.call(mockTopicsUpdate.mock.calls[0][1], 'updatedOn')).toBe(true);
    expect(useTopicStore.getState().topics.find((t) => t.id === 't1')?.name).toBe('Existing Name');
    expect(mockAskLlm).not.toHaveBeenCalled();
  });

  it('generateTopicName uses local fallback when no API key exists', async () => {
    useTopicStore.setState({
      topics: [createTopic({ activeForkId: 'main', id: 't1', name: 'New Topic' })],
    });
    mockHasAnyApiKey.mockReturnValue(false);

    await useTopicStore.getState().generateTopicName('t1', 'alpha beta gamma delta epsilon zeta eta theta');

    expect(mockTopicsUpdate).toHaveBeenCalledTimes(2);
    expect(mockTopicsUpdate.mock.calls[1][0]).toBe('t1');
    expect(mockTopicsUpdate.mock.calls[1][1]).toMatchObject({ name: 'alpha beta gamma delta epsilon zeta' });
    expect(useTopicStore.getState().topics.find((t) => t.id === 't1')?.name).toBe(
      'alpha beta gamma delta epsilon zeta',
    );
    expect(mockAskLlm).not.toHaveBeenCalled();
  });

  it('generateTopicName uses LLM result when API key exists', async () => {
    useTopicStore.setState({
      topics: [createTopic({ activeForkId: 'main', id: 't1', name: 'New Topic' })],
    });
    mockHasAnyApiKey.mockReturnValue(true);

    const model = DEFAULT_MODELS[0];
    mockGetDefaultTopicNameModel.mockReturnValue(model);
    mockAskLlm.mockResolvedValue({
      content: '"Short AI Title"',
      rawContent: '"Short AI Title"',
      promptTokens: 12,
      completionTokens: 3,
      searchCount: 0,
    });

    await useTopicStore.getState().generateTopicName('t1', 'How do I configure retries for this provider?');

    expect(mockGetDefaultTopicNameModel).toHaveBeenCalledTimes(1);
    expect(mockAskLlm).toHaveBeenCalledTimes(1);
    expect(mockAskLlm.mock.calls[0][0]).toBe(model);
    expect(mockAskLlm.mock.calls[0][1]).toBe(1);
    expect(mockTopicsUpdate).toHaveBeenCalledTimes(2);
    expect(mockTopicsUpdate.mock.calls[1][1]).toMatchObject({ name: 'Short AI Title' });
    expect(useTopicStore.getState().topics.find((t) => t.id === 't1')?.name).toBe('Short AI Title');
    expect(mockLlmOperationUsagesAdd).toHaveBeenCalledWith(
      expect.objectContaining({
        topicId: 't1',
        operationType: 'topic_name',
        model: model.apiModelId,
        promptTokens: 12,
        completionTokens: 3,
        providerName: 'DeepSeek',
      }),
    );
  });

  it('generateTopicName falls back to message preview when LLM call fails', async () => {
    useTopicStore.setState({
      topics: [createTopic({ activeForkId: 'main', id: 't1', name: 'New Topic' })],
    });
    mockHasAnyApiKey.mockReturnValue(true);

    const model = DEFAULT_MODELS[0];
    mockGetDefaultTopicNameModel.mockReturnValue(model);
    mockAskLlm.mockRejectedValueOnce(new Error('llm offline'));

    await useTopicStore.getState().generateTopicName('t1', 'one two three four five six seven eight');

    expect(mockAskLlm).toHaveBeenCalledTimes(1);
    expect(mockTopicsUpdate).toHaveBeenCalledTimes(2);
    expect(mockTopicsUpdate.mock.calls[1][1]).toMatchObject({ name: 'one two three four five six' });
    expect(useTopicStore.getState().topics.find((t) => t.id === 't1')?.name).toBe('one two three four five six');
    expect(mockAddNotification).not.toHaveBeenCalled();
  });

  it('generateTopicName renames a debate topic ("New Debate")', async () => {
    useTopicStore.setState({
      topics: [createTopic({ activeForkId: 'main', id: 't1', name: 'New Debate' })],
    });
    mockHasAnyApiKey.mockReturnValue(false);

    await useTopicStore.getState().generateTopicName('t1', 'What is the meaning of life the universe and everything');

    expect(mockTopicsUpdate).toHaveBeenCalledTimes(2);
    expect(useTopicStore.getState().topics.find((t) => t.id === 't1')?.name).not.toBe('New Debate');
  });

  it('updateTopicScratchpad updates scratchpad and sorts by updatedOn desc', async () => {
    const t1 = createTopic({
      activeForkId: 'main',
      id: 't1',
      name: 'First',
      updatedOn: '2024-01-01T00:00:00.000Z',
    });
    const t2 = createTopic({
      activeForkId: 'main',
      id: 't2',
      name: 'Second',
      updatedOn: '2024-01-02T00:00:00.000Z',
    });
    useTopicStore.setState({ topics: [t1, t2] });

    await useTopicStore.getState().updateTopicScratchpad('t1', 'Use concise answers');

    expect(mockTopicsUpdate).toHaveBeenCalledTimes(1);
    expect(mockTopicsUpdate.mock.calls[0][0]).toBe('t1');
    expect(mockTopicsUpdate.mock.calls[0][1]).toMatchObject({ scratchpad: 'Use concise answers' });

    const topics = useTopicStore.getState().topics;
    expect(topics[0].id).toBe('t1');
    expect(topics[0].scratchpad).toBe('Use concise answers');
    expect(topics[1].id).toBe('t2');
    expect(mockAddNotification).not.toHaveBeenCalled();
  });

  it('updateTopicScratchpad notifies when DB update fails', async () => {
    mockTopicsUpdate.mockRejectedValueOnce(new Error('scratchpad update failed'));

    await useTopicStore.getState().updateTopicScratchpad('topic-1', 'new notes');

    expect(mockAddNotification).toHaveBeenCalledWith('Failed to update scratchpad', 'scratchpad update failed');
  });

  it('updateTopicTimestamp updates timestamp and reorders topics', async () => {
    const t1 = createTopic({
      activeForkId: 'main',
      id: 't1',
      name: 'First',
      updatedOn: '2024-01-01T00:00:00.000Z',
    });
    const t2 = createTopic({
      activeForkId: 'main',
      id: 't2',
      name: 'Second',
      updatedOn: '2024-01-02T00:00:00.000Z',
    });
    useTopicStore.setState({ topics: [t1, t2] });

    await useTopicStore.getState().updateTopicTimestamp('t1');

    expect(mockTopicsUpdate).toHaveBeenCalledTimes(1);
    expect(mockTopicsUpdate.mock.calls[0][0]).toBe('t1');
    expect(mockTopicsUpdate.mock.calls[0][1]).toMatchObject({});
    expect(Object.prototype.hasOwnProperty.call(mockTopicsUpdate.mock.calls[0][1], 'updatedOn')).toBe(true);

    const topics = useTopicStore.getState().topics;
    expect(topics[0].id).toBe('t1');
    expect(topics[1].id).toBe('t2');
    expect(mockAddNotification).not.toHaveBeenCalled();
  });

  it('updateTopicPromptSelection updates selected prompts', async () => {
    useTopicStore.setState({
      topics: [
        createTopic({ name: 'Topic', activeForkId: 'main', id: 't1' }),
        createTopic({ name: 'Topic', activeForkId: 'main', id: 't2' }),
      ],
    });

    await useTopicStore.getState().updateTopicPromptSelection('t1', ['p1', 'p2']);

    expect(mockTopicsUpdate).toHaveBeenCalledTimes(1);
    expect(mockTopicsUpdate.mock.calls[0][0]).toBe('t1');
    expect(mockTopicsUpdate.mock.calls[0][1]).toMatchObject({ selectedPromptIds: ['p1', 'p2'] });

    const updated = useTopicStore.getState().topics.find((t) => t.id === 't1');
    expect(updated?.selectedPromptIds).toEqual(['p1', 'p2']);
    expect(mockAddNotification).not.toHaveBeenCalled();
  });

  it('updateTopicPromptSelection notifies when DB update fails', async () => {
    mockTopicsUpdate.mockRejectedValueOnce(new Error('selection update failed'));

    await useTopicStore.getState().updateTopicPromptSelection('topic-1', ['p1']);

    expect(mockAddNotification).toHaveBeenCalledWith('Failed to update selection', 'selection update failed');
  });

  it('updateTopicModelId persists model to DB and updates state', async () => {
    useTopicStore.setState({
      topics: [createTopic({ id: 't1', name: 'Topic A' }), createTopic({ id: 't2', name: 'Topic B' })],
    });

    await useTopicStore.getState().updateTopicModelId('t1', 'model-gpt');

    expect(mockTopicsUpdate).toHaveBeenCalledTimes(1);
    expect(mockTopicsUpdate.mock.calls[0][0]).toBe('t1');
    expect(mockTopicsUpdate.mock.calls[0][1]).toMatchObject({ modelId: 'model-gpt' });

    const updated = useTopicStore.getState().topics.find((t) => t.id === 't1');
    expect(updated?.modelId).toBe('model-gpt');
    expect(useTopicStore.getState().topics.find((t) => t.id === 't2')?.modelId).toBeUndefined();
    expect(mockAddNotification).not.toHaveBeenCalled();
  });

  it('updateTopicModelId notifies when DB update fails', async () => {
    mockTopicsUpdate.mockRejectedValueOnce(new Error('model update failed'));

    await useTopicStore.getState().updateTopicModelId('topic-1', 'model-fail');

    expect(mockAddNotification).toHaveBeenCalledWith('Failed to save model', 'model update failed');
  });

  it('switchFork updates active fork and state', async () => {
    useTopicStore.setState({
      topics: [createTopic({ name: 'Topic', id: 't1', activeForkId: 'main' })],
    });

    await useTopicStore.getState().switchFork('t1', 'fork-2');

    expect(mockTopicsUpdate).toHaveBeenCalledTimes(1);
    expect(mockTopicsUpdate.mock.calls[0][0]).toBe('t1');
    expect(mockTopicsUpdate.mock.calls[0][1]).toMatchObject({ activeForkId: 'fork-2' });
    expect(useTopicStore.getState().topics.find((t) => t.id === 't1')?.activeForkId).toBe('fork-2');
    expect(mockAddNotification).not.toHaveBeenCalled();
  });

  it('switchFork notifies when DB update fails', async () => {
    mockTopicsUpdate.mockRejectedValueOnce(new Error('switch failed'));

    await useTopicStore.getState().switchFork('topic-1', 'fork-2');

    expect(mockAddNotification).toHaveBeenCalledWith('Failed to switch tab', 'switch failed');
  });

  it('deleteFork removes non-active fork and deletes matching messages', async () => {
    const topic = createTopic({
      name: 'Topic',
      id: 't1',
      activeForkId: 'main',
      forks: [
        { id: 'main', name: 'Main', createdOn: '2024-01-01T00:00:00.000Z' },
        { id: 'fork-2', name: 'Fork 2', createdOn: '2024-01-02T00:00:00.000Z' },
      ],
    });
    useTopicStore.setState({ topics: [topic] });

    mockDbMessages = [
      createMessage({
        id: 'm-main',
        topicId: 't1',
        type: 'user',
        content: 'main',
        created: '2024-01-01T00:00:00.000Z',
        forkId: 'main',
      }),
      createMessage({
        id: 'm-fork',
        topicId: 't1',
        type: 'user',
        content: 'fork',
        created: '2024-01-01T00:01:00.000Z',
        forkId: 'fork-2',
      }),
    ];
    mockMessagesDelete.mockResolvedValueOnce(1);

    await useTopicStore.getState().deleteFork('t1', 'fork-2');

    expect(mockTopicsUpdate).toHaveBeenCalledTimes(1);
    expect(mockTopicsUpdate.mock.calls[0][0]).toBe('t1');
    expect(mockTopicsUpdate.mock.calls[0][1]).toMatchObject({ activeForkId: 'main' });
    expect(mockMessagesDelete).toHaveBeenCalledTimes(1);
    expect(mockMessagesDelete.mock.calls[0][0].map((m) => m.id)).toEqual(['m-fork']);

    const updated = useTopicStore.getState().topics.find((t) => t.id === 't1');
    expect(updated?.forks?.map((f) => f.id)).toEqual(['main']);
    expect(updated?.activeForkId).toBe('main');
    expect(mockAddNotification).not.toHaveBeenCalled();
  });

  it('deleteFork switches active fork when deleting current one', async () => {
    const topic = createTopic({
      name: 'Topic',
      id: 't1',
      activeForkId: 'fork-2',
      forks: [
        { id: 'main', name: 'Main', createdOn: '2024-01-01T00:00:00.000Z' },
        { id: 'fork-2', name: 'Fork 2', createdOn: '2024-01-02T00:00:00.000Z' },
      ],
    });
    useTopicStore.setState({ topics: [topic] });

    await useTopicStore.getState().deleteFork('t1', 'fork-2');

    expect(mockTopicsUpdate).toHaveBeenCalledTimes(1);
    expect(mockTopicsUpdate.mock.calls[0][1]).toMatchObject({ activeForkId: 'main' });
    expect(useTopicStore.getState().topics.find((t) => t.id === 't1')?.activeForkId).toBe('main');
  });

  it('deleteFork notifies when DB update fails', async () => {
    useTopicStore.setState({
      topics: [
        createTopic({
          name: 'Topic',
          id: 't1',
          activeForkId: 'main',
          forks: [
            { id: 'main', name: 'Main', createdOn: '2024-01-01T00:00:00.000Z' },
            { id: 'fork-2', name: 'Fork 2', createdOn: '2024-01-02T00:00:00.000Z' },
          ],
        }),
      ],
    });
    mockTopicsUpdate.mockRejectedValueOnce(new Error('delete failed'));

    await useTopicStore.getState().deleteFork('t1', 'fork-2');

    expect(mockAddNotification).toHaveBeenCalledWith('Failed to delete branch', 'delete failed');
  });

  it('deleteFork updates the topic and deletes messages in a single transaction', async () => {
    useTopicStore.setState({
      topics: [
        createTopic({
          id: 't1',
          name: 'Topic',
          activeForkId: 'main',
          forks: [
            { id: 'main', name: 'Main', createdOn: '2024-01-01T00:00:00.000Z' },
            { id: 'fork-2', name: 'Fork 2', createdOn: '2024-01-02T00:00:00.000Z' },
          ],
        }),
      ],
    });
    mockDbMessages = [
      createMessage({
        id: 'm1',
        topicId: 't1',
        forkId: 'fork-2',
        type: 'user',
        content: 'x',
        created: '2024-01-01T00:00:00.000Z',
      }),
    ];

    let inTransaction = false;
    let updateInside = false;
    let deleteInside = false;

    mockDbTransaction.mockImplementation(
      async (_mode: string, _tables: unknown[], callback: () => Promise<void>): Promise<void> => {
        inTransaction = true;
        await callback();
        inTransaction = false;
      },
    );
    mockTopicsUpdate.mockImplementation((): Promise<number> => {
      updateInside = inTransaction;
      return Promise.resolve(1);
    });
    mockMessagesDelete.mockImplementation((): Promise<number> => {
      deleteInside = inTransaction;
      return Promise.resolve(1);
    });

    await useTopicStore.getState().deleteFork('t1', 'fork-2');

    expect(mockDbTransaction).toHaveBeenCalledTimes(1);
    expect(updateInside).toBe(true);
    expect(deleteInside).toBe(true);
    expect(mockTopicsUpdate).toHaveBeenCalledTimes(1);
    expect(mockMessagesDelete).toHaveBeenCalledTimes(1);
  });

  it('forkTopic uses next available number avoiding duplicates after deletion', async () => {
    const topic = createTopic({
      id: 't1',
      name: 'Topic',
      activeForkId: 'main',
      forks: [
        { id: 'main', name: 'Main', createdOn: '2024-01-01T00:00:00.000Z' },
        { id: 'fork-2', name: 'Fork 2', createdOn: '2024-01-02T00:00:00.000Z' },
        { id: 'fork-5', name: 'Fork 5', createdOn: '2024-01-05T00:00:00.000Z' },
        { id: 'custom', name: 'Custom Name', createdOn: '2024-01-03T00:00:00.000Z' },
      ],
    });
    useTopicStore.setState({ topics: [topic] });

    const u1 = createMessage({
      topicId: 't1',
      forkId: 'main',
      id: 'u1',
      type: 'user',
      content: 'Q1',
      created: '2024-01-01T00:00:00.000Z',
    });
    mockDbMessages = [u1];

    await useTopicStore.getState().forkTopic('t1', 'u1');

    expect(mockTopicsUpdate).toHaveBeenCalledTimes(1);
    const call = mockTopicsUpdate.mock.calls[0];
    const patch = call[1] as Partial<Topic> | undefined;
    expect(patch?.forks?.some((f) => f.name === 'Fork 6')).toBe(true);
  });

  it('renameFork updates fork name in store and DB', async () => {
    const topic = createTopic({
      id: 't1',
      activeForkId: 'main',
      forks: [
        { id: 'main', name: 'Main', createdOn: '2024-01-01T00:00:00.000Z' },
        { id: 'fork-2', name: 'Fork 2', createdOn: '2024-01-02T00:00:00.000Z' },
      ],
    });
    useTopicStore.setState({ topics: [topic] });

    await useTopicStore.getState().renameFork('t1', 'fork-2', 'My Custom Branch');

    expect(mockTopicsUpdate).toHaveBeenCalledTimes(1);
    expect(mockTopicsUpdate.mock.calls[0][0]).toBe('t1');

    const updated = useTopicStore.getState().topics.find((t) => t.id === 't1');
    const renamed = updated?.forks?.find((f) => f.id === 'fork-2');
    expect(renamed?.name).toBe('My Custom Branch');
  });

  it('renameFork ignores empty name', async () => {
    const topic = createTopic({
      id: 't1',
      activeForkId: 'main',
      forks: [{ id: 'main', name: 'Main', createdOn: '2024-01-01T00:00:00.000Z' }],
    });
    useTopicStore.setState({ topics: [topic] });

    await useTopicStore.getState().renameFork('t1', 'main', '  ');

    expect(mockTopicsUpdate).not.toHaveBeenCalled();
  });

  it('renameFork notifies when DB update fails', async () => {
    useTopicStore.setState({
      topics: [
        createTopic({
          id: 't1',
          activeForkId: 'main',
          forks: [{ id: 'main', name: 'Main', createdOn: '2024-01-01T00:00:00.000Z' }],
        }),
      ],
    });
    mockTopicsUpdate.mockRejectedValueOnce(new Error('rename failed'));

    await useTopicStore.getState().renameFork('t1', 'main', 'New Name');

    expect(mockAddNotification).toHaveBeenCalledWith('Failed to rename branch', 'rename failed');
  });

  describe('reorderFork', () => {
    it('reorders forks and persists to DB', async () => {
      useTopicStore.setState({
        topics: [
          createTopic({
            id: 't1',
            activeForkId: 'main',
            forks: [
              { id: 'main', name: 'Main', createdOn: '2024-01-01T00:00:00.000Z' },
              { id: 'fork-2', name: 'Fork 2', createdOn: '2024-01-02T00:00:00.000Z' },
              { id: 'fork-3', name: 'Fork 3', createdOn: '2024-01-03T00:00:00.000Z' },
            ],
          }),
        ],
      });

      await useTopicStore.getState().reorderFork('t1', 0, 2);

      expect(mockTopicsUpdate).toHaveBeenCalledTimes(1);
      expect(mockTopicsUpdate.mock.calls[0][0]).toBe('t1');

      const updateArg = mockTopicsUpdate.mock.calls[0][1];
      expect(updateArg.forks?.map((f) => f.id)).toEqual(['fork-2', 'fork-3', 'main']);

      const updated = useTopicStore.getState().topics.find((t) => t.id === 't1');
      expect(updated?.forks?.map((f) => f.id)).toEqual(['fork-2', 'fork-3', 'main']);
    });

    it('does nothing when fromIndex equals toIndex', async () => {
      useTopicStore.setState({
        topics: [
          createTopic({
            id: 't1',
            activeForkId: 'main',
            forks: [
              { id: 'main', name: 'Main', createdOn: '2024-01-01T00:00:00.000Z' },
              { id: 'fork-2', name: 'Fork 2', createdOn: '2024-01-02T00:00:00.000Z' },
            ],
          }),
        ],
      });

      await useTopicStore.getState().reorderFork('t1', 0, 0);

      expect(mockTopicsUpdate).not.toHaveBeenCalled();
    });

    it('does nothing when topic has only one fork', async () => {
      useTopicStore.setState({
        topics: [
          createTopic({
            id: 't1',
            activeForkId: 'main',
            forks: [{ id: 'main', name: 'Main', createdOn: '2024-01-01T00:00:00.000Z' }],
          }),
        ],
      });

      await useTopicStore.getState().reorderFork('t1', 0, 0);

      expect(mockTopicsUpdate).not.toHaveBeenCalled();
    });

    it('does nothing when topic not found', async () => {
      useTopicStore.setState({ topics: [] });

      await useTopicStore.getState().reorderFork('missing', 0, 3);

      expect(mockTopicsUpdate).not.toHaveBeenCalled();
    });

    it('does nothing for out-of-bounds indices', async () => {
      useTopicStore.setState({
        topics: [
          createTopic({
            id: 't1',
            activeForkId: 'main',
            forks: [
              { id: 'main', name: 'Main', createdOn: '2024-01-01T00:00:00.000Z' },
              { id: 'fork-2', name: 'Fork 2', createdOn: '2024-01-02T00:00:00.000Z' },
            ],
          }),
        ],
      });

      await useTopicStore.getState().reorderFork('t1', -1, 1);
      expect(mockTopicsUpdate).not.toHaveBeenCalled();

      await useTopicStore.getState().reorderFork('t1', 0, 5);
      expect(mockTopicsUpdate).not.toHaveBeenCalled();
    });

    it('notifies when DB update fails', async () => {
      useTopicStore.setState({
        topics: [
          createTopic({
            id: 't1',
            activeForkId: 'main',
            forks: [
              { id: 'main', name: 'Main', createdOn: '2024-01-01T00:00:00.000Z' },
              { id: 'fork-2', name: 'Fork 2', createdOn: '2024-01-02T00:00:00.000Z' },
            ],
          }),
        ],
      });
      mockTopicsUpdate.mockRejectedValueOnce(new Error('reorder failed'));

      await useTopicStore.getState().reorderFork('t1', 0, 1);

      expect(mockAddNotification).toHaveBeenCalledWith('Failed to reorder branches', 'reorder failed');
    });
  });

  it('deleteTopic removes topic and its messages from store on success', async () => {
    useTopicStore.setState({
      topics: [
        createTopic({ activeForkId: 'main', id: 't1', name: 'Topic 1' }),
        createTopic({ activeForkId: 'main', id: 't2', name: 'Topic 2' }),
      ],
    });

    await useTopicStore.getState().deleteTopic('t1');

    expect(mockTopicsBulkDelete).toHaveBeenCalledTimes(1);
    expect(mockTopicsBulkDelete).toHaveBeenCalledWith(['t1']);
    expect(mockMessagesAnyOfDelete).toHaveBeenCalledTimes(1);
    expect(mockMessagesAnyOfDelete).toHaveBeenCalledWith(['t1']);
    expect(useTopicStore.getState().topics.map((t) => t.id)).toEqual(['t2']);
    expect(mockAddNotification).not.toHaveBeenCalled();
  });

  it('deleteTopic notifies when DB delete fails', async () => {
    mockTopicsBulkDelete.mockRejectedValueOnce(new Error('topic delete failed'));

    await useTopicStore.getState().deleteTopic('topic-1');

    expect(mockAddNotification).toHaveBeenCalledWith('Failed to delete topic', 'topic delete failed');
  });

  it('deleteTopic also deletes checklist tabs, groups, and items', async () => {
    useTopicStore.setState({
      topics: [createTopic({ name: 'Topic', activeForkId: 'main', id: 't1', mode: 'checklist' })],
    });
    mockChecklistGroupsPrimaryKeys.mockResolvedValue(['g1', 'g2']);

    await useTopicStore.getState().deleteTopic('t1');

    expect(mockChecklistGroupsPrimaryKeys).toHaveBeenCalledWith(['t1']);
    expect(mockChecklistTabsAnyOfDelete).toHaveBeenCalledWith(['t1']);
    expect(mockChecklistItemsAnyOfDelete).toHaveBeenCalledWith(['g1', 'g2']);
    expect(mockChecklistGroupsAnyOfDelete).toHaveBeenCalledWith(['t1']);
    expect(mockChecklistHistoryAnyOfDelete).toHaveBeenCalledWith(['t1']);
  });

  it('updateTopicMaxContextMessages persists and updates state', async () => {
    useTopicStore.setState({
      topics: [
        createTopic({ name: 'Topic', activeForkId: 'main', id: 't1', maxContextMessages: 8 }),
        createTopic({ name: 'Topic', activeForkId: 'main', id: 't2', maxContextMessages: 12 }),
      ],
    });

    await useTopicStore.getState().updateTopicMaxContextMessages('t1', 24);

    expect(mockTopicsUpdate).toHaveBeenCalledTimes(1);
    expect(mockTopicsUpdate.mock.calls[0][0]).toBe('t1');
    expect(mockTopicsUpdate.mock.calls[0][1]).toMatchObject({ maxContextMessages: 24 });
    expect(useTopicStore.getState().topics.find((t) => t.id === 't1')?.maxContextMessages).toBe(24);
    expect(useTopicStore.getState().topics.find((t) => t.id === 't2')?.maxContextMessages).toBe(12);
    expect(mockAddNotification).not.toHaveBeenCalled();
  });

  it('updateTopicMaxContextMessages notifies when DB update fails', async () => {
    mockTopicsUpdate.mockRejectedValueOnce(new Error('context update failed'));

    await useTopicStore.getState().updateTopicMaxContextMessages('topic-1', 99);

    expect(mockAddNotification).toHaveBeenCalledWith('Failed to update context limit', 'context update failed');
  });

  it('getTopicTokenCount includes instructions, selected prompts, scratchpad, and mixed context token paths', async () => {
    useTopicStore.setState({
      topics: [
        createTopic({
          name: 'Topic',
          activeForkId: 'main',
          id: 'token-topic',
          scratchpad: 'remember this',
          selectedPromptIds: ['p1', 'p3'],
        }),
      ],
    });
    mockAuthGetState.mockReturnValue({
      defaultMaxContextMessages: 4,
      maxContextTokens: 10000,
      messageRetrievalEnabled: true,
      customInstructions: 'Be concise',
      scratchpadRules: 'Limit is {{SCRATCHPAD_LIMIT}} chars',
      predefinedPrompts: [
        { id: 'p1', name: 'Prompt 1', content: 'Always cite sources' },
        { id: 'p2', name: 'Prompt 2', content: 'Unused prompt' },
        { id: 'p3', name: 'Prompt 3', content: 'Answer in bullets' },
      ],
    });

    const contextMessages: Message[] = [
      createMessage({
        forkId: 'main',
        id: 'ctx-1',
        topicId: 'token-topic',
        type: 'user',
        content: 'Question',
        created: '2024-01-01T00:00:00.000Z',
      }),
      createMessage({
        forkId: 'main',
        id: 'ctx-2',
        topicId: 'token-topic',
        type: 'assistant',
        content: 'Answer',
        created: '2024-01-01T00:01:00.000Z',
        promptTokens: 5,
        completionTokens: 7,
      }),
    ];

    const getTopicContextSpy = jest
      .spyOn(useTopicStore.getState(), 'getTopicContext')
      .mockResolvedValue(contextMessages);

    const total = await useTopicStore.getState().getTopicTokenCount('token-topic');

    const expected =
      `system: Be concise`.length +
      `system: Always cite sources`.length +
      `system: Answer in bullets`.length +
      `system: Limit is ${String(SCRATCHPAD_LIMIT)} chars`.length +
      `system: remember this`.length +
      `user: Question`.length +
      12;

    expect(total).toBe(expected);
    expect(getTopicContextSpy).toHaveBeenCalledWith('token-topic');
    getTopicContextSpy.mockRestore();
  });

  it('getTopicTokenCount uses empty scratchpad fallback when topic is missing', async () => {
    useTopicStore.setState({ topics: [] });
    mockAuthGetState.mockReturnValue({
      defaultMaxContextMessages: 4,
      maxContextTokens: 10000,
      messageRetrievalEnabled: true,
      customInstructions: '   ',
      scratchpadRules: 'Rules {{SCRATCHPAD_LIMIT}}',
      predefinedPrompts: [],
    });

    const total = await useTopicStore.getState().getTopicTokenCount('missing-topic');

    const expected = `system: Rules ${String(SCRATCHPAD_LIMIT)}`.length + `system: (Empty)`.length;
    expect(total).toBe(expected);
  });

  it('getTopicTotalCost sums matching message costs', async () => {
    mockDbMessages = [
      createMessage({
        forkId: 'main',
        id: 'm1',
        topicId: 'cost-topic',
        type: 'user',
        content: 'one',
        created: '2024-01-01T00:00:00.000Z',
        totalCost: 1.25,
      }),
      createMessage({
        forkId: 'main',
        id: 'm2',
        topicId: 'cost-topic',
        type: 'assistant',
        content: 'two',
        created: '2024-01-01T00:01:00.000Z',
        totalCost: 2.75,
      }),
      createMessage({
        forkId: 'main',
        id: 'm3',
        topicId: 'other-topic',
        type: 'user',
        content: 'other',
        created: '2024-01-01T00:02:00.000Z',
        totalCost: 9.9,
      }),
      createMessage({
        forkId: 'main',
        id: 'm4',
        topicId: 'cost-topic',
        type: 'assistant',
        content: 'missing',
        created: '2024-01-01T00:03:00.000Z',
      }),
    ];

    const total = await useTopicStore.getState().getTopicTotalCost('cost-topic');

    expect(total).toBe(4);
  });

  it('getTopicTotalCost returns 0 when topic has no messages', async () => {
    mockDbMessages = [
      createMessage({
        forkId: 'main',
        id: 'm1',
        topicId: 'different-topic',
        type: 'user',
        content: 'x',
        created: '2024-01-01T00:00:00.000Z',
        totalCost: 3,
      }),
    ];

    const total = await useTopicStore.getState().getTopicTotalCost('missing-topic');

    expect(total).toBe(0);
  });
});

describe('TopicStore topic deletion – curator rows and running work', () => {
  beforeEach(() => {
    mockAddNotification.mockReset();
    mockLearningCyclesPrimaryKeys.mockReset().mockResolvedValue([]);
    mockLearningCyclesAnyOfDelete.mockReset().mockResolvedValue(0);
    mockLearningDaysAnyOfDelete.mockReset().mockResolvedValue(0);
    mockTopicsBulkDelete.mockReset().mockResolvedValue();
    mockMessagesAnyOfDelete.mockReset().mockResolvedValue(0);
    mockChecklistGroupsPrimaryKeys.mockReset().mockResolvedValue([]);
    mockChecklistTabsAnyOfDelete.mockReset().mockResolvedValue(0);
    mockChecklistGroupsAnyOfDelete.mockReset().mockResolvedValue(0);
    mockChecklistItemsAnyOfDelete.mockReset().mockResolvedValue(0);
    mockChecklistHistoryAnyOfDelete.mockReset().mockResolvedValue(0);
    mockLlmOperationUsagesAnyOfDelete.mockReset().mockResolvedValue(0);
    mockOperationLeasesAnyOfDelete.mockReset().mockResolvedValue(0);
    mockDbTransaction.mockReset();
    mockDbTransaction.mockImplementation(
      async (_mode: string, _tables: unknown[], callback: () => Promise<void>): Promise<void> => {
        await callback();
      },
    );
    useTopicStore.setState({
      topics: [
        createTopic({ id: 't1', name: 'Course', activeForkId: 'main', mode: 'curator' }),
        createTopic({ id: 't2', name: 'Other', activeForkId: 'main' }),
      ],
    });
  });

  it('deleteTopic deletes the topic’s curator courses and their parts in the same transaction', async () => {
    mockLearningCyclesPrimaryKeys.mockResolvedValue(['cycle-1', 'cycle-2']);

    await useTopicStore.getState().deleteTopic('t1');

    expect(mockLearningCyclesPrimaryKeys).toHaveBeenCalledWith(['t1']);
    expect(mockLearningDaysAnyOfDelete).toHaveBeenCalledWith(['cycle-1', 'cycle-2']);
    expect(mockLearningCyclesAnyOfDelete).toHaveBeenCalledWith(['t1']);
    const tables = mockDbTransaction.mock.calls[0][1];
    expect(tables).toHaveLength(10);
    expect(mockAddNotification).not.toHaveBeenCalled();
  });

  it('deleteTopics deletes curator rows for every topic', async () => {
    mockLearningCyclesPrimaryKeys.mockResolvedValue(['cycle-1']);

    await useTopicStore.getState().deleteTopics(['t1', 't2']);

    expect(mockLearningCyclesPrimaryKeys).toHaveBeenCalledWith(['t1', 't2']);
    expect(mockLearningDaysAnyOfDelete).toHaveBeenCalledWith(['cycle-1']);
    expect(mockLearningCyclesAnyOfDelete).toHaveBeenCalledWith(['t1', 't2']);
  });

  it('announces the deletion to listeners before the rows are deleted', async () => {
    const order: string[] = [];
    const listener = jest.fn((_ids: string[]): void => {
      order.push('listener');
    });
    mockTopicsBulkDelete.mockImplementation((): Promise<void> => {
      order.push('db');
      return Promise.resolve();
    });
    const unsubscribe = onTopicsDeleted(listener);

    await useTopicStore.getState().deleteTopic('t1');
    await useTopicStore.getState().deleteTopics(['t2']);

    expect(listener.mock.calls).toEqual([[['t1']], [['t2']]]);
    expect(order).toEqual(['listener', 'db', 'listener', 'db']);

    unsubscribe();
    await useTopicStore.getState().deleteTopic('t1');
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
