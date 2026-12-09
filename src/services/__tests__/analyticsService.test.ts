/* eslint-disable @typescript-eslint/explicit-function-return-type, @typescript-eslint/no-non-null-assertion */
import type { AnalyticsSnapshot, LlmOperationUsage, Topic } from '../../database/AthenaDb';
import { createLlmProvider, createUserChatModel } from '../../testUtils/fixtures';

let mockSnapshots: AnalyticsSnapshot[] = [];
let mockTopics: Topic[] = [];
const mockSnapshotToArray = jest.fn<Promise<AnalyticsSnapshot[]>, []>();
const mockSnapshotGet = jest.fn<Promise<AnalyticsSnapshot | undefined>, [string]>();
const mockSnapshotCount = jest.fn<Promise<number>, []>();
const mockMessagesToArray = jest.fn<Promise<Message[]>, []>();
const mockOperationUsagesToArray = jest.fn<Promise<LlmOperationUsage[]>, []>();
const mockReverseLimitToArray = jest.fn<Promise<AnalyticsSnapshot[]>, []>();

jest.mock('../../store/AuthStore', () => ({
  useAuthStore: {
    getState: (): Record<string, unknown> => ({
      deviceId: 'test-device',
      messageRetrievalEnabled: false,
      aiSummaryEnabled: false,
      summaryModel: 'test',
      replyPredictionEnabled: false,
      ttsEnabled: false,
      maxContextTokens: 128000,
      defaultMaxContextMessages: 20,
    }),
  },
}));

jest.mock('../../database/AthenaDb', () => ({
  athenaDb: {
    messages: {
      toArray: (): Promise<Message[]> => mockMessagesToArray(),
    },
    llmOperationUsages: {
      toArray: (): Promise<LlmOperationUsage[]> => mockOperationUsagesToArray(),
    },
    topics: {
      toArray: (): Promise<Topic[]> => Promise.resolve([...mockTopics]),
    },
    userSettings: {
      // No rollup ledger: these tests have no deleted records to account for.
      get: (_id: string): Promise<undefined> => Promise.resolve(undefined),
    },
    analyticsSnapshots: {
      toArray: (): Promise<AnalyticsSnapshot[]> => mockSnapshotToArray(),
      get: (date: string): Promise<AnalyticsSnapshot | undefined> => mockSnapshotGet(date),
      count: (): Promise<number> => mockSnapshotCount(),
      reverse: () => ({
        sortBy: (): Promise<AnalyticsSnapshot[]> => mockSnapshotToArray(),
      }),
      orderBy: (): {
        reverse: () => {
          limit: (n: number) => { toArray: () => Promise<AnalyticsSnapshot[]> };
          toArray: () => Promise<AnalyticsSnapshot[]>;
        };
      } => ({
        reverse: () => ({
          limit: (_n: number) => ({
            toArray: (): Promise<AnalyticsSnapshot[]> => mockReverseLimitToArray(),
          }),
          toArray: (): Promise<AnalyticsSnapshot[]> => mockSnapshotToArray(),
        }),
      }),
    },
  },
}));

const mockModels: UserChatModel[] = [];
const mockProviders: LlmProvider[] = [];

jest.mock('../../services/analyticsRollupService', () => ({
  resolveProviderName: (modelApiId: string | undefined): string | null => {
    if (!modelApiId) return null;
    const model = mockModels.find((m) => m.apiModelId === modelApiId);
    if (!model) return null;
    const provider = mockProviders.find((p) => p.id === model.providerId);
    return provider?.name ?? null;
  },
  resolveProviderFormat: (modelApiId: string | undefined): 'openai' | 'anthropic' | null => {
    if (!modelApiId) return null;
    const model = mockModels.find((m) => m.apiModelId === modelApiId);
    if (!model) return null;
    return mockProviders.find((p) => p.id === model.providerId)?.messageFormat ?? null;
  },
}));

import type { Message } from '../../database/AthenaDb';
import type { UserChatModel, LlmProvider } from '../../types/provider';
import {
  computeLocalStats,
  computeTrends,
  computeLatencyPercentiles,
  computeProviderBreakdown,
  computeToolUsageBreakdown,
  importAnalytics,
  exportAnalytics,
  getImportedSources,
  getCombinedStats,
  percentileNearestRank,
  cacheHitRateForFormat,
  hasAnalyticsSnapshots,
} from '../analyticsService';

beforeEach(() => {
  jest.clearAllMocks();
  mockSnapshots = [];
  mockSnapshotToArray.mockImplementation((): Promise<AnalyticsSnapshot[]> => Promise.resolve([...mockSnapshots]));
  mockReverseLimitToArray.mockImplementation(
    (): Promise<AnalyticsSnapshot[]> => Promise.resolve([...mockSnapshots].reverse()),
  );
  mockSnapshotGet.mockImplementation(
    (date: string): Promise<AnalyticsSnapshot | undefined> =>
      Promise.resolve(mockSnapshots.find((s) => s.date === date)),
  );
  mockMessagesToArray.mockResolvedValue([]);
  mockOperationUsagesToArray.mockResolvedValue([]);
  mockTopics = [];
  mockModels.length = 0;
  mockProviders.length = 0;
});

function makeSnapshot(overrides: Partial<AnalyticsSnapshot> = {}): AnalyticsSnapshot {
  return {
    date: '2026-01-01',
    messageCount: 10,
    failedCount: 1,
    promptTokens: 1000,
    completionTokens: 500,
    cost: 0.5,
    latencySamples: [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000],
    providerStats: {},
    toolStats: {},
    ...overrides,
  };
}

