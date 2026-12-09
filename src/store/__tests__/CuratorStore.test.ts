import 'fake-indexeddb/auto';

if (typeof globalThis.structuredClone !== 'function') {
  globalThis.structuredClone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
}
import { athenaDb, LearningCycle, LearningDay } from '../../database/AthenaDb';
import { generatePartOnce, useCuratorStore } from '../CuratorStore';

function createCycle(id: string, topicId: string): LearningCycle {
  return { id, topicId, topicName: `Course ${id}`, hook: '', weekStart: '2026-01-01T00:00:00.000Z', phase: 'active' };
}

function createPart(cycleId: string, dayNumber: number, overrides: Partial<LearningDay> = {}): LearningDay {
  return {
    id: `${cycleId}-part-${dayNumber}`,
    cycleId,
    dayNumber,
    subTopic: `Part ${dayNumber}`,
    hook: '',
    opener: '',
    summary: '',
    links: [],
    bridge: '',
    keyTakeaway: '',
    hookArchetype: 'question',
    estimatedReadingMinutes: 0,
    reflectionQuestions: [],
    isCompleted: false,
    ...overrides,
  };
}

type PlanPart = Parameters<ReturnType<typeof useCuratorStore.getState>['saveCourseParts']>[1][number];

function toPlanPart(part: LearningDay, overrides: Partial<PlanPart> = {}): PlanPart {
  return {
    partNumber: part.dayNumber,
    subTopic: part.subTopic,
    hook: part.hook,
    opener: part.opener,
    summary: part.summary,
    links: part.links,
    bridge: part.bridge,
    keyTakeaway: part.keyTakeaway,
    hookArchetype: part.hookArchetype,
    estimatedReadingMinutes: part.estimatedReadingMinutes,
    reflectionQuestions: part.reflectionQuestions,
    isCompleted: part.isCompleted,
    ...overrides,
  };
}

async function partsInDb(cycleId: string): Promise<LearningDay[]> {
  return athenaDb.learningDays.where('cycleId').equals(cycleId).sortBy('dayNumber');
}

async function seedTwoCourses(): Promise<void> {
  await athenaDb.learningCycles.bulkAdd([createCycle('cycle-a', 'topic-a'), createCycle('cycle-b', 'topic-b')]);
  await athenaDb.learningDays.bulkAdd([
    createPart('cycle-a', 1, { summary: 'A1 body', isCompleted: true }),
    createPart('cycle-a', 2),
    createPart('cycle-a', 3),
    createPart('cycle-b', 1, { summary: 'B1 body' }),
    createPart('cycle-b', 2),
  ]);
}

beforeEach(async () => {
  await athenaDb.learningCycles.clear();
  await athenaDb.learningDays.clear();
  useCuratorStore.setState({ cycles: [], days: [], loading: false });
});

afterEach(() => {
  jest.restoreAllMocks();
});

afterAll(async () => {
  athenaDb.close();
  await new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase(athenaDb.name);
    request.onsuccess = (): void => resolve();
    request.onerror = (): void => resolve();
    request.onblocked = (): void => resolve();
  });
});

describe('CuratorStore – a generated part is saved without the loaded course list', () => {
  it('saveCourseParts refuses an empty list and leaves the course rows alone', async () => {
    await seedTwoCourses();
    await useCuratorStore.getState().loadCyclesForTopic('topic-a');
    // The user opens another course while part 2 of course A is generating.
    await useCuratorStore.getState().loadCyclesForTopic('topic-b');
    // This is what the view computed from store state once the LLM call returned.
    const staleParts = useCuratorStore.getState().getPartsForCycle('cycle-a');
    expect(staleParts).toEqual([]);

    await expect(
      useCuratorStore.getState().saveCourseParts(
        'cycle-a',
        staleParts.map((part) => toPlanPart(part)),
      ),
    ).rejects.toThrow(/empty/i);

    expect((await partsInDb('cycle-a')).map((part) => part.id)).toEqual([
      'cycle-a-part-1',
      'cycle-a-part-2',
      'cycle-a-part-3',
    ]);
  });

  it('updateCoursePart writes one part of a course that is no longer loaded', async () => {
    await seedTwoCourses();
    await useCuratorStore.getState().loadCyclesForTopic('topic-a');
    const before = await partsInDb('cycle-a');
    await useCuratorStore.getState().loadCyclesForTopic('topic-b');

    const saved = await useCuratorStore
      .getState()
      .updateCoursePart('cycle-a', 2, { summary: 'Generated body', hook: 'Generated hook' });

    expect(saved).toBe(true);
    expect(await partsInDb('cycle-a')).toEqual([
      before[0],
      { ...before[1], summary: 'Generated body', hook: 'Generated hook' },
      before[2],
    ]);
    // Course B stays the one on screen; course A's rows are not mixed into it.
    expect(
      useCuratorStore
        .getState()
        .days.map((part) => part.id)
        .sort(),
    ).toEqual(['cycle-b-part-1', 'cycle-b-part-2']);
  });

  it('updateCoursePart updates the loaded course in store state and keeps the row id', async () => {
    await seedTwoCourses();
    await useCuratorStore.getState().loadCyclesForTopic('topic-a');

    await useCuratorStore.getState().updateCoursePart('cycle-a', 2, { summary: 'Generated body' });

    const parts = useCuratorStore.getState().getPartsForCycle('cycle-a');
    expect(parts.map((part) => part.id)).toEqual(['cycle-a-part-1', 'cycle-a-part-2', 'cycle-a-part-3']);
    expect(parts[1].summary).toBe('Generated body');
    expect(parts[0].isCompleted).toBe(true);
  });

  it('updateCoursePart reports false when the part does not exist', async () => {
    await seedTwoCourses();

    const saved = await useCuratorStore.getState().updateCoursePart('cycle-a', 9, { summary: 'Nowhere' });

    expect(saved).toBe(false);
    expect(await athenaDb.learningDays.count()).toBe(5);
  });
});

