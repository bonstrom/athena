import 'fake-indexeddb/auto';
import Dexie from 'dexie';

if (typeof globalThis.structuredClone !== 'function') {
  globalThis.structuredClone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
}

jest.mock('../llmService', () => ({ askLlm: jest.fn() }));
// TopicStore loads ChatStore, which registers its summary handler at import time.
jest.mock('../summaryScheduler', () => ({ requestLazySummary: jest.fn(), registerLazySummaryHandler: jest.fn() }));

import { athenaDb } from '../../database/AthenaDb';
import type { LlmOperationUsage, Message } from '../../database/AthenaDb';
import { useTopicStore } from '../../store/TopicStore';
import { createMessage, createTopic } from '../../testUtils';
import { rebuildAnalyticsOwnership, rollupAnalytics } from '../analyticsRollupService';
import { computeLocalStats, computeProviderBreakdown, computeTrendsRange, exportAnalytics } from '../analyticsService';
import type { AnalyticsExport, AnalyticsStats } from '../analyticsService';
import { cleanDatabase } from '../databaseHealthService';

const LEDGER_KEY = 'analyticsRollupLedger';
const OWNERSHIP_FLAG = 'analyticsOwnershipRebuilt';

function assistantMessage(overrides: Partial<Message>): Message {
  return createMessage({
    type: 'assistant',
    model: 'beta-1',
    providerName: 'Beta',
    providerId: 'beta-id',
    created: '2026-04-02T10:00:00.000Z',
    promptTokens: 100,
    completionTokens: 40,
    ...overrides,
  });
}

function operationUsage(overrides: Partial<LlmOperationUsage>): LlmOperationUsage {
  return {
    id: 'op-1',
    topicId: 'gone',
    operationType: 'topic_name',
    model: 'beta-1',
    providerName: 'Beta',
    providerId: 'beta-id',
    created: '2026-04-02T11:00:00.000Z',
    promptTokens: 20,
    completionTokens: 5,
    totalCost: 0.5,
    failed: false,
    ...overrides,
  };
}

/** One topic that stays ($1) and one that will be deleted ($5 chat + $0.50 operation). */
async function seedTwoTopics(): Promise<void> {
  await athenaDb.topics.bulkAdd([createTopic({ id: 'keep' }), createTopic({ id: 'gone' })]);
  await athenaDb.messages.bulkAdd([
    createMessage({ id: 'keep-user', topicId: 'keep', created: '2026-04-01T09:00:00.000Z' }),
    assistantMessage({
      id: 'keep-reply',
      topicId: 'keep',
      model: 'alpha-1',
      providerName: 'Alpha',
      providerId: 'alpha-id',
      created: '2026-04-01T09:00:05.000Z',
      totalCost: 1,
    }),
    createMessage({ id: 'gone-user', topicId: 'gone', created: '2026-04-02T10:00:00.000Z' }),
    assistantMessage({
      id: 'gone-reply',
      topicId: 'gone',
      created: '2026-04-02T10:00:05.000Z',
      totalCost: 5,
      cachedTokens: 7,
      cacheCreationTokens: 3,
      summary: 'A summary',
      summaryModel: 'beta-1',
      summaryProviderName: 'Beta',
      summaryProviderId: 'beta-id',
      summaryCost: 0.25,
      summaryTokens: 12,
    }),
  ]);
  await athenaDb.llmOperationUsages.add(operationUsage({}));
}

/** The figures that describe spend, as opposed to the content that is stored. */
function spendFigures(stats: AnalyticsStats): Partial<AnalyticsStats> {
  return {
    totalCost: stats.totalCost,
    totalPromptTokens: stats.totalPromptTokens,
    totalCompletionTokens: stats.totalCompletionTokens,
    totalCachedTokens: stats.totalCachedTokens,
    totalCacheCreationTokens: stats.totalCacheCreationTokens,
    totalMessages: stats.totalMessages,
    failedMessageCount: stats.failedMessageCount,
    messagesByType: stats.messagesByType,
    messagesByModel: stats.messagesByModel,
    summaryGeneratedCount: stats.summaryGeneratedCount,
    summaryTotalCost: stats.summaryTotalCost,
    summaryTotalTokens: stats.summaryTotalTokens,
    providerBreakdown: stats.providerBreakdown,
    modelUsage: stats.modelUsage,
    operationUsage: stats.operationUsage,
  };
}

