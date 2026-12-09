import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { ThemeProvider } from '@mui/material/styles';
import theme from '../theme';
import { renderWithTheme, createMessage, createTopic, createUserChatModel } from '../testUtils';
import type { LearningCycle, LearningDay } from '../database/AthenaDb';
import type { LlmResult } from '../services/llmService';
import { LEARNING_SECTIONS } from '../constants';
import { askLlmStream } from '../services/llmService';
import CuratorView from './CuratorView';

const mockModel = createUserChatModel();
const mockChatState = { sending: false, sendMessageStream: jest.fn() };
const mockTopicState = { renameTopic: jest.fn(), updateTopicTimestamp: jest.fn() };
const mockCycle: LearningCycle = {
  id: 'course-1',
  topicId: 'topic-1',
  topicName: 'A course',
  hook: '',
  weekStart: '2026-01-01',
  phase: 'active',
  priorKnowledgeLevel: 'advanced',
};
const mockParts: LearningDay[] = [1, 2].map((dayNumber) => ({
  id: `part-${dayNumber}`,
  cycleId: mockCycle.id,
  dayNumber,
  subTopic: `Part ${dayNumber}`,
  hook: '',
  opener: '',
  summary: dayNumber === 1 ? 'Existing course material.' : '',
  links: [],
  bridge: '',
  keyTakeaway: '',
  hookArchetype: 'everyday',
  estimatedReadingMinutes: 1,
  reflectionQuestions: [],
  isCompleted: false,
}));
let mockActiveCycle: LearningCycle | undefined = mockCycle;
let mockActiveParts: LearningDay[] = mockParts;
const mockSaveCourseParts = jest.fn().mockResolvedValue(undefined);
const mockUpdateCoursePart = jest
  .fn<Promise<boolean>, [string, number, Partial<LearningDay>]>()
  .mockResolvedValue(true);
const mockCompleteCoursePart = jest.fn<Promise<boolean>, [string, number]>().mockResolvedValue(true);
const mockAddOperationUsage = jest.fn<Promise<string>, [unknown]>().mockResolvedValue('operation-1');
const mockCuratorState = {
  loading: false,
  cycles: [mockCycle],
  loadCyclesForTopic: jest.fn().mockResolvedValue(undefined),
  getActiveCycle: (): LearningCycle | undefined => mockActiveCycle,
  getPartsForCycle: (): LearningDay[] => mockActiveParts,
  completePart: jest.fn().mockResolvedValue(undefined),
  completeCoursePart: mockCompleteCoursePart,
  createCycle: jest.fn(),
  saveCourseParts: mockSaveCourseParts,
  updateCoursePart: mockUpdateCoursePart,
  updateCyclePhase: jest.fn().mockResolvedValue(undefined),
  incrementCategoryCount: jest.fn(),
  getCategoryCounts: jest.fn().mockResolvedValue({}),
  addPickedQuestion: jest.fn(),
  getPickedQuestions: jest.fn().mockResolvedValue({}),
  getPastRatingsForContext: jest.fn().mockResolvedValue({ ratingsContext: '', completedCourseNames: '' }),
};

jest.mock('../store/CuratorStore', () => ({
  useCuratorStore: Object.assign(() => mockCuratorState, { getState: () => mockCuratorState }),
  generatePartOnce:
    jest.requireActual<typeof import('../store/CuratorStore')>('../store/CuratorStore').generatePartOnce,
}));
jest.mock('../store/ChatStore', () => ({
  useChatStore: (): typeof mockChatState => mockChatState,
}));
jest.mock('../store/TopicStore', () => ({
  useTopicStore: { getState: (): typeof mockTopicState => mockTopicState },
}));
jest.mock('../database/AthenaDb', () => ({
  athenaDb: {
    userSettings: {
      get: (): Promise<undefined> => Promise.resolve(undefined),
      put: (): Promise<string> => Promise.resolve('partGenTimings'),
    },
    llmOperationUsages: { add: (record: unknown): Promise<string> => mockAddOperationUsage(record) },
  },
}));
jest.mock('../services/analyticsRollupService', () => ({ idleDeferredRollup: jest.fn() }));
jest.mock('../services/llmService', () => ({ askLlmStream: jest.fn() }));
jest.mock('./ModelSelector', () => ({
  __esModule: true,
  default: (): null => null,
  getDefaultModel: (): typeof mockModel => mockModel,
  getQuestionGenModel: (): typeof mockModel => mockModel,
  calculateCostUSD: jest.fn((): number => 0),
  getProviderFormatForModel: jest.fn((): string => 'openai'),
  getRecordedPeakMultiplier: jest.fn((): undefined => undefined),
}));
jest.mock('./MessageBubble', () => (): null => null);
jest.mock('./MarkdownWithCode', () => (): null => null);
jest.mock('./TypingIndicator', () => (): null => null);

