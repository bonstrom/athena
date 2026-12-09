import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useNavigate } from 'react-router-dom';
import type { Message, Topic } from '../database/AthenaDb';
import { athenaDb } from '../database/AthenaDb';
import { useUiStore } from '../store/UiStore';
import { createMessage, createTopic } from '../testUtils';
import { GlobalSearch } from './GlobalSearch';

jest.mock('react-router-dom', () => ({ useNavigate: jest.fn() }));
jest.mock('../store/UiStore', () => ({ useUiStore: jest.fn() }));
jest.mock('../store/ChatStore', () => ({ useChatStore: { getState: jest.fn() } }));
jest.mock('../database/AthenaDb', () => ({
  athenaDb: {
    topics: { toCollection: jest.fn(), bulkGet: jest.fn() },
    messages: { toCollection: jest.fn() },
    learningCycles: { toArray: jest.fn().mockResolvedValue([]), get: jest.fn() },
    learningDays: { toArray: jest.fn().mockResolvedValue([]) },
    checklistGroups: { toArray: jest.fn().mockResolvedValue([]) },
    checklistItems: { toArray: jest.fn().mockResolvedValue([]) },
  },
}));

const topics = [
  createTopic({ id: 'legacy', name: 'Needle legacy' }),
  createTopic({ id: 'chat', name: 'Needle chat', mode: 'topic' }),
  createTopic({ id: 'checklist', name: 'Needle checklist', mode: 'checklist' }),
  createTopic({ id: 'course', name: 'Needle course', mode: 'curator' }),
  createTopic({ id: 'debate', name: 'Needle debate', mode: 'debate' }),
  createTopic({ id: 'deleted', name: 'Needle deleted', isDeleted: true }),
];
const messages = topics.map((topic) =>
  createMessage({
    id: `message-${topic.id}`,
    topicId: topic.id,
    content: 'needle in message',
  }),
);
const mockDb = athenaDb as unknown as {
  topics: { toCollection: jest.Mock; bulkGet: jest.Mock };
  messages: { toCollection: jest.Mock };
  learningCycles: { toArray: jest.Mock };
  learningDays: { toArray: jest.Mock };
  checklistGroups: { toArray: jest.Mock };
  checklistItems: { toArray: jest.Mock };
};
const mockUiStore = useUiStore as unknown as jest.Mock;

describe('GlobalSearch mode filtering', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.mocked(useNavigate).mockReturnValue(jest.fn());
    mockDb.topics.toCollection.mockReturnValue({
      filter: (predicate: (topic: Topic) => boolean) => ({
        toArray: (): Promise<Topic[]> => Promise.resolve(topics.filter(predicate)),
      }),
    });
    mockDb.messages.toCollection.mockReturnValue({
      filter: (predicate: (message: Message) => boolean) => ({
        toArray: (): Promise<Message[]> => Promise.resolve(messages.filter(predicate)),
      }),
    });
    mockDb.topics.bulkGet.mockResolvedValue(topics);
    mockDb.learningCycles.toArray.mockResolvedValue([]);
    mockDb.learningDays.toArray.mockResolvedValue([]);
    mockDb.checklistGroups.toArray.mockResolvedValue([]);
    mockDb.checklistItems.toArray.mockResolvedValue([]);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  it.each(['topics', 'messages'])('excludes other modes from %s search', async (sidebarFilter) => {
    mockUiStore.mockReturnValue({
      isMobile: false,
      closeDrawer: jest.fn(),
      sidebarFilter,
      setSidebarFilter: jest.fn(),
    });
    render(<GlobalSearch />);
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'needle' } });
    act(() => {
      jest.advanceTimersByTime(350);
    });

    await waitFor(() => expect(screen.getByText('Needle legacy')).toBeInTheDocument());
    expect(screen.getByText('Needle chat')).toBeInTheDocument();
    expect(screen.queryByText('Needle checklist')).not.toBeInTheDocument();
    expect(screen.queryByText('Needle course')).not.toBeInTheDocument();
    expect(screen.queryByText('Needle debate')).not.toBeInTheDocument();
    expect(screen.queryByText('Needle deleted')).not.toBeInTheDocument();
  });

  it('keeps checklist and other modes searchable in All', async () => {
    mockUiStore.mockReturnValue({
      isMobile: false,
      closeDrawer: jest.fn(),
      sidebarFilter: 'all',
      setSidebarFilter: jest.fn(),
    });
    render(<GlobalSearch />);
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'needle' } });
    act(() => {
      jest.advanceTimersByTime(350);
    });

    await waitFor(() => expect(screen.getAllByText('Needle checklist').length).toBeGreaterThan(0));
    expect(screen.getAllByText('Needle chat').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Needle course').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Needle debate').length).toBeGreaterThan(0);
  });
});