async function trendsCost(): Promise<number> {
  return (await computeTrendsRange()).reduce((sum, row) => sum + row.cost, 0);
}

async function snapshotCost(): Promise<number> {
  return (await athenaDb.analyticsSnapshots.toArray()).reduce((sum, snapshot) => sum + snapshot.cost, 0);
}

function readBlobText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (): void => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = (): void => reject(reader.error);
    reader.readAsText(blob);
  });
}

beforeAll(async () => {
  await athenaDb.open();
});

beforeEach(async () => {
  await Promise.all(athenaDb.tables.map((table) => table.clear()));
});

afterAll(async () => {
  athenaDb.close();
  await Dexie.delete(athenaDb.name);
});

describe('headline totals after a topic is deleted', () => {
  it('keeps the deleted topic in recorded cost, by provider, by model and operations, equal to Trends', async () => {
    await seedTwoTopics();
    await rollupAnalytics();
    const before = await computeLocalStats();
    expect(before.totalCost).toBeCloseTo(6.5);

    await useTopicStore.getState().deleteTopic('gone');
    expect(await athenaDb.messages.where('topicId').equals('gone').count()).toBe(0);
    expect(await athenaDb.llmOperationUsages.count()).toBe(0);

    const after = await computeLocalStats();
    expect(spendFigures(after)).toEqual(spendFigures(before));
    expect(after.providerBreakdown?.find((row) => row.provider === 'Beta')?.cost).toBeCloseTo(5.5);
    expect(after.modelUsage?.find((row) => row.model === 'beta-1')).toMatchObject({
      provider: 'Beta',
      providerId: 'beta-id',
      messages: 1,
      operations: 1,
      cost: 5.5,
      summaryCalls: 1,
      summaryCost: 0.25,
    });
    expect(await computeProviderBreakdown()).toEqual(before.providerBreakdown);
    expect(await trendsCost()).toBeCloseTo(after.totalCost);
  });

  it('keeps the deleted topic in the analytics export', async () => {
    await seedTwoTopics();
    await rollupAnalytics();
    await useTopicStore.getState().deleteTopic('gone');

    const originalCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    const originalRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
    const createObjectURL = jest.fn((_blob: Blob): string => 'blob:test-url');
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: createObjectURL });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: jest.fn() });
    const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation((): void => undefined);
    try {
      await exportAnalytics('tester');
      const exported = JSON.parse(await readBlobText(createObjectURL.mock.calls[0][0])) as AnalyticsExport;
      expect(exported.stats.totalCost).toBeCloseTo(6.5);
      expect(exported.stats.providerBreakdown?.find((row) => row.provider === 'Beta')?.cost).toBeCloseTo(5.5);
      expect(exported.stats.modelUsage?.find((row) => row.model === 'beta-1')?.cost).toBeCloseTo(5.5);
    } finally {
      click.mockRestore();
      if (originalCreate) Object.defineProperty(URL, 'createObjectURL', originalCreate);
      else Reflect.deleteProperty(URL, 'createObjectURL');
      if (originalRevoke) Object.defineProperty(URL, 'revokeObjectURL', originalRevoke);
      else Reflect.deleteProperty(URL, 'revokeObjectURL');
    }
  });

  it('keeps the spend of a topic deleted before any rollup had run', async () => {
    await seedTwoTopics();

    await useTopicStore.getState().deleteTopic('gone');

    const after = await computeLocalStats();
    expect(after.totalCost).toBeCloseTo(6.5);
    // The topic that still exists is rolled up by the same pass, so Trends agree.
    expect(await trendsCost()).toBeCloseTo(6.5);
  });

  it('counts a deleted record whose ledger entry predates usage details', async () => {
    // What an older version left behind: a rolled-up record, then its topic deleted.
    await athenaDb.analyticsSnapshots.put({
      date: '2026-02-01',
      messageCount: 1,
      failedCount: 0,
      promptTokens: 30,
      completionTokens: 10,
      cost: 2,
      latencySamples: [],
      providerStats: { Gamma: { cost: 2, tokens: 40, messageCount: 1 } },
      toolStats: {},
    });
    await athenaDb.userSettings.put({
      id: LEDGER_KEY,
      value: JSON.stringify({
        'message:long-gone': {
          fingerprint: 'old',
          contribution: {
            date: '2026-02-01',
            failed: false,
            promptTokens: 30,
            completionTokens: 10,
            totalCost: 2,
            providerName: 'Gamma',
            toolUsage: {},
          },
        },
      }),
    });
    await athenaDb.userSettings.put({ id: 'analyticsRollupMarker', value: '2026-02-01T00:00:00.000Z' });

    const stats = await computeLocalStats();

    expect(stats.totalCost).toBeCloseTo(2);
    expect(stats.totalPromptTokens).toBe(30);
    expect(stats.providerBreakdown).toEqual([{ provider: 'Gamma', messages: 1, cost: 2, tokens: 40 }]);
    expect(stats.modelUsage).toHaveLength(1);
    expect(stats.modelUsage?.[0]).toMatchObject({ provider: 'Gamma', messages: 1, cost: 2 });
    expect(await trendsCost()).toBeCloseTo(stats.totalCost);
  });
});