function makeMsg(overrides: Partial<Message> = {}): Message {
  return {
    id: 'msg-1',
    topicId: 'topic-1',
    forkId: 'main',
    type: 'assistant',
    content: 'test',
    isDeleted: false,
    includeInContext: false,
    created: '2026-01-01T12:00:00.000Z',
    failed: false,
    promptTokens: 100,
    completionTokens: 50,
    totalCost: 0.01,
    ...overrides,
  };
}

describe('operation usage accounting', () => {
  beforeEach((): void => {
    mockModels.push(createUserChatModel({ apiModelId: 'gpt-4', providerId: 'p1' }));
    mockProviders.push(createLlmProvider({ id: 'p1', name: 'OpenAI' }));
    mockMessagesToArray.mockResolvedValue([
      makeMsg({ model: 'gpt-4', totalCost: 0.1, promptTokens: 10, completionTokens: 5, cachedTokens: 3 }),
    ]);
    mockOperationUsagesToArray.mockResolvedValue([
      {
        id: 'operation-1',
        topicId: 'topic-1',
        operationType: 'checklist_edit',
        model: 'gpt-4',
        created: '2026-01-01T12:00:00.000Z',
        promptTokens: 20,
        completionTokens: 10,
        cachedTokens: 7,
        cacheCreationTokens: 2,
        totalCost: 0.2,
        searchCount: 1,
        failed: false,
        rawResponse: JSON.stringify({
          toolLoopTrace: [{ toolResults: [{ toolName: 'update_scratchpad', result: 'Saved' }] }],
        }),
      },
    ]);
  });

  it('ACC-05 includes persisted operation usage in local and exported usage totals', async (): Promise<void> => {
    const stats = await computeLocalStats();

    expect(stats.totalCost).toBeCloseTo(0.3);
    expect(stats.totalPromptTokens).toBe(30);
    expect(stats.totalCompletionTokens).toBe(15);
    expect(stats.totalCachedTokens).toBe(10);
    expect(stats.totalCacheCreationTokens).toBe(2);
    expect(stats.totalWebSearches).toBe(1);
  });

  it('ACC-05 includes operation cost and tokens in provider breakdown', async (): Promise<void> => {
    const providers = await computeProviderBreakdown();

    expect(providers).toHaveLength(1);
    expect(providers[0].messages).toBe(1);
    expect(providers[0].cost).toBeCloseTo(0.3);
    expect(providers[0].tokens).toBe(45);
  });

  it('ACC-05 includes operation tool calls in the no-snapshot tool fallback', async (): Promise<void> => {
    const tools = await computeToolUsageBreakdown();

    expect(tools).toEqual([{ tool: 'update_scratchpad', calls: 1, successRate: 100, failureCount: 0, errors: [] }]);
  });

  it('builds per-model and per-operation breakdowns without inflating message counts', async (): Promise<void> => {
    const stats = await computeLocalStats();

    expect(stats.modelUsage).toHaveLength(1);
    const modelRow = stats.modelUsage![0];
    expect(modelRow.model).toBe('gpt-4');
    expect(modelRow.provider).toBe('OpenAI');
    expect(modelRow.messages).toBe(1);
    expect(modelRow.operations).toBe(1);
    expect(modelRow.promptTokens).toBe(30);
    expect(modelRow.completionTokens).toBe(15);
    expect(modelRow.cost).toBeCloseTo(0.3);
    expect(modelRow.summaryCalls).toBe(0);

    expect(stats.operationUsage).toEqual([
      {
        operation: 'checklist_edit',
        calls: 1,
        failedCount: 0,
        promptTokens: 20,
        completionTokens: 10,
        cost: 0.2,
        usageUnknownCount: 0,
      },
    ]);
  });

  it('prefers persisted provider attribution over the current model mapping', async (): Promise<void> => {
    mockMessagesToArray.mockResolvedValue([
      makeMsg({
        model: 'gpt-4',
        providerName: 'Recorded Provider',
        providerId: 'p1',
        providerFormat: 'anthropic',
        totalCost: 0.1,
      }),
    ]);
    mockOperationUsagesToArray.mockResolvedValue([
      {
        id: 'operation-1',
        topicId: 'topic-1',
        operationType: 'topic_name',
        model: 'gpt-4',
        providerName: 'Recorded Provider',
        providerFormat: 'anthropic',
        created: '2026-01-01T12:00:00.000Z',
        promptTokens: 5,
        completionTokens: 2,
        totalCost: 0.02,
        failed: false,
      },
    ]);

    const stats = await computeLocalStats();

    expect(stats.providerBreakdown).toHaveLength(1);
    expect(stats.providerBreakdown![0].provider).toBe('Recorded Provider');
    expect(stats.providerBreakdown![0].messages).toBe(1);
    expect(stats.providerBreakdown![0].cost).toBeCloseTo(0.12);
    expect(stats.providerBreakdown![0].tokens).toBe(157);
    expect(stats.modelUsage![0].provider).toBe('Recorded Provider');
    expect(stats.cacheByFormat!.anthropic.recordCount).toBe(2);
    expect(stats.cacheByFormat!.openai.recordCount).toBe(0);
  });

  it('reports stored summary cost as a separate model subtotal', async (): Promise<void> => {
    mockMessagesToArray.mockResolvedValue([
      makeMsg({
        model: 'gpt-4',
        totalCost: 0.1,
        summary: 'Stored summary',
        summaryCost: 0.05,
        summaryTokens: 42,
        summaryModel: 'gemini-3.7-flash',
        summaryProviderName: 'Google',
      }),
    ]);
    mockOperationUsagesToArray.mockResolvedValue([]);

    const stats = await computeLocalStats();

    const summaryRow = stats.modelUsage!.find((row) => row.model === 'gemini-3.7-flash');
    expect(summaryRow).toBeDefined();
    expect(summaryRow!.provider).toBe('Google');
    expect(summaryRow!.summaryCalls).toBe(1);
    expect(summaryRow!.summaryCost).toBeCloseTo(0.05);
    // Summary cost stays out of the recorded-cost rollup.
    expect(summaryRow!.cost).toBe(0);
    expect(stats.totalCost).toBeCloseTo(0.1);
  });

  it('counts provider-unreported operation usage without inventing cost', async (): Promise<void> => {
    mockMessagesToArray.mockResolvedValue([]);
    mockOperationUsagesToArray.mockResolvedValue([
      {
        id: 'operation-media',
        topicId: 'topic-1',
        operationType: 'media_image',
        model: 'image-01',
        created: '2026-01-01T12:00:00.000Z',
        promptTokens: 0,
        completionTokens: 0,
        totalCost: 0,
        failed: false,
        usageUnknown: true,
      },
    ]);

    const stats = await computeLocalStats();

    expect(stats.totalCost).toBe(0);
    expect(stats.operationUsage).toEqual([
      {
        operation: 'media_image',
        calls: 1,
        failedCount: 0,
        promptTokens: 0,
        completionTokens: 0,
        cost: 0,
        usageUnknownCount: 1,
      },
    ]);
    expect(stats.modelUsage![0].usageUnknownCount).toBe(1);
  });
});

