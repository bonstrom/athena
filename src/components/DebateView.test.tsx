import React from 'react';
import { screen, fireEvent } from '@testing-library/react';
import { ThemeProvider } from '@mui/material/styles';
import theme from '../theme';
import DebateView from './DebateView';
import { createMessage, createTopic, renderWithTheme } from '../testUtils';
import { useDebateStore } from '../store/DebateStore';
import { useAuthStore } from '../store/AuthStore';
import { Message, Topic } from '../database/AthenaDb';

interface DebateStoreSlice {
  debateModelA: unknown;
  debateModelB: unknown;
  debateSending: boolean;
  debateTopicId: string | null;
  modelAActive: boolean;
  modelBActive: boolean;
  currentPhase: string;
  streamingContentA: string;
  streamingContentB: string;
  streamingConsensus: string;
  initDebateModels: (topicId: string) => void;
  sendDebateRound: (content: string, topicId: string) => Promise<void>;
  continueDebate: (topicId: string) => Promise<void>;
  stopDebate: () => void;
  setDebateModelA: (model: unknown, topicId: string) => void;
  setDebateModelB: (model: unknown, topicId: string) => void;
}

const mockDebateStore: DebateStoreSlice = {
  debateModelA: { id: 'model-a', label: 'Model A', apiModelId: 'model-a-api' },
  debateModelB: { id: 'model-b', label: 'Model B', apiModelId: 'model-b-api' },
  debateSending: false,
  // The fixtures' topic; only read while a round is running.
  debateTopicId: 'topic-1',
  modelAActive: false,
  modelBActive: false,
  currentPhase: 'idle',
  streamingContentA: '',
  streamingContentB: '',
  streamingConsensus: '',
  initDebateModels: jest.fn(),
  sendDebateRound: jest.fn((): Promise<void> => Promise.resolve()),
  continueDebate: jest.fn((): Promise<void> => Promise.resolve()),
  stopDebate: jest.fn(),
  setDebateModelA: jest.fn(),
  setDebateModelB: jest.fn(),
};

jest.mock('./ModelSelector', () => ({
  __esModule: true,
  default: ({ selectedModel }: { selectedModel: { label: string } }): React.ReactElement => (
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    <div data-testid="model-selector">{selectedModel ? selectedModel.label : 'No model'}</div>
  ),
}));

jest.mock('./MessageBubble', () => ({
  __esModule: true,
  default: ({ message }: { message: Message }): React.ReactElement => (
    <div data-testid={`message-bubble-${message.id}`}>{message.content}</div>
  ),
}));

jest.mock('./DebateComposer', () => ({
  __esModule: true,
  default: ({
    sending,
    canContinue,
    onSend,
    onStop,
    onContinue,
  }: {
    sending: boolean;
    canContinue: boolean;
    onSend: (content: string) => void;
    onStop: () => void;
    onContinue: () => void;
  }): React.ReactElement => (
    <div data-testid="debate-composer">
      <textarea
        id="athena-debate-input"
        aria-label="Debate question"
      />
      <button
        data-testid="composer-send"
        onClick={(): void => onSend('test question')}
        disabled={sending}>
        Send
      </button>
      <button
        data-testid="composer-stop"
        onClick={onStop}>
        Stop
      </button>
      {canContinue && (
        <button
          data-testid="composer-continue"
          onClick={onContinue}>
          Continue
        </button>
      )}
    </div>
  ),
}));

jest.mock('./MarkdownWithCode', () => ({
  __esModule: true,
  default: ({ children }: { children: string }): React.ReactElement => (
    <div data-testid="markdown-content">{children}</div>
  ),
}));

jest.mock('./TypingIndicator', () => ({
  __esModule: true,
  default: (): React.ReactElement => <div data-testid="typing-indicator" />,
}));

jest.mock('../store/DebateStore', () => ({
  useDebateStore: jest.fn(),
}));

jest.mock('../store/AuthStore', () => ({
  useAuthStore: jest.fn(),
}));

