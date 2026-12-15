import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import ChatLayout from './ChatLayout';
import { useUiStore } from '../store/UiStore';
import { useChatStore } from '../store/ChatStore';
import { useTopicStore } from '../store/TopicStore';
import { useMediaQuery } from '@mui/material';
import { selectorize } from '../testUtils';

jest.mock('./Sidebar', () => ({
  Sidebar: (): React.ReactElement => <div data-testid="sidebar" />,
}));

let mockParams: { topicId?: string } = { topicId: 'topic-1' };
let mockPathname = '/chat/topic-1';

jest.mock('react-router-dom', () => ({
  Outlet: (): React.ReactElement => <div data-testid="outlet" />,
  useParams: (): { topicId?: string } => mockParams,
  useLocation: (): { pathname: string } => ({ pathname: mockPathname }),
}));

jest.mock('./ModelSelector', () => ({
  __esModule: true,
  default: ({ selectedModel }: { selectedModel: { label: string } }): React.ReactElement => (
    <div data-testid="model-selector">{selectedModel.label}</div>
  ),
}));

jest.mock('../store/UiStore', () => ({
  useUiStore: jest.fn(),
}));

jest.mock('../store/ChatStore', () => ({
  useChatStore: jest.fn(),
}));

jest.mock('../store/TopicStore', () => ({
  useTopicStore: jest.fn(),
}));

jest.mock('../store/AuthStore', () => ({
  useAuthStore: jest.fn(),
}));

jest.mock('@mui/material', () => {
  const actual = jest.requireActual<typeof import('@mui/material')>('@mui/material');
  return {
    ...actual,
    useMediaQuery: jest.fn(),
  };
});

const mockUseUiStore = useUiStore as unknown as jest.Mock<{
  drawerOpen: boolean;
  openDrawer: () => void;
  closeDrawer: () => void;
  setMobile: (isMobile: boolean) => void;
}>;
const mockUseChatStore = useChatStore as unknown as jest.Mock<{
  currentTopicId: string | null;
  selectedModel: { label: string };
}>;
const mockUseTopicStore = useTopicStore as unknown as jest.Mock<{
  topics: { id: string; name: string; mode?: string }[];
}>;
const mockUseMediaQuery = useMediaQuery as unknown as jest.Mock<boolean>;

let mockHasAnyApiKey = true;

jest.mock('../store/ProviderStore', () => ({
  useProviderStore: (selector: (state: { hasAnyApiKey: () => boolean }) => boolean): boolean =>
    selector({ hasAnyApiKey: (): boolean => mockHasAnyApiKey }),
}));

describe('ChatLayout', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockParams = { topicId: 'topic-1' };
    mockPathname = '/chat/topic-1';
    mockHasAnyApiKey = true;

    mockUseUiStore.mockReturnValue({
      drawerOpen: false,
      openDrawer: jest.fn(),
      closeDrawer: jest.fn(),
      setMobile: jest.fn(),
    });
    selectorize(mockUseChatStore, {
      currentTopicId: 'topic-1',
      selectedModel: { label: 'GPT-5.4 Nano' },
    });
    mockUseTopicStore.mockReturnValue({
      topics: [{ id: 'topic-1', name: 'Topic A' }],
    });
  });

  it('mobile mode shows open-menu button and triggers openDrawer', () => {
    const openDrawer = jest.fn((): void => undefined);
    const setMobile = jest.fn((_: boolean): void => undefined);
    mockUseUiStore.mockReturnValue({
      drawerOpen: false,
      openDrawer,
      closeDrawer: jest.fn(),
      setMobile,
    });
    mockUseMediaQuery.mockReturnValue(true);

    render(<ChatLayout />);

    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));

    expect(openDrawer).toHaveBeenCalledTimes(1);
    expect(setMobile).toHaveBeenCalledWith(true);
    expect(screen.getByText('Topic A')).toBeInTheDocument();
    expect(screen.getByText('GPT-5.4 Nano')).toBeInTheDocument();
  });

  it('desktop mode lets users reopen a closed sidebar', () => {
    mockUseMediaQuery.mockReturnValue(false);
    const openDrawer = jest.fn((): void => undefined);
    mockUseUiStore.mockReturnValue({
      drawerOpen: false,
      openDrawer,
      closeDrawer: jest.fn(),
      setMobile: jest.fn(),
    });

    render(<ChatLayout />);

    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    expect(openDrawer).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('sidebar')).toBeInTheDocument();
    expect(screen.getByTestId('outlet')).toBeInTheDocument();
  });

  it('shows the title and model picker on the Mermaid viewer', () => {
    mockParams = {};
    mockPathname = '/mermaid';
    mockUseUiStore.mockReturnValue({
      drawerOpen: true,
      openDrawer: jest.fn(),
      closeDrawer: jest.fn(),
      setMobile: jest.fn(),
    });

    render(<ChatLayout />);

    expect(screen.getByRole('heading', { name: 'Mermaid Viewer' })).toBeInTheDocument();
    expect(screen.getByTestId('model-selector')).toHaveTextContent('GPT-5.4 Nano');
  });

  it('leaves the model picker out of the Mermaid viewer when no API key is set', () => {
    mockParams = {};
    mockPathname = '/mermaid';
    mockHasAnyApiKey = false;

    render(<ChatLayout />);

    expect(screen.getByRole('heading', { name: 'Mermaid Viewer' })).toBeInTheDocument();
    expect(screen.queryByTestId('model-selector')).not.toBeInTheDocument();
  });

  it('keeps the topic title and model picker visible when the sidebar is open', () => {
    mockUseUiStore.mockReturnValue({
      drawerOpen: true,
      openDrawer: jest.fn(),
      closeDrawer: jest.fn(),
      setMobile: jest.fn(),
    });
    render(<ChatLayout />);
    expect(screen.getByRole('heading', { name: 'Topic A' })).toBeInTheDocument();
    expect(screen.getByTestId('model-selector')).toHaveTextContent('GPT-5.4 Nano');
    expect(screen.queryByText('Chat')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open menu' })).not.toBeInTheDocument();
  });

  it('shows the mode badge for non-chat topics', () => {
    mockUseTopicStore.mockReturnValue({ topics: [{ id: 'topic-1', name: 'Topic A', mode: 'debate' }] });
    render(<ChatLayout />);
    expect(screen.getByText('Debate')).toBeInTheDocument();
  });

  it('shows a "New chat" header with the model picker on the home page', () => {
    mockParams = {};
    mockPathname = '/';
    mockUseUiStore.mockReturnValue({
      drawerOpen: true,
      openDrawer: jest.fn(),
      closeDrawer: jest.fn(),
      setMobile: jest.fn(),
    });
    render(<ChatLayout />);
    expect(screen.getByRole('heading', { name: 'New chat' })).toBeInTheDocument();
    expect(screen.getByTestId('model-selector')).toBeInTheDocument();
  });

  it('hides the header on other pages while the sidebar is open', () => {
    mockParams = {};
    mockPathname = '/settings';
    mockUseUiStore.mockReturnValue({
      drawerOpen: true,
      openDrawer: jest.fn(),
      closeDrawer: jest.fn(),
      setMobile: jest.fn(),
    });
    render(<ChatLayout />);
    expect(screen.queryByRole('banner')).not.toBeInTheDocument();
    expect(screen.queryByTestId('model-selector')).not.toBeInTheDocument();
  });
});