describe('split message attribution', () => {
  it('pairs a single legacy response and uses recorded prompt tokens for newer retries', async () => {
    mockMessagesToArray.mockResolvedValue([
      makeMsg({ id: 'u1', type: 'user', model: undefined, promptTokens: 100, completionTokens: 0 }),
      makeMsg({
        id: 'a1',
        parentMessageId: 'u1',
        model: 'gpt',
        providerName: 'Provider A',
        providerFormat: 'openai',
        promptTokens: 0,
        cachedTokens: 40,
      }),
      makeMsg({ id: 'u2', type: 'user', model: undefined, promptTokens: 200, completionTokens: 0 }),
      makeMsg({
        id: 'a2',
        parentMessageId: 'u2',
        model: 'gpt',
        providerName: 'Provider B',
        providerFormat: 'openai',
        promptTokens: 0,
        cachedTokens: 30,
        usagePromptTokens: 150,
      }),
      makeMsg({
        id: 'a3',
        parentMessageId: 'u2',
        model: 'gpt',
        providerName: 'Provider B',
        providerFormat: 'openai',
        promptTokens: 0,
        cachedTokens: 50,
      }),
    ]);
    const stats = await computeLocalStats();
    expect(stats.cacheByFormat!.openai).toMatchObject({ promptTokens: 250, cachedTokens: 70, recordCount: 2 });
    expect(stats.modelUsage!.find((row) => row.provider === 'Provider A')!.promptTokens).toBe(100);
    expect(stats.modelUsage!.find((row) => row.provider === 'Provider B')!.promptTokens).toBe(150);
  });

  it('attributes summaries independently of the message model', async () => {
    mockMessagesToArray.mockResolvedValue([
      makeMsg({
        id: 'u',
        type: 'user',
        model: undefined,
        summary: 'user summary',
        summaryModel: 'summarizer',
        summaryProviderName: 'Provider',
        summaryCost: 2,
      }),
      makeMsg({ id: 'a', model: 'response-model', summary: 'legacy', summaryCost: 3 }),
    ]);
    const stats = await computeLocalStats();
    expect(stats.modelUsage!.find((row) => row.model === 'summarizer')).toMatchObject({
      provider: 'Provider',
      summaryCalls: 1,
      summaryCost: 2,
    });
    expect(stats.modelUsage!.find((row) => row.model === 'Unknown model')).toMatchObject({
      summaryCalls: 1,
      summaryCost: 3,
    });
  });

  it('keeps models from providers with the same name but different IDs separate', async () => {
    mockMessagesToArray.mockResolvedValue([
      makeMsg({ id: 'a', model: 'shared', providerName: 'Gateway', providerId: 'first' }),
      makeMsg({ id: 'b', model: 'shared', providerName: 'Gateway', providerId: 'second' }),
    ]);
    const stats = await computeLocalStats();
    expect(stats.modelUsage).toHaveLength(2);
    expect(stats.modelUsage!.map((row) => row.providerId).sort()).toEqual(['first', 'second']);
  });
});

describe('cache format accounting', () => {
  it('groups local records by current provider format and excludes unresolved models', async (): Promise<void> => {
    mockModels.push(createUserChatModel({ apiModelId: 'gpt-4', providerId: 'p1' }));
    mockModels.push(createUserChatModel({ apiModelId: 'claude-4', providerId: 'p2' }));
    mockProviders.push(createLlmProvider({ id: 'p1', name: 'OpenAI', messageFormat: 'openai' }));
    mockProviders.push(createLlmProvider({ id: 'p2', name: 'Anthropic', messageFormat: 'anthropic' }));
    mockMessagesToArray.mockResolvedValue([
      makeMsg({ model: 'gpt-4', promptTokens: 100, cachedTokens: 20 }),
      makeMsg({ id: 'msg-2', model: 'claude-4', promptTokens: 50, cachedTokens: 10, cacheCreationTokens: 5 }),
      makeMsg({ id: 'msg-3', model: 'retired-model', promptTokens: 999, cachedTokens: 999 }),
    ]);
    mockOperationUsagesToArray.mockResolvedValue([
      {
        id: 'operation-1',
        topicId: 'topic-1',
        operationType: 'checklist_edit',
        model: 'gpt-4',
        created: '2026-01-01T12:00:00.000Z',
        promptTokens: 30,
        completionTokens: 10,
        cachedTokens: 10,
        totalCost: 0.01,
        failed: false,
      },
    ]);

    const stats = await computeLocalStats();

    expect(stats.cacheByFormat).toEqual({
      openai: { recordCount: 2, promptTokens: 130, cachedTokens: 30, cacheCreationTokens: 0 },
      anthropic: { recordCount: 1, promptTokens: 50, cachedTokens: 10, cacheCreationTokens: 5 },
    });
    expect(cacheHitRateForFormat('openai', stats.cacheByFormat!.openai)).toBeCloseTo(30 / 130);
    expect(cacheHitRateForFormat('anthropic', stats.cacheByFormat!.anthropic)).toBeCloseTo(10 / 65);
  });

  it('returns null rates when a format has no token data', (): void => {
    const empty = { recordCount: 0, promptTokens: 0, cachedTokens: 0, cacheCreationTokens: 0 };
    expect(cacheHitRateForFormat('openai', empty)).toBeNull();
    expect(cacheHitRateForFormat('anthropic', empty)).toBeNull();
  });
});