describe('headline totals never double count', () => {
  it('counts a rolled-up record that still exists once, and a record not yet rolled up once', async () => {
    await seedTwoTopics();
    await rollupAnalytics();
    await athenaDb.messages.add(
      assistantMessage({ id: 'fresh', topicId: 'keep', created: '2026-04-03T08:00:00.000Z', totalCost: 2 }),
    );

    expect((await computeLocalStats()).totalCost).toBeCloseTo(8.5);
    await rollupAnalytics();
    expect((await computeLocalStats()).totalCost).toBeCloseTo(8.5);
    expect(await trendsCost()).toBeCloseTo(8.5);
  });

  it('writes nothing when a rollup finds nothing new, also after a deletion', async () => {
    await seedTwoTopics();
    await rollupAnalytics();
    await useTopicStore.getState().deleteTopic('gone');
    const settingsPut = jest.spyOn(athenaDb.userSettings, 'put');
    const snapshotPut = jest.spyOn(athenaDb.analyticsSnapshots, 'put');
    try {
      await rollupAnalytics();

      expect(settingsPut).not.toHaveBeenCalled();
      expect(snapshotPut).not.toHaveBeenCalled();
    } finally {
      settingsPut.mockRestore();
      snapshotPut.mockRestore();
    }
  });

  it('counts a deleted record once when its row comes back', async () => {
    await seedTwoTopics();
    await rollupAnalytics();
    const reply = await athenaDb.messages.get('gone-reply');
    await useTopicStore.getState().deleteTopic('gone');
    if (!reply) throw new Error('fixture row missing');
    await athenaDb.messages.add(reply);

    expect((await computeLocalStats()).totalCost).toBeCloseTo(6.5);
    await rollupAnalytics();
    expect((await computeLocalStats()).totalCost).toBeCloseTo(6.5);
    expect(await trendsCost()).toBeCloseTo(6.5);
  });

  it('adds usage details to an older ledger without touching the snapshots', async () => {
    await seedTwoTopics();
    await rollupAnalytics();
    const snapshots = await athenaDb.analyticsSnapshots.orderBy('date').toArray();
    // Rewrite the ledger as the previous version stored it.
    const ledgerRow = await athenaDb.userSettings.get(LEDGER_KEY);
    const ledger = JSON.parse(String(ledgerRow?.value)) as Record<string, { usage?: unknown }>;
    for (const entry of Object.values(ledger)) delete entry.usage;
    await athenaDb.userSettings.put({ id: LEDGER_KEY, value: JSON.stringify(ledger) });

    await rollupAnalytics();

    expect(await athenaDb.analyticsSnapshots.orderBy('date').toArray()).toEqual(snapshots);
    const upgraded = JSON.parse(String((await athenaDb.userSettings.get(LEDGER_KEY))?.value)) as Record<
      string,
      { usage?: { model?: string } }
    >;
    expect(upgraded['message:gone-reply'].usage?.model).toBe('beta-1');
    await useTopicStore.getState().deleteTopic('gone');
    expect((await computeLocalStats()).modelUsage?.find((row) => row.model === 'beta-1')?.cost).toBeCloseTo(5.5);
  });
});

