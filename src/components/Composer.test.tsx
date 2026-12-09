import type { JSX } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { create } from 'zustand';
import Composer from './Composer';
import { useAuthStore } from '../store/AuthStore';
import { useProviderStore } from '../store/ProviderStore';
import { useChatStore } from '../store/ChatStore';
import { useTopicStore } from '../store/TopicStore';
import { useNotificationStore } from '../store/NotificationStore';
import { UserChatModel, LlmProvider } from '../types/provider';
import { Topic, Message, Attachment } from '../database/AthenaDb';
import { useUiStore } from '../store/UiStore';
import { createUserChatModel, createLlmProvider, createTopic as createTopicFixture, selectorize } from '../testUtils';

jest.mock('./TopicContextDialog', () => {
  function MockTopicContextDialog(): JSX.Element {
    return <div>Topic Context Dialog</div>;
  }

  MockTopicContextDialog.displayName = 'MockTopicContextDialog';
  return MockTopicContextDialog;
});
jest.mock('./ScratchpadDialog', () => {
  function MockScratchpadDialog(): JSX.Element {
    return <div>Scratchpad Dialog</div>;
  }

  MockScratchpadDialog.displayName = 'MockScratchpadDialog';
  return MockScratchpadDialog;
});
jest.mock('../store/AuthStore', () => ({
  useAuthStore: jest.fn(),
}));
jest.mock('../store/ProviderStore', () => ({
  useProviderStore: jest.fn(),
}));
jest.mock('../store/TopicStore', () => ({
  useTopicStore: jest.fn(),
}));
jest.mock('../store/NotificationStore', () => ({
  useNotificationStore: jest.fn(),
}));
jest.mock('../store/ChatStore', () => ({
  useChatStore: Object.assign(jest.fn(), { getState: jest.fn() }),
}));
jest.mock('../store/UiStore', () => ({
  useUiStore: Object.assign(jest.fn(), { getState: jest.fn() }),
}));

interface AuthStoreSlice {
  chatWidth: 'sm' | 'md' | 'lg' | 'xl' | 'full';
  setChatWidth: (width: 'sm' | 'md' | 'lg' | 'xl' | 'full') => void;
  chatFontSize: number;
  setChatFontSize: (size: number) => void;
  predefinedPrompts: { id: string; name: string; content: string }[];
  defaultMaxContextMessages: number;
  showCameraButton: 'auto' | 'always' | 'never';
  ttsEnabled: boolean;
  ttsVoiceId: string;
  currency: string;
}

interface ProviderStoreSlice {
  getAvailableModels: () => UserChatModel[];
  getProviderForModel: (model: UserChatModel) => LlmProvider | undefined;
  providers: LlmProvider[];
  hasWebSearchProvider: () => boolean;
}

interface ChatStoreSlice {
  selectedModel: UserChatModel;
  setSelectedModel: (model: UserChatModel) => void;
  temperature: number;
  setTemperature: (temp: number) => void;
  currentTopicId: string | null;
  currentRequestTopicId?: string | null;
  streaming?: { topicId: string; assistantMessageId: string; content: string; reasoning: string } | null;
  stopSending: jest.Mock<Promise<string | null>>;
  messagesByTopic: Record<string, Message[] | undefined>;
  webSearchEnabled: boolean;
  setWebSearchEnabled: (value: boolean) => void;
  imageGenerationEnabled: boolean;
  setImageGenerationEnabled: (value: boolean) => void;
  musicGenerationEnabled: boolean;
  setMusicGenerationEnabled: (value: boolean) => void;
}

interface TopicStoreSlice {
  topics: Topic[];
  updateTopicMaxContextMessages: (id: string, maxContextMessages: number) => Promise<void>;
  updateTopicPromptSelection: (id: string, selectedPromptIds: string[]) => Promise<void>;
}

interface NotificationStoreSlice {
  addNotification: (title: string, message?: string) => void;
}

type OnSendHandler = (content: string, attachments?: Attachment[]) => void;

type UseChatStoreMock = jest.Mock<ChatStoreSlice> & {
  getState: jest.Mock<{ currentTopicId: string | null }>;
};

const mockUseAuthStore = useAuthStore as unknown as jest.Mock<AuthStoreSlice>;
const mockUseProviderStore = useProviderStore as unknown as jest.Mock<ProviderStoreSlice>;
const mockUseChatStore = useChatStore as unknown as UseChatStoreMock;
const mockUseTopicStore = useTopicStore as unknown as jest.Mock<TopicStoreSlice>;
const mockUseNotificationStore = useNotificationStore as unknown as jest.Mock<NotificationStoreSlice>;
const mockUseUiStore = useUiStore as unknown as jest.Mock & { getState: jest.Mock };

class MockFileReader {
  public result: string | ArrayBuffer | null = null;
  public onload: ((this: FileReader, ev: ProgressEvent<FileReader>) => unknown) | null = null;
  public onerror: ((this: FileReader, ev: ProgressEvent<FileReader>) => unknown) | null = null;