describe('latency and throughput populations', () => {
  it('sums completion tokens only for message records that also recorded latency', async (): Promise<void> => {
    mockMessagesToArray.mockResolvedValue([
      makeMsg({ id: 'msg-1', completionTokens: 50, latencyMs: 1000 }),
      makeMsg({ id: 'msg-2', completionTokens: 999 }),
      makeMsg({ id: 'msg-3', completionTokens: 100, latencyMs: 0 }),
    ]);
    mockOperationUsagesToArray.mockResolvedValue([
      {
        id: 'operation-1',
        topicId: 'topic-1',
        operationType: 'checklist_edit',
        model: 'gpt-4',
        created: '2026-01-01T12:00:00.000Z',
        promptTokens: 10,
        completionTokens: 500,
        totalCost: 0.01,
        latencyMs: 1000,
        failed: false,
      },
    ]);

    const stats = await computeLocalStats();

    expect(stats.latencyCount).toBe(1);
    expect(stats.totalLatencyMs).toBe(1000);
    expect(stats.latencyCompletionTokens).toBe(50);
    expect(stats.totalCompletionTokens).toBe(1649);
  });
});

describe('summary accounting', () => {
  it('sums stored summary tokens and reads from messages that currently hold a summary', async (): Promise<void> => {
    mockMessagesToArray.mockResolvedValue([
      makeMsg({ summary: 'first', summaryCost: 0.02, summaryTokens: 120, summaryReadCount: 1 }),
      makeMsg({ id: 'msg-2', summary: 'second', summaryCost: 0.03, summaryTokens: 80, summaryReadCount: 0 }),
      makeMsg({ id: 'msg-3' }),
    ]);

    const stats = await computeLocalStats();

    expect(stats.summaryGeneratedCount).toBe(2);
    expect(stats.summaryTotalCost).toBeCloseTo(0.05);
    expect(stats.summaryTotalTokens).toBe(200);
    expect(stats.summaryTotalReadCount).toBe(1);
    expect(stats.summaryUniqueReadCount).toBe(1);
  });
});

describe('percentileNearestRank', () => {
  it('returns null for an empty sample', (): void => {
    expect(percentileNearestRank([], 95)).toBeNull();
  });

  it('returns the only value for a one-element sample', (): void => {
    expect(percentileNearestRank([42], 50)).toBe(42);
    expect(percentileNearestRank([42], 95)).toBe(42);
  });

  it('uses nearest rank for a two-element sample so p95 is the maximum', (): void => {
    expect(percentileNearestRank([10, 20], 50)).toBe(10);
    expect(percentileNearestRank([10, 20], 95)).toBe(20);
  });

  it('uses nearest rank for larger samples without interpolation', (): void => {
    const samples = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
    expect(percentileNearestRank(samples, 50)).toBe(50);
    expect(percentileNearestRank(samples, 95)).toBe(100);
  });

  it('clamps out-of-range percentiles', (): void => {
    expect(percentileNearestRank([10, 20], -5)).toBe(10);
    expect(percentileNearestRank([10, 20], 150)).toBe(20);
  });
});

describe('hasAnalyticsSnapshots', () => {
  it('is true when at least one snapshot row exists', async (): Promise<void> => {
    mockSnapshotCount.mockResolvedValue(1);
    await expect(hasAnalyticsSnapshots()).resolves.toBe(true);
  });

  it('is false when the snapshots table is empty', async (): Promise<void> => {
    mockSnapshotCount.mockResolvedValue(0);
    await expect(hasAnalyticsSnapshots()).resolves.toBe(false);
  });
});