const mockUseDebateStore = useDebateStore as unknown as jest.Mock<DebateStoreSlice>;
const mockUseAuthStore = useAuthStore as unknown as jest.Mock<{ chatWidth: string; setChatWidth: () => void }>;

function setupDebateStore(overrides?: Partial<DebateStoreSlice>): void {
  const active = overrides?.debateSending === true && overrides.currentPhase !== 'consensus';
  mockUseDebateStore.mockReturnValue({ ...mockDebateStore, modelAActive: active, modelBActive: active, ...overrides });
}

function createBaseTopic(overrides?: Partial<Topic>): Topic {
  return createTopic({ id: 'topic-1', name: 'Debate Topic', ...overrides });
}

function createAssistantMsg(overrides: Partial<Message> & { id: string }): Message {
  return createMessage({ type: 'assistant', content: `Response for ${overrides.id}`, ...overrides });
}

describe('DebateView', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    setupDebateStore();
    mockUseAuthStore.mockReturnValue({
      chatWidth: 'md',
      setChatWidth: jest.fn(),
    });
  });

  it('renders info banner when no messages and not sending', () => {
    renderWithTheme(
      <DebateView
        topic={createBaseTopic()}
        messages={[]}
      />,
    );

    expect(screen.getByText(/Debates run 4 rounds/)).toBeInTheDocument();
    expect(screen.getByText('Compare two perspectives')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Write a debate question' }));
    expect(screen.getByRole('textbox', { name: 'Debate question' })).toHaveFocus();
  });

  it('does not render info banner when sending', () => {
    setupDebateStore({ debateSending: true });

    renderWithTheme(
      <DebateView
        topic={createBaseTopic()}
        messages={[]}
      />,
    );

    expect(screen.queryByText(/Debates run 4 rounds/)).not.toBeInTheDocument();
  });

  it('does not render info banner when messages exist', () => {
    const messages = [createMessage({ id: 'msg-1' })];

    renderWithTheme(
      <DebateView
        topic={createBaseTopic()}
        messages={messages}
      />,
    );

    expect(screen.queryByText(/Debates run 4 rounds/)).not.toBeInTheDocument();
  });

  it('calls initDebateModels on mount with topic id', () => {
    const initDebateModels = jest.fn();
    setupDebateStore({ initDebateModels });

    renderWithTheme(
      <DebateView
        topic={createBaseTopic({ id: 'topic-1' })}
        messages={[]}
      />,
    );

    expect(initDebateModels).toHaveBeenCalledWith('topic-1');
  });

  it('renders phase banner when currentPhase is not idle', () => {
    setupDebateStore({ currentPhase: 'answer' });

    renderWithTheme(
      <DebateView
        topic={createBaseTopic()}
        messages={[]}
      />,
    );

    expect(screen.getByText('Round 1 — Initial Answers')).toBeInTheDocument();
  });

  it('renders phase banner text when phase has no mapped banner', () => {
    setupDebateStore({ currentPhase: 'custom-phase' as unknown as string });

    renderWithTheme(
      <DebateView
        topic={createBaseTopic()}
        messages={[]}
      />,
    );

    expect(screen.getByText('custom-phase')).toBeInTheDocument();
  });

  it('renders user messages in both left and right columns', () => {
    const messages = [createMessage({ id: 'user-1', type: 'user', content: 'My question' })];

    renderWithTheme(
      <DebateView
        topic={createBaseTopic()}
        messages={messages}
      />,
    );

    const userBubbles = screen.getAllByTestId(/message-bubble-user-1/);
    expect(userBubbles.length).toBe(2);
  });

  it('routes assistant messages to left column by debateSide', () => {
    const messages = [
      createMessage({ id: 'user-1', type: 'user', content: 'Question' }),
      createAssistantMsg({ id: 'left-1', debateSide: 'left', debatePhase: 'answer' }),
    ];

    renderWithTheme(
      <DebateView
        topic={createBaseTopic()}
        messages={messages}
      />,
    );

    const leftBubbles = screen.getAllByTestId(/message-bubble-left-1/);
    expect(leftBubbles.length).toBe(1);
    expect(screen.queryByTestId('message-bubble-left-1-right-column')).toBeNull();
  });

  it('routes assistant messages to right column by debateSide', () => {
    const messages = [
      createMessage({ id: 'user-1', type: 'user', content: 'Question' }),
      createAssistantMsg({ id: 'right-1', debateSide: 'right', debatePhase: 'answer' }),
    ];

    renderWithTheme(
      <DebateView
        topic={createBaseTopic()}
        messages={messages}
      />,
    );

    expect(screen.getByTestId('message-bubble-right-1')).toBeInTheDocument();
  });

  it('renders model selectors in both columns', () => {
    setupDebateStore({
      debateModelA: { id: 'model-a', label: 'Left Model' },
      debateModelB: { id: 'model-b', label: 'Right Model' },
    });

    renderWithTheme(
      <DebateView
        topic={createBaseTopic()}
        messages={[]}
      />,
    );

    const selectors = screen.getAllByTestId('model-selector');
    expect(selectors.length).toBe(2);
    expect(selectors[0]).toHaveTextContent('Left Model');
    expect(selectors[1]).toHaveTextContent('Right Model');
  });

  it('renders DebateComposer', () => {
    renderWithTheme(
      <DebateView
        topic={createBaseTopic()}
        messages={[]}
      />,
    );

    expect(screen.getByTestId('debate-composer')).toBeInTheDocument();
  });

  it('calls sendDebateRound when composer sends', () => {
    const sendDebateRound = jest.fn((): Promise<void> => Promise.resolve());
    setupDebateStore({ sendDebateRound });

    renderWithTheme(
      <DebateView
        topic={createBaseTopic({ id: 'topic-1' })}
        messages={[]}
      />,
    );

    fireEvent.click(screen.getByTestId('composer-send'));

    expect(sendDebateRound).toHaveBeenCalledWith('test question', 'topic-1');
  });

  it('calls stopDebate when composer stops', () => {
    const stopDebate = jest.fn();
    setupDebateStore({ stopDebate, debateSending: true });

    renderWithTheme(
      <DebateView
        topic={createBaseTopic()}
        messages={[]}
      />,
    );

    fireEvent.click(screen.getByTestId('composer-stop'));

    expect(stopDebate).toHaveBeenCalled();
  });

  it('shows typing indicator while waiting for first token during sending', () => {
    setupDebateStore({ debateSending: true, streamingContentA: '', streamingContentB: '' });

    renderWithTheme(
      <DebateView
        topic={createBaseTopic()}
        messages={[]}
      />,
    );

    const indicators = screen.getAllByTestId('typing-indicator');
    expect(indicators.length).toBe(2);
  });

  it('shows streaming content when debate is sending with content', () => {
    setupDebateStore({
      debateSending: true,
      streamingContentA: 'Left streaming...',
      streamingContentB: 'Right streaming...',
      currentPhase: 'answer',
    });

    renderWithTheme(
      <DebateView
        topic={createBaseTopic()}
        messages={[]}
      />,
    );

    expect(screen.getByText('Left streaming...')).toBeInTheDocument();
    expect(screen.getByText('Right streaming...')).toBeInTheDocument();
  });

  it('shows phase chip above streaming content', () => {
    setupDebateStore({
      debateSending: true,
      streamingContentA: 'Left streaming...',
      currentPhase: 'answer',
    });

    renderWithTheme(
      <DebateView
        topic={createBaseTopic()}
        messages={[]}
      />,
    );

    expect(screen.getByText('Initial Answer')).toBeInTheDocument();
  });

  it('shows debate phase chip for assistant messages with debatePhase', () => {
    const messages = [
      createMessage({ id: 'user-1', type: 'user', content: 'Question' }),
      createAssistantMsg({ id: 'left-review', debateSide: 'left', debatePhase: 'review' }),
    ];

    renderWithTheme(
      <DebateView
        topic={createBaseTopic()}
        messages={messages}
      />,
    );

    expect(screen.getByText('Review')).toBeInTheDocument();
  });

  it('renders consensus section when consensus messages exist', () => {
    const messages = [
      createMessage({ id: 'user-1', type: 'user', content: 'Question' }),
      createAssistantMsg({ id: 'consensus-1', debateSide: 'left', debatePhase: 'consensus', content: 'We agree' }),
    ];

    renderWithTheme(
      <DebateView
        topic={createBaseTopic()}
        messages={messages}
      />,
    );

    const consensusLabels = screen.getAllByText('Consensus');
    expect(consensusLabels.length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByTestId('message-bubble-consensus-1').length).toBeGreaterThanOrEqual(1);
  });

  it('renders consensus section during consensus phase with streaming content', () => {
    setupDebateStore({
      currentPhase: 'consensus',
      streamingConsensus: 'Streaming consensus...',
      debateSending: true,
    });

    renderWithTheme(
      <DebateView
        topic={createBaseTopic()}
        messages={[]}
      />,
    );

    expect(screen.getByText('Round 4 — Consensus')).toBeInTheDocument();
    expect(screen.getByText('Streaming consensus...')).toBeInTheDocument();
  });

  it('shows typing indicator during consensus phase without streaming content', () => {
    setupDebateStore({
      currentPhase: 'consensus',
      streamingConsensus: '',
      debateSending: true,
    });

    renderWithTheme(
      <DebateView
        topic={createBaseTopic()}
        messages={[]}
      />,
    );

    const indicators = screen.getAllByTestId('typing-indicator');
    expect(indicators).toHaveLength(1);
    expect(screen.getByRole('status')).toHaveTextContent('Thinking');
  });

  it('stops showing activity for a model that has finished while the other is still writing', () => {
    setupDebateStore({
      debateSending: true,
      currentPhase: 'answer',
      modelAActive: false,
      modelBActive: true,
      streamingContentA: 'Completed answer',
      streamingContentB: 'Still writing',
    });
    renderWithTheme(
      <DebateView
        topic={createBaseTopic()}
        messages={[]}
      />,
    );
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getByRole('status')).toHaveTextContent('Writing');
    expect(screen.getByText('Completed answer')).toBeInTheDocument();
  });

  it('shows Continue button when last round is incomplete', () => {
    const messages = [
      createMessage({ id: 'user-1', type: 'user', content: 'Question' }),
      createAssistantMsg({ id: 'left-answer', debateSide: 'left', debatePhase: 'answer' }),
    ];

    renderWithTheme(
      <DebateView
        topic={createBaseTopic()}
        messages={messages}
      />,
    );

    expect(screen.getByTestId('composer-continue')).toBeInTheDocument();
  });

  it('does not show Continue button when all rounds complete', () => {
    const messages = [
      createMessage({ id: 'user-1', type: 'user', content: 'Question' }),
      createAssistantMsg({ id: 'left-answer', debateSide: 'left', debatePhase: 'answer' }),
      createAssistantMsg({ id: 'right-answer', debateSide: 'right', debatePhase: 'answer' }),
      createAssistantMsg({ id: 'left-review', debateSide: 'left', debatePhase: 'review' }),
      createAssistantMsg({ id: 'right-review', debateSide: 'right', debatePhase: 'review' }),
      createAssistantMsg({ id: 'left-final', debateSide: 'left', debatePhase: 'final' }),
      createAssistantMsg({ id: 'right-final', debateSide: 'right', debatePhase: 'final' }),
      createAssistantMsg({ id: 'consensus-1', debateSide: 'left', debatePhase: 'consensus' }),
    ];

    renderWithTheme(
      <DebateView
        topic={createBaseTopic()}
        messages={messages}
      />,
    );

    expect(screen.queryByTestId('composer-continue')).not.toBeInTheDocument();
  });

  it('calls continueDebate when Continue is clicked', () => {
    const continueDebate = jest.fn((): Promise<void> => Promise.resolve());
    setupDebateStore({ continueDebate });
    const messages = [
      createMessage({ id: 'user-1', type: 'user', content: 'Question' }),
      createAssistantMsg({ id: 'left-answer', debateSide: 'left', debatePhase: 'answer' }),
    ];

    renderWithTheme(
      <DebateView
        topic={createBaseTopic({ id: 'topic-1' })}
        messages={messages}
      />,
    );

    fireEvent.click(screen.getByTestId('composer-continue'));

    expect(continueDebate).toHaveBeenCalledWith('topic-1');
  });

  it('interleaves user messages between rounds correctly', () => {
    const messages = [
      createMessage({ id: 'user-q1', type: 'user', content: 'Q1', created: '2024-01-01T00:00:00Z' }),
      createAssistantMsg({ id: 'left-a1', debateSide: 'left', debatePhase: 'answer', created: '2024-01-01T00:01:00Z' }),
      createMessage({ id: 'user-q2', type: 'user', content: 'Q2', created: '2024-01-01T00:02:00Z' }),
      createAssistantMsg({ id: 'left-a2', debateSide: 'left', debatePhase: 'answer', created: '2024-01-01T00:03:00Z' }),
    ];

    renderWithTheme(
      <DebateView
        topic={createBaseTopic()}
        messages={messages}
      />,
    );

    expect(screen.getAllByTestId('message-bubble-user-q1')).toHaveLength(2);
    expect(screen.getAllByTestId('message-bubble-user-q2')).toHaveLength(2);
    expect(screen.getByTestId('message-bubble-left-a1')).toBeInTheDocument();
    expect(screen.getByTestId('message-bubble-left-a2')).toBeInTheDocument();
  });

  it('does not show Continue button when sending', () => {
    setupDebateStore({ debateSending: true });
    const messages = [
      createMessage({ id: 'user-1', type: 'user', content: 'Question' }),
      createAssistantMsg({ id: 'left-answer', debateSide: 'left', debatePhase: 'answer' }),
    ];

    renderWithTheme(
      <DebateView
        topic={createBaseTopic()}
        messages={messages}
      />,
    );

    expect(screen.queryByTestId('composer-continue')).not.toBeInTheDocument();
  });
});