describe('Curator part generation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockActiveCycle = mockCycle;
    mockActiveParts = mockParts;
    mockUpdateCoursePart.mockResolvedValue(true);
    mockCuratorState.getCategoryCounts.mockResolvedValue({});
    mockCuratorState.loadCyclesForTopic.mockResolvedValue(undefined);
    mockCuratorState.completePart.mockResolvedValue(undefined);
    mockCuratorState.updateCyclePhase.mockResolvedValue(undefined);
    mockSaveCourseParts.mockResolvedValue(undefined);
    jest.mocked(askLlmStream).mockResolvedValue({
      content: JSON.stringify({ title: 'Part 2', body: 'New course material.', keyTakeaway: '**The answer.**' }),
      rawContent: '',
      promptTokens: 1,
      completionTokens: 1,
      searchCount: 0,
    });
  });

  it.each(['beginner', 'advanced', undefined] as const)(
    'passes the saved knowledge level (%s) when generating the next part',
    async (level) => {
      mockCycle.priorKnowledgeLevel = level;
      renderWithTheme(
        <CuratorView
          topic={createTopic({ id: 'topic-1', mode: 'curator' })}
          messages={[]}
        />,
      );

      fireEvent.click(screen.getByText('Continue to Part 2'));

      await waitFor(() => expect(mockUpdateCoursePart).toHaveBeenCalled());
      expect(mockAddOperationUsage).toHaveBeenCalledWith(
        expect.objectContaining({
          topicId: 'topic-1',
          operationType: 'curator_course',
          failed: false,
        }),
      );
      const messages = jest.mocked(askLlmStream).mock.calls[0][2];
      const userMessage = messages.find((message) => message.role === 'user');
      expect(userMessage?.content).toEqual(
        expect.stringContaining(`Learner's prior knowledge: ${level ?? 'intermediate'}`),
      );
    },
  );
});

function partResult(body: string): LlmResult {
  return {
    content: JSON.stringify({ title: 'Generated', body, keyTakeaway: '**The answer.**' }),
    rawContent: '',
    promptTokens: 1,
    completionTokens: 1,
    searchCount: 0,
  };
}

function questionResult(question: string): LlmResult {
  return {
    content: JSON.stringify({ question, context: '', difficulty: 2 }),
    rawContent: '',
    promptTokens: 1,
    completionTokens: 1,
    searchCount: 0,
  };
}

interface Deferred {
  promise: Promise<LlmResult>;
  resolve: (result: LlmResult) => void;
  reject: (err: Error) => void;
}