describe('computeTrends', () => {
  const reference = new Date('2026-01-02T12:00:00.000Z');

  it('returns calendar rows and fills inactive dates with zero rows', async () => {
    mockSnapshots = [
      makeSnapshot({
        date: '2026-01-01',
        messageCount: 5,
        cost: 0.25,
        promptTokens: 500,
        completionTokens: 250,
        failedCount: 1,
        latencySamples: [100, 200],
      }),
      makeSnapshot({
        date: '2026-01-02',
        messageCount: 10,
        cost: 0.5,
        promptTokens: 1000,
        completionTokens: 500,
        failedCount: 0,
        latencySamples: [150, 250, 350],
      }),
    ];

    const trends = await computeTrends(7, reference);

    expect(trends.map((row) => row.date)).toEqual([
      '2025-12-27',
      '2025-12-28',
      '2025-12-29',
      '2025-12-30',
      '2025-12-31',
      '2026-01-01',
      '2026-01-02',
    ]);

    const inactive = trends[0];
    expect(inactive.messageCount).toBe(0);
    expect(inactive.cost).toBe(0);
    expect(inactive.tokens).toBe(0);
    expect(inactive.failPercent).toBe(0);
    expect(inactive.p50Latency).toBeNull();
    expect(inactive.p95Latency).toBeNull();

    const first = trends.find((row) => row.date === '2026-01-01');
    expect(first?.messageCount).toBe(5);
    expect(first?.cost).toBe(0.25);
    expect(first?.tokens).toBe(750);
    expect(first?.failPercent).toBe(20);
    expect(first?.p50Latency).toBe(100);
    expect(first?.p95Latency).toBe(200);

    const second = trends.find((row) => row.date === '2026-01-02');
    expect(second?.messageCount).toBe(10);
    expect(second?.failPercent).toBe(0);
  });

  it('anchors the calendar window to the reference date in UTC', async () => {
    // 23:30 at UTC-5 is already the next UTC day.
    const trends = await computeTrends(3, new Date('2026-01-02T23:30:00-05:00'));
    expect(trends.map((row) => row.date)).toEqual(['2026-01-01', '2026-01-02', '2026-01-03']);
    expect(trends.every((row) => row.messageCount === 0)).toBe(true);
  });

  it('returns zero rows, not an empty array, when no snapshots exist', async () => {
    mockSnapshots = [];
    const trends = await computeTrends(7, reference);
    expect(trends).toHaveLength(7);
    expect(trends.every((row) => row.messageCount === 0)).toBe(true);
  });

  it('returns no rows for a non-positive day count', async () => {
    mockSnapshots = [makeSnapshot({ date: '2026-01-01' })];
    expect(await computeTrends(0, reference)).toEqual([]);
  });

  it('computes p50 and p95 with nearest rank', async () => {
    mockSnapshots = [
      makeSnapshot({
        date: '2026-01-01',
        latencySamples: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
      }),
    ];

    const trends = await computeTrends(1, new Date('2026-01-01T00:00:00.000Z'));
    expect(trends[0].p50Latency).toBe(50);
    expect(trends[0].p95Latency).toBe(100);
  });

  it('returns null percentiles when no samples', async () => {
    mockSnapshots = [makeSnapshot({ date: '2026-01-01', latencySamples: [] })];
    const trends = await computeTrends(1, new Date('2026-01-01T00:00:00.000Z'));
    expect(trends[0].p50Latency).toBeNull();
    expect(trends[0].p95Latency).toBeNull();
  });
});

describe('computeLatencyPercentiles', () => {
  it('pools all latency samples across snapshots', async () => {
    mockSnapshots = [
      makeSnapshot({ date: '2026-01-01', latencySamples: [10, 30, 50, 70, 90] }),
      makeSnapshot({ date: '2026-01-02', latencySamples: [20, 40, 60, 80, 100] }),
    ];

    const result = await computeLatencyPercentiles();
    expect(result.p50).toBe(50);
    expect(result.p95).toBe(100);
  });

  it('returns null when no samples', async () => {
    mockSnapshots = [];
    const result = await computeLatencyPercentiles();
    expect(result.p50).toBeNull();
    expect(result.p95).toBeNull();
  });
});

describe('computeProviderBreakdown', () => {
  it('counts chat messages by provider and includes operation usage without inflating message counts', async () => {
    mockModels.push({ id: 'm1', apiModelId: 'gpt-4', providerId: 'p1', label: 'GPT-4' } as UserChatModel);
    mockProviders.push({ id: 'p1', name: 'OpenAI' } as LlmProvider);
    mockMessagesToArray.mockResolvedValue([
      makeMsg({ id: 'msg-1', model: 'gpt-4', promptTokens: 100, completionTokens: 50, totalCost: 0.01 }),
      makeMsg({ id: 'msg-2', model: 'gpt-4', promptTokens: 200, completionTokens: 100, totalCost: 0.02 }),
      makeMsg({ id: 'msg-3', model: 'retired-model', promptTokens: 10, completionTokens: 5, totalCost: 0.005 }),
    ]);
    mockOperationUsagesToArray.mockResolvedValue([
      {
        id: 'operation-1',
        topicId: 'topic-1',
        operationType: 'checklist_edit',
        model: 'gpt-4',
        created: '2026-01-01T12:00:00.000Z',
        promptTokens: 30,
        completionTokens: 20,
        totalCost: 0.05,
        failed: false,
      },
    ]);

    const result = await computeProviderBreakdown();
    expect(result).toHaveLength(2);
    expect(result[0].provider).toBe('OpenAI');
    expect(result[0].messages).toBe(2);
    expect(result[0].cost).toBeCloseTo(0.08);
    expect(result[0].tokens).toBe(500);
    expect(result[1].provider).toBe('Unknown');
    expect(result[1].messages).toBe(1);
    expect(result[1].cost).toBeCloseTo(0.005);
    expect(result[1].tokens).toBe(15);
  });

  it('uses source records instead of potentially stale snapshot provider stats', async () => {
    mockSnapshots = [
      makeSnapshot({
        providerStats: { OpenAI: { cost: 99, tokens: 999, messageCount: 99 } },
      }),
    ];
    mockModels.push({ id: 'm1', apiModelId: 'gpt-4', providerId: 'p1', label: 'GPT-4' } as UserChatModel);
    mockProviders.push({ id: 'p1', name: 'OpenAI' } as LlmProvider);
    mockMessagesToArray.mockResolvedValue([
      makeMsg({ model: 'gpt-4', promptTokens: 100, completionTokens: 50, totalCost: 0.01 }),
    ]);

    const result = await computeProviderBreakdown();
    expect(result).toEqual([{ provider: 'OpenAI', messages: 1, cost: 0.01, tokens: 150 }]);
  });

  it('keeps provider message totals equal to the model breakdown', async () => {
    mockModels.push({ id: 'm1', apiModelId: 'gpt-4', providerId: 'p1', label: 'GPT-4' } as UserChatModel);
    mockProviders.push({ id: 'p1', name: 'OpenAI' } as LlmProvider);
    mockMessagesToArray.mockResolvedValue([
      makeMsg({ id: 'msg-1', model: 'gpt-4' }),
      makeMsg({ id: 'msg-2', model: 'gpt-4' }),
      makeMsg({ id: 'msg-3', model: 'retired-model' }),
      makeMsg({ id: 'msg-4', model: 'gpt-4' }),
    ]);

    const stats = await computeLocalStats();
    const providers = await computeProviderBreakdown();
    const modelTotal = Object.values(stats.messagesByModel).reduce((sum, count) => sum + count, 0);
    const providerTotal = providers.reduce((sum, row) => sum + row.messages, 0);

    expect(stats.providerBreakdown).toEqual(providers);
    expect(providerTotal).toBe(modelTotal);
    expect(providerTotal).toBe(4);
  });

  it('returns an empty breakdown when there are no messages or operations', async () => {
    const result = await computeProviderBreakdown();
    expect(result).toEqual([]);
  });
});

