import { create } from 'zustand';
import { athenaDb, LearningCycle, LearningDay, CuratorPhase, ReflectionQuestion } from '../database/AthenaDb';

/** The generated fields of a course part; everything except its identity. */
export type CoursePartPatch = Partial<Omit<LearningDay, 'id' | 'cycleId' | 'dayNumber'>>;

const partGenerationsInFlight = new Map<string, Promise<boolean>>();

/**
 * Run at most one generation per course part at a time. A second caller for the
 * same part (for example Continue while the silent prefetch is still pending)
 * gets the first caller's promise instead of starting another LLM request.
 */
export function generatePartOnce(cycleId: string, dayNumber: number, run: () => Promise<boolean>): Promise<boolean> {
  const key = `${cycleId}:${dayNumber}`;
  const pending = partGenerationsInFlight.get(key);
  if (pending) return pending;
  const started = run().finally(() => {
    partGenerationsInFlight.delete(key);
  });
  partGenerationsInFlight.set(key, started);
  return started;
}

// Only the most recent loadCyclesForTopic call may write its result to the store.
let latestLoadRequest = 0;

interface CuratorState {
  cycles: LearningCycle[];
  days: LearningDay[];
  loading: boolean;

  loadCyclesForTopic: (topicId: string) => Promise<void>;
  createCycle: (
    topicId: string,
    topicName: string,
    hook: string,
    priorKnowledgeLevel?: 'beginner' | 'intermediate' | 'advanced',
  ) => Promise<LearningCycle>;
  updateCyclePhase: (cycleId: string, phase: CuratorPhase) => Promise<void>;
  updateCyclePriorKnowledge: (cycleId: string, level: 'beginner' | 'intermediate' | 'advanced') => Promise<void>;
  saveCourseParts: (
    cycleId: string,
    planParts: {
      partNumber: number;
      subTopic: string;
      hook: string;
      opener: string;
      summary: string;
      links: string[];
      bridge: string;
      keyTakeaway: string;
      hookArchetype: string;
      estimatedReadingMinutes: number;
      reflectionQuestions: ReflectionQuestion[];
      isCompleted?: boolean;
    }[],
  ) => Promise<void>;
  /**
   * Update one part of a course, identified by course and part number. Reads the
   * row from the database, not from store state, so it is safe to call after the
   * view has loaded another topic. Resolves false when the part does not exist.
   */
  updateCoursePart: (cycleId: string, dayNumber: number, patch: CoursePartPatch) => Promise<boolean>;
  completePart: (dayId: string) => Promise<void>;
  completeCoursePart: (cycleId: string, dayNumber: number) => Promise<boolean>;
  rateCycle: (cycleId: string, topicRating: number, contentRating: number, reflections: string) => Promise<void>;
  getActiveCycle: (topicId: string) => LearningCycle | undefined;
  getPartsForCycle: (cycleId: string) => LearningDay[];
  incrementCategoryCount: (categoryId: string) => Promise<void>;
  getCategoryCounts: () => Promise<Record<string, number>>;
  addPickedQuestion: (categoryId: string, question: string) => Promise<void>;
  getPickedQuestions: () => Promise<Record<string, string[]>>;
  getPastRatingsForContext: () => Promise<{ ratingsContext: string; completedCourseNames: string }>;
  getUnfinishedTopicIds: () => Promise<Set<string>>;
}