describe('GlobalSearch index freshness, duplicates and keyboard', () => {
  let liveTopics: Topic[];
  let liveMessages: Message[];
  let setSidebarFilter: jest.Mock;

  function setData(nextTopics: Topic[], nextMessages: Message[]): void {
    liveTopics = nextTopics;
    liveMessages = nextMessages;
  }

  function setMode(sidebarFilter: string): void {
    mockUiStore.mockReturnValue({ isMobile: false, closeDrawer: jest.fn(), sidebarFilter, setSidebarFilter });
  }

  function search(query: string): void {
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: query } });
    act(() => {
      jest.advanceTimersByTime(350);
    });
  }

  beforeEach(() => {
    jest.useFakeTimers();
    setSidebarFilter = jest.fn();
    jest.mocked(useNavigate).mockReturnValue(jest.fn());
    mockDb.topics.toCollection.mockImplementation(() => ({
      filter: (predicate: (topic: Topic) => boolean): { toArray: () => Promise<Topic[]> } => ({
        toArray: (): Promise<Topic[]> => Promise.resolve(liveTopics.filter(predicate)),
      }),
    }));
    mockDb.messages.toCollection.mockImplementation(() => ({
      filter: (predicate: (message: Message) => boolean): { toArray: () => Promise<Message[]> } => ({
        toArray: (): Promise<Message[]> => Promise.resolve(liveMessages.filter(predicate)),
      }),
    }));
    mockDb.topics.bulkGet.mockImplementation(
      (ids: string[]): Promise<(Topic | undefined)[]> =>
        Promise.resolve(ids.map((id) => liveTopics.find((topic) => topic.id === id))),
    );
    mockDb.learningCycles.toArray.mockResolvedValue([]);
    mockDb.learningDays.toArray.mockResolvedValue([]);
    mockDb.checklistGroups.toArray.mockResolvedValue([]);
    mockDb.checklistItems.toArray.mockResolvedValue([]);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  function addFreshAndDeleteOld(): void {
    setData(
      [
        createTopic({ id: 'old', name: 'Needle old', isDeleted: true }),
        createTopic({ id: 'kept', name: 'Needle kept' }),
        createTopic({ id: 'fresh', name: 'Needle fresh' }),
      ],
      [
        createMessage({ id: 'm-old', topicId: 'old', content: 'needle in message' }),
        createMessage({ id: 'm-kept', topicId: 'kept', content: 'needle in message' }),
        createMessage({ id: 'm-fresh', topicId: 'fresh', content: 'needle in message' }),
      ],
    );
  }

  describe.each(['topics', 'messages'])('in %s mode', (mode) => {
    beforeEach(() => {
      setData(
        [createTopic({ id: 'old', name: 'Needle old' }), createTopic({ id: 'kept', name: 'Needle kept' })],
        [
          createMessage({ id: 'm-old', topicId: 'old', content: 'needle in message' }),
          createMessage({ id: 'm-kept', topicId: 'kept', content: 'needle in message' }),
        ],
      );
      setMode(mode);
    });

    it('finds content added since the last search when the search box regains focus', async () => {
      render(<GlobalSearch />);
      search('needle');
      await waitFor(() => expect(screen.getByText('Needle old')).toBeInTheDocument());
      expect(screen.queryByText('Needle fresh')).not.toBeInTheDocument();

      addFreshAndDeleteOld();
      fireEvent.blur(screen.getByLabelText('Search'));
      fireEvent.focus(screen.getByLabelText('Search'));
      search('needl');

      await waitFor(() => expect(screen.getByText('Needle fresh')).toBeInTheDocument());
      expect(screen.getByText('Needle kept')).toBeInTheDocument();
      expect(screen.queryByText('Needle old')).not.toBeInTheDocument();
    });

    it('finds content added since the last search when a new query is typed', async () => {
      render(<GlobalSearch />);
      search('needle');
      await waitFor(() => expect(screen.getByText('Needle old')).toBeInTheDocument());

      addFreshAndDeleteOld();
      search('');
      search('needle');

      await waitFor(() => expect(screen.getByText('Needle fresh')).toBeInTheDocument());
      expect(screen.queryByText('Needle old')).not.toBeInTheDocument();
    });
  });

  it('lists a matching debate message once in All mode, without a duplicate key warning', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    setData(
      [createTopic({ id: 'debate', name: 'Budget debate', mode: 'debate' })],
      [createMessage({ id: 'm-debate', topicId: 'debate', content: 'needle in message' })],
    );
    setMode('all');

    render(<GlobalSearch />);
    search('needle');

    await waitFor(() => expect(screen.getAllByText('Budget debate').length).toBeGreaterThan(0));
    expect(screen.getAllByText('Budget debate')).toHaveLength(1);
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it('lists a debate whose name matches once in All mode', async () => {
    setData([createTopic({ id: 'debate', name: 'Needle debate', mode: 'debate' })], []);
    setMode('all');

    render(<GlobalSearch />);
    search('needle');

    await waitFor(() => expect(screen.getAllByText('Needle debate').length).toBeGreaterThan(0));
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });

  it('lets Tab leave the search box instead of cycling the mode', () => {
    setData([], []);
    setMode('all');
    render(<GlobalSearch />);

    const notPrevented = fireEvent.keyDown(screen.getByLabelText('Search'), { key: 'Tab' });

    expect(notPrevented).toBe(true);
    expect(setSidebarFilter).not.toHaveBeenCalled();
  });

  it('still cycles the mode from the mode button', () => {
    setData([], []);
    setMode('all');
    render(<GlobalSearch />);

    fireEvent.click(screen.getByText('All'));

    expect(setSidebarFilter).toHaveBeenCalledWith('topics');
  });
});