describe('computeToolUsageBreakdown', () => {
  it('aggregates tool stats from snapshots', async () => {
    mockSnapshots = [
      makeSnapshot({
        date: '2026-01-01',
        toolStats: {
          update_scratchpad: { calls: 10, successCount: 8, errors: [] },
          read_messages: { calls: 5, successCount: 3, errors: [] },
        },
      }),
    ];

    const result = await computeToolUsageBreakdown();
    expect(result).toHaveLength(2);
    expect(result[0].tool).toBe('update_scratchpad');
    expect(result[0].calls).toBe(10);
    expect(result[0].successRate).toBe(80);
    expect(result[1].tool).toBe('read_messages');
    expect(result[1].calls).toBe(5);
    expect(result[1].successRate).toBe(60);
  });

  it('falls back to message scan when no snapshots', async () => {
    mockSnapshots = [];
    const debugPayload = JSON.stringify({
      toolLoopTrace: [
        {
          iteration: 1,
          toolResults: [
            { toolCallId: 't1', toolName: 'update_scratchpad', result: 'Saved' },
            { toolCallId: 't2', toolName: 'update_scratchpad', result: 'Error: full' },
          ],
        },
      ],
    });
    mockMessagesToArray.mockResolvedValue([makeMsg({ rawResponse: debugPayload })]);

    const result = await computeToolUsageBreakdown();
    expect(result).toHaveLength(1);
    expect(result[0].tool).toBe('update_scratchpad');
    expect(result[0].calls).toBe(2);
    expect(result[0].successRate).toBe(50);
  });

  it('handles empty snapshots and empty messages', async () => {
    mockSnapshots = [];
    mockMessagesToArray.mockResolvedValue([]);

    const result = await computeToolUsageBreakdown();
    expect(result).toEqual([]);
  });

  describe('failureCount', () => {
    it('reports the exact number of failures even when the success rate rounds to 100%', async () => {
      mockSnapshots = [
        makeSnapshot({
          date: '2026-01-01',
          toolStats: { update_scratchpad: { calls: 600, successCount: 598, errors: ['Error: full'] } },
        }),
        makeSnapshot({
          date: '2026-01-02',
          toolStats: { update_scratchpad: { calls: 400, successCount: 399, errors: [] } },
        }),
      ];

      const result = await computeToolUsageBreakdown();

      expect(result[0].calls).toBe(1000);
      expect(result[0].successRate).toBe(100);
      expect(result[0].failureCount).toBe(3);
    });

    it('reports failures from the message-scan fallback', async () => {
      mockSnapshots = [];
      const rawResponse = JSON.stringify({
        toolLoopTrace: [
          {
            iteration: 1,
            toolResults: [
              { toolCallId: 't1', toolName: 'update_scratchpad', result: 'Saved' },
              { toolCallId: 't2', toolName: 'update_scratchpad', result: 'Error: full' },
            ],
          },
        ],
      });
      mockMessagesToArray.mockResolvedValue([makeMsg({ rawResponse })]);

      const result = await computeToolUsageBreakdown();

      expect(result[0].failureCount).toBe(1);
    });
  });
});