describe('DebateView – progress belongs to the topic whose round is running', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUseAuthStore.mockReturnValue({ chatWidth: 'md', setChatWidth: jest.fn() });
  });

  const runningElsewhere: Partial<DebateStoreSlice> = {
    debateSending: true,
    debateTopicId: 'topic-x',
    currentPhase: 'consensus',
    modelAActive: true,
    modelBActive: true,
    streamingContentA: 'Topic X streaming A',
    streamingContentB: 'Topic X streaming B',
    streamingConsensus: 'Topic X consensus',
  };

  it('shows no banner, live columns, consensus or sending state on another topic', () => {
    setupDebateStore(runningElsewhere);

    renderWithTheme(
      <DebateView
        topic={createBaseTopic({ id: 'topic-y' })}
        messages={[]}
      />,
    );

    expect(screen.queryByText('Round 4 — Consensus')).not.toBeInTheDocument();
    expect(screen.queryByText('Topic X streaming A')).not.toBeInTheDocument();
    expect(screen.queryByText('Topic X streaming B')).not.toBeInTheDocument();
    expect(screen.queryByText('Topic X consensus')).not.toBeInTheDocument();
    expect(screen.queryByText('Consensus')).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    // The composer is not in its "sending" (Stop) state for this topic.
    expect(screen.getByTestId('composer-send')).not.toBeDisabled();
    // An empty debate still shows its introduction.
    expect(screen.getByText('Compare two perspectives')).toBeInTheDocument();
  });

  it('offers Continue for this topic’s own incomplete round while another topic runs', () => {
    setupDebateStore(runningElsewhere);

    renderWithTheme(
      <DebateView
        topic={createBaseTopic({ id: 'topic-y' })}
        messages={[createMessage({ id: 'u1', topicId: 'topic-y', type: 'user', content: 'Question' })]}
      />,
    );

    expect(screen.getByTestId('composer-continue')).toBeInTheDocument();
  });

  it('still shows the running round on its own topic', () => {
    setupDebateStore({ ...runningElsewhere, currentPhase: 'answer' });

    renderWithTheme(
      <DebateView
        topic={createBaseTopic({ id: 'topic-x' })}
        messages={[]}
      />,
    );

    expect(screen.getByText('Round 1 — Initial Answers')).toBeInTheDocument();
    expect(screen.getByText('Topic X streaming A')).toBeInTheDocument();
    expect(screen.getByText('Topic X streaming B')).toBeInTheDocument();
    expect(screen.getByTestId('composer-send')).toBeDisabled();
  });
});

