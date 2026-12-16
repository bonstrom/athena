import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import Home from './Home';
import { useNavigate } from 'react-router-dom';
import { useAuthStore } from '../store/AuthStore';
import { useTopicStore } from '../store/TopicStore';
import { useChatStore } from '../store/ChatStore';
import { useProviderStore } from '../store/ProviderStore';
import { usePixelStore } from '../store/PixelStore';
import { useLogoStore } from '../store/LogoStore';
import { createDocument } from '../pixel/ops';
import { createTopic as createTopicFixture, renderWithTheme, selectorize } from '../testUtils';

jest.mock('react-router-dom', () => ({
  Link: ({ children }: { children: React.ReactNode }): React.ReactElement => <>{children}</>,
  useNavigate: jest.fn(),
}));

jest.mock('../store/AuthStore', () => ({ useAuthStore: jest.fn() }));
jest.mock('../store/TopicStore', () => ({ useTopicStore: jest.fn() }));
jest.mock('../store/ChatStore', () => ({ useChatStore: jest.fn() }));
jest.mock('../store/ProviderStore', () => ({ useProviderStore: jest.fn() }));
jest.mock('../store/PixelStore', () => ({ usePixelStore: jest.fn() }));

jest.mock('../components/Composer', () => ({
  __esModule: true,
  default: ({
    onSend,
  }: {
    onSend: (
      content: string,
      attachments?: unknown[],
      newTopicSettings?: { selectedPromptIds?: string[]; maxContextMessages?: number },
    ) => void;
  }): React.ReactElement => (
    <>
      <button onClick={(): void => onSend('Hello draft', [])}>send</button>
      <button
        onClick={(): void => onSend('Hello draft', [], { selectedPromptIds: ['prompt-1'], maxContextMessages: 5 })}>
        send with topic settings
      </button>
    </>
  ),
}));

const mockUseNavigate = useNavigate as unknown as jest.Mock<(path: string) => void>;
const mockUseAuthStore = useAuthStore as unknown as jest.Mock;
const mockUseTopicStore = useTopicStore as unknown as jest.Mock;
const mockUseChatStore = useChatStore as unknown as jest.Mock;
const mockUseProviderStore = useProviderStore as unknown as jest.Mock;
const mockUsePixelStore = usePixelStore as unknown as jest.Mock;