function deferredResult(): Deferred {
  let resolve: (result: LlmResult) => void = (): void => undefined;
  let reject: (err: Error) => void = (): void => undefined;
  const promise = new Promise<LlmResult>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function coursePart(dayNumber: number, overrides: Partial<LearningDay> = {}): LearningDay {
  return { ...mockParts[0], id: `part-${dayNumber}`, dayNumber, subTopic: `Part ${dayNumber}`, ...overrides };
}

const curatorTopic = createTopic({ id: 'topic-1', mode: 'curator' });

function userPromptOfCall(callIndex: number): string {
  const messages = jest.mocked(askLlmStream).mock.calls[callIndex][2];
  const content = messages.find((message) => message.role === 'user')?.content;
  return typeof content === 'string' ? content : '';
}

describe('Curator part generation – saving and completing', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCycle.priorKnowledgeLevel = 'intermediate';
    mockActiveCycle = mockCycle;
    mockActiveParts = mockParts;
    mockCuratorState.cycles = [mockCycle];
    mockCuratorState.getCategoryCounts.mockResolvedValue({});
    mockCuratorState.getPickedQuestions.mockResolvedValue({});
    mockCuratorState.getPastRatingsForContext.mockResolvedValue({ ratingsContext: '', completedCourseNames: '' });
    mockCuratorState.loadCyclesForTopic.mockResolvedValue(undefined);
    mockCuratorState.completePart.mockResolvedValue(undefined);
    mockCuratorState.updateCyclePhase.mockResolvedValue(undefined);
    mockSaveCourseParts.mockResolvedValue(undefined);
    mockUpdateCoursePart.mockResolvedValue(true);
    mockCompleteCoursePart.mockResolvedValue(true);
    jest.mocked(askLlmStream).mockReset();
    jest.mocked(askLlmStream).mockResolvedValue(partResult('New course material.'));
  });

  it('saves only the generated part when another topic was loaded during generation', async () => {
    const pending = deferredResult();
    jest.mocked(askLlmStream).mockReturnValueOnce(pending.promise);
    renderWithTheme(
      <CuratorView
        topic={curatorTopic}
        messages={[]}
      />,
    );

    fireEvent.click(screen.getByText('Continue to Part 2'));
    await waitFor(() => expect(askLlmStream).toHaveBeenCalledTimes(1));
    // loadCyclesForTopic for another topic replaced the store's parts meanwhile.
    mockActiveParts = [];
    await act(async () => {
      pending.resolve(partResult('New course material.'));
      await pending.promise;
    });

    await waitFor(() =>
      expect(mockUpdateCoursePart).toHaveBeenCalledWith(
        'course-1',
        2,
        expect.objectContaining({ summary: 'New course material.' }),
      ),
    );
    expect(mockSaveCourseParts).not.toHaveBeenCalled();
  });

  it('completes a part generated on Continue by course and part number', async () => {
    mockActiveParts = [
      coursePart(1, { summary: 'Done.', isCompleted: true }),
      coursePart(2, { summary: '' }),
      coursePart(3, { summary: 'Ready.' }),
    ];
    renderWithTheme(
      <CuratorView
        topic={curatorTopic}
        messages={[]}
      />,
    );

    fireEvent.click(screen.getByText('Continue to Part 3'));

    await waitFor(() => expect(mockCompleteCoursePart).toHaveBeenCalledWith('course-1', 2));
    expect(mockUpdateCoursePart).toHaveBeenCalledWith(
      'course-1',
      2,
      expect.objectContaining({ summary: 'New course material.' }),
    );
    expect(mockCuratorState.updateCyclePhase).not.toHaveBeenCalledWith('course-1', 'completed');
  });

  it('does not complete the part or the course when generation fails', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation((): void => undefined);
    mockActiveParts = [coursePart(1, { summary: 'Done.', isCompleted: true }), coursePart(2, { summary: '' })];
    jest.mocked(askLlmStream).mockRejectedValue(new Error('provider down'));
    renderWithTheme(
      <CuratorView
        topic={curatorTopic}
        messages={[]}
      />,
    );

    fireEvent.click(screen.getByText('Finish course'));

    await screen.findByText('Failed to generate part content. Click Continue to retry.');
    expect(errorSpy).toHaveBeenCalledWith('[CuratorView] Failed to generate part', expect.any(Error));
    expect(mockCuratorState.completePart).not.toHaveBeenCalled();
    expect(mockCompleteCoursePart).not.toHaveBeenCalled();
    expect(mockCuratorState.updateCyclePhase).not.toHaveBeenCalled();
    expect(mockTopicState.updateTopicTimestamp).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('does not generate a part again while its silent prefetch is still pending', async () => {
    const prefetch = deferredResult();
    jest.mocked(askLlmStream).mockReturnValueOnce(prefetch.promise);
    mockActiveParts = [
      coursePart(1, { summary: 'One.' }),
      coursePart(2, { summary: 'Two.' }),
      coursePart(3, { summary: '' }),
      coursePart(4, { summary: 'Four.' }),
    ];
    const view = renderWithTheme(
      <CuratorView
        topic={curatorTopic}
        messages={[]}
      />,
    );

    // Part 2 is ready, so Continue only prefetches part 3 in the background.
    fireEvent.click(screen.getByText('Continue to Part 2'));
    await waitFor(() => expect(askLlmStream).toHaveBeenCalledTimes(1));
    expect(userPromptOfCall(0)).toContain('Writing part 3 of 4');

    mockActiveParts = [coursePart(1, { summary: 'One.', isCompleted: true }), ...mockActiveParts.slice(1)];
    view.rerender(
      <ThemeProvider theme={theme}>
        <CuratorView
          topic={curatorTopic}
          messages={[]}
        />
      </ThemeProvider>,
    );
    // Continue again before the prefetch of part 3 has returned.
    fireEvent.click(screen.getByText('Continue to Part 3'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(askLlmStream).toHaveBeenCalledTimes(1);

    await act(async () => {
      prefetch.resolve(partResult('Three.'));
      await prefetch.promise;
    });
    await waitFor(() => expect(mockUpdateCoursePart).toHaveBeenCalledTimes(1));
    expect(mockUpdateCoursePart).toHaveBeenCalledWith('course-1', 3, expect.objectContaining({ summary: 'Three.' }));
    expect(askLlmStream).toHaveBeenCalledTimes(1);
  });

  it('rebuilds the outline and question from the stored messages after a reload', async () => {
    const outline = {
      answerSpine: 'Rayleigh scattering favours short wavelengths.',
      courseTitle: 'Why the sky is blue',
      parts: [
        { title: 'Part 1', coreIdea: 'Light is a mix.', newInformation: '', hookArchetype: 'paradox', device: 'story' },
        {
          title: 'Part 2',
          coreIdea: 'Small molecules scatter blue most.',
          newInformation: '',
          hookArchetype: 'myth_bust',
          device: 'real_case',
        },
      ],
    };
    const messages = [
      createMessage({
        id: 'm1',
        topicId: 'topic-1',
        type: 'user',
        content: '[CURATOR]\n\nThe user chose: "Why is the sky "blue"?". Prior knowledge: intermediate.\n\nSTEP 1 …',
      }),
      createMessage({ id: 'm2', topicId: 'topic-1', type: 'assistant', content: JSON.stringify(outline) }),
    ];
    renderWithTheme(
      <CuratorView
        topic={curatorTopic}
        messages={messages}
      />,
    );

    fireEvent.click(screen.getByText('Continue to Part 2'));

    await waitFor(() => expect(askLlmStream).toHaveBeenCalled());
    const prompt = userPromptOfCall(0);
    expect(prompt).toContain('Rayleigh scattering favours short wavelengths.');
    expect(prompt).toContain('(answering "Why is the sky "blue"?")');
    expect(prompt).toContain("This part's single core idea: Small molecules scatter blue most.");
    expect(prompt).toContain('Your device for this part: "real_case"');
  });
});

describe('Curator question suggestions', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(askLlmStream).mockReset();
    mockActiveCycle = undefined;
    mockActiveParts = [];
    mockCuratorState.cycles = [];
    mockCuratorState.getCategoryCounts.mockResolvedValue({});
    mockCuratorState.getPickedQuestions.mockResolvedValue({});
    mockCuratorState.getPastRatingsForContext.mockResolvedValue({ ratingsContext: '', completedCourseNames: '' });
    mockCuratorState.loadCyclesForTopic.mockResolvedValue(undefined);
  });

  afterEach(() => {
    mockActiveCycle = mockCycle;
    mockActiveParts = mockParts;
    mockCuratorState.cycles = [mockCycle];
  });

  it('a single-card regenerate cannot land in a later "Regenerate all" batch', async () => {
    const ask = jest.mocked(askLlmStream);
    let firstBatch = 0;
    ask.mockImplementation((): Promise<LlmResult> => {
      firstBatch += 1;
      return Promise.resolve(questionResult(`First batch question ${firstBatch}`));
    });
    renderWithTheme(
      <CuratorView
        topic={curatorTopic}
        messages={[]}
      />,
    );

    fireEvent.click(await screen.findByText(LEARNING_SECTIONS[0].categories[0].label));
    await screen.findByText('First batch question 5');

    const single = deferredResult();
    ask.mockImplementation((): Promise<LlmResult> => single.promise);
    fireEvent.click(screen.getAllByTitle('Regenerate this question')[1]);
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(6));
    const singleSignal = ask.mock.calls[5][6];

    // The whole batch is regenerated before the single card has answered.
    ask.mockImplementation((): Promise<LlmResult> => new Promise<LlmResult>(() => undefined));
    fireEvent.click(screen.getByLabelText('Regenerate all questions'));
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(11));
    expect(singleSignal?.aborted).toBe(true);

    await act(async () => {
      single.resolve(questionResult('Stale single-card question'));
      await single.promise;
    });

    expect(screen.queryByText('Stale single-card question')).not.toBeInTheDocument();
    expect(screen.getAllByText('Generating...')).toHaveLength(5);
  });
});