export const useCuratorStore = create<CuratorState>((set, get) => ({
  cycles: [],
  days: [],
  loading: false,

  loadCyclesForTopic: async (topicId: string): Promise<void> => {
    const request = ++latestLoadRequest;
    set({ loading: true });
    try {
      const cycles = await athenaDb.learningCycles.where('topicId').equals(topicId).toArray();
      const allParts = await athenaDb.learningDays
        .where('cycleId')
        .anyOf(cycles.map((c) => c.id))
        .toArray();

      const toDelete: string[] = [];
      const seen = new Map<string, Set<number>>();
      const deduped: LearningDay[] = [];

      for (const d of allParts) {
        const key = d.cycleId;
        if (!seen.has(key)) seen.set(key, new Set());
        const nums = seen.get(key);
        if (!nums) throw new Error(`Unexpected: set not found for key ${key}`);
        if (nums.has(d.dayNumber)) {
          toDelete.push(d.id);
        } else {
          nums.add(d.dayNumber);
          deduped.push(d);
        }
      }

      if (toDelete.length > 0) {
        console.warn(`[CuratorStore] Deduplicating ${toDelete.length} duplicate part entries`);
        void athenaDb.learningDays.bulkDelete(toDelete);
      }

      if (request !== latestLoadRequest) return;
      set({ cycles, days: deduped, loading: false });
    } catch (err) {
      console.error('[CuratorStore] Failed to load cycles', err);
      if (request !== latestLoadRequest) return;
      set({ loading: false });
    }
  },

  createCycle: async (
    topicId: string,
    topicName: string,
    hook: string,
    priorKnowledgeLevel?: 'beginner' | 'intermediate' | 'advanced',
  ): Promise<LearningCycle> => {
    const cycle: LearningCycle = {
      id: crypto.randomUUID(),
      topicId,
      topicName,
      hook,
      weekStart: new Date().toISOString(),
      phase: 'suggesting',
      priorKnowledgeLevel,
    };
    await athenaDb.learningCycles.add(cycle);
    set((state) => ({ cycles: [cycle, ...state.cycles] }));
    return cycle;
  },

  updateCyclePhase: async (cycleId: string, phase: CuratorPhase): Promise<void> => {
    await athenaDb.learningCycles.update(cycleId, { phase });
    set((state) => ({
      cycles: state.cycles.map((c) => (c.id === cycleId ? { ...c, phase } : c)),
    }));
  },

  updateCyclePriorKnowledge: async (
    cycleId: string,
    level: 'beginner' | 'intermediate' | 'advanced',
  ): Promise<void> => {
    await athenaDb.learningCycles.update(cycleId, { priorKnowledgeLevel: level });
    set((state) => ({
      cycles: state.cycles.map((c) => (c.id === cycleId ? { ...c, priorKnowledgeLevel: level } : c)),
    }));
  },

  saveCourseParts: async (
    cycleId: string,
    planParts: {
      partNumber: number;
      subTopic: string;
      hook: string;
      opener: string;
      summary: string;
      links: string[];
      bridge: string;
      keyTakeaway: string;
      hookArchetype: string;
      estimatedReadingMinutes: number;
      reflectionQuestions: ReflectionQuestion[];
      isCompleted?: boolean;
    }[],
  ): Promise<void> => {
    if (planParts.length === 0) {
      // An empty list here has only ever meant "the caller lost track of the
      // course" (it used to delete every part), never "delete the course".
      throw new Error('Refusing to save an empty part list for a course.');
    }

    const toRow = (d: (typeof planParts)[number], id: string): LearningDay => ({
      id,
      cycleId,
      dayNumber: d.partNumber,
      subTopic: d.subTopic,
      hook: d.hook,
      opener: d.opener,
      summary: d.summary,
      links: d.links,
      bridge: d.bridge,
      keyTakeaway: d.keyTakeaway,
      hookArchetype: d.hookArchetype,
      estimatedReadingMinutes: d.estimatedReadingMinutes,
      reflectionQuestions: d.reflectionQuestions,
      isCompleted: d.isCompleted ?? false,
    });

    const newParts = await athenaDb.transaction('rw', athenaDb.learningDays, async (): Promise<LearningDay[]> => {
      // Keep each part's row id across saves so ids held by the view stay valid.
      const existing = await athenaDb.learningDays.where('cycleId').equals(cycleId).toArray();
      const idByNumber = new Map<number, string>();
      for (const row of existing) {
        if (!idByNumber.has(row.dayNumber)) idByNumber.set(row.dayNumber, row.id);
      }
      const usedIds = new Set<string>();
      const rows = planParts.map((d) => {
        const existingId = idByNumber.get(d.partNumber);
        const id = existingId !== undefined && !usedIds.has(existingId) ? existingId : crypto.randomUUID();
        usedIds.add(id);
        return toRow(d, id);
      });
      const staleIds = existing.map((row) => row.id).filter((id) => !usedIds.has(id));
      if (staleIds.length > 0) await athenaDb.learningDays.bulkDelete(staleIds);
      await athenaDb.learningDays.bulkPut(rows);
      return rows;
    });
    set((state) => ({ days: [...state.days.filter((d) => d.cycleId !== cycleId), ...newParts] }));
  },

  updateCoursePart: async (cycleId: string, dayNumber: number, patch: CoursePartPatch): Promise<boolean> => {
    const updated = await athenaDb.transaction(
      'rw',
      athenaDb.learningDays,
      async (): Promise<LearningDay | undefined> => {
        const rows = await athenaDb.learningDays.where('cycleId').equals(cycleId).toArray();
        const row = rows.find((d) => d.dayNumber === dayNumber);
        if (!row) return undefined;
        const next: LearningDay = { ...row, ...patch, id: row.id, cycleId, dayNumber };
        await athenaDb.learningDays.put(next);
        return next;
      },
    );
    if (!updated) return false;
    // Only touch store state when this part is part of what is loaded.
    set((state) =>
      state.days.some((d) => d.id === updated.id)
        ? { days: state.days.map((d) => (d.id === updated.id ? updated : d)) }
        : state,
    );
    return true;
  },

  completePart: async (dayId: string): Promise<void> => {
    await athenaDb.learningDays.update(dayId, { isCompleted: true });
    set((state) => ({
      days: state.days.map((d) => (d.id === dayId ? { ...d, isCompleted: true } : d)),
    }));
  },

  completeCoursePart: async (cycleId: string, dayNumber: number): Promise<boolean> => {
    return get().updateCoursePart(cycleId, dayNumber, { isCompleted: true });
  },

  rateCycle: async (
    cycleId: string,
    topicRating: number,
    contentRating: number,
    reflections: string,
  ): Promise<void> => {
    const clampedTopic = Math.max(1, Math.min(10, Math.round(topicRating || 0)));
    const clampedContent = Math.max(1, Math.min(10, Math.round(contentRating || 0)));
    await athenaDb.learningCycles.update(cycleId, {
      topicRating: clampedTopic,
      contentRating: clampedContent,
      reflections,
      phase: 'rated',
    });
    set((state) => ({
      cycles: state.cycles.map((c) =>
        c.id === cycleId
          ? { ...c, topicRating: clampedTopic, contentRating: clampedContent, reflections, phase: 'rated' }
          : c,
      ),
    }));
  },

  getActiveCycle: (topicId: string): LearningCycle | undefined => {
    return get().cycles.find((c) => c.topicId === topicId && (c.phase === 'suggesting' || c.phase === 'active'));
  },

  getPartsForCycle: (cycleId: string): LearningDay[] => {
    return get()
      .days.filter((d) => d.cycleId === cycleId)
      .sort((a, b) => a.dayNumber - b.dayNumber);
  },

  incrementCategoryCount: async (categoryId: string): Promise<void> => {
    await athenaDb.transaction('rw', athenaDb.userSettings, async () => {
      const setting = await athenaDb.userSettings.get('learningCategoryCounts');
      const counts: Record<string, number> =
        setting && typeof setting.value === 'object' && setting.value !== null
          ? (setting.value as Record<string, number>)
          : {};
      counts[categoryId] = (counts[categoryId] || 0) + 1;
      await athenaDb.userSettings.put({ id: 'learningCategoryCounts', value: counts });
    });
  },

  getCategoryCounts: async (): Promise<Record<string, number>> => {
    const setting = await athenaDb.userSettings.get('learningCategoryCounts');
    if (setting && typeof setting.value === 'object' && setting.value !== null) {
      return setting.value as Record<string, number>;
    }
    return {};
  },

  addPickedQuestion: async (categoryId: string, question: string): Promise<void> => {
    const questions = await get().getPickedQuestions();

    const list = questions[categoryId] ?? [];
    if (!list.includes(question)) {
      list.push(question);
      questions[categoryId] = list;
      await athenaDb.userSettings.put({ id: 'learningPickedQuestions', value: questions });
    }
  },

  getPickedQuestions: async (): Promise<Record<string, string[]>> => {
    const setting = await athenaDb.userSettings.get('learningPickedQuestions');
    if (setting && typeof setting.value === 'object' && setting.value !== null) {
      return setting.value as Record<string, string[]>;
    }
    return {};
  },

  getPastRatingsForContext: async (): Promise<{ ratingsContext: string; completedCourseNames: string }> => {
    const allParts = await athenaDb.learningDays.toArray();
    const allCycles = await athenaDb.learningCycles.toArray();
    const rated = allCycles.filter((c) => c.topicRating !== undefined || c.contentRating !== undefined);

    const completedCourses: string[] = [];
    for (const cycle of allCycles) {
      const cycleDays = allParts.filter((d) => d.cycleId === cycle.id);
      if (cycleDays.length > 0 && cycleDays.every((d) => d.isCompleted)) {
        completedCourses.push(cycle.topicName);
      }
    }

    if (rated.length === 0) {
      return {
        ratingsContext: 'No past ratings yet. Go broad and varied with your topic suggestions.',
        completedCourseNames:
          completedCourses.length > 0 ? `Courses the user has completed: ${completedCourses.join(', ')}` : '',
      };
    }

    const lines: string[] = [];
    lines.push('## Past Learning Topics & Ratings\n');

    const sorted = rated.sort((a, b) => new Date(b.weekStart).getTime() - new Date(a.weekStart).getTime());
    for (const cycle of sorted) {
      const cycleDays = allParts.filter((d) => d.cycleId === cycle.id);
      const completedParts = cycleDays.filter((d) => d.isCompleted).length;
      const daySubtopics = cycleDays
        .sort((a, b) => a.dayNumber - b.dayNumber)
        .map((d) => (d.isCompleted ? `✓ ${d.subTopic}` : `○ ${d.subTopic}`))
        .join(', ');

      lines.push(
        `- **${cycle.topicName}** (${cycle.weekStart.slice(0, 10)}) — Topic: ${cycle.topicRating ?? '-'}/10, Content: ${cycle.contentRating ?? '-'}/10 — ${completedParts}/${cycleDays.length} parts completed`,
      );
      if (cycleDays.length > 0) {
        lines.push(`  Parts: ${daySubtopics}`);
      }
      if (cycle.reflections) {
        lines.push(`  Feedback: ${cycle.reflections}`);
      }
    }

    lines.push(
      '\nUse these ratings to steer future suggestions: prefer topics and styles similar to highly-rated ones, avoid what scored low.',
    );
    const completedCourseNames =
      completedCourses.length > 0
        ? `Courses the user has completed (you can make callbacks to these): ${completedCourses.join(', ')}`
        : '';
    return { ratingsContext: lines.join('\n'), completedCourseNames };
  },

  getUnfinishedTopicIds: async (): Promise<Set<string>> => {
    const allCycles = await athenaDb.learningCycles.where('phase').anyOf(['active', 'suggesting']).toArray();

    if (allCycles.length === 0) return new Set();

    const allParts = await athenaDb.learningDays.toArray();
    const unfinishedIds = new Set<string>();

    for (const cycle of allCycles) {
      const cycleDays = allParts.filter((d) => d.cycleId === cycle.id);
      if (cycleDays.some((d) => !d.isCompleted)) {
        unfinishedIds.add(cycle.topicId);
      }
    }

    return unfinishedIds;
  },
}));

export type { CuratorState };