describe('exportAnalytics / importAnalytics backward compatibility', () => {
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const origRevoke = URL.revokeObjectURL;
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const origCreate = URL.createObjectURL;

  beforeAll(() => {
    Object.defineProperty(URL, 'createObjectURL', {
      value: jest.fn((): string => 'blob:test'),
      configurable: true,
      writable: true,
    });
    Object.defineProperty(URL, 'revokeObjectURL', { value: jest.fn(), configurable: true, writable: true });
  });

  afterAll(() => {
    Object.defineProperty(URL, 'createObjectURL', { value: origCreate, configurable: true, writable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: origRevoke, configurable: true, writable: true });
  });

  it('exports with athena-analytics-v3 format and only aggregate stats', async () => {
    mockMessagesToArray.mockResolvedValue([
      makeMsg({
        content: 'TOP_SECRET_CONVERSATION',
        reasoning: 'TOP_SECRET_REASONING',
        rawResponse: 'TOP_SECRET_RAW_RESPONSE',
        toolLogs: 'TOP_SECRET_TOOL_LOGS',
        attachments: [
          {
            id: 'att-1',
            name: 'TOP_SECRET_ATTACHMENT',
            type: 'text/plain',
            size: 10,
            data: 'TOP_SECRET_ATTACHMENT_DATA',
          },
        ],
      }),
    ]);
    mockTopics = [
      {
        id: 'topic-1',
        name: 'TOP_SECRET_TOPIC',
        createdOn: '2026-01-01T00:00:00.000Z',
        updatedOn: '2026-01-02T00:00:00.000Z',
        isDeleted: false,
        scratchpad: 'TOP_SECRET_SCRATCHPAD',
        forks: [{ id: 'main', name: 'TOP_SECRET_FORK', createdOn: '2026-01-01T00:00:00.000Z' }],
        mode: 'debate',
      },
    ];

    const appendChildSpy = jest.spyOn(document.body, 'appendChild').mockImplementation(jest.fn());

    const removeChildSpy = jest.spyOn(document.body, 'removeChild').mockImplementation(jest.fn());
    const clickSpy = jest.fn();
    const createElementSpy = jest
      .spyOn(document, 'createElement')
      .mockReturnValue({ href: '', download: '', click: clickSpy } as unknown as HTMLElement);

    await exportAnalytics('test-user');

    expect(createElementSpy).toHaveBeenCalledWith('a');
    expect(clickSpy).toHaveBeenCalled();

    // The exported file must contain aggregate stats only — never conversation
    // content, prompts, or other topic data.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const createObjectURLMock = URL.createObjectURL as unknown as jest.Mock<string, [Blob]>;
    const [blob] = createObjectURLMock.mock.calls[0];
    const text = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (): void => resolve(typeof reader.result === 'string' ? reader.result : '');
      reader.onerror = (): void => reject(reader.error ?? new Error('Failed to read exported analytics blob.'));
      reader.readAsText(blob);
    });
    const payload = JSON.parse(text) as Record<string, unknown>;
    expect(Object.keys(payload).sort()).toEqual([
      'appVersion',
      'costUnit',
      'deviceId',
      'exportedAt',
      'format',
      'stats',
      'userId',
    ]);
    expect(payload.format).toBe('athena-analytics-v3');
    expect(payload.costUnit).toBe('USD');

    const stats = payload.stats as Record<string, unknown>;
    expect(Object.keys(stats).sort()).toEqual(
      [
        'assistantMessageSizeDistribution',
        'cacheByFormat',
        'debateTopicCount',
        'failedMessageCount',
        'features',
        'firstMessageAt',
        'lastMessageAt',
        'latencyCount',
        'latencyCompletionTokens',
        'messageSizeDistribution',
        'messagesByModel',
        'messagesByType',
        'messagesWithReasoning',
        'modelUsage',
        'operationUsage',
        'providerBreakdown',
        'summaryGeneratedCount',
        'summaryTotalCost',
        'summaryTotalTokens',
        'summaryTotalReadCount',
        'summaryUniqueReadCount',
        'topicsWithScratchpad',
        'totalAttachments',
        'totalCacheCreationTokens',
        'totalCachedTokens',
        'totalCompletionTokens',
        'totalCost',
        'totalForks',
        'totalLatencyMs',
        'totalMessages',
        'totalPromptTokens',
        'totalWebSearches',
        'userMessageSizeDistribution',
      ].sort(),
    );

    // Aggregates are present, proving the fixture was processed...
    expect(stats.totalMessages).toBe(1);
    expect(stats.totalAttachments).toBe(1);
    expect(stats.totalForks).toBe(1);
    expect(stats.topicsWithScratchpad).toBe(1);
    expect(stats.debateTopicCount).toBe(1);
    expect(stats.messagesWithReasoning).toBe(1);

    // ...but no sensitive sentinel value from messages or topics may leak in.
    for (const sentinel of [
      'TOP_SECRET_CONVERSATION',
      'TOP_SECRET_REASONING',
      'TOP_SECRET_RAW_RESPONSE',
      'TOP_SECRET_TOOL_LOGS',
      'TOP_SECRET_ATTACHMENT',
      'TOP_SECRET_ATTACHMENT_DATA',
      'TOP_SECRET_TOPIC',
      'TOP_SECRET_SCRATCHPAD',
      'TOP_SECRET_FORK',
    ]) {
      expect(text).not.toContain(sentinel);
    }

    createElementSpy.mockRestore();
    appendChildSpy.mockRestore();
    removeChildSpy.mockRestore();
  });

  it('importAnalytics accepts v1 format', async () => {
    const v1Data = JSON.stringify({
      format: 'athena-analytics-v1',
      deviceId: 'device-1',
      userId: 'user-1',
      exportedAt: '2026-01-01T00:00:00.000Z',
      appVersion: '1.0',
      stats: {
        totalMessages: 100,
        totalCost: 5.0,
        messagesByType: {},
        messagesByModel: {},
        messageSizeDistribution: {},
        features: {},
      },
    });
    const file = new File([v1Data], 'test.json', { type: 'application/json' });

    const result = await importAnalytics(file);
    expect(result.success).toBe(true);
    expect(result.message).toContain('user-1');
  });

  it('importAnalytics accepts v2 format', async () => {
    const v2Data = JSON.stringify({
      format: 'athena-analytics-v2',
      deviceId: 'device-2',
      userId: 'user-2',
      exportedAt: '2026-01-01T00:00:00.000Z',
      appVersion: '2.0',
      stats: {
        totalMessages: 200,
        totalCost: 10.0,
        messagesByType: {},
        messagesByModel: {},
        messageSizeDistribution: {},
        features: {},
      },
    });
    const file = new File([v2Data], 'test.json', { type: 'application/json' });

    const result = await importAnalytics(file);
    expect(result.success).toBe(true);
  });

  it('importAnalytics accepts v3 format with costUnit', async () => {
    const v3Data = JSON.stringify({
      format: 'athena-analytics-v3',
      deviceId: 'device-3',
      userId: 'user-3',
      exportedAt: '2026-01-01T00:00:00.000Z',
      appVersion: '3.0',
      costUnit: 'USD',
      stats: {
        totalMessages: 300,
        totalCost: 15.0,
        messagesByType: {},
        messagesByModel: {},
        messageSizeDistribution: {},
        features: {},
      },
    });
    const file = new File([v3Data], 'test.json', { type: 'application/json' });

    const result = await importAnalytics(file);
    expect(result.success).toBe(true);
  });

  it('importAnalytics rejects invalid format', async () => {
    const invalidData = JSON.stringify({ format: 'athena-analytics-unknown', deviceId: 'd', stats: {} });
    const file = new File([invalidData], 'test.json', { type: 'application/json' });

    const result = await importAnalytics(file);
    expect(result.success).toBe(false);
    expect(result.message).toContain('Invalid analytics file format');
  });

  it('rejects v3 files without a USD cost unit', async () => {
    for (const costUnit of [undefined, 'SEK']) {
      const data = JSON.stringify({ format: 'athena-analytics-v3', deviceId: 'd', stats: {}, costUnit });
      const result = await importAnalytics(new File([data], 'test.json'));
      expect(result.success).toBe(false);
      expect(result.message).toContain('cost unit');
    }
  });

  it('rejects explicitly non-USD legacy files', async () => {
    const data = JSON.stringify({ format: 'athena-analytics-v2', deviceId: 'd', stats: {}, costUnit: 'SEK' });
    const result = await importAnalytics(new File([data], 'test.json'));
    expect(result.success).toBe(false);
  });

  it('importAnalytics rejects missing required fields', async () => {
    const badData = JSON.stringify({ format: 'athena-analytics-v1' });
    const file = new File([badData], 'test.json', { type: 'application/json' });

    const result = await importAnalytics(file);
    expect(result.success).toBe(false);
    expect(result.message).toContain('Missing required fields');
  });
});