describe('Home page', () => {
  let navigate: jest.MockedFunction<(path: string) => void>;
  let createTopic: jest.Mock;
  let sendMessageStream: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    navigate = jest.fn();
    createTopic = jest.fn();
    sendMessageStream = jest.fn();
    mockUseNavigate.mockReturnValue(navigate);
    selectorize(mockUseAuthStore, { userName: 'Alex' });
    selectorize(mockUseTopicStore, { createTopic, topics: [] });
    selectorize(mockUseChatStore, { sending: false, sendMessageStream, clearCurrentTopic: jest.fn() });
    selectorize(mockUsePixelStore, { documents: [] });
  });

  it('renders the greeting and empty composer', () => {
    selectorize(mockUseProviderStore, { hasAnyApiKey: (): boolean => true });
    render(<Home />);

    expect(screen.getByText('Hi, Alex')).toBeInTheDocument();
    expect(screen.getByText('What would you like to talk about?')).toBeInTheDocument();
  });

  it('links to the most recent topics', () => {
    selectorize(mockUseProviderStore, { hasAnyApiKey: (): boolean => true });
    selectorize(mockUseTopicStore, {
      createTopic,
      topics: [
        createTopicFixture({ id: 't1', name: 'First' }),
        createTopicFixture({ id: 't2', name: 'Second' }),
        createTopicFixture({ id: 't3', name: 'Third' }),
        createTopicFixture({ id: 't4', name: 'Fourth' }),
        createTopicFixture({ id: 't5', name: 'Fifth' }),
      ],
    });
    render(<Home />);

    const recent = screen.getByRole('navigation', { name: 'Recent topics' });
    expect(recent).toHaveTextContent('Fourth');
    expect(recent).not.toHaveTextContent('Fifth');
    fireEvent.click(screen.getByRole('button', { name: 'Second' }));
    expect(navigate).toHaveBeenCalledWith('/chat/t2');
  });

  it('shows a provider setup prompt when no API key is available', () => {
    selectorize(mockUseProviderStore, { hasAnyApiKey: (): boolean => false });
    render(<Home />);

    expect(screen.getByText(/Add a provider and API key/)).toBeInTheDocument();
  });

  it('keeps the owl free of a drop shadow in dark mode', () => {
    selectorize(mockUseProviderStore, { hasAnyApiKey: (): boolean => true });
    renderWithTheme(<Home />);
    expect(getComputedStyle(screen.getByAltText('Athena Logo')).filter).not.toContain('drop-shadow');
  });

  it('switches the welcome logo with the swap effect when it is clicked', () => {
    selectorize(mockUseProviderStore, { hasAnyApiKey: (): boolean => true });
    localStorage.removeItem('athena_logo');
    useLogoStore.setState({ logoId: 'classic' });
    render(<Home />);

    fireEvent.click(screen.getByRole('button', { name: 'Change logo' }));

    const logo = screen.getByAltText('Athena Logo');
    expect(logo).toHaveAttribute('src', '/icons/logos/stare.svg');
    expect(getComputedStyle(logo).animation).toContain('logoSwap');
    expect(localStorage.getItem('athena_logo')).toBe('stare');

    useLogoStore.setState({ logoId: 'classic' });
    localStorage.removeItem('athena_logo');
  });

  it('does not show the setup prompt when an API key is available', () => {
    selectorize(mockUseProviderStore, { hasAnyApiKey: (): boolean => true });
    render(<Home />);

    expect(screen.queryByText(/Add a provider and API key/)).not.toBeInTheDocument();
  });

  it('creates a topic and sends the draft on first send', async () => {
    selectorize(mockUseProviderStore, { hasAnyApiKey: (): boolean => true });
    createTopic.mockResolvedValue({ id: 'topic-123' });

    render(<Home />);
    fireEvent.click(screen.getByRole('button', { name: 'send' }));

    await waitFor(() => {
      expect(navigate).toHaveBeenCalledWith('/chat/topic-123');
      expect(sendMessageStream).toHaveBeenCalledWith('Hello draft', 'topic-123', undefined, []);
    });
  });

  describe('recent topics', () => {
    it('leaves out sprite chats, like the sidebar does', () => {
      selectorize(mockUseProviderStore, { hasAnyApiKey: (): boolean => true });
      selectorize(mockUseTopicStore, {
        createTopic,
        topics: [
          createTopicFixture({ id: 't1', name: 'First' }),
          createTopicFixture({ id: 'sprite-chat', name: 'Sprite chat' }),
          createTopicFixture({ id: 't3', name: 'Third' }),
          createTopicFixture({ id: 't4', name: 'Fourth' }),
          createTopicFixture({ id: 't5', name: 'Fifth' }),
        ],
      });
      selectorize(mockUsePixelStore, {
        documents: [{ ...createDocument({ name: 'Sprite', width: 8, height: 8 }), chatTopicId: 'sprite-chat' }],
      });

      render(<Home />);

      const recent = screen.getByRole('navigation', { name: 'Recent topics' });
      expect(recent).not.toHaveTextContent('Sprite chat');
      // The slot goes to the next ordinary topic instead.
      expect(recent).toHaveTextContent('Fifth');
    });
  });

  describe('with a chat opened earlier', () => {
    let clearCurrentTopic: jest.Mock;

    beforeEach(() => {
      clearCurrentTopic = jest.fn();
      selectorize(mockUseProviderStore, { hasAnyApiKey: (): boolean => true });
      selectorize(mockUseChatStore, { sending: false, sendMessageStream, clearCurrentTopic });
    });

    it('closes that chat, so the composer does not act on it', () => {
      render(<Home />);

      expect(clearCurrentTopic).toHaveBeenCalledTimes(1);
    });

    it('applies the settings chosen in the composer to the topic created on send', async () => {
      createTopic.mockResolvedValue({ id: 'topic-123' });

      render(<Home />);
      fireEvent.click(screen.getByRole('button', { name: 'send with topic settings' }));

      await waitFor(() => {
        expect(sendMessageStream).toHaveBeenCalledWith('Hello draft', 'topic-123', undefined, []);
      });
      expect(createTopic).toHaveBeenCalledWith('topic', { selectedPromptIds: ['prompt-1'], maxContextMessages: 5 });
    });
  });
});
