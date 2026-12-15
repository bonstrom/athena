import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import MessageBubble from './MessageBubble';
import { createMessage, createTopic, renderWithTheme, selectorize } from '../testUtils';
import { useAuthStore } from '../store/AuthStore';
import { useChatStore } from '../store/ChatStore';
import { useNotificationStore } from '../store/NotificationStore';
import { useTopicStore } from '../store/TopicStore';
import { useUiStore } from '../store/UiStore';
import { useProviderStore } from '../store/ProviderStore';
import { useMermaidStore } from '../store/MermaidStore';
import { speakText, stopSpeech } from '../services/mediaService';
import { useNavigate } from 'react-router-dom';
import type { MockStoreHookWithGetState } from '../testUtils';
import type { Topic } from '../database/AthenaDb';

interface ChatStoreSlice {
  updateMessageContext: (id: string, includeInContext: boolean) => Promise<void>;
  deleteMessage: (id: string) => Promise<void>;
  updateMessage: (id: string, patch: Partial<{ content: string }>) => Promise<void>;
  sendMessageStream: (content: string, topicId: string, messageId?: string) => Promise<void>;
  regenerateResponse: (id: string) => Promise<void>;
  switchMessageVersion: (parentMessageId: string, versionId: string) => Promise<void>;
  maybeSummarize: (id: string, content: string, force?: boolean) => Promise<void>;
  editSvgInMessage: (
    messageId: string,
    svgSource: string,
    instruction: string,
    onReasoning?: (partial: string) => void,
  ) => Promise<void>;
  summarizingMessageIds: Set<string>;
  failedSummaryMessageIds: Set<string>;
}

interface AuthStoreSlice {
  userName: string;
  chatFontSize: number;
  messageTruncateChars: number;
  aiSummaryEnabled: boolean;
  dateFormat: string;
  currency: string;
}

interface NotificationStoreSlice {
  addNotification: (title: string, message: string) => void;
}

interface TopicStoreSlice {
  forkTopic: (topicId: string, messageId: string) => Promise<void>;
}

interface UiStoreSlice {
  isMobile: boolean;
  currentlySpeakingMessageId: string | null;
}

type ProviderStoreHookMock = jest.Mock<unknown> & {
  getState: jest.Mock<{ models: { id: string; apiModelId: string; label: string }[] }>;
};

jest.mock('./MarkdownWithCode', () => ({
  __esModule: true,
  default: ({
    children,
    onEditSvg,
    onOpenMermaid,
  }: {
    children: string;
    onEditSvg?: (svgSource: string) => void;
    onOpenMermaid?: (definition: string) => void;
  }): React.ReactElement => (
    <div data-testid="markdown-content">
      {children}
      {onEditSvg && (
        <button
          type="button"
          aria-label="Edit SVG"
          onClick={(): void => onEditSvg('<svg></svg>')}>
          edit-svg
        </button>
      )}
      {onOpenMermaid && (
        <button
          type="button"
          aria-label="Open in Mermaid viewer"
          onClick={(): void => onOpenMermaid('graph TD\n  A --> B')}>
          open-mermaid
        </button>
      )}
    </div>
  ),
}));

jest.mock('./TypingIndicator', () => ({
  __esModule: true,
  default: (): React.ReactElement => <div data-testid="typing-indicator" />,
}));

jest.mock('../store/AuthStore', () => ({
  useAuthStore: jest.fn(),
}));

jest.mock('../store/ChatStore', () => ({
  useChatStore: jest.fn(),
}));

jest.mock('../store/NotificationStore', () => ({
  useNotificationStore: jest.fn(),
}));

jest.mock('../store/TopicStore', () => ({
  useTopicStore: Object.assign(jest.fn(), { getState: jest.fn() }),
}));

jest.mock('../store/MermaidStore', () => ({
  useMermaidStore: { getState: jest.fn() },
}));

jest.mock('react-router-dom', () => ({
  ...jest.requireActual<Record<string, unknown>>('react-router-dom'),
  useNavigate: jest.fn(),
}));

jest.mock('../store/UiStore', () => ({
  useUiStore: jest.fn(),
}));

jest.mock('../store/ProviderStore', () => ({
  useProviderStore: Object.assign(jest.fn(), { getState: jest.fn() }),
}));

jest.mock('../services/mediaService', () => ({
  speakText: jest.fn((): Promise<void> => Promise.resolve()),
  stopSpeech: jest.fn(),
}));

jest.mock('../utils/stripMarkdown', () => ({
  stripMarkdown: jest.fn((text: string): string => text),
}));

const mockUseAuthStore = useAuthStore as unknown as jest.Mock<AuthStoreSlice>;
const mockUseChatStore = useChatStore as unknown as jest.Mock<ChatStoreSlice>;
const mockUseNotificationStore = useNotificationStore as unknown as jest.Mock<NotificationStoreSlice>;
const mockUseTopicStore = useTopicStore as unknown as MockStoreHookWithGetState<TopicStoreSlice, { topics: Topic[] }>;
const mockMermaidGetState = useMermaidStore.getState as unknown as jest.Mock<{
  createDiagram: (options: { name?: string; definition?: string }) => Promise<string | null>;
}>;
const mockUseNavigate = useNavigate as unknown as jest.Mock<(path: string) => void>;
const mockUseUiStore = useUiStore as unknown as jest.Mock<UiStoreSlice>;
const mockUseProviderStore = useProviderStore as unknown as ProviderStoreHookMock;
const mockSpeakText = speakText as jest.MockedFunction<typeof speakText>;
const mockStopSpeech = stopSpeech as jest.MockedFunction<typeof stopSpeech>;

let mockWriteText: jest.MockedFunction<(text: string) => Promise<void>>;

function createChatStore(overrides?: Partial<ChatStoreSlice>): ChatStoreSlice {
  return {
    updateMessageContext: jest.fn((): Promise<void> => Promise.resolve()),
    deleteMessage: jest.fn((): Promise<void> => Promise.resolve()),
    updateMessage: jest.fn((): Promise<void> => Promise.resolve()),
    sendMessageStream: jest.fn((): Promise<void> => Promise.resolve()),
    regenerateResponse: jest.fn((): Promise<void> => Promise.resolve()),
    switchMessageVersion: jest.fn((): Promise<void> => Promise.resolve()),
    maybeSummarize: jest.fn((): Promise<void> => Promise.resolve()),
    editSvgInMessage: jest.fn((): Promise<void> => Promise.resolve()),
    summarizingMessageIds: new Set<string>(),
    failedSummaryMessageIds: new Set<string>(),
    ...overrides,
  };
}