  readAsDataURL(file: Blob): void {
    this.result = `data:${file.type};base64,mock-data`;
    if (this.onload) {
      this.onload.call(this as unknown as FileReader, new ProgressEvent('load') as ProgressEvent<FileReader>);
    }
  }
}

interface MockRecognition {
  start: jest.Mock;
  stop: jest.Mock;
  abort: jest.Mock;
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEvent) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
}

function createMockRecognitionEvent(
  segments: { transcript: string; isFinal: boolean }[],
  resultIndex = 0,
): SpeechRecognitionEvent {
  const results = segments.map((segment) => {
    const alternative: SpeechRecognitionAlternative = { transcript: segment.transcript, confidence: 1 };
    const result: SpeechRecognitionResult = {
      isFinal: segment.isFinal,
      length: 1,
      item: (_index: number): SpeechRecognitionAlternative => alternative,
      0: alternative,
      [Symbol.iterator]: (): ArrayIterator<SpeechRecognitionAlternative> => [alternative][Symbol.iterator](),
    };
    return result;
  });

  const resultsList = {
    length: results.length,
    item: (index: number): SpeechRecognitionResult => results[index],
    [Symbol.iterator]: function* (): IterableIterator<SpeechRecognitionResult> {
      for (const result of results) yield result;
    },
  };
  results.forEach((result, index) => {
    (resultsList as unknown as Record<number, SpeechRecognitionResult>)[index] = result;
  });

  return {
    resultIndex,
    results: resultsList as unknown as SpeechRecognitionResultList,
  } as SpeechRecognitionEvent;
}

