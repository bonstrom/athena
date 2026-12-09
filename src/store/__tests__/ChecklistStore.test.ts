import { ChecklistGroup, ChecklistItem, ChecklistHistoryEntry, ChecklistTab } from '../../database/AthenaDb';
import { UserChatModel } from '../../types/provider';
import { createUserChatModel } from '../../testUtils';
import { setImmediate } from 'timers';

let mockGroupsDb: ChecklistGroup[] = [];
let mockItemsDb: ChecklistItem[] = [];
let mockHistoryDb: ChecklistHistoryEntry[] = [];
let mockTabsDb: ChecklistTab[] = [];
let mockTopicActiveTabIds = new Map<string, string>();

const mockAskLlm = jest.fn();
const mockOrchestrateLlmLoop = jest.fn();
const mockAddNotification = jest.fn(
  (_title: string, _message?: string, _severity?: 'success' | 'info' | 'warning' | 'error'): undefined => {
    return undefined;
  },
);
const mockGetSelectedModel = jest.fn<UserChatModel, []>();
const mockGenerateTopicName = jest.fn<Promise<void>, [string, string]>();
const mockUpdateTopicTimestamp = jest.fn<Promise<void>, [string]>();
const mockLoadGroups = jest.fn<Promise<ChecklistGroup[]>, [string]>();
const mockTopicExists = jest.fn<Promise<boolean>, [string]>();
const mockOperationUsageAdd = jest.fn<Promise<void>, [unknown]>();
const mockBeforeGroupAdd = jest.fn<Promise<void>, [ChecklistGroup]>();
const mockBeforeItemAdd = jest.fn<Promise<void>, [ChecklistItem]>();
const mockGetItem = jest.fn<Promise<ChecklistItem | undefined>, [string]>();

const mockTransaction = jest.fn<Promise<void>, [string, unknown[], () => Promise<void>]>();

function mockMakeWhereClause<T>(
  records: T[],
  field: string,
  value: unknown,
): { toArray: () => Promise<T[]>; delete: () => Promise<number> } {
  return {
    toArray: (): Promise<T[]> =>
      Promise.resolve(records.filter((r) => (r as Record<string, unknown>)[field] === value)),

    delete: (): Promise<number> => {
      const before = records.length;
      const idx = records.filter((r) => (r as Record<string, unknown>)[field] === value);
      for (const item of idx) {
        const i = records.indexOf(item);
        if (i >= 0) records.splice(i, 1);
      }
      return Promise.resolve(before - records.length);
    },
  };
}

jest.mock('../../store/ChatStore', () => ({
  useChatStore: {
    getState: (): { selectedModel: UserChatModel } => ({ selectedModel: mockGetSelectedModel() }),
  },
}));

jest.mock('../../store/TopicStore', () => ({
  useTopicStore: {
    getState: (): {
      generateTopicName: (topicId: string, userMessage: string) => Promise<void>;
      updateTopicTimestamp: (topicId: string) => Promise<void>;
    } => ({
      generateTopicName: (...args: [string, string]): Promise<void> => mockGenerateTopicName(...args),
      updateTopicTimestamp: (topicId: string): Promise<void> => mockUpdateTopicTimestamp(topicId),
    }),
  },
}));

jest.mock('../../store/NotificationStore', () => ({
  useNotificationStore: {
    getState: (): {
      addNotification: (title: string, message?: string, severity?: 'success' | 'info' | 'warning' | 'error') => void;
    } => ({
      addNotification: (...args: [string, string?, ('success' | 'info' | 'warning' | 'error')?]): void => {
        mockAddNotification(...args);
      },
    }),
  },
}));

jest.mock('../../services/llmService', () => ({
  askLlm: (...args: unknown[]): ReturnType<typeof mockAskLlm> => mockAskLlm(...args),
  orchestrateLlmLoop: (...args: unknown[]): ReturnType<typeof mockOrchestrateLlmLoop> =>
    mockOrchestrateLlmLoop(...args),
}));

jest.mock('../../components/ModelSelector', () => ({
  getDefaultModel: jest.fn(),
  calculateCostUSD: jest.fn((): number => 0),
  getPeakMultiplier: jest.fn((): number => 1),
  getProviderAttributionForModel: jest.fn((): null => null),
  getProviderFormatForModel: jest.fn((): string => 'openai'),
  getRecordedPeakMultiplier: jest.fn((): undefined => undefined),
}));

jest.mock('../../database/AthenaDb', () => ({
  athenaDb: {
    topics: {
      get: async (id: string): Promise<{ id: string; activeChecklistTabId?: string } | undefined> =>
        (await mockTopicExists(id)) ? { id, activeChecklistTabId: mockTopicActiveTabIds.get(id) } : undefined,
      update: (id: string, patch: { activeChecklistTabId?: string }): Promise<number> => {
        if (patch.activeChecklistTabId) mockTopicActiveTabIds.set(id, patch.activeChecklistTabId);
        return Promise.resolve(1);
      },
    },
    checklistTabs: {
      add: (tab: ChecklistTab): Promise<void> => {
        mockTabsDb.push(tab);
        return Promise.resolve();
      },
      update: (id: string, patch: Partial<ChecklistTab>): Promise<number> => {
        const tab = mockTabsDb.find((candidate) => candidate.id === id);
        if (tab) Object.assign(tab, patch);
        return Promise.resolve(tab ? 1 : 0);
      },
      delete: (id: string): Promise<void> => {
        mockTabsDb = mockTabsDb.filter((tab) => tab.id !== id);
        return Promise.resolve();
      },
      get: (id: string): Promise<ChecklistTab | undefined> => Promise.resolve(mockTabsDb.find((tab) => tab.id === id)),
      where: (field: string): { equals: (value: unknown) => { toArray: () => Promise<ChecklistTab[]> } } => ({
        equals: (value: unknown) => ({
          toArray: (): Promise<ChecklistTab[]> =>
            Promise.resolve(mockTabsDb.filter((tab) => (tab as unknown as Record<string, unknown>)[field] === value)),
        }),
      }),
    },
    checklistGroups: {
      add: async (g: ChecklistGroup): Promise<void> => {
        await mockBeforeGroupAdd(g);
        mockGroupsDb.push(g);
      },
      bulkAdd: (gs: ChecklistGroup[]): Promise<void> => {
        mockGroupsDb.push(...gs);
        return Promise.resolve();
      },
      update: (id: string, patch: Partial<ChecklistGroup>): Promise<number> => {
        const g = mockGroupsDb.find((x) => x.id === id);
        if (g) Object.assign(g, patch);
        return Promise.resolve(g ? 1 : 0);
      },
      delete: (id: string): Promise<void> => {
        mockGroupsDb = mockGroupsDb.filter((x) => x.id !== id);
        return Promise.resolve();
      },
      get: (id: string): Promise<ChecklistGroup | undefined> => Promise.resolve(mockGroupsDb.find((x) => x.id === id)),
      where: (
        field: string,
      ): {
        equals: (value: unknown) => {
          toArray: () => Promise<ChecklistGroup[]>;
          primaryKeys: () => Promise<string[]>;
          delete: () => Promise<number>;
        };
      } => ({
        equals: (value: unknown) => ({
          toArray: (): Promise<ChecklistGroup[]> =>
            field === 'topicId' || field === 'tabId'
              ? mockLoadGroups(String(value))
              : Promise.resolve(mockGroupsDb.filter((g) => (g as unknown as Record<string, unknown>)[field] === value)),
          primaryKeys: (): Promise<string[]> =>
            Promise.resolve(
              mockGroupsDb
                .filter((group) => (group as unknown as Record<string, unknown>)[field] === value)
                .map((group) => group.id),
            ),
          delete: (): Promise<number> => mockMakeWhereClause(mockGroupsDb, field, value).delete(),
        }),
      }),
    },
    checklistItems: {
      add: async (item: ChecklistItem): Promise<void> => {
        await mockBeforeItemAdd(item);
        mockItemsDb.push(item);
      },
      bulkAdd: (items: ChecklistItem[]): Promise<void> => {
        mockItemsDb.push(...items);
        return Promise.resolve();
      },
      bulkDelete: (ids: string[]): Promise<void> => {
        mockItemsDb = mockItemsDb.filter((item) => !ids.includes(item.id));
        return Promise.resolve();
      },
      update: (id: string, patch: Partial<ChecklistItem>): Promise<number> => {
        const item = mockItemsDb.find((x) => x.id === id);
        if (item) Object.assign(item, patch);
        return Promise.resolve(item ? 1 : 0);
      },
      delete: (id: string): Promise<void> => {
        mockItemsDb = mockItemsDb.filter((x) => x.id !== id);
        return Promise.resolve();
      },
      get: (id: string): Promise<ChecklistItem | undefined> => mockGetItem(id),
      where: (
        field: string,
      ): {
        equals: (value: unknown) => { toArray: () => Promise<ChecklistItem[]>; delete: () => Promise<number> };
        anyOf: (values: unknown[]) => { toArray: () => Promise<ChecklistItem[]>; delete: () => Promise<number> };
      } => ({
        equals: (value: unknown): { toArray: () => Promise<ChecklistItem[]>; delete: () => Promise<number> } =>
          mockMakeWhereClause(mockItemsDb, field, value),
        anyOf: (values: unknown[]) => ({
          toArray: (): Promise<ChecklistItem[]> =>
            Promise.resolve(
              mockItemsDb.filter((i) => values.includes((i as unknown as Record<string, unknown>)[field])),
            ),

          delete: (): Promise<number> => {
            const before = mockItemsDb.length;
            mockItemsDb = mockItemsDb.filter(
              (item) => !values.includes((item as unknown as Record<string, unknown>)[field]),
            );
            return Promise.resolve(before - mockItemsDb.length);
          },
        }),
      }),
    },
    checklistHistory: {
      add: (entry: ChecklistHistoryEntry): Promise<void> => {
        mockHistoryDb.push(entry);
        return Promise.resolve();
      },
      bulkDelete: (ids: string[]): Promise<void> => {
        mockHistoryDb = mockHistoryDb.filter((x) => !ids.includes(x.id));
        return Promise.resolve();
      },
      where: (
        field: string,
      ): {
        equals: (value: unknown) => { sortBy: () => Promise<ChecklistHistoryEntry[]>; delete: () => Promise<number> };
      } => ({
        equals: (value: unknown) => ({
          sortBy: (): Promise<ChecklistHistoryEntry[]> =>
            Promise.resolve(
              mockHistoryDb
                .filter((e) => (e as unknown as Record<string, unknown>)[field] === value)
                .sort((a, b) => a.created.localeCompare(b.created)),
            ),
          delete: (): Promise<number> => mockMakeWhereClause(mockHistoryDb, field, value).delete(),
        }),
      }),
    },
    llmOperationUsages: {
      add: (usage: unknown): Promise<void> => mockOperationUsageAdd(usage),
    },
    transaction: (...args: [string, unknown[], () => Promise<void>]): Promise<void> => mockTransaction(...args),
  },
}));