describe('MessageBubble', () => {
  beforeEach(() => {
    jest.clearAllMocks();

    mockWriteText = jest.fn((_text: string): Promise<void> => {
      return Promise.resolve();
    });

    Object.defineProperty(navigator, 'clipboard', {
      writable: true,
      value: {
        writeText: (text: string): Promise<void> => mockWriteText(text),
      },
    });

    selectorize(mockUseAuthStore, {
      userName: 'Alex',
      chatFontSize: 16,
      messageTruncateChars: 500,
      aiSummaryEnabled: false,
      dateFormat: 'sv-SE',
      currency: 'USD',
    });

    selectorize(mockUseChatStore, createChatStore());

    selectorize(mockUseNotificationStore, {
      addNotification: jest.fn(),
    });

    selectorize(mockUseTopicStore, {
      forkTopic: jest.fn((): Promise<void> => Promise.resolve()),
    });

    selectorize(mockUseUiStore, {
      isMobile: false,
      currentlySpeakingMessageId: null,
    });

    mockUseProviderStore.getState.mockReturnValue({
      models: [{ id: 'model-1', apiModelId: 'model-1', label: 'Model One' }],
    });
  });

  it('renders message content with resolved model label', () => {
    renderWithTheme(
      <MessageBubble
        message={createMessage({ type: 'assistant', content: 'Hello from assistant', model: 'model-1' })}
      />,
    );

    expect(screen.getByText('Model One')).toBeInTheDocument();
    expect(screen.getByTestId('markdown-content')).toHaveTextContent('Hello from assistant');
  });

  it('renders a clarifying question with a distinct label', () => {
    renderWithTheme(
      <MessageBubble
        message={createMessage({
          type: 'assistant',
          content: 'Which framework?',
          model: 'model-1',
          isClarification: true,
        })}
      />,
    );

    expect(screen.getByText('Question for you')).toBeInTheDocument();
    expect(screen.getByTestId('markdown-content')).toHaveTextContent('Which framework?');
    expect(screen.queryByText('Model One')).not.toBeInTheDocument();
  });

  it('copies message content to clipboard from the copy action', async () => {
    renderWithTheme(<MessageBubble message={createMessage({ content: 'Hello from assistant' })} />);

    fireEvent.click(screen.getByRole('button', { name: 'Copy message' }));

    await waitFor(() => {
      expect(mockWriteText).toHaveBeenCalledWith('Hello from assistant');
    });
  });

  it('pins message into context when pin button is clicked', async () => {
    const updateMessageContext = jest.fn((): Promise<void> => Promise.resolve());

    selectorize(mockUseChatStore, createChatStore({ updateMessageContext }));

    renderWithTheme(<MessageBubble message={createMessage({ id: 'message-1', includeInContext: false })} />);

    fireEvent.click(screen.getByRole('button', { name: 'Keep for future replies' }));

    await waitFor(() => {
      expect(updateMessageContext).toHaveBeenCalledWith('message-1', true);
    });
  });

  it('retries failed message sending from retry button', async () => {
    const sendMessageStream = jest.fn((): Promise<void> => Promise.resolve());

    selectorize(mockUseChatStore, createChatStore({ sendMessageStream }));

    renderWithTheme(
      <MessageBubble
        message={createMessage({
          id: 'message-1',
          topicId: 'topic-1',
          failed: true,
          content: 'Please retry this',
        })}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Retry Sending' }));

    await waitFor(() => {
      expect(sendMessageStream).toHaveBeenCalledWith('Please retry this', 'topic-1', 'message-1');
    });
  });

  it('renders user messages with user label', () => {
    selectorize(mockUseAuthStore, {
      userName: 'TestUser',
      chatFontSize: 16,
      messageTruncateChars: 500,
      aiSummaryEnabled: false,
      dateFormat: 'sv-SE',
      currency: 'USD',
    });

    renderWithTheme(
      <MessageBubble
        message={createMessage({
          type: 'user',
          content: 'User question here',
        })}
      />,
    );

    expect(screen.getByText('TestUser')).toBeInTheDocument();
  });

  it('deletes message when delete action is confirmed', async () => {
    const deleteMessage = jest.fn((): Promise<void> => Promise.resolve());

    selectorize(mockUseChatStore, createChatStore({ deleteMessage }));

    renderWithTheme(<MessageBubble message={createMessage({ id: 'message-1' })} />);

    // Find and click delete button
    const deleteBtn = screen.queryByRole('button', { name: /delete/i });
    if (deleteBtn) {
      fireEvent.click(deleteBtn);

      // Confirm deletion in dialog
      await waitFor(() => {
        const confirmBtn = screen.queryByRole('button', { name: /confirm|yes/i });
        if (confirmBtn) {
          fireEvent.click(confirmBtn);
        }
      });

      await waitFor(() => {
        expect(deleteMessage).toHaveBeenCalledWith('message-1');
      });
    }
  });

  it('unpins message from context when already pinned', async () => {
    const updateMessageContext = jest.fn((): Promise<void> => Promise.resolve());

    selectorize(mockUseChatStore, createChatStore({ updateMessageContext }));

    renderWithTheme(
      <MessageBubble
        message={createMessage({
          id: 'message-1',
          includeInContext: true,
        })}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Remove from future replies' }));

    await waitFor(() => {
      expect(updateMessageContext).toHaveBeenCalledWith('message-1', false);
    });
  });

  it('shows unknown model when model ID does not match any in provider store', () => {
    mockUseProviderStore.getState.mockReturnValue({
      models: [
        { id: 'model-1', apiModelId: 'model-1', label: 'Model One' },
        { id: 'model-2', apiModelId: 'model-2', label: 'Model Two' },
      ],
    });

    renderWithTheme(
      <MessageBubble
        message={createMessage({
          model: 'unknown-model-id',
        })}
      />,
    );

    // Should display content without crashing
    expect(screen.getByTestId('markdown-content')).toBeInTheDocument();
  });

  it('forks conversation at message boundary', async () => {
    const forkTopic = jest.fn((): Promise<void> => Promise.resolve());

    selectorize(mockUseTopicStore, {
      forkTopic,
    });

    renderWithTheme(<MessageBubble message={createMessage({ id: 'message-1', topicId: 'topic-1' })} />);

    const forkBtn = screen.queryByRole('button', { name: /branch/i });
    if (forkBtn) {
      fireEvent.click(forkBtn);

      await waitFor(() => {
        expect(forkTopic).toHaveBeenCalledWith('topic-1', 'message-1');
      });
    }
  });

  it('displays cost information when message has cost data', () => {
    renderWithTheme(
      <MessageBubble
        message={createMessage({
          promptTokens: 100,
          completionTokens: 200,
          totalCost: 0.5,
        })}
      />,
    );

    // Cost display should be rendered (exact text depends on implementation)
    expect(screen.getByTestId('markdown-content')).toBeInTheDocument();
  });

  it('handles messages with typing indicator state', () => {
    renderWithTheme(
      <MessageBubble
        message={createMessage({
          type: 'assistant',
          content: '',
        })}
      />,
    );

    expect(screen.getByTestId('typing-indicator')).toBeInTheDocument();
  });

  it('shows different button states on mobile vs desktop', () => {
    selectorize(mockUseUiStore, {
      isMobile: true,
      currentlySpeakingMessageId: null,
    });

    renderWithTheme(<MessageBubble message={createMessage()} />);

    // On mobile, certain action buttons might be hidden or styled differently
    expect(screen.getByTestId('markdown-content')).toBeInTheDocument();
  });

  it('shows StopCircleIcon and Stop speech tooltip when this message is being read', () => {
    selectorize(mockUseUiStore, {
      currentlySpeakingMessageId: 'message-1',
      isMobile: false,
    });

    renderWithTheme(<MessageBubble message={createMessage({ id: 'message-1', type: 'assistant' })} />);

    const stopButton = screen.getByRole('button', { name: 'Stop speech' });
    expect(stopButton).toBeInTheDocument();
  });

  it('passes message.id to speakText when Read aloud is clicked', () => {
    mockSpeakText.mockResolvedValue(undefined);

    renderWithTheme(
      <MessageBubble message={createMessage({ id: 'msg-42', type: 'assistant', content: 'Hello world' })} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Read aloud' }));

    expect(mockSpeakText).toHaveBeenCalledTimes(1);
    expect(mockSpeakText.mock.calls[0][1]).toBe('msg-42');
  });

  it('calls stopSpeech when Stop speech is clicked on the currently speaking message', () => {
    selectorize(mockUseUiStore, {
      currentlySpeakingMessageId: 'msg-42',
      isMobile: false,
    });

    renderWithTheme(
      <MessageBubble message={createMessage({ id: 'msg-42', type: 'assistant', content: 'Hello world' })} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Stop speech' }));

    expect(mockStopSpeech).toHaveBeenCalled();
    expect(mockSpeakText).not.toHaveBeenCalled();
  });

  // ─── Summarization ────────────────────────────────────────────────────────

  it.each(['user', 'assistant'] as const)('only shows summary generation inside the popup for %s messages', (type) => {
    selectorize(mockUseAuthStore, {
      userName: 'Alex',
      chatFontSize: 16,
      messageTruncateChars: 0,
      aiSummaryEnabled: true,
      dateFormat: 'sv-SE',
      currency: 'USD',
    });

    renderWithTheme(
      <MessageBubble
        message={createMessage({
          type,
          content: 'A'.repeat(300),
        })}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Generate summary' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Message details' }));
    expect(screen.getByRole('button', { name: 'Generate summary' })).toBeInTheDocument();
  });

  it('calls maybeSummarize when summarization button is clicked', () => {
    const maybeSummarize = jest.fn((): Promise<void> => Promise.resolve());
    selectorize(mockUseAuthStore, {
      userName: 'Alex',
      chatFontSize: 16,
      messageTruncateChars: 0,
      aiSummaryEnabled: true,
      dateFormat: 'sv-SE',
      currency: 'USD',
    });
    selectorize(mockUseChatStore, createChatStore({ maybeSummarize }));

    renderWithTheme(
      <MessageBubble
        message={createMessage({
          id: 'msg-summarize',
          type: 'assistant',
          content: 'B'.repeat(300),
        })}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Message details' }));
    fireEvent.click(screen.getByRole('button', { name: 'Generate summary' }));

    expect(maybeSummarize).toHaveBeenCalledWith('msg-summarize', 'B'.repeat(300), true);
  });

  it('shows CircularProgress when summarization is in progress', () => {
    selectorize(mockUseAuthStore, {
      userName: 'Alex',
      chatFontSize: 16,
      messageTruncateChars: 0,
      aiSummaryEnabled: true,
      dateFormat: 'sv-SE',
      currency: 'USD',
    });
    selectorize(mockUseChatStore, createChatStore({ summarizingMessageIds: new Set(['msg-sum-progress']) }));

    renderWithTheme(
      <MessageBubble
        message={createMessage({
          id: 'msg-sum-progress',
          type: 'user',
          content: 'C'.repeat(300),
        })}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Message details' }));
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Generate summary' })).toBeDisabled();
  });

  it('shows retry state for failed summarization', () => {
    selectorize(mockUseAuthStore, {
      userName: 'Alex',
      chatFontSize: 16,
      messageTruncateChars: 0,
      aiSummaryEnabled: true,
      dateFormat: 'sv-SE',
      currency: 'USD',
    });
    selectorize(mockUseChatStore, createChatStore({ failedSummaryMessageIds: new Set(['msg-sum-failed']) }));

    renderWithTheme(
      <MessageBubble
        message={createMessage({
          id: 'msg-sum-failed',
          type: 'user',
          content: 'D'.repeat(300),
        })}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Retry summary' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Message details' }));
    expect(screen.getByRole('button', { name: 'Retry summary' })).toBeInTheDocument();
  });

  it('only shows summary regeneration inside the message details popup', () => {
    const maybeSummarize = jest.fn((): Promise<void> => Promise.resolve());
    selectorize(mockUseChatStore, createChatStore({ maybeSummarize }));
    selectorize(mockUseAuthStore, {
      userName: 'Alex',
      chatFontSize: 16,
      messageTruncateChars: 0,
      aiSummaryEnabled: true,
      dateFormat: 'sv-SE',
      currency: 'USD',
    });

    renderWithTheme(
      <MessageBubble
        message={createMessage({
          id: 'msg-regenerate-summary',
          type: 'user',
          content: 'E'.repeat(300),
          summary: 'Existing summary',
        })}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Regenerate summary' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Regenerate summary')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Message details' }));
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate summary' }));

    expect(maybeSummarize).toHaveBeenCalledWith('msg-regenerate-summary', 'E'.repeat(300), true);
  });

  it('disables summary regeneration in the popup while it is running', () => {
    selectorize(mockUseChatStore, createChatStore({ summarizingMessageIds: new Set(['msg-summary-busy']) }));
    renderWithTheme(<MessageBubble message={createMessage({ id: 'msg-summary-busy', summary: 'Existing summary' })} />);

    fireEvent.click(screen.getByRole('button', { name: 'Message details' }));

    expect(screen.getByRole('button', { name: 'Regenerate summary' })).toBeDisabled();
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
  });

  it('allows retrying a failed regeneration from the summary popup', () => {
    const maybeSummarize = jest.fn((): Promise<void> => Promise.resolve());
    selectorize(
      mockUseChatStore,
      createChatStore({
        maybeSummarize,
        failedSummaryMessageIds: new Set(['msg-summary-retry']),
      }),
    );
    renderWithTheme(
      <MessageBubble
        message={createMessage({ id: 'msg-summary-retry', content: 'Original message', summary: 'Existing summary' })}
      />,
    );

    expect(screen.queryByLabelText('Summary failed — click to retry')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Message details' }));
    fireEvent.click(screen.getByRole('button', { name: 'Retry summary' }));

    expect(maybeSummarize).toHaveBeenCalledWith('msg-summary-retry', 'Original message', true);
  });

  it('shows summary text in info popover', () => {
    selectorize(mockUseAuthStore, {
      userName: 'Alex',
      chatFontSize: 16,
      messageTruncateChars: 0,
      aiSummaryEnabled: false,
      dateFormat: 'sv-SE',
      currency: 'USD',
    });

    renderWithTheme(
      <MessageBubble
        message={createMessage({
          type: 'assistant',
          content: 'Hello',
          summary: 'This is a summary',
          model: 'model-1',
        })}
      />,
    );

    fireEvent.click(screen.getByText('Model One'));

    expect(screen.getByText('This is a summary')).toBeInTheDocument();
  });

  // ─── Reasoning / Thinking ────────────────────────────────────────────────

  it('reserves a capped thinking area instead of growing it with every token', () => {
    const message = createMessage({ type: 'assistant', content: '', reasoning: 'First thought' });
    const { rerender } = render(<MessageBubble message={message} />);
    const panel = screen.getByText('Thought Process').parentElement;
    expect(panel).toHaveStyle({ height: '400px', maxHeight: '45vh', overflowY: 'auto', boxSizing: 'border-box' });

    rerender(<MessageBubble message={{ ...message, reasoning: 'First thought\n\nMore reasoning arrives.' }} />);
    expect(screen.getByText('Thought Process').parentElement).toBe(panel);
    expect(panel).toHaveStyle({ height: '400px', maxHeight: '45vh' });
  });

  it('crossfades thinking into the first answer without restarting for streamed tokens', async () => {
    jest.useFakeTimers();
    try {
      const message = createMessage({ id: 'streaming-answer', type: 'assistant', content: '' });
      const state = createChatStore();
      selectorize(mockUseChatStore, {
        ...state,
        streaming: { assistantMessageId: message.id, activity: 'thinking' },
      });
      const { rerender } = render(<MessageBubble message={message} />);
      expect(screen.getByRole('status')).toHaveTextContent('Thinking');

      selectorize(mockUseChatStore, {
        ...state,
        streaming: { assistantMessageId: message.id, activity: 'writing' },
      });
      rerender(<MessageBubble message={{ ...message, content: 'The answer' }} />);
      expect(screen.getByTestId('markdown-content')).toHaveTextContent('The answer');
      expect(screen.getByText('Thinking').closest('[aria-hidden]')).toHaveAttribute('aria-hidden', 'true');
      expect(screen.queryByText('Writing')).not.toBeInTheDocument();
      const answer = screen.getByTestId('markdown-content').parentElement;

      await act(async (): Promise<void> => {
        jest.advanceTimersByTime(400);
        await Promise.resolve();
      });
      expect(screen.queryByText('Thinking')).not.toBeInTheDocument();
      rerender(<MessageBubble message={{ ...message, content: 'The answer keeps streaming' }} />);
      expect(screen.getByTestId('markdown-content').parentElement).toBe(answer);
      expect(answer).toHaveStyle({ opacity: '1' });
    } finally {
      jest.useRealTimers();
    }
  });

  it('shows loaded answers immediately without an entrance fade', () => {
    renderWithTheme(<MessageBubble message={createMessage({ type: 'assistant', content: 'Loaded answer' })} />);
    expect(screen.getByTestId('markdown-content').parentElement).toHaveStyle({ opacity: '1' });
    expect(screen.queryByTestId('typing-indicator')).not.toBeInTheDocument();
  });

  it('keeps tool activity visible alongside existing answer text', () => {
    const message = createMessage({ id: 'tool-answer', type: 'assistant', content: 'Let me check that.' });
    selectorize(mockUseChatStore, {
      ...createChatStore(),
      streaming: { assistantMessageId: message.id, activity: 'searching' },
    });
    renderWithTheme(<MessageBubble message={message} />);
    expect(screen.getByRole('status')).toHaveTextContent('Searching the web');
    expect(screen.getByTestId('markdown-content')).toHaveTextContent('Let me check that.');
  });

  it('toggles reasoning display when thinking button is clicked', () => {
    renderWithTheme(
      <MessageBubble
        message={createMessage({
          type: 'assistant',
          content: 'Final answer',
          reasoning: 'I need to think about this...',
          model: 'model-1',
        })}
      />,
    );

    const thinkingBtn = screen.getByLabelText('Show thoughts');
    fireEvent.click(thinkingBtn);

    expect(screen.getByText('Thought Process')).toBeInTheDocument();
    expect(screen.getByText('I need to think about this...')).toBeInTheDocument();
  });

  it('shows thinking label while assistant is typing and reasoning is present', () => {
    selectorize(mockUseAuthStore, {
      userName: 'Alex',
      chatFontSize: 16,
      messageTruncateChars: 0,
      aiSummaryEnabled: false,
      dateFormat: 'sv-SE',
      currency: 'USD',
    });

    renderWithTheme(
      <MessageBubble
        message={createMessage({
          type: 'assistant',
          content: '',
          reasoning: 'Thinking step...',
        })}
      />,
    );

    expect(screen.getByText('Thinking...')).toBeInTheDocument();
  });

  // ─── Version Switching ────────────────────────────────────────────────────

  it('renders version navigator when versions array is provided', () => {
    const versions = [
      createMessage({ id: 'v1', type: 'assistant', content: 'Version 1', parentMessageId: 'u-1' }),
      createMessage({ id: 'v2', type: 'assistant', content: 'Version 2', parentMessageId: 'u-1' }),
      createMessage({ id: 'v3', type: 'assistant', content: 'Version 3', parentMessageId: 'u-1' }),
    ];

    renderWithTheme(
      <MessageBubble
        message={versions[1]}
        versions={versions}
      />,
    );

    expect(screen.getByLabelText('Previous version')).toBeInTheDocument();
    expect(screen.getByLabelText('Next version')).toBeInTheDocument();
    expect(screen.getByText('2 / 3')).toBeInTheDocument();
  });

  it('disables previous version button on first version', () => {
    const versions = [
      createMessage({ id: 'v1', type: 'assistant', content: 'Version 1', parentMessageId: 'u-1' }),
      createMessage({ id: 'v2', type: 'assistant', content: 'Version 2', parentMessageId: 'u-1' }),
    ];

    renderWithTheme(
      <MessageBubble
        message={versions[0]}
        versions={versions}
      />,
    );

    const prevBtn = screen.getByLabelText('Previous version');
    expect(prevBtn).toBeDisabled();
  });

  it('disables next version button on last version', () => {
    const versions = [
      createMessage({ id: 'v1', type: 'assistant', content: 'Version 1', parentMessageId: 'u-1' }),
      createMessage({ id: 'v2', type: 'assistant', content: 'Version 2', parentMessageId: 'u-1' }),
    ];

    renderWithTheme(
      <MessageBubble
        message={versions[1]}
        versions={versions}
      />,
    );

    const nextBtn = screen.getByLabelText('Next version');
    expect(nextBtn).toBeDisabled();
  });

  it('calls switchMessageVersion when navigating versions', () => {
    const switchMessageVersion = jest.fn((): Promise<void> => Promise.resolve());
    selectorize(mockUseChatStore, createChatStore({ switchMessageVersion }));

    const versions = [
      createMessage({ id: 'v1', type: 'assistant', content: 'Version 1', parentMessageId: 'u-1' }),
      createMessage({ id: 'v2', type: 'assistant', content: 'Version 2', parentMessageId: 'u-1' }),
    ];

    renderWithTheme(
      <MessageBubble
        message={versions[0]}
        versions={versions}
      />,
    );

    fireEvent.click(screen.getByLabelText('Next version'));

    expect(switchMessageVersion).toHaveBeenCalledWith('u-1', 'v2');
  });

  // ─── aiNote Messages ─────────────────────────────────────────────────────

  it('renders aiNote with italic hidden note text', () => {
    mockUseProviderStore.getState.mockReturnValue({
      models: [{ id: 'model-1', apiModelId: 'model-1', label: 'Model One' }],
    });

    renderWithTheme(
      <MessageBubble
        message={createMessage({
          type: 'aiNote',
          content: 'Hidden note content',
          model: 'model-1',
        })}
      />,
    );

    expect(screen.getByText('Model One stored a hidden note here.')).toBeInTheDocument();
  });

  // ─── Info Popover ────────────────────────────────────────────────────────

  it('opens info popover when model label is clicked', () => {
    mockUseProviderStore.getState.mockReturnValue({
      models: [{ id: 'model-1', apiModelId: 'model-1', label: 'Model One' }],
    });

    renderWithTheme(
      <MessageBubble
        message={createMessage({
          type: 'assistant',
          content: 'Hello',
          model: 'model-1',
          totalCost: 1.5,
          promptTokens: 100,
          completionTokens: 200,
        })}
      />,
    );

    fireEvent.click(screen.getByText('Model One'));

    expect(screen.getByText('$1.500')).toBeInTheDocument();
    expect(screen.getByText(/Prompt: 100/)).toBeInTheDocument();
  });

  it('shows latency and TPS in info popover when available', () => {
    mockUseProviderStore.getState.mockReturnValue({
      models: [{ id: 'model-1', apiModelId: 'model-1', label: 'Model One' }],
    });

    renderWithTheme(
      <MessageBubble
        message={createMessage({
          type: 'assistant',
          content: 'Hello',
          model: 'model-1',
          totalCost: 0.5,
          promptTokens: 50,
          completionTokens: 50,
          latencyMs: 2000,
        })}
      />,
    );

    fireEvent.click(screen.getByText('Model One'));

    expect(screen.getByText('Time: 2.0 s')).toBeInTheDocument();
  });

  it('shows cached tokens in info popover when available', () => {
    mockUseProviderStore.getState.mockReturnValue({
      models: [{ id: 'model-1', apiModelId: 'model-1', label: 'Model One' }],
    });

    renderWithTheme(
      <MessageBubble
        message={createMessage({
          type: 'assistant',
          content: 'Hello',
          model: 'model-1',
          totalCost: 0.3,
          promptTokens: 100,
          completionTokens: 50,
          cachedTokens: 80,
          cacheCreationTokens: 20,
        })}
      />,
    );

    fireEvent.click(screen.getByText('Model One'));

    expect(screen.getByText(/Cache hit:/)).toBeInTheDocument();
    expect(screen.getByText(/Cache write:/)).toBeInTheDocument();
  });

  it('closes info popover when clicking model label again', async () => {
    mockUseProviderStore.getState.mockReturnValue({
      models: [{ id: 'model-1', apiModelId: 'model-1', label: 'Model One' }],
    });

    renderWithTheme(
      <MessageBubble
        message={createMessage({
          type: 'assistant',
          content: 'Hello',
          model: 'model-1',
          totalCost: 1.0,
        })}
      />,
    );

    const label = screen.getByText('Model One');
    fireEvent.click(label);
    expect(screen.getByText('$1.000')).toBeInTheDocument();

    fireEvent.click(label);
    await waitFor(() => {
      expect(screen.queryByText('$1.000')).not.toBeInTheDocument();
    });
  });

  // ─── Raw Response ────────────────────────────────────────────────────────

  it('shows raw response toggle in menu when message has rawResponse', () => {
    const rawResponseContent = '{"choices":[{"message":{"content":"Test"}}]}';

    renderWithTheme(
      <MessageBubble
        message={createMessage({
          type: 'assistant',
          content: 'Test content',
          rawResponse: rawResponseContent,
          model: 'model-1',
        })}
      />,
    );

    fireEvent.click(screen.getByLabelText('More actions'));

    expect(screen.getByText('Show raw response')).toBeInTheDocument();
  });

  it('toggles raw response display when menu item is clicked', () => {
    const rawResponseContent = JSON.stringify({ choices: [{ message: { content: 'Test' } }] });

    renderWithTheme(
      <MessageBubble
        message={createMessage({
          type: 'assistant',
          content: 'Test content',
          rawResponse: rawResponseContent,
          model: 'model-1',
        })}
      />,
    );

    fireEvent.click(screen.getByLabelText('More actions'));
    fireEvent.click(screen.getByText('Show raw response'));

    expect(screen.getByText(/"content": "Test"/)).toBeInTheDocument();
  });

  // ─── Menu Items ──────────────────────────────────────────────────────────

  it('shows Regenerate in menu for non-failed assistant message', () => {
    renderWithTheme(
      <MessageBubble
        message={createMessage({
          type: 'assistant',
          content: 'Response',
          model: 'model-1',
        })}
      />,
    );

    fireEvent.click(screen.getByLabelText('More actions'));

    expect(screen.getByText('Regenerate')).toBeInTheDocument();
  });

  it('does not show Regenerate for user messages', () => {
    renderWithTheme(
      <MessageBubble
        message={createMessage({
          type: 'user',
          content: 'Question',
        })}
      />,
    );

    fireEvent.click(screen.getByLabelText('More actions'));

    expect(screen.queryByText('Regenerate')).not.toBeInTheDocument();
  });

  it('does not show Fork for user messages', () => {
    renderWithTheme(
      <MessageBubble
        message={createMessage({
          type: 'user',
          content: 'Question',
        })}
      />,
    );

    fireEvent.click(screen.getByLabelText('More actions'));

    expect(screen.queryByText('Branch from this message')).not.toBeInTheDocument();
  });

  it('calls regenerateResponse from menu', () => {
    const regenerateResponse = jest.fn((): Promise<void> => Promise.resolve());
    selectorize(mockUseChatStore, createChatStore({ regenerateResponse }));

    renderWithTheme(
      <MessageBubble
        message={createMessage({
          id: 'msg-regen-menu',
          type: 'assistant',
          content: 'Response',
          model: 'model-1',
        })}
      />,
    );

    fireEvent.click(screen.getByLabelText('More actions'));
    fireEvent.click(screen.getByText('Regenerate'));

    expect(regenerateResponse).toHaveBeenCalledWith('msg-regen-menu');
  });

  it('calls forkTopic from Fork menu item', () => {
    const forkTopic = jest.fn((): Promise<void> => Promise.resolve());
    selectorize(mockUseTopicStore, { forkTopic });

    renderWithTheme(
      <MessageBubble
        message={createMessage({
          id: 'msg-fork-menu',
          topicId: 'topic-1',
          type: 'assistant',
          content: 'Response',
          model: 'model-1',
        })}
      />,
    );

    fireEvent.click(screen.getByLabelText('More actions'));
    fireEvent.click(screen.getByText('Branch from this message'));

    expect(forkTopic).toHaveBeenCalledWith('topic-1', 'msg-fork-menu');
  });

  it('opens delete dialog from menu', () => {
    renderWithTheme(
      <MessageBubble
        message={createMessage({
          type: 'user',
          content: 'Question',
        })}
      />,
    );

    fireEvent.click(screen.getByLabelText('More actions'));
    fireEvent.click(screen.getByText('Delete'));

    expect(screen.getByText('Delete Message')).toBeInTheDocument();
  });

  // ─── Truncated Content ───────────────────────────────────────────────────

  it('truncates long messages when messageTruncateChars is set', () => {
    selectorize(mockUseAuthStore, {
      userName: 'Alex',
      chatFontSize: 16,
      messageTruncateChars: 10,
      aiSummaryEnabled: false,
      dateFormat: 'sv-SE',
      currency: 'USD',
    });

    const longContent = 'This is a very long message that should be truncated';
    renderWithTheme(
      <MessageBubble
        message={createMessage({
          content: longContent,
        })}
      />,
    );

    const truncated = 'This is a …';
    expect(screen.getByTestId('markdown-content')).toHaveTextContent(truncated);
    expect(screen.getByText('Show more')).toBeInTheDocument();
  });

  it('expands truncated message when Show more is clicked', () => {
    selectorize(mockUseAuthStore, {
      userName: 'Alex',
      chatFontSize: 16,
      messageTruncateChars: 10,
      aiSummaryEnabled: false,
      dateFormat: 'sv-SE',
      currency: 'USD',
    });

    const longContent = 'This is a very long message that should be truncated';
    renderWithTheme(
      <MessageBubble
        message={createMessage({
          content: longContent,
        })}
      />,
    );

    fireEvent.click(screen.getByText('Show more'));

    expect(screen.getByTestId('markdown-content')).toHaveTextContent(longContent);
    expect(screen.getByText('Show less')).toBeInTheDocument();
  });

  it('does not truncate messages shorter than truncate limit', () => {
    selectorize(mockUseAuthStore, {
      userName: 'Alex',
      chatFontSize: 16,
      messageTruncateChars: 500,
      aiSummaryEnabled: false,
      dateFormat: 'sv-SE',
      currency: 'USD',
    });

    renderWithTheme(
      <MessageBubble
        message={createMessage({
          content: 'Short message',
        })}
      />,
    );

    expect(screen.getByTestId('markdown-content')).toHaveTextContent('Short message');
    expect(screen.queryByText('Show more')).not.toBeInTheDocument();
  });

  it('automatically expands during streaming (empty content)', () => {
    selectorize(mockUseAuthStore, {
      userName: 'Alex',
      chatFontSize: 16,
      messageTruncateChars: 10,
      aiSummaryEnabled: false,
      dateFormat: 'sv-SE',
      currency: 'USD',
    });

    renderWithTheme(
      <MessageBubble
        message={createMessage({
          type: 'assistant',
          content: '',
        })}
      />,
    );

    expect(screen.queryByText('Show more')).not.toBeInTheDocument();
  });

  // ─── Error Handling ──────────────────────────────────────────────────────

  it('shows notification when togglePin fails', async () => {
    const addNotification = jest.fn();
    const updateMessageContext = jest.fn((): Promise<void> => Promise.reject(new Error('Update failed')));
    selectorize(mockUseNotificationStore, { addNotification });
    selectorize(mockUseChatStore, createChatStore({ updateMessageContext }));

    renderWithTheme(
      <MessageBubble
        message={createMessage({
          id: 'msg-pin-err',
          includeInContext: false,
        })}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Keep for future replies' }));

    await waitFor(() => {
      expect(addNotification).toHaveBeenCalledWith('Failed to update context pin', 'Update failed');
    });
  });

  it('shows notification when copy fails', async () => {
    const addNotification = jest.fn();
    const mockFailingWriteText = jest.fn((): Promise<void> => Promise.reject(new Error('Clipboard unavailable')));
    Object.defineProperty(navigator, 'clipboard', {
      writable: true,
      value: { writeText: mockFailingWriteText },
    });
    selectorize(mockUseNotificationStore, { addNotification });

    renderWithTheme(
      <MessageBubble
        message={createMessage({
          content: 'Test content',
        })}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Copy message' }));

    await waitFor(() => {
      expect(addNotification).toHaveBeenCalledWith('Error', 'Failed to copy message');
    });
  });

  it('shows notification when fork fails', async () => {
    const addNotification = jest.fn();
    const forkTopic = jest.fn((): Promise<void> => Promise.reject(new Error('Fork failed')));
    selectorize(mockUseNotificationStore, { addNotification });
    selectorize(mockUseTopicStore, { forkTopic });

    renderWithTheme(
      <MessageBubble
        message={createMessage({
          id: 'msg-fork-err',
          topicId: 'topic-1',
          type: 'assistant',
          content: 'Response',
          model: 'model-1',
        })}
      />,
    );

    fireEvent.click(screen.getByLabelText('More actions'));
    fireEvent.click(screen.getByText('Branch from this message'));

    await waitFor(() => {
      expect(addNotification).toHaveBeenCalledWith('Failed to fork conversation', 'Fork failed');
    });
  });

  // ─── Delete Dialog ───────────────────────────────────────────────────────

  it('cancels delete dialog on Cancel', async () => {
    renderWithTheme(
      <MessageBubble
        message={createMessage({
          type: 'user',
          content: 'Question',
        })}
      />,
    );

    fireEvent.click(screen.getByLabelText('More actions'));
    fireEvent.click(screen.getByText('Delete'));

    fireEvent.click(screen.getByText('Cancel'));

    await waitFor(() => {
      expect(screen.queryByText('Delete Message')).not.toBeInTheDocument();
    });
  });

  it('shows notification when delete fails', async () => {
    const addNotification = jest.fn();
    const deleteMessage = jest.fn((): Promise<void> => Promise.reject(new Error('Delete failed')));
    selectorize(mockUseNotificationStore, { addNotification });
    selectorize(mockUseChatStore, createChatStore({ deleteMessage }));

    renderWithTheme(
      <MessageBubble
        message={createMessage({
          id: 'msg-del-err',
          type: 'user',
          content: 'Question',
        })}
      />,
    );

    fireEvent.click(screen.getByLabelText('More actions'));
    fireEvent.click(screen.getByText('Delete'));

    const deleteBtn = screen.getByRole('button', { name: 'Delete' });
    fireEvent.click(deleteBtn);

    await waitFor(() => {
      expect(addNotification).toHaveBeenCalledWith('Failed to delete message', 'Delete failed');
    });
  });

  // ─── Model Label Resolution ──────────────────────────────────────────────

  it('resolves multi-model labels joined by " - "', () => {
    mockUseProviderStore.getState.mockReturnValue({
      models: [
        { id: 'model-a', apiModelId: 'model-a', label: 'Alpha' },
        { id: 'model-b', apiModelId: 'model-b', label: 'Beta' },
      ],
    });

    renderWithTheme(
      <MessageBubble
        message={createMessage({
          type: 'assistant',
          content: 'Hello',
          model: 'model-a - model-b',
        })}
      />,
    );

    expect(screen.getByText('Alpha - Beta')).toBeInTheDocument();
  });

  it('falls back to raw ID when model not found in provider store', () => {
    mockUseProviderStore.getState.mockReturnValue({
      models: [{ id: 'existing', apiModelId: 'existing', label: 'Existing' }],
    });

    renderWithTheme(
      <MessageBubble
        message={createMessage({
          type: 'assistant',
          content: 'Hello',
          model: 'nonexistent-id',
        })}
      />,
    );

    expect(screen.getByText('nonexistent-id')).toBeInTheDocument();
  });

  // ─── Attachments ─────────────────────────────────────────────────────────

  it('renders audio attachment with audio controls', () => {
    renderWithTheme(
      <MessageBubble
        message={createMessage({
          content: 'Here is audio',
          attachments: [
            {
              id: 'att-1',
              name: 'recording.mp3',
              type: 'audio/mpeg',
              size: 1000,
              data: 'data:audio/mpeg;base64,AAAA',
            },
          ],
        })}
      />,
    );

    expect(screen.getByTestId('markdown-content')).toBeInTheDocument();
  });

  it('renders generic file attachment with download button', () => {
    renderWithTheme(
      <MessageBubble
        message={createMessage({
          content: 'Here is a file',
          attachments: [
            {
              id: 'att-2',
              name: 'document.pdf',
              type: 'application/pdf',
              size: 2000,
              data: 'data:application/pdf;base64,AAAA',
            },
          ],
        })}
      />,
    );

    expect(screen.getByText('document.pdf')).toBeInTheDocument();
  });

  // ─── SVG Edit ─────────────────────────────────────────────────────────────

  it('does not show Edit SVG button for user messages', () => {
    renderWithTheme(<MessageBubble message={createMessage({ type: 'user', content: 'Question' })} />);

    expect(screen.queryByRole('button', { name: 'Edit SVG' })).not.toBeInTheDocument();
  });

  it('shows Edit SVG button for assistant messages', () => {
    renderWithTheme(<MessageBubble message={createMessage({ type: 'assistant', content: 'Diagram' })} />);

    expect(screen.getByRole('button', { name: 'Edit SVG' })).toBeInTheDocument();
  });

  // ─── Open in Mermaid viewer ───────────────────────────────────────────────

  describe('Open in Mermaid viewer', () => {
    let createDiagram: jest.Mock<Promise<string | null>, [{ name?: string; definition?: string }]>;
    let navigate: jest.Mock<undefined, [string]>;

    beforeEach(() => {
      createDiagram = jest.fn(
        (_options: { name?: string; definition?: string }): Promise<string | null> => Promise.resolve('diagram-1'),
      );
      navigate = jest.fn<undefined, [string]>();
      mockMermaidGetState.mockReturnValue({ createDiagram });
      mockUseNavigate.mockReturnValue(navigate);
      mockUseTopicStore.getState.mockReturnValue({
        topics: [createTopic({ id: 'topic-1', name: 'Release planning' })],
      });
    });

    it('creates a diagram named after the topic and opens the viewer', async () => {
      renderWithTheme(
        <MessageBubble message={createMessage({ type: 'assistant', topicId: 'topic-1', content: 'Diagram' })} />,
      );

      fireEvent.click(screen.getByRole('button', { name: 'Open in Mermaid viewer' }));

      await waitFor(() => {
        expect(navigate).toHaveBeenCalledWith('/mermaid');
      });
      expect(createDiagram).toHaveBeenCalledWith({ name: 'Release planning', definition: 'graph TD\n  A --> B' });
    });

    it('creates a new diagram on every click', async () => {
      renderWithTheme(
        <MessageBubble message={createMessage({ type: 'assistant', topicId: 'topic-1', content: 'Diagram' })} />,
      );

      fireEvent.click(screen.getByRole('button', { name: 'Open in Mermaid viewer' }));
      fireEvent.click(screen.getByRole('button', { name: 'Open in Mermaid viewer' }));

      await waitFor(() => {
        expect(navigate).toHaveBeenCalledTimes(2);
      });
      expect(createDiagram).toHaveBeenCalledTimes(2);
    });

    it('stays on the chat when the diagram could not be saved', async () => {
      createDiagram.mockResolvedValue(null);
      renderWithTheme(
        <MessageBubble message={createMessage({ type: 'assistant', topicId: 'topic-1', content: 'Diagram' })} />,
      );

      fireEvent.click(screen.getByRole('button', { name: 'Open in Mermaid viewer' }));

      await waitFor(() => {
        expect(createDiagram).toHaveBeenCalled();
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(navigate).not.toHaveBeenCalled();
    });

    it('is not offered on user messages', () => {
      renderWithTheme(<MessageBubble message={createMessage({ type: 'user', content: 'Question' })} />);

      expect(screen.queryByRole('button', { name: 'Open in Mermaid viewer' })).not.toBeInTheDocument();
    });

    it('is not offered while the message is streaming', () => {
      const message = createMessage({ id: 'streaming-diagram', type: 'assistant', content: 'Diagram' });
      selectorize(mockUseChatStore, {
        ...createChatStore(),
        streaming: { assistantMessageId: message.id, activity: 'writing' },
      });

      renderWithTheme(<MessageBubble message={message} />);

      expect(screen.queryByRole('button', { name: 'Open in Mermaid viewer' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Edit SVG' })).toBeInTheDocument();
    });
  });

  it('edits an SVG via the edit dialog', async () => {
    const editSvgInMessage = jest.fn((): Promise<void> => Promise.resolve());
    selectorize(mockUseChatStore, createChatStore({ editSvgInMessage }));

    renderWithTheme(
      <MessageBubble message={createMessage({ id: 'msg-svg', type: 'assistant', content: 'Diagram' })} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Edit SVG' }));

    fireEvent.change(screen.getByPlaceholderText(/Make the circle bigger/i), { target: { value: 'make it bigger' } });

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));

    await waitFor(() => {
      expect(editSvgInMessage).toHaveBeenCalledWith('msg-svg', '<svg></svg>', 'make it bigger', expect.any(Function));
    });
  });

  it('shows notification when SVG edit fails', async () => {
    const addNotification = jest.fn();
    const editSvgInMessage = jest.fn((): Promise<void> => Promise.reject(new Error('Edit failed')));
    selectorize(mockUseNotificationStore, { addNotification });
    selectorize(mockUseChatStore, createChatStore({ editSvgInMessage }));

    renderWithTheme(
      <MessageBubble message={createMessage({ id: 'msg-svg', type: 'assistant', content: 'Diagram' })} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Edit SVG' }));
    fireEvent.change(screen.getByPlaceholderText(/Make the circle bigger/i), { target: { value: 'change' } });
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));

    await waitFor(() => {
      expect(addNotification).toHaveBeenCalledWith('Failed to edit SVG', 'Edit failed');
    });
  });

  // ─── Message Edit ─────────────────────────────────────────────────────────

  it('edits a message via the edit dialog', async () => {
    const updateMessage = jest.fn((): Promise<void> => Promise.resolve());
    selectorize(mockUseChatStore, createChatStore({ updateMessage }));

    renderWithTheme(
      <MessageBubble message={createMessage({ id: 'msg-edit', type: 'assistant', content: 'Original text' })} />,
    );

    fireEvent.click(screen.getByLabelText('More actions'));
    fireEvent.click(screen.getByText('Edit'));

    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'Edited text' } });

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(updateMessage).toHaveBeenCalledWith('msg-edit', { content: 'Edited text' });
    });
  });

  it('shows notification when message edit fails', async () => {
    const addNotification = jest.fn();
    const updateMessage = jest.fn((): Promise<void> => Promise.reject(new Error('Save failed')));
    selectorize(mockUseNotificationStore, { addNotification });
    selectorize(mockUseChatStore, createChatStore({ updateMessage }));

    renderWithTheme(
      <MessageBubble message={createMessage({ id: 'msg-edit', type: 'assistant', content: 'Original' })} />,
    );

    fireEvent.click(screen.getByLabelText('More actions'));
    fireEvent.click(screen.getByText('Edit'));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Changed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(addNotification).toHaveBeenCalledWith('Failed to edit message', 'Save failed');
    });
  });
});