describe('rebuilding the snapshots after a deletion', () => {
  it('keeps the deleted topic in the snapshots and the totals', async () => {
    await seedTwoTopics();
    await rollupAnalytics();
    await useTopicStore.getState().deleteTopic('gone');
    expect(await snapshotCost()).toBeCloseTo(6.5);

    // The startup repair has not run on this database yet (for example after
    // restoring a backup made before it existed), so it rebuilds from scratch.
    await athenaDb.userSettings.delete(OWNERSHIP_FLAG);
    await rebuildAnalyticsOwnership();

    expect(await snapshotCost()).toBeCloseTo(6.5);
    const snapshots = await athenaDb.analyticsSnapshots.orderBy('date').toArray();
    expect(snapshots.map(({ date, cost, messageCount }) => [date, cost, messageCount])).toEqual([
      ['2026-04-01', 1, 2],
      ['2026-04-02', 5.5, 3],
    ]);
    expect((await computeLocalStats()).totalCost).toBeCloseTo(6.5);
    // A second rollup finds nothing new to add.
    await rollupAnalytics();
    expect(await snapshotCost()).toBeCloseTo(6.5);
  });

  it('still applies the ownership repair to a deleted user message', async () => {
    // Before the repair, a user message carried a copy of its reply's cost.
    await athenaDb.topics.add(createTopic({ id: 'gone' }));
    await athenaDb.messages.bulkAdd([
      createMessage({ id: 'gone-user', topicId: 'gone', created: '2026-04-02T10:00:00.000Z', totalCost: 5 }),
      assistantMessage({ id: 'gone-reply', topicId: 'gone', created: '2026-04-02T10:00:05.000Z', totalCost: 5 }),
    ]);
    await rollupAnalytics();
    await useTopicStore.getState().deleteTopic('gone');
    expect(await snapshotCost()).toBeCloseTo(10);

    await athenaDb.userSettings.delete(OWNERSHIP_FLAG);
    await rebuildAnalyticsOwnership();

    expect(await snapshotCost()).toBeCloseTo(5);
    expect((await computeLocalStats()).totalCost).toBeCloseTo(5);
  });
});

describe('database clean-up', () => {
  async function seedCleanable(): Promise<void> {
    await athenaDb.topics.add(createTopic({ id: 'keep' }));
    await athenaDb.messages.bulkAdd([
      assistantMessage({ id: 'kept', topicId: 'keep', totalCost: 1 }),
      assistantMessage({ id: 'soft-deleted', topicId: 'keep', totalCost: 2, isDeleted: true }),
      assistantMessage({ id: 'orphan', topicId: 'no-such-topic', totalCost: 4 }),
    ]);
  }

  it('leaves the totals as they were when the removed messages were already rolled up', async () => {
    await seedCleanable();
    await rollupAnalytics();
    const before = await computeLocalStats();

    const result = await cleanDatabase();

    expect(result.totalRemoved).toBe(2);
    expect(await athenaDb.messages.count()).toBe(1);
    const after = await computeLocalStats();
    expect(spendFigures(after)).toEqual(spendFigures(before));
    expect(after.totalCost).toBeCloseTo(7);
    expect(await trendsCost()).toBeCloseTo(7);
  });

  it('leaves the totals as they were when the removed messages had not been rolled up yet', async () => {
    await seedCleanable();
    const before = await computeLocalStats();

    await cleanDatabase();

    const after = await computeLocalStats();
    expect(spendFigures(after)).toEqual(spendFigures(before));
    expect(await trendsCost()).toBeCloseTo(7);
  });
});