describe('Composer', () => {
  let authStore: AuthStoreSlice;
  let providerStore: ProviderStoreSlice;
  let chatStore: ChatStoreSlice;
  let topicStore: TopicStoreSlice;
  let notificationStore: NotificationStoreSlice;
  let onSend: jest.MockedFunction<OnSendHandler>;
  let consoleErrorSpy: jest.SpyInstance<void, Parameters<typeof console.error>>;
  let mockRecognition: MockRecognition;

  beforeEach(() => {
    jest.clearAllMocks();

    let uuidCounter = 0;

    mockRecognition = {
      start: jest.fn(),
      stop: jest.fn(),
      abort: jest.fn(),
      continuous: false,
      interimResults: false,
      lang: '',
      onresult: null,
      onerror: null,
      onend: null,
    };

    const MockSpeechRecognition = jest.fn((): MockRecognition => mockRecognition);

    Object.defineProperty(window, 'SpeechRecognition', {
      value: MockSpeechRecognition,
      writable: true,
      configurable: true,
    });
    Object.defineProperty(window, 'webkitSpeechRecognition', {
      value: undefined,
      writable: true,
      configurable: true,
    });

    Object.defineProperty(globalThis, 'crypto', {
      value: { randomUUID: jest.fn((): string => `generated-uuid-${++uuidCounter}`) },
      writable: true,
    });
    Object.defineProperty(window, 'requestAnimationFrame', {
      value: (callback: FrameRequestCallback): number => {
        callback(0);
        return 0;
      },
      writable: true,
    });
    Object.defineProperty(window, 'FileReader', {
      value: MockFileReader,
      writable: true,
    });
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation((...args: unknown[]): void => {
      const [firstArg] = args;
      if (
        typeof firstArg === 'string' &&
        firstArg.includes("The Menu component doesn't accept a Fragment as a child.")
      ) {
        return;
      }
    });

    authStore = {
      chatWidth: 'lg',
      setChatWidth: jest.fn(),
      chatFontSize: 16,
      setChatFontSize: jest.fn(),
      predefinedPrompts: [{ id: 'prompt-1', name: 'System Prompt', content: 'Prompt content' }],
      defaultMaxContextMessages: 10,
      showCameraButton: 'never',
      ttsEnabled: false,
      ttsVoiceId: 'English_Graceful_Lady',
      currency: 'SEK',
    };

    const selectedModel = createUserChatModel({
      id: 'builtin-kimi-k2-turbo',
      label: 'Kimi K2 Turbo Preview',
      apiModelId: 'kimi-k2-turbo-preview',
      providerId: 'builtin-moonshot',
      input: 1.15,
      cachedInput: 0.12,
      output: 4.5,
      streaming: true,
      supportsTemperature: true,
      supportsTools: true,
      supportsVision: true,
      supportsFiles: true,
      isBuiltIn: true,
    });
    const selectedProvider = createLlmProvider({
      id: 'builtin-moonshot',
      name: 'Moonshot',
      baseUrl: 'https://api.moonshot.ai/v1/chat/completions',
      apiKeyEncrypted: 'encrypted-key',
      supportsWebSearch: true,
      requiresReasoningFallback: true,
      isBuiltIn: true,
    });

    providerStore = {
      getAvailableModels: (): UserChatModel[] => [selectedModel],
      getProviderForModel: (): LlmProvider => selectedProvider,
      providers: [selectedProvider],
      hasWebSearchProvider: (): boolean => true,
    };

    chatStore = {
      selectedModel,
      setSelectedModel: jest.fn(),
      temperature: 1,
      setTemperature: jest.fn(),
      currentTopicId: 'topic-1',
      stopSending: jest.fn((): Promise<string | null> => Promise.resolve(null)),
      messagesByTopic: { 'topic-1': [] },
      webSearchEnabled: false,
      setWebSearchEnabled: jest.fn(),
      imageGenerationEnabled: true,
      setImageGenerationEnabled: jest.fn(),
      musicGenerationEnabled: true,
      setMusicGenerationEnabled: jest.fn(),
    };

    topicStore = {
      topics: [createTopicFixture({ id: 'topic-1', name: 'Topic 1' })],
      updateTopicMaxContextMessages: jest.fn((): Promise<void> => Promise.resolve()),
      updateTopicPromptSelection: jest.fn((): Promise<void> => Promise.resolve()),
    };

    notificationStore = {
      addNotification: jest.fn(),
    };

    onSend = jest.fn<ReturnType<OnSendHandler>, Parameters<OnSendHandler>>();

    mockUseAuthStore.mockReturnValue(authStore);
    mockUseProviderStore.mockReturnValue(providerStore);
    selectorize(mockUseChatStore, chatStore);
    mockUseChatStore.getState.mockReturnValue({ currentTopicId: 'topic-1' });
    mockUseTopicStore.mockReturnValue(topicStore);
    mockUseNotificationStore.mockReturnValue(notificationStore);
    selectorize(mockUseUiStore, { currentlySpeakingMessageId: null, isMobile: false });
    mockUseUiStore.getState.mockReturnValue({ setCurrentlySpeakingMessageId: jest.fn() });
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  it('moves all controls together when the minimum input width no longer fits', () => {
    const originalObserver = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver');
    let resizeCallback: ResizeObserverCallback | undefined;
    const disconnectObserver = jest.fn((): void => undefined);
    const observer: ResizeObserver = {
      observe: jest.fn((): void => undefined),
      unobserve: jest.fn((): void => undefined),
      disconnect: disconnectObserver,
    };
    const observerConstructor = jest
      .fn<ResizeObserver, [ResizeObserverCallback]>()
      .mockImplementation((callback): ResizeObserver => {
        resizeCallback = callback;
        return observer;
      });
    Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: observerConstructor });
    const rowWidth = jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(655);
    const controlWidth = jest.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(160);

    try {
      const { container, unmount } = render(
        <Composer
          sending={false}
          onSend={onSend}
          isMobile={false}
        />,
      );
      const row = container.querySelector('[data-layout]');
      expect(row).toHaveAttribute('data-layout', 'stacked');

      rowWidth.mockReturnValue(656);
      act((): void => resizeCallback?.([], observer));
      expect(row).toHaveAttribute('data-layout', 'inline');
      expect(row).toHaveStyle({ gridTemplateColumns: 'auto minmax(320px, 1fr) auto' });

      controlWidth.mockReturnValue(180);
      act((): void => resizeCallback?.([], observer));
      expect(row).toHaveAttribute('data-layout', 'stacked');
      expect(screen.getByRole('toolbar', { name: 'Message tools' })).toBeVisible();

      unmount();
      expect(disconnectObserver).toHaveBeenCalled();
    } finally {
      rowWidth.mockRestore();
      controlWidth.mockRestore();
      if (originalObserver) Object.defineProperty(globalThis, 'ResizeObserver', originalObserver);
      else Reflect.deleteProperty(globalThis, 'ResizeObserver');
    }
  });

  it('sends the composed message and clears the input', () => {
    render(
      <Composer
        sending={false}
        onSend={onSend}
        isMobile={false}
      />,
    );

    fireEvent.change(screen.getByPlaceholderText('Type your message...'), { target: { value: 'Hello Athena' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send Message' }));

    expect(onSend).toHaveBeenCalledWith('Hello Athena', []);
    expect(screen.getByPlaceholderText('Type your message...')).toHaveValue('');
  });

  it('restores the stopped content when generation is cancelled on the same topic', async () => {
    chatStore.stopSending = jest.fn((): Promise<string | null> => Promise.resolve('Recovered draft'));
    selectorize(mockUseChatStore, chatStore);

    render(
      <Composer
        sending
        onSend={onSend}
        isMobile={false}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Stop Generation' }));

    await waitFor(() => {
      expect(chatStore.stopSending).toHaveBeenCalledTimes(1);
      expect(screen.getByDisplayValue('Recovered draft')).toBeInTheDocument();
    });
  });

  it('enables web search and disables conflicting generation modes', () => {
    render(
      <Composer
        sending={false}
        onSend={onSend}
        isMobile={false}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Toggle Web Search' }));

    expect(chatStore.setImageGenerationEnabled).toHaveBeenCalledWith(false);
    expect(chatStore.setMusicGenerationEnabled).toHaveBeenCalledWith(false);
    expect(chatStore.setWebSearchEnabled).toHaveBeenCalledWith(true);
  });

  it('adds and removes an uploaded image attachment', async () => {
    const { container } = render(
      <Composer
        sending={false}
        onSend={onSend}
        isMobile={false}
      />,
    );
    const input = container.querySelector('input[type="file"][multiple]');

    expect(input).not.toBeNull();

    const file = new File(['image-bytes'], 'diagram.png', { type: 'image/png' });
    fireEvent.change(input as HTMLInputElement, { target: { files: [file] } });

    await waitFor(() => {
      expect(screen.getByText('diagram.png')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Remove attachment diagram.png' }));

    await waitFor(() => {
      expect(screen.queryByText('diagram.png')).not.toBeInTheDocument();
    });
  });

  it('notifies when an uploaded file exceeds the size limit', async () => {
    const { container } = render(
      <Composer
        sending={false}
        onSend={onSend}
        isMobile={false}
      />,
    );
    const input = container.querySelector('input[type="file"][multiple]');

    expect(input).not.toBeNull();

    const oversizedFile = new File(['too-large'], 'large.png', { type: 'image/png' });
    Object.defineProperty(oversizedFile, 'size', { value: 11 * 1024 * 1024 });

    fireEvent.change(input as HTMLInputElement, { target: { files: [oversizedFile] } });

    await waitFor(() => {
      expect(notificationStore.addNotification).toHaveBeenCalledWith(
        'File too large',
        'large.png exceeds the 10MB limit.',
      );
    });
  });

  it('supports adding and deleting extra pages in expanded mode', async () => {
    render(
      <Composer
        sending={false}
        onSend={onSend}
        isMobile={false}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Expand message composer' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add page' }));

    expect(screen.getByText('Page 2')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Delete page Page 2' }));

    await waitFor(() => {
      expect(screen.queryByText('Page 2')).not.toBeInTheDocument();
    });
  });
  it('hides the temperature selection UI when the model does not accept a temperature', () => {
    const forcedModel = createUserChatModel({ supportsTemperature: false });
    chatStore.selectedModel = forcedModel;
    providerStore.getAvailableModels = (): UserChatModel[] => [forcedModel];
    selectorize(mockUseChatStore, chatStore);
    mockUseProviderStore.mockReturnValue(providerStore);

    render(
      <Composer
        sending={false}
        onSend={onSend}
        isMobile={false}
      />,
    );

    // Open the settings menu
    fireEvent.click(screen.getByRole('button', { name: 'Chat settings' }));

    // Verify "Temperature Presets" is NOT in the document
    expect(screen.queryByText('Temperature Presets')).not.toBeInTheDocument();
  });

  it('shows the temperature selection UI when the model accepts a temperature', () => {
    const normalModel = createUserChatModel({ supportsTemperature: true });
    chatStore.selectedModel = normalModel;
    providerStore.getAvailableModels = (): UserChatModel[] => [normalModel];
    selectorize(mockUseChatStore, chatStore);
    mockUseProviderStore.mockReturnValue(providerStore);

    render(
      <Composer
        sending={false}
        onSend={onSend}
        isMobile={false}
      />,
    );

    // Open the settings menu
    fireEvent.click(screen.getByRole('button', { name: 'Chat settings' }));

    // Verify "Temperature Presets" is in the document
    expect(screen.getByText('Temperature Presets')).toBeInTheDocument();
  });

  it('shows MicIcon and is enabled on mobile with empty input', () => {
    render(
      <Composer
        sending={false}
        onSend={onSend}
        isMobile
      />,
    );

    const micButton = screen.getByRole('button', { name: 'Start Voice Input' });
    expect(micButton).toBeInTheDocument();
    expect(micButton).not.toBeDisabled();
  });

  it('starts speech recognition when mic button is clicked on mobile', () => {
    render(
      <Composer
        sending={false}
        onSend={onSend}
        isMobile
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Start Voice Input' }));

    expect(mockRecognition.start).toHaveBeenCalledTimes(1);
    expect(mockRecognition.continuous).toBe(true);
    expect(mockRecognition.interimResults).toBe(true);
    expect(mockRecognition.lang).toBe('en-US');
  });

  it('fills input with live transcript but does not auto-send on interim results', () => {
    render(
      <Composer
        sending={false}
        onSend={onSend}
        isMobile
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Start Voice Input' }));

    const handler = mockRecognition.onresult;
    expect(handler).not.toBeNull();

    if (handler) {
      act(() => {
        handler(createMockRecognitionEvent([{ transcript: 'Hello', isFinal: false }]));
      });
    }

    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByPlaceholderText<HTMLInputElement>('Message...').value).toBe('Hello');
  });

  it('accumulates final results and does not send while recording', () => {
    render(
      <Composer
        sending={false}
        onSend={onSend}
        isMobile
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Start Voice Input' }));

    const handler = mockRecognition.onresult;
    expect(handler).not.toBeNull();

    if (handler) {
      act(() => {
        handler(createMockRecognitionEvent([{ transcript: 'Hello ', isFinal: true }], 0));
        handler(
          createMockRecognitionEvent(
            [
              { transcript: 'Hello ', isFinal: true },
              { transcript: 'world', isFinal: false },
            ],
            1,
          ),
        );
      });
    }

    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByPlaceholderText<HTMLInputElement>('Message...').value).toBe('Hello world');
  });

  it('fills input with final transcript on recognition end without auto-sending', () => {
    render(
      <Composer
        sending={false}
        onSend={onSend}
        isMobile
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Start Voice Input' }));

    const onResult = mockRecognition.onresult;
    if (onResult) {
      act(() => {
        onResult(createMockRecognitionEvent([{ transcript: 'Hello world', isFinal: true }]));
      });
    }

    const onEnd = mockRecognition.onend;
    if (onEnd) {
      act(() => {
        onEnd();
      });
    }

    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByPlaceholderText<HTMLInputElement>('Message...').value).toBe('Hello world');
  });

  it('does not populate input from whitespace-only speech', () => {
    render(
      <Composer
        sending={false}
        onSend={onSend}
        isMobile
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Start Voice Input' }));

    const onResult = mockRecognition.onresult;
    if (onResult) {
      act(() => {
        onResult(createMockRecognitionEvent([{ transcript: '   ', isFinal: true }]));
      });
    }
    const onEnd = mockRecognition.onend;
    if (onEnd) {
      act(() => {
        onEnd();
      });
    }

    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByPlaceholderText<HTMLInputElement>('Message...').value).toBe('');
  });

  it('stops recording after a silence timeout and fills input without sending', () => {
    jest.useFakeTimers();
    render(
      <Composer
        sending={false}
        onSend={onSend}
        isMobile
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Start Voice Input' }));

    const onResult = mockRecognition.onresult;
    if (onResult) {
      act(() => {
        onResult(createMockRecognitionEvent([{ transcript: 'Hello world', isFinal: true }]));
      });
    }

    act(() => {
      jest.advanceTimersByTime(2000);
    });

    expect(mockRecognition.stop).toHaveBeenCalledTimes(1);

    const onEnd = mockRecognition.onend;
    if (onEnd) {
      act(() => {
        onEnd();
      });
    }

    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByPlaceholderText<HTMLInputElement>('Message...').value).toBe('Hello world');

    jest.useRealTimers();
  });

  it('sends the filled transcript when Send is pressed after recording', () => {
    render(
      <Composer
        sending={false}
        onSend={onSend}
        isMobile
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Start Voice Input' }));

    const onResult = mockRecognition.onresult;
    if (onResult) {
      act(() => {
        onResult(createMockRecognitionEvent([{ transcript: 'Hello world', isFinal: true }]));
      });
    }
    const onEnd = mockRecognition.onend;
    if (onEnd) {
      act(() => {
        onEnd();
      });
    }

    fireEvent.click(screen.getByRole('button', { name: 'Send Message' }));

    expect(onSend).toHaveBeenCalledWith('Hello world', []);
  });

  it('stops speech recognition when mic button is clicked while listening', () => {
    render(
      <Composer
        sending={false}
        onSend={onSend}
        isMobile
      />,
    );

    // Start listening
    fireEvent.click(screen.getByRole('button', { name: 'Start Voice Input' }));
    expect(mockRecognition.start).toHaveBeenCalledTimes(1);

    // Click again to stop — button now shows "Stop Voice Input"
    fireEvent.click(screen.getByRole('button', { name: 'Stop Voice Input' }));

    expect(mockRecognition.stop).toHaveBeenCalledTimes(1);
  });

  it('shows SendIcon on mobile when input has text', () => {
    render(
      <Composer
        sending={false}
        onSend={onSend}
        isMobile
      />,
    );

    fireEvent.change(screen.getByPlaceholderText('Message...'), { target: { value: 'Hello' } });

    const sendButton = screen.getByRole('button', { name: 'Send Message' });
    expect(sendButton).toBeInTheDocument();
    expect(sendButton).not.toBeDisabled();

    fireEvent.click(sendButton);
    expect(onSend).toHaveBeenCalledWith('Hello', []);
  });

  it('shows StopCircleIcon and Stop Reading tooltip when TTS is active and input is empty', () => {
    selectorize(mockUseUiStore, { currentlySpeakingMessageId: 'some-msg-id' });

    render(
      <Composer
        sending={false}
        onSend={onSend}
        isMobile={false}
      />,
    );

    const stopButton = screen.getByRole('button', { name: 'Stop Reading' });
    expect(stopButton).toBeInTheDocument();
    expect(stopButton).not.toBeDisabled();
  });

  it('notifies user when microphone permission is denied', () => {
    render(
      <Composer
        sending={false}
        onSend={onSend}
        isMobile
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Start Voice Input' }));

    const handler = mockRecognition.onerror;
    expect(handler).not.toBeNull();

    if (handler) {
      handler({ error: 'not-allowed' } as SpeechRecognitionErrorEvent);
    }

    expect(notificationStore.addNotification).toHaveBeenCalledWith(
      'Microphone access denied',
      'Please allow microphone access in your browser settings.',
    );
  });

  it('notifies user on speech recognition network error', () => {
    render(
      <Composer
        sending={false}
        onSend={onSend}
        isMobile
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Start Voice Input' }));

    const handler = mockRecognition.onerror;
    expect(handler).not.toBeNull();

    if (handler) {
      handler({ error: 'network' } as SpeechRecognitionErrorEvent);
    }

    expect(notificationStore.addNotification).toHaveBeenCalledWith(
      'Speech recognition error',
      'A network error occurred. Please check your connection.',
    );
  });

  it('does not notify on silent error types (aborted, no-speech)', () => {
    render(
      <Composer
        sending={false}
        onSend={onSend}
        isMobile
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Start Voice Input' }));

    const handler = mockRecognition.onerror;
    expect(handler).not.toBeNull();

    if (handler) {
      handler({ error: 'aborted' } as SpeechRecognitionErrorEvent);
      handler({ error: 'no-speech' } as SpeechRecognitionErrorEvent);
    }

    expect(notificationStore.addNotification).not.toHaveBeenCalled();
  });

  it('notifies user on unknown speech recognition error', () => {
    render(
      <Composer
        sending={false}
        onSend={onSend}
        isMobile
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Start Voice Input' }));

    const handler = mockRecognition.onerror;
    expect(handler).not.toBeNull();

    if (handler) {
      handler({ error: 'audio-capture' } as SpeechRecognitionErrorEvent);
    }

    expect(notificationStore.addNotification).toHaveBeenCalledWith(
      'Speech recognition error',
      'Recognition failed: audio-capture',
    );
  });

  it('stops speech recognition on unmount', () => {
    const { unmount } = render(
      <Composer
        sending={false}
        onSend={onSend}
        isMobile
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Start Voice Input' }));
    expect(mockRecognition.start).toHaveBeenCalledTimes(1);

    unmount();

    expect(mockRecognition.stop).toHaveBeenCalledTimes(1);
  });

  it('opens Inspect dialog when Inspect button is clicked', () => {
    render(
      <Composer
        sending={false}
        onSend={onSend}
        isMobile={false}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Chat settings' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Tools' }));
    fireEvent.click(screen.getByRole('button', { name: 'Inspect the full LLM context payload' }));

    expect(screen.getByText('Topic Context Dialog')).toBeInTheDocument();
  });

  it('opens Scratchpad dialog when Scratchpad button is clicked', () => {
    render(
      <Composer
        sending={false}
        onSend={onSend}
        isMobile={false}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Chat settings' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Tools' }));
    fireEvent.click(screen.getByRole('button', { name: 'View AI persistent memory' }));

    expect(screen.getByText('Scratchpad Dialog')).toBeInTheDocument();
  });

  it('changes chat width when width button is clicked', () => {
    render(
      <Composer
        sending={false}
        onSend={onSend}
        isMobile={false}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Chat settings' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Appearance' }));
    fireEvent.click(screen.getByRole('button', { name: 'Extra Wide (1500px)' }));

    expect(authStore.setChatWidth).toHaveBeenCalledWith('xl');
  });

  it('changes font size when font size button is clicked', () => {
    render(
      <Composer
        sending={false}
        onSend={onSend}
        isMobile={false}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Chat settings' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Appearance' }));
    expect(screen.getByText('Font Size')).toBeVisible();
    expect(screen.getByText('Active Model')).not.toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '18' }));

    expect(authStore.setChatFontSize).toHaveBeenCalledWith(18);
  });

  it('calls handleSend on Enter key press when not on mobile', () => {
    render(
      <Composer
        sending={false}
        onSend={onSend}
        isMobile={false}
      />,
    );

    fireEvent.change(screen.getByPlaceholderText('Type your message...'), { target: { value: 'Hello' } });
    fireEvent.keyDown(screen.getByPlaceholderText('Type your message...'), {
      key: 'Enter',
      keyCode: 13,
      shiftKey: false,
    });

    expect(onSend).toHaveBeenCalled();
  });

  it('does not call handleSend on Enter key press when on mobile', () => {
    render(
      <Composer
        sending={false}
        onSend={onSend}
        isMobile
      />,
    );

    fireEvent.change(screen.getByPlaceholderText('Message...'), { target: { value: 'Hello' } });
    fireEvent.keyDown(screen.getByPlaceholderText('Message...'), { key: 'Enter', keyCode: 13, shiftKey: false });

    expect(onSend).not.toHaveBeenCalled();
  });

  it('shows thinking toggle when model supports thinking', () => {
    const thinkingModel = createUserChatModel({
      id: 'test-reasoning',
      label: 'Test Reasoning',
      supportsThinking: true,
      thinkingToggle: null,
      reasoningEffort: null,
    });
    chatStore.selectedModel = thinkingModel;
    providerStore.getAvailableModels = (): UserChatModel[] => [thinkingModel];
    selectorize(mockUseChatStore, chatStore);
    mockUseProviderStore.mockReturnValue(providerStore);

    render(
      <Composer
        sending={false}
        onSend={onSend}
        isMobile={false}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Chat settings' }));

    expect(screen.getByText('Thinking & Effort')).toBeInTheDocument();
    expect(screen.getByText('On')).toBeInTheDocument();
    expect(screen.getByText('Off')).toBeInTheDocument();
  });

  it('shows reasoning effort toggle when model supports reasoning', () => {
    const reasoningModel = createUserChatModel({
      id: 'test-reasoning',
      label: 'Test Reasoning',
      supportsThinking: true,
      thinkingToggle: 'enabled',
      reasoningEffort: null,
    });
    chatStore.selectedModel = reasoningModel;
    providerStore.getAvailableModels = (): UserChatModel[] => [reasoningModel];
    selectorize(mockUseChatStore, chatStore);
    mockUseProviderStore.mockReturnValue(providerStore);

    render(
      <Composer
        sending={false}
        onSend={onSend}
        isMobile={false}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Chat settings' }));

    expect(screen.getByText('High')).toBeInTheDocument();
    expect(screen.getByText('Max')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Medium Effort (Default)' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'High Effort' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'No reasoning' })).toHaveAttribute('aria-pressed', 'false');
  });

  describe('thinking toggle', () => {
    type ThinkingMode = 'enabled' | 'disabled' | null;
    type ThinkingChatState = ChatStoreSlice & {
      thinkingMode: ThinkingMode;
      setThinkingMode: (mode: ThinkingMode) => void;
    };

    it('shows the choice as selected after the user clicks Off', () => {
      const thinkingModel = createUserChatModel({
        id: 'test-reasoning',
        label: 'Test Reasoning',
        supportsThinking: true,
        thinkingToggle: null,
        reasoningEffort: null,
      });
      providerStore.getAvailableModels = (): UserChatModel[] => [thinkingModel];
      mockUseProviderStore.mockReturnValue(providerStore);
      // A real store behind the mocked hook, so the component only re-renders
      // for state it actually subscribes to — as it does in the app.
      const store = create<ThinkingChatState>()((set) => ({
        ...chatStore,
        selectedModel: thinkingModel,
        thinkingMode: null,
        setThinkingMode: (mode): void => {
          set({ thinkingMode: mode });
        },
      }));
      mockUseChatStore.mockImplementation(((selector: (state: ThinkingChatState) => unknown): unknown =>
        store(selector)) as unknown as () => ChatStoreSlice);
      mockUseChatStore.getState.mockImplementation((): ThinkingChatState => store.getState());

      render(
        <Composer
          sending={false}
          onSend={onSend}
          isMobile={false}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Chat settings' }));
      const on = screen.getByRole('button', { name: 'Thinking Enabled' });
      const off = screen.getByRole('button', { name: 'Thinking Disabled' });
      expect(on).toHaveAttribute('aria-pressed', 'true');

      fireEvent.click(off);

      expect(store.getState().thinkingMode).toBe('disabled');
      expect(off).toHaveAttribute('aria-pressed', 'true');
      expect(on).toHaveAttribute('aria-pressed', 'false');
    });
  });

  it('shows TTS voice select when ttsEnabled is true', async () => {
    authStore.ttsEnabled = true;
    mockUseAuthStore.mockReturnValue(authStore);

    render(
      <Composer
        sending={false}
        onSend={onSend}
        isMobile={false}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Chat settings' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Tools' }));

    await waitFor(() => {
      expect(screen.getByText('TTS Voice')).toBeInTheDocument();
    });
  });

  it('disables Inspect button when currentTopicId is null', () => {
    chatStore.currentTopicId = null;
    selectorize(mockUseChatStore, chatStore);

    render(
      <Composer
        sending={false}
        onSend={onSend}
        isMobile={false}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Chat settings' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Tools' }));

    const inspectButton = screen.getByRole('button', { name: 'Inspect the full LLM context payload' });
    expect(inspectButton).toBeDisabled();
  });

  it('triggers the camera input when the camera button is clicked', () => {
    authStore.showCameraButton = 'always';
    mockUseAuthStore.mockReturnValue(authStore);

    const { container } = render(
      <Composer
        sending={false}
        onSend={onSend}
        isMobile={false}
      />,
    );

    const cameraInput = container.querySelector('input[type="file"][capture]');
    expect(cameraInput).not.toBeNull();

    const clickSpy = jest.spyOn(HTMLInputElement.prototype, 'click');

    fireEvent.click(screen.getByRole('button', { name: 'Camera' }));

    expect(clickSpy).toHaveBeenCalled();

    clickSpy.mockRestore();
  });

  it('stops sending when stop button is clicked', async () => {
    chatStore.stopSending.mockResolvedValue('draft content');
    selectorize(mockUseChatStore, chatStore);

    render(
      <Composer
        sending
        onSend={onSend}
        isMobile={false}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Stop Generation' }));

    await waitFor(() => {
      expect(chatStore.stopSending).toHaveBeenCalled();
    });
  });

  describe('with no chat open (Home)', () => {
    beforeEach(() => {
      chatStore.currentTopicId = null;
      selectorize(mockUseChatStore, chatStore);
      // The chat opened before Home is still in the topic list.
      topicStore.topics = [createTopicFixture({ id: 'topic-1', name: 'Topic 1', selectedPromptIds: [] })];
    });

    const typeAndSend = (text: string): void => {
      fireEvent.change(screen.getByPlaceholderText('Type your message...'), { target: { value: text } });
      fireEvent.click(screen.getByRole('button', { name: 'Send Message', hidden: true }));
    };

    it('keeps a ticked prompt for the topic created on send instead of changing an existing topic', () => {
      render(
        <Composer
          sending={false}
          onSend={onSend}
          isMobile={false}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: 'Predefined Prompts' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'System Prompt' }));
      typeAndSend('Hello Athena');

      expect(topicStore.updateTopicPromptSelection).not.toHaveBeenCalled();
      expect(onSend).toHaveBeenCalledWith('Hello Athena', [], { selectedPromptIds: ['prompt-1'] });
    });

    it('drops a prompt that was ticked and then unticked', () => {
      render(
        <Composer
          sending={false}
          onSend={onSend}
          isMobile={false}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: 'Predefined Prompts' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'System Prompt' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'System Prompt' }));
      typeAndSend('Hello Athena');

      expect(onSend).toHaveBeenCalledWith('Hello Athena', []);
    });

    it('keeps a chosen context limit for the topic created on send', () => {
      render(
        <Composer
          sending={false}
          onSend={onSend}
          isMobile={false}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: 'Chat settings' }));
      fireEvent.change(screen.getByRole('slider', { hidden: true }), { target: { value: 5 } });
      typeAndSend('Hello Athena');

      expect(topicStore.updateTopicMaxContextMessages).not.toHaveBeenCalled();
      expect(onSend).toHaveBeenCalledWith('Hello Athena', [], { maxContextMessages: 5 });
    });

    it('does not open Inspect or Scratchpad for the chat that was open before', () => {
      render(
        <Composer
          sending={false}
          onSend={onSend}
          isMobile={false}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: 'Chat settings' }));
      fireEvent.click(screen.getByRole('tab', { name: 'Tools' }));

      expect(screen.getByRole('button', { name: 'Inspect the full LLM context payload' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'View AI persistent memory' })).toBeDisabled();
      expect(screen.queryByText('Topic Context Dialog')).not.toBeInTheDocument();
      expect(screen.queryByText('Scratchpad Dialog')).not.toBeInTheDocument();
    });
  });

  describe('with a chat open', () => {
    it('saves a ticked prompt to that chat and sends no topic settings', () => {
      render(
        <Composer
          sending={false}
          onSend={onSend}
          isMobile={false}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: 'Predefined Prompts' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'System Prompt' }));
      fireEvent.change(screen.getByPlaceholderText('Type your message...'), { target: { value: 'Hello Athena' } });
      fireEvent.click(screen.getByRole('button', { name: 'Send Message', hidden: true }));

      expect(topicStore.updateTopicPromptSelection).toHaveBeenCalledWith('topic-1', ['prompt-1']);
      expect(onSend).toHaveBeenCalledWith('Hello Athena', []);
    });
  });

  describe('while another chat is still replying', () => {
    beforeEach(() => {
      chatStore.currentTopicId = 'topic-1';
      chatStore.currentRequestTopicId = 'topic-2';
      chatStore.streaming = { topicId: 'topic-2', assistantMessageId: 'a-2', content: 'partial', reasoning: '' };
      selectorize(mockUseChatStore, chatStore);
    });

    it('disables sending, says why, and offers no Stop button for the other chat', () => {
      render(
        <Composer
          sending
          onSend={onSend}
          isMobile={false}
        />,
      );

      expect(screen.queryByRole('button', { name: 'Stop Generation' })).not.toBeInTheDocument();
      const sendButton = screen.getByRole('button', { name: /another chat is still replying/i });
      expect(sendButton).toBeDisabled();

      fireEvent.click(sendButton);
      expect(chatStore.stopSending).not.toHaveBeenCalled();
      expect(onSend).not.toHaveBeenCalled();
    });

    it('keeps a typed draft instead of sending it or stopping the other chat on Enter', () => {
      render(
        <Composer
          sending
          onSend={onSend}
          isMobile={false}
        />,
      );

      const input = screen.getByPlaceholderText('Type your message...');
      expect(input).toBeEnabled();
      fireEvent.change(input, { target: { value: 'Draft for this chat' } });
      fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });

      expect(chatStore.stopSending).not.toHaveBeenCalled();
      expect(onSend).not.toHaveBeenCalled();
      expect(input).toHaveValue('Draft for this chat');
      expect(screen.getByRole('button', { name: /another chat is still replying/i })).toBeDisabled();
    });

    it('still offers Stop in the chat that owns the request', () => {
      chatStore.currentTopicId = 'topic-2';
      selectorize(mockUseChatStore, chatStore);

      render(
        <Composer
          sending
          onSend={onSend}
          isMobile={false}
        />,
      );

      expect(screen.getByRole('button', { name: 'Stop Generation' })).toBeEnabled();
    });
  });
});