describe('DebateView – columns follow the stream only while at the bottom', () => {
  const originalScrollIntoView = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
  const scrollIntoView = jest.fn<undefined, [ScrollIntoViewOptions?]>();

  beforeEach(() => {
    jest.clearAllMocks();
    mockUseAuthStore.mockReturnValue({ chatWidth: 'md', setChatWidth: jest.fn() });
    Object.defineProperty(Element.prototype, 'scrollIntoView', { value: scrollIntoView, configurable: true });
  });

  afterEach(() => {
    if (originalScrollIntoView) {
      Object.defineProperty(Element.prototype, 'scrollIntoView', originalScrollIntoView);
    } else {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    }
  });

  function view(): React.ReactElement {
    return (
      <ThemeProvider theme={theme}>
        <DebateView
          topic={createBaseTopic()}
          messages={[createMessage({ id: 'u1', topicId: 'topic-1', type: 'user', content: 'Question' })]}
        />
      </ThemeProvider>
    );
  }

  function scrollColumn(side: 'left' | 'right', scrollTop: number): void {
    const column = screen.getByTestId(`debate-column-scroll-${side}`);
    Object.defineProperty(column, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(column, 'clientHeight', { value: 500, configurable: true });
    Object.defineProperty(column, 'scrollTop', { value: scrollTop, configurable: true });
    fireEvent.scroll(column);
  }

  it('does not pull a column back down after the reader scrolled up', () => {
    setupDebateStore({ debateSending: true, currentPhase: 'answer', streamingContentA: 'a', streamingContentB: 'b' });
    const { rerender } = renderWithTheme(
      <DebateView
        topic={createBaseTopic()}
        messages={[createMessage({ id: 'u1', topicId: 'topic-1', type: 'user', content: 'Question' })]}
      />,
    );
    // Both columns scroll to the bottom on mount.
    expect(scrollIntoView).toHaveBeenCalledTimes(2);

    scrollColumn('left', 200);
    scrollIntoView.mockClear();
    setupDebateStore({ debateSending: true, currentPhase: 'answer', streamingContentA: 'a2', streamingContentB: 'b2' });
    rerender(view());

    // Only the right column, still at the bottom, keeps following.
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it('follows again once the reader returns to the bottom', () => {
    setupDebateStore({ debateSending: true, currentPhase: 'answer', streamingContentA: 'a', streamingContentB: 'b' });
    const { rerender } = renderWithTheme(
      <DebateView
        topic={createBaseTopic()}
        messages={[createMessage({ id: 'u1', topicId: 'topic-1', type: 'user', content: 'Question' })]}
      />,
    );
    scrollColumn('left', 200);
    scrollColumn('left', 1480);
    scrollIntoView.mockClear();

    setupDebateStore({ debateSending: true, currentPhase: 'answer', streamingContentA: 'a2', streamingContentB: 'b2' });
    rerender(view());

    expect(scrollIntoView).toHaveBeenCalledTimes(2);
  });
});