describe('importAnalytics validation', () => {
  const validStats = {
    totalMessages: 3,
    totalCost: 1.5,
    messagesByType: {},
    messagesByModel: {},
    messageSizeDistribution: {},
    features: {},
  };

  function analyticsFile(payload: unknown): File {
    return new File([JSON.stringify(payload)], 'analytics.json', { type: 'application/json' });
  }

  beforeEach((): void => {
    localStorage.removeItem('analyticsImportedSources');
  });

  afterAll((): void => {
    localStorage.removeItem('analyticsImportedSources');
  });

  it("rejects this device's own export so Combined does not count it twice", async (): Promise<void> => {
    const result = await importAnalytics(
      analyticsFile({ format: 'athena-analytics-v3', costUnit: 'USD', deviceId: 'test-device', stats: validStats }),
    );

    expect(result.success).toBe(false);
    expect(result.message).toMatch(/this device/i);
    expect(getImportedSources()).toEqual({});
  });

  it('rejects a file whose stats are missing the fields the page reads', async (): Promise<void> => {
    const result = await importAnalytics(analyticsFile({ format: 'athena-analytics-v1', deviceId: 'x', stats: {} }));

    expect(result.success).toBe(false);
    expect(result.message).toMatch(/statistics/i);
    expect(getImportedSources()).toEqual({});
  });

  it.each([
    ['a non-numeric total', { ...validStats, totalCost: '1.5' }],
    ['a missing total', { ...validStats, totalMessages: null }],
    ['a model table that is not an object', { ...validStats, messagesByModel: [1, 2] }],
    ['a model count that is not a number', { ...validStats, messagesByModel: { 'gpt-x': 'many' } }],
    ['an optional total of the wrong type', { ...validStats, summaryTotalCost: 'free' }],
    ['an optional breakdown of the wrong type', { ...validStats, providerBreakdown: 'none' }],
    ['a breakdown row without numbers', { ...validStats, modelUsage: [{ model: 'gpt-x' }] }],
    ['stats that are not an object', 'totals'],
  ])('rejects %s', async (_name, stats): Promise<void> => {
    const result = await importAnalytics(analyticsFile({ format: 'athena-analytics-v2', deviceId: 'x', stats }));

    expect(result.success).toBe(false);
    expect(getImportedSources()).toEqual({});
  });

  it('fills in the totals an older export did not have, so sums stay numeric', async (): Promise<void> => {
    const result = await importAnalytics(
      analyticsFile({ format: 'athena-analytics-v1', deviceId: 'old-device', stats: validStats }),
    );

    expect(result.success).toBe(true);
    const stored = getImportedSources()['old-device'].stats;
    expect(stored).toMatchObject({
      totalMessages: 3,
      totalCost: 1.5,
      summaryGeneratedCount: 0,
      summaryTotalCost: 0,
      failedMessageCount: 0,
      totalPromptTokens: 0,
      totalCompletionTokens: 0,
      userMessageSizeDistribution: {},
      assistantMessageSizeDistribution: {},
      firstMessageAt: null,
      lastMessageAt: null,
    });
    // Absent optional breakdowns stay absent: the page treats that as a legacy source.
    expect(stored.providerBreakdown).toBeUndefined();
    expect(stored.latencyCompletionTokens).toBeUndefined();
  });

  it('ignores a malformed source that an older version already stored', (): void => {
    localStorage.setItem(
      'analyticsImportedSources',
      JSON.stringify({
        broken: { format: 'athena-analytics-v1', deviceId: 'broken', stats: {} },
        fine: { format: 'athena-analytics-v1', deviceId: 'fine', userId: 'u', stats: validStats },
      }),
    );

    expect(Object.keys(getImportedSources())).toEqual(['fine']);
    expect(getCombinedStats().imported.fine.stats.summaryGeneratedCount).toBe(0);
  });
});