describe('CuratorStore – part ids are stable across saves', () => {
  it('saveCourseParts reuses the row id of each part number', async () => {
    await athenaDb.learningCycles.add(createCycle('cycle-a', 'topic-a'));
    const plan = [1, 2, 3].map((n) => toPlanPart(createPart('cycle-a', n)));
    await useCuratorStore.getState().saveCourseParts('cycle-a', plan);
    const firstIds = (await partsInDb('cycle-a')).map((part) => part.id);

    await useCuratorStore
      .getState()
      .saveCourseParts('cycle-a', [plan[0], { ...plan[1], summary: 'Changed body' }, plan[2]]);

    const after = await partsInDb('cycle-a');
    expect(after.map((part) => part.id)).toEqual(firstIds);
    expect(after[1].summary).toBe('Changed body');
    expect(
      useCuratorStore
        .getState()
        .getPartsForCycle('cycle-a')
        .map((part) => part.id),
    ).toEqual(firstIds);
  });

  it('saveCourseParts drops parts that are no longer in the plan', async () => {
    await athenaDb.learningCycles.add(createCycle('cycle-a', 'topic-a'));
    const plan = [1, 2, 3].map((n) => toPlanPart(createPart('cycle-a', n)));
    await useCuratorStore.getState().saveCourseParts('cycle-a', plan);
    const firstIds = (await partsInDb('cycle-a')).map((part) => part.id);

    await useCuratorStore.getState().saveCourseParts('cycle-a', plan.slice(0, 2));

    expect((await partsInDb('cycle-a')).map((part) => part.id)).toEqual(firstIds.slice(0, 2));
  });
});

describe('CuratorStore – completeCoursePart', () => {
  it('completes the part by course and part number, whatever is loaded', async () => {
    await seedTwoCourses();
    await useCuratorStore.getState().loadCyclesForTopic('topic-b');

    await useCuratorStore.getState().completeCoursePart('cycle-a', 2);

    expect((await partsInDb('cycle-a')).map((part) => part.isCompleted)).toEqual([true, true, false]);
    expect((await partsInDb('cycle-b')).map((part) => part.isCompleted)).toEqual([false, false]);
  });

  it('marks the part complete in store state when its course is loaded', async () => {
    await seedTwoCourses();
    await useCuratorStore.getState().loadCyclesForTopic('topic-a');

    await useCuratorStore.getState().completeCoursePart('cycle-a', 2);

    expect(
      useCuratorStore
        .getState()
        .getPartsForCycle('cycle-a')
        .map((part) => part.isCompleted),
    ).toEqual([true, true, false]);
  });
});

describe('CuratorStore – loadCyclesForTopic ignores stale loads', () => {
  it('keeps the latest topic when an earlier load resolves last', async () => {
    await seedTwoCourses();
    let releaseA: () => void = (): void => undefined;
    const gateA = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    const realWhere = athenaDb.learningCycles.where.bind(athenaDb.learningCycles);
    const whereSpy = jest.spyOn(athenaDb.learningCycles, 'where') as unknown as jest.SpyInstance<unknown, [string]>;
    whereSpy.mockImplementationOnce((index: string) => ({
      equals: (value: string): { toArray: () => Promise<LearningCycle[]> } => ({
        toArray: async (): Promise<LearningCycle[]> => {
          const rows = await realWhere(index).equals(value).toArray();
          await gateA;
          return rows;
        },
      }),
    }));

    const loadA = useCuratorStore.getState().loadCyclesForTopic('topic-a');
    await useCuratorStore.getState().loadCyclesForTopic('topic-b');
    expect(useCuratorStore.getState().cycles.map((cycle) => cycle.id)).toEqual(['cycle-b']);

    releaseA();
    await loadA;

    expect(useCuratorStore.getState().cycles.map((cycle) => cycle.id)).toEqual(['cycle-b']);
    expect(
      useCuratorStore
        .getState()
        .days.map((part) => part.cycleId)
        .every((cycleId) => cycleId === 'cycle-b'),
    ).toBe(true);
    expect(useCuratorStore.getState().loading).toBe(false);
  });
});

describe('CuratorStore – generatePartOnce', () => {
  it('runs one generation per course part and shares its result with later callers', async () => {
    let finish: (saved: boolean) => void = (): void => undefined;
    const run = jest.fn(
      (): Promise<boolean> =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    );

    const first = generatePartOnce('cycle-a', 2, run);
    const second = generatePartOnce('cycle-a', 2, run);
    const otherPart = generatePartOnce('cycle-a', 3, (): Promise<boolean> => Promise.resolve(false));

    expect(run).toHaveBeenCalledTimes(1);
    finish(true);
    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(true);
    await expect(otherPart).resolves.toBe(false);

    // Once it has settled, the same part can be generated again (retry after a failure).
    const third = generatePartOnce('cycle-a', 2, run);
    expect(run).toHaveBeenCalledTimes(2);
    finish(false);
    await expect(third).resolves.toBe(false);
  });

  it('forgets a generation that rejected', async () => {
    const failing = jest.fn((): Promise<boolean> => Promise.reject(new Error('boom')));
    await expect(generatePartOnce('cycle-a', 4, failing)).rejects.toThrow('boom');

    await expect(generatePartOnce('cycle-a', 4, (): Promise<boolean> => Promise.resolve(true))).resolves.toBe(true);
  });
});
