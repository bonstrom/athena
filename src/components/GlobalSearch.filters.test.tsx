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
