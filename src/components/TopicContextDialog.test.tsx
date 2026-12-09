import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import TopicContextDialog from './TopicContextDialog';
import { useChatStore } from '../store/ChatStore';
import { useNotificationStore } from '../store/NotificationStore';
import { useAuthStore } from '../store/AuthStore';
import { estimateTokens } from '../services/estimateTokens';

jest.mock('../services/estimateTokens', () => ({
  estimateTokens: jest.fn(() => ({ promptTokens: 42, completionTokens: 0, totalTokens: 42 })),
}));

interface ChatStoreSlice {
  buildFullContext: (
    topicId: string,
    userMessagePreview?: string,
  ) => Promise<
    {
      message: { role: 'system' | 'user' | 'assistant'; content: string };
      sourceLabel: string;
      messageId?: string;
      messageType?: string;
      isConversationMessage?: boolean;
    }[]
  >;
  updateMessageContext: (messageId: string, includeInContext: boolean) => Promise<void>;
  selectedModel: { contextWindow: number; supportsTools: boolean; maxTokensOverride?: number | null };
}

jest.mock('../store/ChatStore', () => ({
  useChatStore: jest.fn(),
}));

jest.mock('../store/NotificationStore', () => ({
  useNotificationStore: jest.fn(),
}));

jest.mock('../store/AuthStore', () => ({
  useAuthStore: jest.fn(),
}));

const mockUseChatStore = useChatStore as unknown as jest.Mock<ChatStoreSlice>;
const mockUseNotificationStore = useNotificationStore as unknown as jest.Mock<{
  addNotification: (title: string, message: string) => void;
}>;
const mockUseAuthStore = useAuthStore as unknown as jest.Mock<{
  maxContextTokens: number;
  messageRetrievalEnabled: boolean;
}>;
const mockEstimateTokens = estimateTokens as jest.MockedFunction<typeof estimateTokens>;

describe('TopicContextDialog', () => {
  let writeTextMock: jest.MockedFunction<(text: string) => Promise<void>>;

  beforeEach(() => {
    jest.clearAllMocks();
    mockEstimateTokens.mockReturnValue({ promptTokens: 42, completionTokens: 0, totalTokens: 42 });

    writeTextMock = jest.fn((_: string): Promise<void> => Promise.resolve());

    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: writeTextMock,
      },
      writable: true,
    });

    mockUseNotificationStore.mockReturnValue({ addNotification: jest.fn() });
    mockUseAuthStore.mockReturnValue({
      maxContextTokens: 16000,
      messageRetrievalEnabled: false,
    });
    mockUseChatStore.mockReturnValue({
      buildFullContext: (): Promise<
        {
          message: { role: 'system' | 'user' | 'assistant'; content: string };
          sourceLabel: string;
          isConversationMessage?: boolean;
        }[]
      > =>
        Promise.resolve([
          {
            message: { role: 'user', content: 'Hello context' },
            sourceLabel: 'Conversation: user',
            isConversationMessage: true,
          },
        ]),
      updateMessageContext: (): Promise<void> => Promise.resolve(),
      selectedModel: { contextWindow: 128000, supportsTools: false },
    });
  });

  it('CTX-04 reserves completion tokens when predicting dropped conversation turns', async () => {
    mockUseAuthStore.mockReturnValue({ maxContextTokens: 6000, messageRetrievalEnabled: false });
    mockEstimateTokens.mockImplementation((messages): ReturnType<typeof estimateTokens> => {
      const promptTokens = messages.reduce(
        (total, message) => total + (typeof message.content === 'string' ? message.content.length : 0),
        0,
      );
      return { promptTokens, completionTokens: 0, totalTokens: promptTokens };
    });
    const entries = Array.from({ length: 4 }, (_, index) => ({
      message: {
        role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
        content: `Turn ${index + 1} `.padEnd(1000, '.'),
      },
      sourceLabel: `Entry ${index + 1}`,
      messageId: `message-${index}`,
      isConversationMessage: true,
    }));
    mockUseChatStore.mockReturnValue({
      buildFullContext: (): ReturnType<ChatStoreSlice['buildFullContext']> => Promise.resolve(entries),
      updateMessageContext: (): Promise<void> => Promise.resolve(),
      selectedModel: { contextWindow: 128000, supportsTools: false },
    });
    render(
      <TopicContextDialog
        open
        topicId="topic-1"
        onClose={jest.fn()}
      />,
    );
    await screen.findByText('Entry 1');
    // 6,000 budget, half of it reserved for the reply: 3,000 prompt tokens fit three of the four turns.
    expect(screen.queryAllByText('will be dropped')).toHaveLength(1);
  });

  describe('context budget shared with the request builder', () => {
    const lengthEstimate = (messages: Parameters<typeof estimateTokens>[0]): ReturnType<typeof estimateTokens> => {
      const promptTokens = messages.reduce(
        (total, message) => total + (typeof message.content === 'string' ? message.content.length : 0),
        0,
      );
      return { promptTokens, completionTokens: 0, totalTokens: promptTokens };
    };
    const renderWithHistory = async (
      maxContextTokens: number,
      selectedModel: ChatStoreSlice['selectedModel'],
    ): Promise<void> => {
      mockUseAuthStore.mockReturnValue({ maxContextTokens, messageRetrievalEnabled: false });
      mockEstimateTokens.mockImplementation(lengthEstimate);
      const entries = Array.from({ length: 4 }, (_, index) => ({
        message: {
          role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
          content: `Turn ${index + 1} `.padEnd(500, '.'),
        },
        sourceLabel: `Entry ${index + 1}`,
        messageId: `message-${index}`,
        isConversationMessage: true,
      }));
      mockUseChatStore.mockReturnValue({
        buildFullContext: (): ReturnType<ChatStoreSlice['buildFullContext']> => Promise.resolve(entries),
        updateMessageContext: (): Promise<void> => Promise.resolve(),
        selectedModel,
      });
      render(
        <TopicContextDialog
          open
          topicId="topic-1"
          onClose={jest.fn()}
        />,
      );
      await screen.findByText('Entry 1');
    };

    it('predicts no dropped turns for a 2,000-token history at the 4,000-token setting', async () => {
      await renderWithHistory(4000, { contextWindow: 128000, supportsTools: false });

      expect(screen.queryAllByText('will be dropped')).toHaveLength(0);
    });

    it('predicts no dropped turns when the reply reserve is larger than the context setting', async () => {
      await renderWithHistory(16000, { contextWindow: 262144, supportsTools: false, maxTokensOverride: 32768 });

      expect(screen.queryAllByText('will be dropped')).toHaveLength(0);
    });
  });

  it('uses standard word-break on content preview text, not aggressive anywhere breaking', async () => {
    render(
      <TopicContextDialog
        open
        topicId="topic-1"
        onClose={jest.fn()}
      />,
    );

    await screen.findByText('Hello context');

    const styleTags = document.querySelectorAll('style');
    let combinedCSS = '';
    styleTags.forEach((tag) => {
      combinedCSS += tag.textContent;
    });

    expect(combinedCSS).not.toContain('overflow-wrap:anywhere');
    expect(combinedCSS).not.toContain('word-break:break-word');
  });

  it('loads context entries, supports copy, and closes dialog', async () => {
    const onClose = jest.fn((): void => undefined);

    render(
      <TopicContextDialog
        open
        topicId="topic-1"
        onClose={onClose}
      />,
    );

    expect(await screen.findByText('Hello context')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Copy as JSON' }));

    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Done' }));

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