import { useChecklistStore } from '../ChecklistStore';

function createDeferred<Value>(): {
  promise: Promise<Value>;
  resolve: (value: Value) => void;
  reject: (reason: Error) => void;
} {
  let resolve!: (value: Value) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<Value>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

const editResult = {
  finalContent: 'Done',
  totalPromptTokens: 1,
  totalCompletionTokens: 1,
  totalCachedTokens: 0,
  totalCacheCreationTokens: 0,
  totalSearchCount: 0,
  toolLoopTrace: [],
};

let uuidCounter = 0;

describe('ChecklistStore', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  beforeEach(() => {
    mockGroupsDb = [];
    mockItemsDb = [];
    mockHistoryDb = [];
    mockTabsDb = [{ id: 'tab-main', topicId: 't1', name: 'Main', sortOrder: 0 }];
    mockTopicActiveTabIds = new Map([['t1', 'tab-main']]);
    mockAskLlm.mockReset();
    mockOrchestrateLlmLoop.mockReset();
    mockAddNotification.mockReset();
    mockTransaction.mockReset();
    mockGetSelectedModel.mockReset();
    mockGenerateTopicName.mockReset();
    mockUpdateTopicTimestamp.mockReset();
    mockOperationUsageAdd.mockReset();
    mockLoadGroups.mockReset();
    mockTopicExists.mockReset();
    mockBeforeGroupAdd.mockReset().mockResolvedValue();
    mockBeforeItemAdd.mockReset().mockResolvedValue();
    mockGetItem
      .mockReset()
      .mockImplementation(
        (id): Promise<ChecklistItem | undefined> => Promise.resolve(mockItemsDb.find((item) => item.id === id)),
      );
    mockGetSelectedModel.mockReturnValue(createUserChatModel());
    mockTopicExists.mockResolvedValue(true);
    mockUpdateTopicTimestamp.mockResolvedValue(undefined);
    mockOperationUsageAdd.mockResolvedValue(undefined);
    mockLoadGroups.mockImplementation((ownerId: string): Promise<ChecklistGroup[]> => {
      return Promise.resolve(mockGroupsDb.filter((group) => group.topicId === ownerId || group.tabId === ownerId));
    });
    mockTransaction.mockImplementation(
      async (_mode: string, _tables: unknown[], callback: () => Promise<void>): Promise<void> => {
        await callback();
      },
    );

    useChecklistStore.setState({
      tabs: [],
      activeTabId: null,
      groups: [],
      items: [],
      activeTopicId: null,
      loading: false,
      generating: false,
      editing: false,
      streamingContent: '',
      lastEditSummary: '',
      history: [],
    });

    uuidCounter = 0;
    Object.defineProperty(globalThis, 'crypto', {
      value: {
        randomUUID: jest.fn((): string => {
          const n = uuidCounter++;
          const prefix = String(n).padStart(8, '0');
          return `${prefix}-0000-4000-8000-${String(n).padStart(12, '0')}`;
        }),
      },
      configurable: true,
    });
  });

  describe('review concurrency regressions', () => {
    it('CHKREV-01 admits only one same-tick AI edit', async () => {
      await useChecklistStore.getState().loadChecklist('t1');
      const release = createDeferred<typeof editResult>();
      mockOrchestrateLlmLoop.mockImplementation((): Promise<typeof editResult> => release.promise);
      const first = useChecklistStore.getState().applyLlmEdit('t1', 'First');
      const second = useChecklistStore.getState().applyLlmEdit('t1', 'Second');
      await new Promise<void>((resolve) => setImmediate(resolve));
      const admitted = mockOrchestrateLlmLoop.mock.calls.length;
      release.resolve(editResult);
      await Promise.all([first, second]);
      expect(admitted).toBe(1);
    });

    it('CHKREV-01 keeps a replacement edit busy and stoppable after old cleanup', async () => {
      await useChecklistStore.getState().loadChecklist('t1');
      const firstStarted = createDeferred<null>();
      const secondStarted = createDeferred<null>();
      const firstResult = createDeferred<typeof editResult>();
      const secondResult = createDeferred<typeof editResult>();
      const signals: AbortSignal[] = [];
      mockOrchestrateLlmLoop
        .mockImplementationOnce((...args: unknown[]): Promise<typeof editResult> => {
          signals.push(args[9] as AbortSignal);
          firstStarted.resolve(null);
          return firstResult.promise;
        })
        .mockImplementationOnce((...args: unknown[]): Promise<typeof editResult> => {
          signals.push(args[9] as AbortSignal);
          secondStarted.resolve(null);
          return secondResult.promise;
        });
      const first = useChecklistStore.getState().applyLlmEdit('t1', 'First');
      await firstStarted.promise;
      useChecklistStore.getState().stopEdit();
      const second = useChecklistStore.getState().applyLlmEdit('t1', 'Second');
      await secondStarted.promise;
      firstResult.reject(new DOMException('Stopped', 'AbortError'));
      await first;
      const replacementBusy = useChecklistStore.getState().editing;
      useChecklistStore.getState().stopEdit();
      secondResult.resolve(editResult);
      await second;
      expect(signals[0].aborted).toBe(true);
      expect(replacementBusy).toBe(true);
      expect(signals[1].aborted).toBe(true);
    });

    it('CHKREV-02 does not append a late A group to the loaded B view', async () => {
      await useChecklistStore.getState().loadChecklist('t1');
      mockTabsDb.push({ id: 'tab-b', topicId: 't2', name: 'Main', sortOrder: 0 });
      mockTopicActiveTabIds.set('t2', 'tab-b');
      const entered = createDeferred<null>();
      const release = createDeferred<null>();
      mockBeforeGroupAdd.mockImplementationOnce(async (): Promise<void> => {
        entered.resolve(null);
        await release.promise;
      });
      const creation = useChecklistStore.getState().createGroup('t1', 'Only A');
      await entered.promise;
      await useChecklistStore.getState().loadChecklist('t2');
      release.resolve(null);
      await creation;
      expect(mockGroupsDb).toEqual(
        expect.arrayContaining([expect.objectContaining({ topicId: 't1', title: 'Only A' })]),
      );
      expect(useChecklistStore.getState().activeTopicId).toBe('t2');
      expect(useChecklistStore.getState().groups).toEqual([]);
    });

    it('CHKREV-03 preserves toggle intent when prerequisite lookups finish out of order (mock scheduling)', async () => {
      await useChecklistStore.getState().loadChecklist('t1');
      const group = await useChecklistStore.getState().createGroup('t1', 'Tasks');
      if (!group) throw new Error('Missing group');
      const item = await useChecklistStore.getState().addItem(group.id, 'Task');
      if (!item) throw new Error('Missing item');
      const lookup = createDeferred<ChecklistItem | undefined>();
      mockGetItem.mockImplementationOnce((): Promise<ChecklistItem | undefined> => lookup.promise);
      const first = useChecklistStore.getState().toggleItem(item.id);
      const second = useChecklistStore.getState().toggleItem(item.id);
      await new Promise<void>((resolve) => setImmediate(resolve));
      lookup.resolve({ ...item });
      await Promise.all([first, second]);
      expect(useChecklistStore.getState().items.find(({ id }) => id === item.id)?.checked).toBe(false);
      expect(mockItemsDb.find(({ id }) => id === item.id)?.checked).toBe(false);
    });

    it('CHKREV-04 does not interleave a manual update with a stale AI snapshot', async () => {
      await useChecklistStore.getState().loadChecklist('t1');
      const group = await useChecklistStore.getState().createGroup('t1', 'Tasks');
      if (!group) throw new Error('Missing group');
      const item = await useChecklistStore.getState().addItem(group.id, 'Before');
      if (!item) throw new Error('Missing item');
      const lookup = createDeferred<ChecklistItem | undefined>();
      mockGetItem.mockImplementationOnce((): Promise<ChecklistItem | undefined> => lookup.promise);
      const manual = useChecklistStore.getState().updateItem(item.id, { content: 'Accepted manual update' });
      let capturedMessages: unknown;
      const releaseEdit = createDeferred<typeof editResult>();
      mockOrchestrateLlmLoop.mockImplementation((...args: unknown[]): Promise<typeof editResult> => {
        capturedMessages = args[2];
        return releaseEdit.promise;
      });
      const edit = useChecklistStore.getState().applyLlmEdit('t1', 'Edit this checklist');
      await new Promise<void>((resolve) => setImmediate(resolve));
      lookup.resolve({ ...item });
      await new Promise<void>((resolve) => setImmediate(resolve));
      const snapshot = capturedMessages === undefined ? '' : JSON.stringify(capturedMessages);
      const interleaved =
        useChecklistStore.getState().editing &&
        mockItemsDb.find(({ id }) => id === item.id)?.content === 'Accepted manual update' &&
        !snapshot.includes('Accepted manual update');
      releaseEdit.resolve(editResult);
      await Promise.all([manual, edit]);
      expect(mockItemsDb.find(({ id }) => id === item.id)?.content).toBe('Accepted manual update');
      expect(interleaved).toBe(false);
    });

    it('CHKREV-05 persists a terminal history outcome after a committed tool and provider failure', async () => {
      const errorSpy = jest.spyOn(console, 'error').mockImplementation((): void => undefined);
      await useChecklistStore.getState().loadChecklist('t1');
      mockOrchestrateLlmLoop.mockImplementation(async (...args: unknown[]): Promise<typeof editResult> => {
        const execute = args[6] as (name: string, argumentsJson: string, iteration: number) => Promise<string>;
        await execute('add_checklist_group', JSON.stringify({ title: 'Committed group' }), 1);
        throw new Error('Provider failed after tool commit');
      });
      await useChecklistStore.getState().applyLlmEdit('t1', 'Create a group');
      expect(mockGroupsDb.map(({ title }) => title)).toContain('Committed group');
      expect(mockAddNotification).toHaveBeenCalledWith('Failed to update checklist', expect.any(String));
      expect(errorSpy).toHaveBeenCalled();
      expect(mockHistoryDb.map(({ role }) => role)).toEqual(['user', 'assistant']);
    });

    it('CHKREV-06 does not publish a delayed manual item into another topic view', async () => {
      await useChecklistStore.getState().loadChecklist('t1');
      const group = await useChecklistStore.getState().createGroup('t1', 'Tasks');
      if (!group) throw new Error('Missing group');
      mockTabsDb.push({ id: 'tab-b', topicId: 't2', name: 'Main', sortOrder: 0 });
      mockTopicActiveTabIds.set('t2', 'tab-b');
      const entered = createDeferred<null>();
      const release = createDeferred<null>();
      mockBeforeItemAdd.mockImplementationOnce(async (): Promise<void> => {
        entered.resolve(null);
        await release.promise;
      });

      const addition = useChecklistStore.getState().addItem(group.id, 'Only A');
      await entered.promise;
      await useChecklistStore.getState().loadChecklist('t2');
      release.resolve(null);
      await addition;

      expect(mockItemsDb).toEqual(expect.arrayContaining([expect.objectContaining({ content: 'Only A' })]));
      expect(useChecklistStore.getState().activeTopicId).toBe('t2');
      expect(useChecklistStore.getState().items).toEqual([]);
    });

    it('CHKREV-06 does not publish an in-flight AI tool mutation into another topic view', async () => {
      await useChecklistStore.getState().loadChecklist('t1');
      const group = await useChecklistStore.getState().createGroup('t1', 'Tasks');
      if (!group) throw new Error('Missing group');
      mockTabsDb.push({ id: 'tab-b', topicId: 't2', name: 'Main', sortOrder: 0 });
      mockTopicActiveTabIds.set('t2', 'tab-b');
      const entered = createDeferred<null>();
      const release = createDeferred<null>();
      mockBeforeGroupAdd.mockImplementationOnce(async (): Promise<void> => {
        entered.resolve(null);
        await release.promise;
      });
      mockOrchestrateLlmLoop.mockImplementation(async (...args: unknown[]): Promise<typeof editResult> => {
        const execute = args[6] as (name: string, argumentsJson: string, iteration: number) => Promise<string>;
        await execute('add_checklist_group', JSON.stringify({ title: 'AI group in A' }), 1);
        return editResult;
      });

      const edit = useChecklistStore.getState().applyLlmEdit('t1', 'Create a group');
      await entered.promise;
      await useChecklistStore.getState().loadChecklist('t2');
      release.resolve(null);
      await edit;

      expect(mockGroupsDb).toEqual(expect.arrayContaining([expect.objectContaining({ title: 'AI group in A' })]));
      expect(useChecklistStore.getState().activeTopicId).toBe('t2');
      expect(useChecklistStore.getState().groups).toEqual([]);
    });

    it('CHKREV-07 waits for an already-admitted structural manual mutation before snapshotting', async () => {
      await useChecklistStore.getState().loadChecklist('t1');
      const entered = createDeferred<null>();
      const release = createDeferred<null>();
      mockBeforeGroupAdd.mockImplementationOnce(async (): Promise<void> => {
        entered.resolve(null);
        await release.promise;
      });
      const creation = useChecklistStore.getState().createGroup('t1', 'Manual group');
      await entered.promise;
      let capturedMessages: unknown;
      mockOrchestrateLlmLoop.mockImplementation((...args: unknown[]): Promise<typeof editResult> => {
        capturedMessages = args[2];
        return Promise.resolve(editResult);
      });

      const edit = useChecklistStore.getState().applyLlmEdit('t1', 'Review the checklist');
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(capturedMessages).toBeUndefined();

      release.resolve(null);
      await creation;
      await edit;

      expect(JSON.stringify(capturedMessages)).toContain('Manual group');
    });

    it('CHKREV-08 records a stopped edit outcome after a committed tool mutation', async () => {
      await useChecklistStore.getState().loadChecklist('t1');
      const toolDone = createDeferred<null>();
      const provider = createDeferred<typeof editResult>();
      mockOrchestrateLlmLoop.mockImplementation(async (...args: unknown[]): Promise<typeof editResult> => {
        const execute = args[6] as (name: string, argumentsJson: string, iteration: number) => Promise<string>;
        await execute('add_checklist_group', JSON.stringify({ title: 'Committed before stop' }), 1);
        toolDone.resolve(null);
        return provider.promise;
      });

      const edit = useChecklistStore.getState().applyLlmEdit('t1', 'Create a group');
      await toolDone.promise;
      useChecklistStore.getState().stopEdit();
      provider.reject(new DOMException('Stopped', 'AbortError'));
      await edit;

      expect(mockGroupsDb.map(({ title }) => title)).toContain('Committed before stop');
      expect(mockHistoryDb.map(({ role }) => role)).toEqual(['user', 'assistant']);
      expect(mockHistoryDb[1]?.content).toContain('Edit stopped after 1 successful tool operation');
    });

    it.each(['reject', 'resolve'] as const)(
      'CHKREV-09 keeps a stopped outcome in the original tab after navigation (%s)',
      async (settlement) => {
        await useChecklistStore.getState().loadChecklist('t1');
        const originalTabId = useChecklistStore.getState().activeTabId;
        const otherTab = await useChecklistStore.getState().createTab('t1', 'Other tab');
        if (!originalTabId || !otherTab) throw new Error('Missing checklist tabs');
        await useChecklistStore.getState().switchTab(originalTabId);
        const toolDone = createDeferred<null>();
        const provider = createDeferred<typeof editResult>();
        mockOrchestrateLlmLoop.mockImplementation(async (...args: unknown[]): Promise<typeof editResult> => {
          const execute = args[6] as (name: string, argumentsJson: string, iteration: number) => Promise<string>;
          await execute('add_checklist_group', JSON.stringify({ title: 'Original tab mutation' }), 1);
          toolDone.resolve(null);
          return provider.promise;
        });
        const edit = useChecklistStore.getState().applyLlmEdit('t1', 'Change the original tab');
        await toolDone.promise;
        useChecklistStore.getState().stopEdit();
        await useChecklistStore.getState().switchTab(otherTab.id);
        if (settlement === 'reject') provider.reject(new DOMException('Stopped', 'AbortError'));
        else provider.resolve(editResult);
        await edit;

        expect(mockHistoryDb.map(({ role, tabId }) => ({ role, tabId }))).toEqual([
          { role: 'user', tabId: originalTabId },
          { role: 'assistant', tabId: originalTabId },
        ]);
        expect(mockHistoryDb[1]?.content).toContain('Edit stopped after 1 successful tool operation');
        expect(useChecklistStore.getState().activeTabId).toBe(otherTab.id);
        expect(useChecklistStore.getState().history).toEqual([]);
      },
    );

    it('CHKREV-08 records stopped outcomes for two requests settling out of order', async () => {
      await useChecklistStore.getState().loadChecklist('t1');
      const firstToolDone = createDeferred<null>();
      const secondToolDone = createDeferred<null>();
      const firstProvider = createDeferred<typeof editResult>();
      const secondProvider = createDeferred<typeof editResult>();
      mockOrchestrateLlmLoop
        .mockImplementationOnce(async (...args: unknown[]): Promise<typeof editResult> => {
          const execute = args[6] as (name: string, argumentsJson: string, iteration: number) => Promise<string>;
          await execute('add_checklist_group', JSON.stringify({ title: 'First stopped group' }), 1);
          firstToolDone.resolve(null);
          return firstProvider.promise;
        })
        .mockImplementationOnce(async (...args: unknown[]): Promise<typeof editResult> => {
          const execute = args[6] as (name: string, argumentsJson: string, iteration: number) => Promise<string>;
          await execute('add_checklist_group', JSON.stringify({ title: 'Second stopped group' }), 1);
          secondToolDone.resolve(null);
          return secondProvider.promise;
        });

      const first = useChecklistStore.getState().applyLlmEdit('t1', 'First edit');
      await firstToolDone.promise;
      useChecklistStore.getState().stopEdit();
      const second = useChecklistStore.getState().applyLlmEdit('t1', 'Second edit');
      await secondToolDone.promise;
      useChecklistStore.getState().stopEdit();

      firstProvider.reject(new DOMException('Stopped', 'AbortError'));
      secondProvider.reject(new DOMException('Stopped', 'AbortError'));
      await Promise.all([first, second]);

      const stoppedOutcomes = mockHistoryDb
        .filter(({ role }) => role === 'assistant')
        .map(({ content }) => content)
        .filter((content) => content.includes('Edit stopped after 1 successful tool operation'));
      expect(stoppedOutcomes).toHaveLength(2);
    });
  });

  describe('loadChecklist', () => {
    it('loads groups and items sorted by sortOrder', async () => {
      mockGroupsDb = [
        { id: 'g2', topicId: 't1', tabId: 'tab-main', title: 'Later', sortOrder: 1 },
        { id: 'g1', topicId: 't1', tabId: 'tab-main', title: 'First', sortOrder: 0 },
      ];
      mockItemsDb = [
        { id: 'i2', groupId: 'g1', content: 'B', checked: false, sortOrder: 1 },
        { id: 'i1', groupId: 'g1', content: 'A', checked: false, sortOrder: 0 },
      ];

      await useChecklistStore.getState().loadChecklist('t1');

      const state = useChecklistStore.getState();
      expect(state.groups.map((g) => g.id)).toEqual(['g1', 'g2']);
      expect(state.items.map((i) => i.id)).toEqual(['i1', 'i2']);
    });

    it('ignores a stale load that finishes after a newer topic', async () => {
      let resolveTopicA: ((groups: ChecklistGroup[]) => void) | undefined;
      const topicALoad = new Promise<ChecklistGroup[]>((resolve) => {
        resolveTopicA = resolve;
      });
      const topicAGroup: ChecklistGroup = { id: 'ga', topicId: 'ta', tabId: 'tab-a', title: 'Topic A', sortOrder: 0 };
      const topicBGroup: ChecklistGroup = { id: 'gb', topicId: 'tb', tabId: 'tab-b', title: 'Topic B', sortOrder: 0 };
      mockTabsDb = [
        { id: 'tab-a', topicId: 'ta', name: 'Main', sortOrder: 0 },
        { id: 'tab-b', topicId: 'tb', name: 'Main', sortOrder: 0 },
      ];
      mockTopicActiveTabIds = new Map([
        ['ta', 'tab-a'],
        ['tb', 'tab-b'],
      ]);
      mockGroupsDb = [topicAGroup, topicBGroup];
      mockLoadGroups.mockImplementation((tabId: string): Promise<ChecklistGroup[]> => {
        return tabId === 'tab-a' ? topicALoad : Promise.resolve([topicBGroup]);
      });

      const loadTopicA = useChecklistStore.getState().loadChecklist('ta');
      await useChecklistStore.getState().loadChecklist('tb');
      resolveTopicA?.([topicAGroup]);
      await loadTopicA;

      expect(useChecklistStore.getState().groups).toEqual([topicBGroup]);
      expect(useChecklistStore.getState().loading).toBe(false);
    });

    it('ignores a stale load failure after a newer topic succeeds', async () => {
      let rejectTopicA: ((reason: Error) => void) | undefined;
      const topicALoad = new Promise<ChecklistGroup[]>((_resolve, reject) => {
        rejectTopicA = reject;
      });
      void topicALoad.catch((): undefined => undefined);
      const topicBGroup: ChecklistGroup = { id: 'gb', topicId: 'tb', tabId: 'tab-b', title: 'Topic B', sortOrder: 0 };
      mockTabsDb = [
        { id: 'tab-a', topicId: 'ta', name: 'Main', sortOrder: 0 },
        { id: 'tab-b', topicId: 'tb', name: 'Main', sortOrder: 0 },
      ];
      mockTopicActiveTabIds = new Map([
        ['ta', 'tab-a'],
        ['tb', 'tab-b'],
      ]);
      mockGroupsDb = [topicBGroup];
      mockLoadGroups.mockImplementation((topicId: string): Promise<ChecklistGroup[]> => {
        return topicId === 'ta' ? topicALoad : Promise.resolve([topicBGroup]);
      });

      const loadTopicA = useChecklistStore.getState().loadChecklist('ta');
      await useChecklistStore.getState().loadChecklist('tb');
      rejectTopicA?.(new Error('stale load failed'));
      await loadTopicA;

      expect(useChecklistStore.getState().groups).toEqual([topicBGroup]);
      expect(useChecklistStore.getState().loading).toBe(false);
      expect(mockAddNotification).not.toHaveBeenCalled();
    });
  });

  describe('tabs', () => {
    it('creates and selects an empty tab', async () => {
      await useChecklistStore.getState().loadChecklist('t1');

      const tab = await useChecklistStore.getState().createTab('t1', 'Ideas');

      expect(tab).toMatchObject({ topicId: 't1', name: 'Ideas', sortOrder: 1 });
      expect(mockTabsDb).toHaveLength(2);
      expect(mockTopicActiveTabIds.get('t1')).toBe(tab?.id);
      expect(useChecklistStore.getState()).toMatchObject({ activeTabId: tab?.id, groups: [], items: [], history: [] });
    });

    it('renames a tab', async () => {
      useChecklistStore.setState({ tabs: [...mockTabsDb], activeTabId: 'tab-main', activeTopicId: 't1' });

      expect(await useChecklistStore.getState().renameTab('tab-main', 'Overview')).toBe(true);

      expect(mockTabsDb[0].name).toBe('Overview');
      expect(useChecklistStore.getState().tabs[0].name).toBe('Overview');
    });

    it('switches to only the selected tab content and history', async () => {
      const ideasTab: ChecklistTab = { id: 'tab-ideas', topicId: 't1', name: 'Ideas', sortOrder: 1 };
      const ideasGroup: ChecklistGroup = {
        id: 'g-ideas',
        topicId: 't1',
        tabId: ideasTab.id,
        title: 'Ideas',
        sortOrder: 0,
      };
      const ideasItem: ChecklistItem = {
        id: 'i-ideas',
        groupId: ideasGroup.id,
        content: 'Explore',
        checked: false,
        sortOrder: 0,
      };
      const ideasHistory: ChecklistHistoryEntry = {
        id: 'h-ideas',
        topicId: 't1',
        tabId: ideasTab.id,
        role: 'user',
        content: 'Add ideas',
        created: '2026-01-01T00:00:00.000Z',
        seq: 0,
      };
      mockTabsDb.push(ideasTab);
      mockGroupsDb.push(ideasGroup);
      mockItemsDb.push(ideasItem);
      mockHistoryDb.push(ideasHistory);
      useChecklistStore.setState({ tabs: [...mockTabsDb], activeTabId: 'tab-main', activeTopicId: 't1' });

      await useChecklistStore.getState().switchTab(ideasTab.id);

      expect(useChecklistStore.getState()).toMatchObject({
        activeTabId: ideasTab.id,
        groups: [ideasGroup],
        items: [ideasItem],
        history: [ideasHistory],
      });
      expect(mockTopicActiveTabIds.get('t1')).toBe(ideasTab.id);
    });

    it('deletes tab-owned content and selects a remaining tab', async () => {
      const ideasTab: ChecklistTab = { id: 'tab-ideas', topicId: 't1', name: 'Ideas', sortOrder: 1 };
      const mainGroup: ChecklistGroup = { id: 'g-main', topicId: 't1', tabId: 'tab-main', title: 'Main', sortOrder: 0 };
      const ideasGroup: ChecklistGroup = {
        id: 'g-ideas',
        topicId: 't1',
        tabId: ideasTab.id,
        title: 'Ideas',
        sortOrder: 0,
      };
      mockTabsDb.push(ideasTab);
      mockGroupsDb.push(mainGroup, ideasGroup);
      mockItemsDb.push(
        { id: 'i-main', groupId: mainGroup.id, content: 'Keep', checked: false, sortOrder: 0 },
        { id: 'i-ideas', groupId: ideasGroup.id, content: 'Delete', checked: false, sortOrder: 0 },
      );
      mockHistoryDb.push({
        id: 'h-ideas',
        topicId: 't1',
        tabId: ideasTab.id,
        role: 'user',
        content: 'Delete me',
        created: '2026-01-01T00:00:00.000Z',
        seq: 0,
      });
      useChecklistStore.setState({ tabs: [...mockTabsDb], activeTabId: ideasTab.id, activeTopicId: 't1' });

      expect(await useChecklistStore.getState().deleteTab(ideasTab.id)).toBe(true);

      expect(mockTabsDb.map((tab) => tab.id)).toEqual(['tab-main']);
      expect(mockGroupsDb).toEqual([mainGroup]);
      expect(mockItemsDb.map((item) => item.id)).toEqual(['i-main']);
      expect(mockHistoryDb).toEqual([]);
      expect(useChecklistStore.getState().activeTabId).toBe('tab-main');
    });

    it('does not delete the final tab', async () => {
      useChecklistStore.setState({ tabs: [...mockTabsDb], activeTabId: 'tab-main', activeTopicId: 't1' });

      expect(await useChecklistStore.getState().deleteTab('tab-main')).toBe(false);
      expect(mockTabsDb).toHaveLength(1);
    });
  });

  describe('createGroup and addItem', () => {
    it('adds a group with incremental sortOrder', async () => {
      const group = await useChecklistStore.getState().createGroup('t1', '  My tasks  ');
      expect(group?.title).toBe('My tasks');
      expect(group?.sortOrder).toBe(0);
      expect(useChecklistStore.getState().groups).toHaveLength(1);
    });

    it('adds an item with incremental sortOrder within its group', async () => {
      const group = await useChecklistStore.getState().createGroup('t1', 'Tasks');
      if (!group) throw new Error('expected group to be created');
      const item = await useChecklistStore.getState().addItem(group.id, 'First task', 'details here');
      expect(item?.sortOrder).toBe(0);
      expect(item?.checked).toBe(false);
      const second = await useChecklistStore.getState().addItem(group.id, 'Second task');
      expect(second?.sortOrder).toBe(1);
    });
  });

  describe('updateItem', () => {
    it('updates checked and content', async () => {
      const group = await useChecklistStore.getState().createGroup('t1', 'Tasks');
      if (!group) throw new Error('expected group to be created');
      const item = await useChecklistStore.getState().addItem(group.id, 'Task');
      if (!item) throw new Error('expected item to be created');
      await useChecklistStore.getState().updateItem(item.id, { checked: true, content: 'Done' });

      const updated = useChecklistStore.getState().items.find((i) => i.id === item.id);
      expect(updated?.checked).toBe(true);
      expect(updated?.content).toBe('Done');
    });
  });

  describe('deleteGroup', () => {
    it('deletes the group and its items', async () => {
      const group = await useChecklistStore.getState().createGroup('t1', 'Tasks');
      if (!group) throw new Error('expected group to be created');
      await useChecklistStore.getState().addItem(group.id, 'Task 1');
      await useChecklistStore.getState().addItem(group.id, 'Task 2');

      await useChecklistStore.getState().deleteGroup(group.id);

      const state = useChecklistStore.getState();
      expect(state.groups).toHaveLength(0);
      expect(state.items).toHaveLength(0);
    });
  });

  describe('reorderItem', () => {
    it('reorders items within a group', async () => {
      const group = await useChecklistStore.getState().createGroup('t1', 'Tasks');
      if (!group) throw new Error('expected group to be created');
      const a = await useChecklistStore.getState().addItem(group.id, 'A');
      const b = await useChecklistStore.getState().addItem(group.id, 'B');
      const c = await useChecklistStore.getState().addItem(group.id, 'C');

      await useChecklistStore.getState().reorderItem(group.id, 0, 2);

      const ordered = useChecklistStore.getState().items.filter((i) => i.groupId === group.id);
      expect(ordered.map((i) => i.id)).toEqual([b?.id, c?.id, a?.id]);
    });
  });

  describe('generateChecklist', () => {
    it('parses LLM JSON and persists groups and items', async () => {
      mockAskLlm.mockResolvedValue({
        content: JSON.stringify({
          groups: [
            { title: 'Important', items: [{ content: 'Task 1', details: 'Do it now' }, { content: 'Task 2' }] },
            { title: 'Later', items: [{ content: 'Task 3' }] },
          ],
        }),
      });

      await useChecklistStore.getState().generateChecklist('t1', 'Plan my day');

      const state = useChecklistStore.getState();
      expect(state.groups.map((g) => g.title)).toEqual(['Important', 'Later']);
      expect(state.items.map((i) => i.content).sort()).toEqual(['Task 1', 'Task 2', 'Task 3']);
      expect(state.items.find((i) => i.content === 'Task 1')?.details).toBe('Do it now');
      expect(state.items.find((i) => i.content === 'Task 1')?.createdBy).toBe('assistant');
      expect(mockGenerateTopicName).toHaveBeenCalledWith('t1', 'Plan my day');
      expect(mockOperationUsageAdd).toHaveBeenCalledWith(
        expect.objectContaining({
          topicId: 't1',
          operationType: 'checklist_generate',
          model: 'test-model',
        }),
      );
      expect(state.history.map((h) => h.role)).toEqual(['user', 'assistant']);
      expect(state.history[0].content).toBe('Plan my day');
    });

    it('notifies when the model returns invalid JSON', async () => {
      jest.spyOn(console, 'error').mockImplementation((): void => undefined);
      mockAskLlm.mockResolvedValue({ content: 'not json' });

      await useChecklistStore.getState().generateChecklist('t1', 'Plan');

      expect(mockAddNotification).toHaveBeenCalledWith('Failed to generate checklist', expect.any(String));
    });

    it('discards a generated checklist after the active topic changes', async () => {
      let resolveGeneration: ((value: { content: string }) => void) | undefined;
      mockAskLlm.mockImplementation(
        (): Promise<{ content: string }> =>
          new Promise((resolve) => {
            resolveGeneration = resolve;
          }),
      );

      const generation = useChecklistStore.getState().generateChecklist('t1', 'Plan topic A');
      await useChecklistStore.getState().loadChecklist('t2');
      resolveGeneration?.({
        content: JSON.stringify({ groups: [{ title: 'Topic A', items: [{ content: 'Wrong topic' }] }] }),
      });
      await generation;

      const state = useChecklistStore.getState();
      expect(state.activeTopicId).toBe('t2');
      expect(state.groups).toEqual([]);
      expect(state.items).toEqual([]);
      expect(state.history).toEqual([]);
      expect(mockGenerateTopicName).not.toHaveBeenCalled();
    });

    it('does not recreate checklist data when its topic is deleted during generation', async () => {
      let resolveGeneration: ((value: { content: string }) => void) | undefined;
      let signalGenerationStarted: (() => void) | undefined;
      const generationStarted = new Promise<void>((resolve) => {
        signalGenerationStarted = resolve;
      });
      mockAskLlm.mockImplementation(
        (): Promise<{ content: string }> =>
          new Promise((resolve) => {
            resolveGeneration = resolve;
            signalGenerationStarted?.();
          }),
      );

      const generation = useChecklistStore.getState().generateChecklist('t1', 'Plan deleted topic');
      await generationStarted;
      mockTopicExists.mockResolvedValue(false);
      resolveGeneration?.({
        content: JSON.stringify({ groups: [{ title: 'Orphan', items: [{ content: 'Wrong topic' }] }] }),
      });
      await generation;

      expect(mockGroupsDb).toEqual([]);
      expect(mockItemsDb).toEqual([]);
      expect(mockHistoryDb).toEqual([]);
      expect(useChecklistStore.getState().groups).toEqual([]);
      expect(mockGenerateTopicName).not.toHaveBeenCalled();
    });
  });

  describe('applyLlmEdit', () => {
    it('sends only the active tab checklist to the LLM', async () => {
      const activeGroup: ChecklistGroup = {
        id: 'g-active',
        topicId: 't1',
        tabId: 'tab-main',
        title: 'Visible section',
        sortOrder: 0,
      };
      const hiddenGroup: ChecklistGroup = {
        id: 'g-hidden',
        topicId: 't1',
        tabId: 'tab-hidden',
        title: 'Hidden section',
        sortOrder: 0,
      };
      useChecklistStore.setState({
        tabs: [...mockTabsDb, { id: 'tab-hidden', topicId: 't1', name: 'Hidden', sortOrder: 1 }],
        activeTabId: 'tab-main',
        activeTopicId: 't1',
        groups: [activeGroup, hiddenGroup],
        items: [
          { id: 'i-active', groupId: activeGroup.id, content: 'Visible task', checked: false, sortOrder: 0 },
          { id: 'i-hidden', groupId: hiddenGroup.id, content: 'Hidden task', checked: false, sortOrder: 0 },
        ],
      });
      let capturedMessages: unknown = null;
      mockOrchestrateLlmLoop.mockImplementation((...args: unknown[]): { finalContent: string } => {
        capturedMessages = args[2];
        return { finalContent: 'Done.' };
      });

      await useChecklistStore.getState().applyLlmEdit('t1', 'Update this tab');

      const serializedMessages = JSON.stringify(capturedMessages);
      expect(serializedMessages).toContain('Visible section');
      expect(serializedMessages).toContain('Visible task');
      expect(serializedMessages).not.toContain('Hidden section');
      expect(serializedMessages).not.toContain('Hidden task');
    });

    it('executes a tool call that mutates the checklist', async () => {
      const group = await useChecklistStore.getState().createGroup('t1', 'Tasks');
      if (!group) throw new Error('expected group to be created');
      useChecklistStore.setState({ activeTopicId: 't1' });
      const gid = group.id;

      mockOrchestrateLlmLoop.mockImplementation(async (...args: unknown[]): Promise<{ finalContent: string }> => {
        const onExecuteTool = args[6] as (toolName: string, argsJson: string) => Promise<string>;
        const result = await onExecuteTool(
          'add_checklist_item',
          JSON.stringify({ groupId: gid.slice(0, 8), content: 'New from AI' }),
        );
        expect(result).toContain('Success: Added item');
        expect(result).toContain('CURRENT CHECKLIST JSON after this tool call:');
        expect(result).toContain('New from AI');
        return { finalContent: 'Added one task.' };
      });

      await useChecklistStore.getState().applyLlmEdit('t1', 'Add a task');

      const items = useChecklistStore.getState().items.filter((i) => i.groupId === gid);
      expect(items.map((i) => i.content)).toEqual(['New from AI']);
      expect(items[0].createdBy).toBe('assistant');
      expect(useChecklistStore.getState().lastEditSummary).toBe('Added one task.');
      expect(useChecklistStore.getState().history.map((h) => h.role)).toEqual(['user', 'assistant']);
    });

    it('returns refreshed checklist state after a deletion', async () => {
      const group = await useChecklistStore.getState().createGroup('t1', 'Tasks');
      if (!group) throw new Error('expected group to be created');
      const item = await useChecklistStore.getState().addItem(group.id, 'Remove me');
      if (!item) throw new Error('expected item to be created');
      useChecklistStore.setState({ activeTopicId: 't1' });

      mockOrchestrateLlmLoop.mockImplementation(async (...args: unknown[]): Promise<{ finalContent: string }> => {
        const onExecuteTool = args[6] as (toolName: string, argsJson: string) => Promise<string>;
        const result = await onExecuteTool('delete_checklist_item', JSON.stringify({ itemId: item.id.slice(0, 8) }));
        expect(result).toContain('Success: Deleted item');
        expect(result).toContain('CURRENT CHECKLIST JSON after this tool call:');
        expect(result).not.toContain('Remove me');
        return { finalContent: 'Deleted one task.' };
      });

      await useChecklistStore.getState().applyLlmEdit('t1', 'Delete the task');

      expect(useChecklistStore.getState().items).toEqual([]);
    });

    it('notifies when a checklist tool failure remains unresolved', async () => {
      useChecklistStore.setState({ activeTopicId: 't1' });
      mockOrchestrateLlmLoop.mockImplementation(async (...args: unknown[]): Promise<{ finalContent: string }> => {
        const onExecuteTool = args[6] as (toolName: string, argsJson: string) => Promise<string>;
        const result = await onExecuteTool('delete_checklist_item', JSON.stringify({ itemId: 'missing' }));
        expect(result).toContain('Error: item not found.');
        return { finalContent: 'I could not delete the task.' };
      });

      await useChecklistStore.getState().applyLlmEdit('t1', 'Delete the missing task');

      expect(mockAddNotification).toHaveBeenCalledWith(
        'Some checklist changes failed',
        'delete_checklist_item: item not found.',
        'warning',
      );
    });

    it('does not notify when the model corrects a failed tool call', async () => {
      const group = await useChecklistStore.getState().createGroup('t1', 'Tasks');
      if (!group) throw new Error('expected group to be created');
      const item = await useChecklistStore.getState().addItem(group.id, 'Remove me');
      if (!item) throw new Error('expected item to be created');
      useChecklistStore.setState({ activeTopicId: 't1' });
      mockAddNotification.mockClear();

      mockOrchestrateLlmLoop.mockImplementation(async (...args: unknown[]): Promise<{ finalContent: string }> => {
        const onExecuteTool = args[6] as (toolName: string, argsJson: string) => Promise<string>;
        await onExecuteTool('delete_checklist_item', JSON.stringify({ itemId: 'missing' }));
        await onExecuteTool('delete_checklist_item', JSON.stringify({ itemId: item.id.slice(0, 8) }));
        return { finalContent: 'Deleted one task.' };
      });

      await useChecklistStore.getState().applyLlmEdit('t1', 'Delete the task');

      expect(mockAddNotification).not.toHaveBeenCalled();
    });

    it('moves one checklist item by ID and destination index', async () => {
      const group = await useChecklistStore.getState().createGroup('t1', 'Tasks');
      if (!group) throw new Error('expected group to be created');
      const first = await useChecklistStore.getState().addItem(group.id, 'First');
      const second = await useChecklistStore.getState().addItem(group.id, 'Second');
      if (!first || !second) throw new Error('expected items to be created');
      useChecklistStore.setState({ activeTopicId: 't1' });

      mockOrchestrateLlmLoop.mockImplementation(async (...args: unknown[]): Promise<{ finalContent: string }> => {
        const onExecuteTool = args[6] as (toolName: string, argsJson: string) => Promise<string>;
        const result = await onExecuteTool(
          'reorder_checklist_items',
          JSON.stringify({ itemId: first.id.slice(0, 8), toIndex: 1 }),
        );
        expect(result).toContain('Success: Moved item');
        return { finalContent: 'Moved one task.' };
      });

      await useChecklistStore.getState().applyLlmEdit('t1', 'Move the first task to the end');

      expect(useChecklistStore.getState().items.map((item) => item.id)).toEqual([second.id, first.id]);
      expect(mockItemsDb.map((item) => item.sortOrder)).toEqual([1, 0]);
    });

    it('moves one checklist group by ID and destination index', async () => {
      const first = await useChecklistStore.getState().createGroup('t1', 'First');
      const second = await useChecklistStore.getState().createGroup('t1', 'Second');
      if (!first || !second) throw new Error('expected groups to be created');
      useChecklistStore.setState({ activeTopicId: 't1' });

      mockOrchestrateLlmLoop.mockImplementation(async (...args: unknown[]): Promise<{ finalContent: string }> => {
        const onExecuteTool = args[6] as (toolName: string, argsJson: string) => Promise<string>;
        const result = await onExecuteTool(
          'reorder_checklist_groups',
          JSON.stringify({ groupId: first.id.slice(0, 8), toIndex: 1 }),
        );
        expect(result).toContain('Success: Moved group');
        return { finalContent: 'Moved one list.' };
      });

      await useChecklistStore.getState().applyLlmEdit('t1', 'Move the first list to the end');

      expect(useChecklistStore.getState().groups.map((group) => group.id)).toEqual([second.id, first.id]);
      expect(mockGroupsDb.map((group) => group.sortOrder)).toEqual([1, 0]);
    });

    it('rejects an out-of-range item destination without changing order', async () => {
      const group = await useChecklistStore.getState().createGroup('t1', 'Tasks');
      if (!group) throw new Error('expected group to be created');
      const item = await useChecklistStore.getState().addItem(group.id, 'Only task');
      if (!item) throw new Error('expected item to be created');
      useChecklistStore.setState({ activeTopicId: 't1' });

      mockOrchestrateLlmLoop.mockImplementation(async (...args: unknown[]): Promise<{ finalContent: string }> => {
        const onExecuteTool = args[6] as (toolName: string, argsJson: string) => Promise<string>;
        const result = await onExecuteTool(
          'reorder_checklist_items',
          JSON.stringify({ itemId: item.id.slice(0, 8), toIndex: 1 }),
        );
        expect(result).toContain('Error: destination index is out of range.');
        return { finalContent: 'Could not move the task.' };
      });

      await useChecklistStore.getState().applyLlmEdit('t1', 'Move the task');

      expect(useChecklistStore.getState().items.map((entry) => entry.id)).toEqual([item.id]);
      expect(mockAddNotification).toHaveBeenCalledWith(
        'Some checklist changes failed',
        'reorder_checklist_items: destination index is out of range.',
        'warning',
      );
    });

    it('allows only one structural mutation per model response', async () => {
      const group = await useChecklistStore.getState().createGroup('t1', 'Tasks');
      if (!group) throw new Error('expected group to be created');
      useChecklistStore.setState({ activeTopicId: 't1' });

      mockOrchestrateLlmLoop.mockImplementation(async (...args: unknown[]): Promise<{ finalContent: string }> => {
        const onExecuteTool = args[6] as (toolName: string, argsJson: string, iteration: number) => Promise<string>;
        const first = await onExecuteTool(
          'add_checklist_item',
          JSON.stringify({ groupId: group.id.slice(0, 8), content: 'First' }),
          1,
        );
        const blocked = await onExecuteTool(
          'add_checklist_item',
          JSON.stringify({ groupId: group.id.slice(0, 8), content: 'Blocked' }),
          1,
        );
        const nextRound = await onExecuteTool(
          'add_checklist_item',
          JSON.stringify({ groupId: group.id.slice(0, 8), content: 'Second' }),
          2,
        );
        expect(first).toContain('Success: Added item');
        expect(blocked).toContain('Error: only one structural checklist change is allowed per tool round');
        expect(nextRound).toContain('Success: Added item');
        return { finalContent: 'Added two tasks.' };
      });

      await useChecklistStore.getState().applyLlmEdit('t1', 'Add two tasks');

      expect(useChecklistStore.getState().items.map((item) => item.content)).toEqual(['First', 'Second']);
      expect(mockAddNotification).not.toHaveBeenCalled();
    });

    it('disables tool-result caching so duplicate structural calls can be rejected', async () => {
      let cacheToolResults: unknown;
      mockOrchestrateLlmLoop.mockImplementation((...args: unknown[]): { finalContent: string } => {
        cacheToolResults = args[11];
        return { finalContent: 'Done.' };
      });

      await useChecklistStore.getState().applyLlmEdit('t1', 'Add the task once');

      expect(cacheToolResults).toBe(false);
    });

    it('injects prior history into the edit context', async () => {
      useChecklistStore.setState({
        history: [
          {
            id: 'h1',
            topicId: 't1',
            tabId: 'tab-main',
            role: 'user',
            content: 'Add a packing section',
            created: '2026-01-01T00:00:00.000Z',
            seq: 0,
          },
          {
            id: 'h2',
            topicId: 't1',
            tabId: 'tab-main',
            role: 'assistant',
            content: 'Added packing section.',
            created: '2026-01-01T00:00:01.000Z',
            seq: 1,
          },
        ],
      });

      let capturedMessages: unknown = null;
      mockOrchestrateLlmLoop.mockImplementation((...args: unknown[]): { finalContent: string } => {
        capturedMessages = args[2];
        return { finalContent: 'Done.' };
      });

      await useChecklistStore.getState().applyLlmEdit('t1', 'Add a toothbrush to it');

      const messages = capturedMessages as { role: string; content: string }[];
      expect(messages.some((m) => m.role === 'user' && m.content === 'Add a packing section')).toBe(true);
      expect(messages.some((m) => m.role === 'assistant' && m.content === 'Added packing section.')).toBe(true);
      expect(messages[messages.length - 1]).toEqual({ role: 'user', content: 'Add a toothbrush to it' });
    });

    it('does not edit when the model lacks tool support', async () => {
      jest.spyOn(console, 'error').mockImplementation((): void => undefined);
      mockGetSelectedModel.mockReturnValue(createUserChatModel({ supportsTools: false }));

      await useChecklistStore.getState().applyLlmEdit('t1', 'Add a task');

      expect(mockOrchestrateLlmLoop).not.toHaveBeenCalled();
      expect(mockAddNotification).toHaveBeenCalledWith('Model does not support checklist editing', expect.any(String));
    });

    it('stops editing in finally even on error', async () => {
      jest.spyOn(console, 'error').mockImplementation((): void => undefined);
      mockOrchestrateLlmLoop.mockRejectedValue(new Error('boom'));

      await useChecklistStore.getState().applyLlmEdit('t1', 'Do something');

      expect(useChecklistStore.getState().editing).toBe(false);
    });

    it('aborts tool execution when the active checklist topic changes', async () => {
      const groupA = await useChecklistStore.getState().createGroup('t1', 'Topic A');
      if (!groupA) throw new Error('expected group to be created');
      useChecklistStore.setState({ activeTopicId: 't1' });
      const groupB: ChecklistGroup = { id: 'group-b', topicId: 't2', title: 'Topic B', sortOrder: 0 };

      mockOrchestrateLlmLoop.mockImplementation(async (...args: unknown[]): Promise<{ finalContent: string }> => {
        const onExecuteTool = args[6] as (toolName: string, argsJson: string) => Promise<string>;
        useChecklistStore.setState({ activeTopicId: 't2', groups: [groupB], items: [] });
        await expect(
          onExecuteTool('add_checklist_item', JSON.stringify({ groupId: groupB.id, content: 'Wrong topic' })),
        ).rejects.toMatchObject({
          name: 'AbortError',
        });
        throw new DOMException('Checklist topic changed during edit', 'AbortError');
      });

      await useChecklistStore.getState().applyLlmEdit('t1', 'Add a task');

      expect(useChecklistStore.getState().items).toEqual([]);
      expect(useChecklistStore.getState().lastEditSummary).toBe('');
      expect(useChecklistStore.getState().history.map((entry) => [entry.role, entry.content])).toEqual([
        ['user', 'Add a task'],
      ]);
    });

    it('ignores a final edit result after the active checklist topic changes', async () => {
      const groupA = await useChecklistStore.getState().createGroup('t1', 'Topic A');
      if (!groupA) throw new Error('expected group to be created');
      useChecklistStore.setState({ activeTopicId: 't1' });
      const groupB: ChecklistGroup = { id: 'group-b', topicId: 't2', title: 'Topic B', sortOrder: 0 };
      mockOrchestrateLlmLoop.mockImplementation((): { finalContent: string } => {
        useChecklistStore.setState({ activeTopicId: 't2', groups: [groupB], items: [] });
        return { finalContent: 'Edited topic A.' };
      });

      await useChecklistStore.getState().applyLlmEdit('t1', 'Rename a task');

      expect(useChecklistStore.getState().groups).toEqual([groupB]);
      expect(useChecklistStore.getState().lastEditSummary).toBe('');
      expect(useChecklistStore.getState().history.map((entry) => [entry.role, entry.content])).toEqual([
        ['user', 'Rename a task'],
      ]);
    });

    it('reorders all items in a group with set_checklist_item_order', async () => {
      const group = await useChecklistStore.getState().createGroup('t1', 'Fruits');
      if (!group) throw new Error('expected group to be created');
      const apple = await useChecklistStore.getState().addItem(group.id, 'Apple');
      const cherry = await useChecklistStore.getState().addItem(group.id, 'Cherry');
      const banana = await useChecklistStore.getState().addItem(group.id, 'Banana');
      if (!apple || !cherry || !banana) throw new Error('expected items to be created');
      useChecklistStore.setState({ activeTopicId: 't1' });

      mockOrchestrateLlmLoop.mockImplementation(async (...args: unknown[]): Promise<{ finalContent: string }> => {
        const onExecuteTool = args[6] as (toolName: string, argsJson: string) => Promise<string>;
        const result = await onExecuteTool(
          'set_checklist_item_order',
          JSON.stringify({
            groupId: group.id.slice(0, 8),
            itemIds: [banana.id.slice(0, 8), apple.id.slice(0, 8), cherry.id.slice(0, 8)],
          }),
        );
        expect(result).toContain('Success: Reordered 3 item(s)');
        return { finalContent: 'Sorted the fruits.' };
      });

      await useChecklistStore.getState().applyLlmEdit('t1', 'Sort the fruits');

      expect(useChecklistStore.getState().items.map((item) => item.id)).toEqual([banana.id, apple.id, cherry.id]);
      const persistedSortOrder = new Map(mockItemsDb.map((item) => [item.content, item.sortOrder]));
      expect(persistedSortOrder.get('Banana')).toBe(0);
      expect(persistedSortOrder.get('Apple')).toBe(1);
      expect(persistedSortOrder.get('Cherry')).toBe(2);
    });

    it('rejects set_checklist_item_order with unknown or duplicate item IDs', async () => {
      const group = await useChecklistStore.getState().createGroup('t1', 'Fruits');
      if (!group) throw new Error('expected group to be created');
      const apple = await useChecklistStore.getState().addItem(group.id, 'Apple');
      const cherry = await useChecklistStore.getState().addItem(group.id, 'Cherry');
      if (!apple || !cherry) throw new Error('expected items to be created');
      useChecklistStore.setState({ activeTopicId: 't1' });

      mockOrchestrateLlmLoop.mockImplementation(async (...args: unknown[]): Promise<{ finalContent: string }> => {
        const onExecuteTool = args[6] as (toolName: string, argsJson: string) => Promise<string>;
        const unknown = await onExecuteTool(
          'set_checklist_item_order',
          JSON.stringify({ groupId: group.id.slice(0, 8), itemIds: [apple.id.slice(0, 8), 'nope'] }),
        );
        expect(unknown).toContain('Error: item nope not found in this group.');
        const duplicate = await onExecuteTool(
          'set_checklist_item_order',
          JSON.stringify({ groupId: group.id.slice(0, 8), itemIds: [apple.id.slice(0, 8), apple.id.slice(0, 8)] }),
        );
        expect(duplicate).toContain('Error: duplicate item ID');
        return { finalContent: 'Could not sort.' };
      });

      await useChecklistStore.getState().applyLlmEdit('t1', 'Sort the fruits');

      expect(useChecklistStore.getState().items.map((item) => item.id)).toEqual([apple.id, cherry.id]);
    });

    it('adds several items with add_checklist_items in one call', async () => {
      const group = await useChecklistStore.getState().createGroup('t1', 'Packing');
      if (!group) throw new Error('expected group to be created');
      useChecklistStore.setState({ activeTopicId: 't1' });

      mockOrchestrateLlmLoop.mockImplementation(async (...args: unknown[]): Promise<{ finalContent: string }> => {
        const onExecuteTool = args[6] as (toolName: string, argsJson: string) => Promise<string>;
        const result = await onExecuteTool(
          'add_checklist_items',
          JSON.stringify({
            groupId: group.id.slice(0, 8),
            items: [{ content: 'Toothbrush' }, { content: 'Passport', details: 'Valid for 6 months' }],
          }),
        );
        expect(result).toContain('Success: Added 2 item(s)');
        return { finalContent: 'Added two tasks.' };
      });

      await useChecklistStore.getState().applyLlmEdit('t1', 'Add toothbrush and passport');

      const items = useChecklistStore.getState().items.filter((item) => item.groupId === group.id);
      expect(items.map((item) => item.content)).toEqual(['Toothbrush', 'Passport']);
      expect(items.every((item) => item.createdBy === 'assistant')).toBe(true);
      expect(items.find((item) => item.content === 'Passport')?.details).toBe('Valid for 6 months');
    });

    it('deletes several items with delete_checklist_items in one call', async () => {
      const group = await useChecklistStore.getState().createGroup('t1', 'Fruits');
      if (!group) throw new Error('expected group to be created');
      const apple = await useChecklistStore.getState().addItem(group.id, 'Apple');
      const cherry = await useChecklistStore.getState().addItem(group.id, 'Cherry');
      const keep = await useChecklistStore.getState().addItem(group.id, 'Keep me');
      if (!apple || !cherry || !keep) throw new Error('expected items to be created');
      useChecklistStore.setState({ activeTopicId: 't1' });

      mockOrchestrateLlmLoop.mockImplementation(async (...args: unknown[]): Promise<{ finalContent: string }> => {
        const onExecuteTool = args[6] as (toolName: string, argsJson: string) => Promise<string>;
        const result = await onExecuteTool(
          'delete_checklist_items',
          JSON.stringify({ itemIds: [apple.id.slice(0, 8), cherry.id.slice(0, 8)] }),
        );
        expect(result).toContain('Success: Deleted 2 item(s)');
        return { finalContent: 'Removed two fruits.' };
      });

      await useChecklistStore.getState().applyLlmEdit('t1', 'Remove the fruits');

      expect(useChecklistStore.getState().items.map((item) => item.id)).toEqual([keep.id]);
      expect(mockItemsDb.map((item) => item.id)).toEqual([keep.id]);
    });
  });

  describe('audit: per-topic generation and editing', () => {
    type ExecuteTool = (name: string, argumentsJson: string, iteration?: number) => Promise<string>;

    beforeEach(() => {
      mockTabsDb.push({ id: 'tab-b', topicId: 't2', name: 'Main', sortOrder: 0 });
      mockTopicActiveTabIds.set('t2', 'tab-b');
    });

    it('saves a generation that finishes after switching away into its own topic', async () => {
      await useChecklistStore.getState().loadChecklist('t1');
      const generationStarted = createDeferred<null>();
      const provider = createDeferred<{ content: string }>();
      mockAskLlm.mockImplementation((): Promise<{ content: string }> => {
        generationStarted.resolve(null);
        return provider.promise;
      });

      const generation = useChecklistStore.getState().generateChecklist('t1', 'Plan topic A');
      await generationStarted.promise;
      await useChecklistStore.getState().loadChecklist('t2');
      provider.resolve({
        content: JSON.stringify({ groups: [{ title: 'Topic A list', items: [{ content: 'Paid-for task' }] }] }),
      });
      await generation;

      expect(mockGroupsDb).toEqual([
        expect.objectContaining({ topicId: 't1', tabId: 'tab-main', title: 'Topic A list' }),
      ]);
      expect(mockItemsDb.map((item) => item.content)).toEqual(['Paid-for task']);
      expect(mockHistoryDb.map(({ topicId, tabId, role }) => ({ topicId, tabId, role }))).toEqual([
        { topicId: 't1', tabId: 'tab-main', role: 'user' },
        { topicId: 't1', tabId: 'tab-main', role: 'assistant' },
      ]);
      const state = useChecklistStore.getState();
      expect(state.activeTopicId).toBe('t2');
      expect(state.groups).toEqual([]);
      expect(state.items).toEqual([]);
      expect(state.history).toEqual([]);
      expect(state.generatingTopicIds).toEqual([]);
    });

    it('keeps another topic usable while a generation runs in the background', async () => {
      await useChecklistStore.getState().loadChecklist('t1');
      const firstStarted = createDeferred<null>();
      const firstProvider = createDeferred<{ content: string }>();
      mockAskLlm.mockImplementationOnce((): Promise<{ content: string }> => {
        firstStarted.resolve(null);
        return firstProvider.promise;
      });
      mockAskLlm.mockResolvedValueOnce({
        content: JSON.stringify({ groups: [{ title: 'Topic B list', items: [{ content: 'B task' }] }] }),
      });

      const generationA = useChecklistStore.getState().generateChecklist('t1', 'Plan topic A');
      await firstStarted.promise;
      await useChecklistStore.getState().loadChecklist('t2');

      expect(useChecklistStore.getState().generatingTopicIds).toEqual(['t1']);
      const extraTab = await useChecklistStore.getState().createTab('t2', 'Extra');
      expect(extraTab).toEqual(expect.objectContaining({ topicId: 't2', name: 'Extra' }));

      await useChecklistStore.getState().generateChecklist('t2', 'Plan topic B');
      expect(mockAskLlm).toHaveBeenCalledTimes(2);
      expect(useChecklistStore.getState().groups.map((group) => group.title)).toEqual(['Topic B list']);
      expect(useChecklistStore.getState().generatingTopicIds).toEqual(['t1']);

      firstProvider.resolve({ content: JSON.stringify({ groups: [{ title: 'Topic A list', items: [] }] }) });
      await generationA;
      expect(mockGroupsDb.map(({ topicId, title }) => ({ topicId, title }))).toEqual([
        { topicId: 't2', title: 'Topic B list' },
        { topicId: 't1', title: 'Topic A list' },
      ]);
      expect(useChecklistStore.getState().groups.map((group) => group.title)).toEqual(['Topic B list']);
      expect(useChecklistStore.getState().generatingTopicIds).toEqual([]);
    });

    it('releases a running edit and its stream when another topic is opened', async () => {
      await useChecklistStore.getState().loadChecklist('t1');
      const streaming = createDeferred<null>();
      const provider = createDeferred<typeof editResult>();
      let lateToken: ((token: string) => void) | undefined;
      let lateToolLog: ((log: string) => void) | undefined;
      mockOrchestrateLlmLoop.mockImplementationOnce((...args: unknown[]): Promise<typeof editResult> => {
        lateToken = args[3] as (token: string) => void;
        lateToolLog = args[7] as (log: string) => void;
        lateToken('Working on A');
        lateToolLog('tool log of A');
        streaming.resolve(null);
        return provider.promise;
      });
      mockOrchestrateLlmLoop.mockResolvedValueOnce({ ...editResult, finalContent: 'Edited B' });

      const editA = useChecklistStore.getState().applyLlmEdit('t1', 'Edit topic A');
      await streaming.promise;
      expect(useChecklistStore.getState().editingTopicId).toBe('t1');
      expect(useChecklistStore.getState().streamingContent).toBe('Working on A');

      await useChecklistStore.getState().loadChecklist('t2');
      lateToken?.(' still streaming');
      lateToolLog?.(' more log');

      const state = useChecklistStore.getState();
      expect(state.editing).toBe(false);
      expect(state.editingTopicId).toBeNull();
      expect(state.streamingContent).toBe('');
      expect(state.toolLog).toBe('');
      expect(state.lastToolLog).toBe('');
      expect(state.lastEditSummary).toBe('');

      await useChecklistStore.getState().applyLlmEdit('t2', 'Edit topic B');
      expect(mockOrchestrateLlmLoop).toHaveBeenCalledTimes(2);
      expect(useChecklistStore.getState().lastEditSummary).toBe('Edited B');

      provider.resolve(editResult);
      await editA;
      expect(useChecklistStore.getState().lastEditSummary).toBe('Edited B');
      expect(useChecklistStore.getState().lastToolLog).toBe('');
    });

    it('clears the previous topic edit summary and tool log when another topic loads', async () => {
      await useChecklistStore.getState().loadChecklist('t1');
      mockOrchestrateLlmLoop.mockImplementation((...args: unknown[]): Promise<typeof editResult> => {
        (args[7] as (log: string) => void)('tool log of A');
        return Promise.resolve({ ...editResult, finalContent: 'Edited A' });
      });
      await useChecklistStore.getState().applyLlmEdit('t1', 'Edit topic A');
      expect(useChecklistStore.getState().lastEditSummary).toBe('Edited A');
      expect(useChecklistStore.getState().lastToolLog).toBe('tool log of A');

      await useChecklistStore.getState().loadChecklist('t2');

      expect(useChecklistStore.getState().lastEditSummary).toBe('');
      expect(useChecklistStore.getState().toolLog).toBe('');
      expect(useChecklistStore.getState().lastToolLog).toBe('');
    });

    it('records a terminal history entry when navigation aborts an edit', async () => {
      await useChecklistStore.getState().loadChecklist('t1');
      const toolDone = createDeferred<null>();
      const navigated = createDeferred<null>();
      mockOrchestrateLlmLoop.mockImplementation(async (...args: unknown[]): Promise<typeof editResult> => {
        const execute = args[6] as ExecuteTool;
        await execute('add_checklist_group', JSON.stringify({ title: 'Committed before leaving' }), 1);
        toolDone.resolve(null);
        await navigated.promise;
        await execute('add_checklist_group', JSON.stringify({ title: 'Too late' }), 2);
        return editResult;
      });

      const edit = useChecklistStore.getState().applyLlmEdit('t1', 'Create groups');
      await toolDone.promise;
      await useChecklistStore.getState().loadChecklist('t2');
      navigated.resolve(null);
      await edit;

      expect(mockGroupsDb.map(({ title }) => title)).toEqual(['Committed before leaving']);
      const topicHistory = mockHistoryDb.filter(({ topicId }) => topicId === 't1');
      expect(topicHistory.map(({ role, tabId }) => ({ role, tabId }))).toEqual([
        { role: 'user', tabId: 'tab-main' },
        { role: 'assistant', tabId: 'tab-main' },
      ]);
      expect(topicHistory[1]?.content).toBe('Edit stopped after 1 successful tool operation(s).');
      expect(mockAddNotification).not.toHaveBeenCalled();
    });
  });

  describe('audit: checklist tool ids and failures', () => {
    type ExecuteTool = (name: string, argumentsJson: string, iteration?: number) => Promise<string>;

    const runTools = async (run: (execute: ExecuteTool) => Promise<void>): Promise<void> => {
      mockOrchestrateLlmLoop.mockImplementation(async (...args: unknown[]): Promise<typeof editResult> => {
        await run(args[6] as ExecuteTool);
        return editResult;
      });
      await useChecklistStore.getState().applyLlmEdit('t1', 'Edit the checklist');
    };

    const seedSingleItem = async (): Promise<{ group: ChecklistGroup; item: ChecklistItem }> => {
      await useChecklistStore.getState().loadChecklist('t1');
      const group = await useChecklistStore.getState().createGroup('t1', 'Tasks');
      if (!group) throw new Error('expected group to be created');
      const item = await useChecklistStore.getState().addItem(group.id, 'Only task');
      if (!item) throw new Error('expected item to be created');
      mockAddNotification.mockClear();
      return { group, item };
    };

    it.each([
      ['an empty id', (_item: ChecklistItem): string => ''],
      ['a one-character prefix', (item: ChecklistItem): string => item.id.slice(0, 1)],
      ['a prefix one character short', (item: ChecklistItem): string => item.id.slice(0, 7)],
    ])('does not delete the only item for %s', async (_label, makeId) => {
      const { item } = await seedSingleItem();
      let result = '';

      await runTools(async (execute) => {
        result = await execute('delete_checklist_items', JSON.stringify({ itemIds: [makeId(item)] }), 1);
      });

      expect(result).toMatch(/^Error: item .*not found/);
      expect(mockItemsDb.map(({ id }) => id)).toEqual([item.id]);
      expect(useChecklistStore.getState().items.map(({ id }) => id)).toEqual([item.id]);
    });

    it('does not resolve empty or one-character ids in the other tools', async () => {
      const { group, item } = await seedSingleItem();
      const results: string[] = [];

      await runTools(async (execute) => {
        results.push(await execute('reorder_checklist_groups', JSON.stringify({ groupId: '', toIndex: 0 }), 1));
        results.push(await execute('reorder_checklist_items', JSON.stringify({ itemId: '', toIndex: 0 }), 2));
        results.push(
          await execute('set_checklist_item_order', JSON.stringify({ groupId: group.id, itemIds: [''] }), 3),
        );
        results.push(
          await execute('update_checklist_item', JSON.stringify({ itemId: item.id.slice(0, 1), checked: true }), 4),
        );
        results.push(await execute('delete_checklist_group', JSON.stringify({ groupId: group.id.slice(0, 1) }), 5));
      });

      expect(results.map((result) => result.split('\n')[0])).toEqual([
        'Error: group not found.',
        'Error: item not found.',
        'Error: item  not found in this group.',
        'Error: item not found.',
        'Error: group not found.',
      ]);
      expect(mockGroupsDb.map(({ id }) => id)).toEqual([group.id]);
      expect(mockItemsDb).toEqual([expect.objectContaining({ id: item.id, checked: false })]);
    });

    it('still resolves the shortened ids the model is shown', async () => {
      const { item } = await seedSingleItem();
      let result = '';

      await runTools(async (execute) => {
        result = await execute('delete_checklist_items', JSON.stringify({ itemIds: [item.id.slice(0, 8)] }), 1);
      });

      expect(result).toContain('Success: Deleted 1 item(s).');
      expect(mockItemsDb).toEqual([]);
    });

    it('warns when one call fails and another call of the same tool succeeds in the same round', async () => {
      const { item } = await seedSingleItem();

      await runTools(async (execute) => {
        await execute('update_checklist_item', JSON.stringify({ itemId: 'ffffffff', checked: true }), 1);
        await execute('update_checklist_item', JSON.stringify({ itemId: item.id.slice(0, 8), checked: true }), 1);
      });

      expect(mockItemsDb[0]?.checked).toBe(true);
      expect(mockAddNotification).toHaveBeenCalledWith(
        'Some checklist changes failed',
        'update_checklist_item: item not found.',
        'warning',
      );
    });

    it('does not warn when the model retries a failed call in a later round and succeeds', async () => {
      const { item } = await seedSingleItem();

      await runTools(async (execute) => {
        await execute('update_checklist_item', JSON.stringify({ itemId: 'ffffffff', checked: true }), 1);
        await execute('update_checklist_item', JSON.stringify({ itemId: item.id.slice(0, 8), checked: true }), 2);
      });

      expect(mockAddNotification).not.toHaveBeenCalled();
    });

    it('treats an unknown tool as a failure, not a completed change', async () => {
      await seedSingleItem();
      let result = '';

      await runTools(async (execute) => {
        result = await execute('archive_checklist', '{}', 1);
      });

      expect(result).toMatch(/^Error: /);
      expect(mockAddNotification).toHaveBeenCalledWith(
        'Some checklist changes failed',
        expect.stringContaining('archive_checklist'),
        'warning',
      );
    });

    it('reports a failed tool call as a flag instead of leaving it to the log text', async () => {
      const { item } = await seedSingleItem();

      mockOrchestrateLlmLoop.mockImplementation(async (...args: unknown[]): Promise<typeof editResult> => {
        const execute = args[6] as ExecuteTool;
        const result = await execute(
          'update_checklist_item',
          JSON.stringify({ itemId: item.id.slice(0, 8), content: 'Handle Error: timeout' }),
          1,
        );
        (args[7] as (log: string) => void)(result);
        return editResult;
      });
      await useChecklistStore.getState().applyLlmEdit('t1', 'Rename the task');

      expect(useChecklistStore.getState().lastToolLog).toContain('Handle Error: timeout');
      expect(useChecklistStore.getState().toolCallFailed).toBe(false);

      await runTools(async (execute) => {
        await execute('update_checklist_item', JSON.stringify({ itemId: 'ffffffff', checked: true }), 1);
      });

      expect(useChecklistStore.getState().toolCallFailed).toBe(true);
    });
  });
});
