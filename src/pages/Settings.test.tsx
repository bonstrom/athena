import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Settings from './Settings';
import { useAuthStore } from '../store/AuthStore';
import { useProviderStore } from '../store/ProviderStore';
import { useBackupStore } from '../store/BackupStore';
import { useNotificationStore } from '../store/NotificationStore';
import { BackupService } from '../services/backupService';
import { exportAnalytics, importAnalytics } from '../services/analyticsService';
import { getMoonshotBalance, getDeepSeekBalance } from '../services/llmService';
import { BackupMode, BackupStatus } from '../store/BackupStore';
import { DEFAULT_PROVIDERS } from '../types/provider';
import { FontId, fontOptions } from '../constants/fonts';
import { DEFAULT_SCRATCHPAD_RULES } from '../constants';

interface PredefinedPrompt {
  id: string;
  name: string;
  content: string;
}

interface AuthState {
  userName: string;
  backupInterval: number;
  customInstructions: string;
  scratchpadRules: string;
  chatWidth: string;
  chatFontSize: number;
  fontId: FontId;
  setFontId: jest.MockedFunction<(fontId: FontId) => void>;
  setUserName: jest.MockedFunction<(name: string) => void>;
  setBackupInterval: jest.MockedFunction<(minutes: number) => void>;
  setCustomInstructions: jest.MockedFunction<(instructions: string) => void>;
  setScratchpadRules: jest.MockedFunction<(rules: string) => void>;
  setChatWidth: jest.MockedFunction<(width: string) => void>;
  setChatFontSize: jest.MockedFunction<(size: number) => void>;
  predefinedPrompts: PredefinedPrompt[];
  addPredefinedPrompt: jest.MockedFunction<(prompt: PredefinedPrompt) => void>;
  updatePredefinedPrompt: jest.MockedFunction<(prompt: PredefinedPrompt) => void>;
  deletePredefinedPrompt: jest.MockedFunction<(id: string) => void>;
  replyPredictionEnabled: boolean;
  replyPredictionModel: string;
  setReplyPredictionEnabled: jest.MockedFunction<(enabled: boolean) => void>;
  setReplyPredictionModel: jest.MockedFunction<(model: string) => void>;
  topicPreloadCount: number;
  setTopicPreloadCount: jest.MockedFunction<(count: number) => void>;
  messageTruncateChars: number;
  setMessageTruncateChars: jest.MockedFunction<(chars: number) => void>;
  maxContextTokens: number;
  setMaxContextTokens: jest.MockedFunction<(tokens: number) => void>;
  messageRetrievalEnabled: boolean;
  setMessageRetrievalEnabled: jest.MockedFunction<(enabled: boolean) => void>;
  aiSummaryEnabled: boolean;
  setAiSummaryEnabled: jest.MockedFunction<(enabled: boolean) => void>;
  summaryModel: string;
  setSummaryModel: jest.MockedFunction<(model: string) => void>;
  defaultMaxContextMessages: number;
  setDefaultMaxContextMessages: jest.MockedFunction<(count: number) => void>;
  showCameraButton: 'auto' | 'always' | 'never';
  setShowCameraButton: jest.MockedFunction<(value: 'auto' | 'always' | 'never') => void>;
  ttsEnabled: boolean;
  ttsVoiceId: string;
  setTtsEnabled: jest.MockedFunction<(enabled: boolean) => void>;
  setTtsVoiceId: jest.MockedFunction<(voiceId: string) => void>;
  currency: string;
  setCurrency: jest.MockedFunction<(currency: string) => void>;
  checklistCelebrations: boolean;
  setChecklistCelebrations: jest.MockedFunction<(enabled: boolean) => void>;
}

interface BackupStoreState {
  status: BackupStatus;
  lastBackupTime: string | null;
  backupMode: BackupMode;
  setStatus: jest.MockedFunction<(status: BackupStatus) => void>;
  setLastBackupTime: jest.MockedFunction<(time: string | null) => void>;
  setBackupMode: jest.MockedFunction<(mode: BackupMode) => void>;
}

interface MockedBackupService {
  getAutoBackupHandle: jest.Mock;
  downloadBackup: jest.Mock;
  clearAutoBackupHandle: jest.Mock;
  selectAutoBackupFile: jest.Mock;
  performAutoBackup: jest.Mock;
  getInternalBackupFile: jest.Mock;
}

jest.mock('../components/BuildVersion', () => ({
  BuildVersion: (): React.ReactElement => <div data-testid="build-version" />,
}));

jest.mock('../components/ThemeSelector', () => ({
  __esModule: true,
  default: (): React.ReactElement => <div data-testid="theme-selector" />,
}));

jest.mock('../components/ProviderCard', () => ({
  ProviderCard: ({ provider }: { provider: { name: string } }): React.ReactElement => <div>{provider.name}</div>,
}));

jest.mock('../components/ImportDialog', () => ({
  __esModule: true,
  default: ({ open }: { open: boolean }): React.ReactElement | null =>
    open ? <div data-testid="import-dialog" /> : null,
}));

jest.mock('../store/AuthStore', () => ({
  useAuthStore: jest.fn(),
}));

jest.mock('../store/ProviderStore', () => ({
  useProviderStore: jest.fn(),
}));

jest.mock('../store/BackupStore', () => ({
  useBackupStore: jest.fn(),
}));

jest.mock('../services/backupService', () => ({
  BackupService: {
    getAutoBackupHandle: jest.fn(),
    downloadBackup: jest.fn(),
    clearAutoBackupHandle: jest.fn(),
    selectAutoBackupFile: jest.fn(),
    performAutoBackup: jest.fn(),
    getInternalBackupFile: jest.fn(),
  },
}));

jest.mock('../services/llmService', () => ({
  getMoonshotBalance: jest.fn(),
  getDeepSeekBalance: jest.fn(),
}));

jest.mock('../services/analyticsService', () => {
  const actual = jest.requireActual<typeof import('../services/analyticsService')>('../services/analyticsService');
  return {
    ...actual,
    exportAnalytics: jest.fn(),
    importAnalytics: jest.fn(),
  };
});

jest.mock('../database/AthenaDb', () => ({
  athenaDb: {
    messages: {
      toArray: jest.fn(),
    },
  },
}));

const mockUseAuthStore = useAuthStore as unknown as jest.Mock<AuthState>;
const mockUseProviderStore = useProviderStore as unknown as jest.Mock;
const mockUseBackupStore = useBackupStore as unknown as jest.Mock<BackupStoreState>;
const mockBackupService = BackupService as unknown as MockedBackupService;
const mockGetMoonshotBalance = getMoonshotBalance as jest.MockedFunction<typeof getMoonshotBalance>;
const mockGetDeepSeekBalance = getDeepSeekBalance as jest.MockedFunction<typeof getDeepSeekBalance>;
const mockExportAnalytics = exportAnalytics as jest.MockedFunction<typeof exportAnalytics>;
const mockImportAnalytics = importAnalytics as jest.MockedFunction<typeof importAnalytics>;

function buildAuthState(): AuthState {
  return {
    userName: 'Alex',
    backupInterval: 30,
    customInstructions: 'Be concise',
    scratchpadRules: 'Rule set',
    chatWidth: 'lg',
    chatFontSize: 16,
    fontId: 'system',
    setFontId: jest.fn(),
    setUserName: jest.fn(),
    setBackupInterval: jest.fn(),
    setCustomInstructions: jest.fn(),
    setScratchpadRules: jest.fn(),
    setChatWidth: jest.fn(),
    setChatFontSize: jest.fn(),
    predefinedPrompts: [],
    addPredefinedPrompt: jest.fn(),
    updatePredefinedPrompt: jest.fn(),
    deletePredefinedPrompt: jest.fn(),
    replyPredictionEnabled: false,
    replyPredictionModel: 'same',
    setReplyPredictionEnabled: jest.fn(),
    setReplyPredictionModel: jest.fn(),
    topicPreloadCount: 5,
    setTopicPreloadCount: jest.fn(),
    messageTruncateChars: 500,
    setMessageTruncateChars: jest.fn(),
    maxContextTokens: 16000,
    setMaxContextTokens: jest.fn(),
    messageRetrievalEnabled: true,
    setMessageRetrievalEnabled: jest.fn(),
    aiSummaryEnabled: false,
    setAiSummaryEnabled: jest.fn(),
    summaryModel: 'same',
    setSummaryModel: jest.fn(),
    defaultMaxContextMessages: 10,
    setDefaultMaxContextMessages: jest.fn(),
    showCameraButton: 'auto',
    setShowCameraButton: jest.fn(),
    ttsEnabled: false,
    ttsVoiceId: 'English_Graceful_Lady',
    setTtsEnabled: jest.fn(),
    setTtsVoiceId: jest.fn(),
    currency: 'SEK',
    setCurrency: jest.fn(),
    checklistCelebrations: true,
    setChecklistCelebrations: jest.fn(),
  };
}

function buildBackupStoreState(overrides?: Partial<BackupStoreState>): BackupStoreState {
  return {
    status: 'idle',
    lastBackupTime: null,
    backupMode: 'none',
    setStatus: jest.fn(),
    setLastBackupTime: jest.fn(),
    setBackupMode: jest.fn(),
    ...overrides,
  };
}

/** Finds a Select combobox by its InputLabel text. Matches only <label> elements. */
function getComboboxByLabel(labelText: string): HTMLElement {
  const label = screen.getByText((content, element) => {
    return element?.tagName === 'LABEL' && content.trim() === labelText;
  });
  const formControl = label.closest('.MuiFormControl-root');
  if (!formControl) throw new Error(`No FormControl found for label "${labelText}"`);
  const combobox: Element | null = formControl.querySelector('[role="combobox"]');
  if (!combobox) throw new Error(`No combobox found for label "${labelText}"`);
  return combobox as HTMLElement;
}

describe('Settings page', () => {
  let backupStoreState: BackupStoreState;

  beforeEach(() => {
    jest.clearAllMocks();
    useNotificationStore.setState({ notifications: [] });

    Object.defineProperty(globalThis, 'crypto', {
      value: { randomUUID: jest.fn((): string => 'prompt-uuid') },
      writable: true,
    });

    (window as unknown as Record<string, unknown>).showSaveFilePicker = jest.fn();

    if (typeof URL.createObjectURL !== 'function') {
      (URL as unknown as Record<string, unknown>).createObjectURL = jest.fn().mockReturnValue('blob:test');
    }
    if (typeof URL.revokeObjectURL !== 'function') {
      (URL as unknown as Record<string, unknown>).revokeObjectURL = jest.fn();
    }

    const authState = buildAuthState();
    mockUseAuthStore.mockReturnValue(authState);

    mockUseProviderStore.mockReturnValue({
      providers: [
        {
          id: 'p1',
          name: 'Provider A',
          apiKeyEncrypted: '',
        },
      ],
    });

    backupStoreState = buildBackupStoreState();
    mockUseBackupStore.mockReturnValue(backupStoreState);

    mockBackupService.getAutoBackupHandle.mockResolvedValue(null);
    mockBackupService.downloadBackup.mockResolvedValue(undefined);
    mockBackupService.clearAutoBackupHandle.mockResolvedValue(undefined);
    mockBackupService.selectAutoBackupFile.mockResolvedValue(true);
    mockBackupService.performAutoBackup.mockResolvedValue(undefined);
    mockBackupService.getInternalBackupFile.mockResolvedValue(null);
    mockGetMoonshotBalance.mockResolvedValue(null);
    mockGetDeepSeekBalance.mockResolvedValue(null);
    mockExportAnalytics.mockResolvedValue(undefined);
    mockImportAnalytics.mockResolvedValue({ success: true, message: 'Imported analytics.' });
  });

  afterEach(() => {
    delete (navigator as unknown as Record<string, unknown>).brave;
  });

  // ── Existing tests ──

  it('renders settings and saves trimmed user-level values', async () => {
    const authState = buildAuthState();
    mockUseAuthStore.mockReturnValue(authState);

    render(<Settings />);

    fireEvent.change(screen.getByLabelText('User Name'), { target: { value: '  New User  ' } });
    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    fireEvent.change(screen.getByLabelText('Custom Instructions (System Prompt)'), {
      target: { value: '  New instructions  ' },
    });
    fireEvent.change(screen.getByLabelText(/Scratchpad Rules/i), { target: { value: '  New scratchpad rules  ' } });

    fireEvent.click(screen.getByRole('button', { name: 'Save Instructions' }));

    await waitFor(() => {
      expect(authState.setUserName).toHaveBeenCalledWith('New User');
      expect(authState.setCustomInstructions).toHaveBeenCalledWith('New instructions');
      expect(authState.setScratchpadRules).toHaveBeenCalledWith('New scratchpad rules');
    });
  });

  it('adds a predefined prompt from the prompt form', async () => {
    const authState = buildAuthState();
    mockUseAuthStore.mockReturnValue(authState);

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    fireEvent.click(screen.getByRole('button', { name: 'Add Prompt' }));
    fireEvent.change(screen.getByLabelText(/Name/i), { target: { value: 'Code style' } });
    fireEvent.change(screen.getByLabelText(/Content/i), { target: { value: 'Prefer concise TypeScript.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => {
      expect(authState.addPredefinedPrompt).toHaveBeenCalledTimes(1);
    });

    const added = authState.addPredefinedPrompt.mock.calls[0][0];
    expect(added.id).toBe('prompt-uuid');
    expect(added.name).toBe('Code style');
    expect(added.content).toBe('Prefer concise TypeScript.');
  });

  it('shows summary model dropdown when aiSummaryEnabled is true', () => {
    const authState = buildAuthState();
    authState.aiSummaryEnabled = true;
    mockUseAuthStore.mockReturnValue(authState);

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /ai intelligence/i }));

    expect(screen.getByText('Same as active chat model')).toBeInTheDocument();
  });

  it('shows prediction model dropdown when replyPredictionEnabled is true', () => {
    const authState = buildAuthState();
    authState.replyPredictionEnabled = true;
    mockUseAuthStore.mockReturnValue(authState);

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /ai intelligence/i }));

    expect(screen.getByText('Same as active chat model')).toBeInTheDocument();
  });

  // ── Tab 0: General ──

  it('offers five distinct font choices plus system default with an on-demand preview', async () => {
    const authState = buildAuthState();
    mockUseAuthStore.mockReturnValue(authState);
    render(<Settings />);
    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'App Font' }));
    for (const font of fontOptions) {
      const option = screen.getByRole('option', { name: `${font.label} — ${font.description}` });
      expect(getComputedStyle(option).fontFamily).toContain(font.family.split(',')[0].replace(/"/g, ''));
    }
    fireEvent.click(screen.getByRole('option', { name: 'Comic Neue — Playful' }));
    expect(authState.setFontId).toHaveBeenCalledWith('comic-neue');
    expect(screen.queryByText(/The quick brown fox/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Preview font' }));
    const preview = screen.getByRole('dialog', { name: 'Font preview' });
    expect(screen.getByText(/The quick brown fox/)).toBeInTheDocument();
    expect(within(preview).getByText(/The quick brown fox/)).toHaveStyle({ fontSize: '16px' });
    fireEvent.keyDown(preview, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Font preview' })).not.toBeInTheDocument());
  });

  it('saves the user name when the field loses focus', async () => {
    const authState = buildAuthState();
    mockUseAuthStore.mockReturnValue(authState);
    render(<Settings />);

    const input = screen.getByLabelText('User Name');
    fireEvent.change(input, { target: { value: '  Sam  ' } });
    fireEvent.blur(input);

    expect(authState.setUserName).toHaveBeenCalledWith('Sam');
    await waitFor(() => {
      expect(screen.getByText('Saved')).toBeInTheDocument();
    });
  });

  it('does not save the user name on blur when it is unchanged', () => {
    const authState = buildAuthState();
    mockUseAuthStore.mockReturnValue(authState);
    render(<Settings />);

    fireEvent.blur(screen.getByLabelText('User Name'));

    expect(authState.setUserName).not.toHaveBeenCalled();
  });

  it('renders chat width selector and calls setChatWidth on change', () => {
    const authState = buildAuthState();
    mockUseAuthStore.mockReturnValue(authState);
    render(<Settings />);

    const select = getComboboxByLabel('Max Chat Width');

    fireEvent.mouseDown(select);
    fireEvent.click(screen.getByRole('option', { name: 'Compact (600px)' }));

    expect(authState.setChatWidth).toHaveBeenCalledWith('sm');
  });

  it('renders chat font size selector', () => {
    const authState = buildAuthState();
    mockUseAuthStore.mockReturnValue(authState);
    render(<Settings />);

    const select = getComboboxByLabel('Chat Font Size');

    fireEvent.mouseDown(select);
    fireEvent.click(screen.getByRole('option', { name: 'Compact (14px)' }));

    expect(authState.setChatFontSize).toHaveBeenCalledWith(14);
  });

  it('topic preload count selector calls setTopicPreloadCount on change', () => {
    const authState = buildAuthState();
    mockUseAuthStore.mockReturnValue(authState);
    render(<Settings />);

    const select = getComboboxByLabel('Topic Preload Count');

    fireEvent.mouseDown(select);
    fireEvent.click(screen.getByRole('option', { name: '50 topics' }));

    expect(authState.setTopicPreloadCount).toHaveBeenCalledWith(50);
  });

  it('message preview length selector calls setMessageTruncateChars', () => {
    const authState = buildAuthState();
    mockUseAuthStore.mockReturnValue(authState);
    render(<Settings />);

    const select = getComboboxByLabel('Message Preview Length');

    fireEvent.mouseDown(select);
    fireEvent.click(screen.getByRole('option', { name: 'Maximum (4000 characters)' }));

    expect(authState.setMessageTruncateChars).toHaveBeenCalledWith(4000);
  });

  it('camera button selector calls setShowCameraButton', () => {
    const authState = buildAuthState();
    mockUseAuthStore.mockReturnValue(authState);
    render(<Settings />);

    const select = getComboboxByLabel('Camera Button');

    fireEvent.mouseDown(select);
    fireEvent.click(screen.getByRole('option', { name: 'Always show' }));

    expect(authState.setShowCameraButton).toHaveBeenCalledWith('always');
  });

  it('shows MiniMax key message when no MiniMax provider is configured', () => {
    render(<Settings />);

    expect(screen.getByText(/Configure a MiniMax API key/)).toBeInTheDocument();
  });

  it('shows TTS controls when MiniMax provider has an API key', () => {
    mockUseProviderStore.mockReturnValue({
      providers: [
        { id: 'p1', name: 'Provider A', apiKeyEncrypted: '' },
        { id: 'builtin-minimax', name: 'MiniMax', apiKeyEncrypted: 'some-key' },
      ],
    });

    render(<Settings />);

    expect(screen.getByText(/Enable text-to-speech/)).toBeInTheDocument();
  });

  it('TTS toggle calls setTtsEnabled', () => {
    const authState = buildAuthState();
    mockUseAuthStore.mockReturnValue(authState);
    mockUseProviderStore.mockReturnValue({
      providers: [{ id: 'builtin-minimax', name: 'MiniMax', apiKeyEncrypted: 'some-key' }],
    });

    render(<Settings />);

    fireEvent.click(screen.getByLabelText(/enable text-to-speech/i));

    expect(authState.setTtsEnabled).toHaveBeenCalledWith(true);
  });

  it('shows voice selector when TTS is enabled', () => {
    const authState = buildAuthState();
    authState.ttsEnabled = true;
    mockUseAuthStore.mockReturnValue(authState);
    mockUseProviderStore.mockReturnValue({
      providers: [{ id: 'builtin-minimax', name: 'MiniMax', apiKeyEncrypted: 'some-key' }],
    });

    render(<Settings />);

    expect(
      screen.getByText((content, element) => element?.tagName === 'LABEL' && content.trim() === 'Voice'),
    ).toBeInTheDocument();
  });

  it('voice selector calls setTtsVoiceId on change', () => {
    const authState = buildAuthState();
    authState.ttsEnabled = true;
    mockUseAuthStore.mockReturnValue(authState);
    mockUseProviderStore.mockReturnValue({
      providers: [{ id: 'builtin-minimax', name: 'MiniMax', apiKeyEncrypted: 'some-key' }],
    });

    render(<Settings />);

    const select = getComboboxByLabel('Voice');
    fireEvent.mouseDown(select);
    fireEvent.click(screen.getByRole('option', { name: 'Trustworthy Man' }));

    expect(authState.setTtsVoiceId).toHaveBeenCalledWith('English_Trustworthy_Man');
  });

  it('renders the ThemeSelector component', () => {
    render(<Settings />);

    expect(screen.getByTestId('theme-selector')).toBeInTheDocument();
  });

  // ── Tab 1: Providers ──

  it('renders only predefined provider cards without custom provider controls', () => {
    mockUseProviderStore.mockReturnValue({
      providers: [
        { ...DEFAULT_PROVIDERS[0], apiKeyEncrypted: '' },
        {
          ...DEFAULT_PROVIDERS[0],
          id: 'custom-provider',
          name: 'Custom Provider',
          isBuiltIn: false,
          apiKeyEncrypted: '',
        },
      ],
    });
    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /providers/i }));

    expect(screen.getByText('OpenAI')).toBeInTheDocument();
    expect(screen.queryByText('Custom Provider')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /add.*provider/i })).not.toBeInTheDocument();
  });

  it('fetches and displays Moonshot balance', async () => {
    mockUseProviderStore.mockReturnValue({
      providers: [{ id: 'builtin-moonshot', name: 'Moonshot', apiKeyEncrypted: 'some-key' }],
    });
    mockGetMoonshotBalance.mockResolvedValue({ available_balance: 5.0 });

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /providers/i }));

    await waitFor(() => {
      expect(mockGetMoonshotBalance).toHaveBeenCalled();
    });
  });

  it('fetches and displays DeepSeek balance', async () => {
    mockUseProviderStore.mockReturnValue({
      providers: [{ id: 'builtin-deepseek', name: 'DeepSeek', apiKeyEncrypted: 'some-key' }],
    });
    mockGetDeepSeekBalance.mockResolvedValue({ balance: 100, currency: 'CNY' });

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /providers/i }));

    await waitFor(() => {
      expect(mockGetDeepSeekBalance).toHaveBeenCalled();
    });
  });

  it('does not fetch balance when provider has no API key', async () => {
    mockUseProviderStore.mockReturnValue({
      providers: [
        { id: 'builtin-moonshot', name: 'Moonshot', apiKeyEncrypted: '' },
        { id: 'builtin-deepseek', name: 'DeepSeek', apiKeyEncrypted: '' },
      ],
    });

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /providers/i }));

    await waitFor(() => {
      expect(mockGetMoonshotBalance).not.toHaveBeenCalled();
      expect(mockGetDeepSeekBalance).not.toHaveBeenCalled();
    });
  });

  // ── Tab 2: AI Intelligence ──

  it('max context tokens selector calls setMaxContextTokens', () => {
    const authState = buildAuthState();
    mockUseAuthStore.mockReturnValue(authState);
    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /ai intelligence/i }));

    const select = getComboboxByLabel('Max Context Tokens');

    fireEvent.mouseDown(select);
    fireEvent.click(screen.getByRole('option', { name: '64k — Maximum' }));

    expect(authState.setMaxContextTokens).toHaveBeenCalledWith(64000);
  });

  it('default recent messages selector calls setDefaultMaxContextMessages', () => {
    const authState = buildAuthState();
    mockUseAuthStore.mockReturnValue(authState);
    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /ai intelligence/i }));

    const select = getComboboxByLabel('Default Recent Messages');

    fireEvent.mouseDown(select);
    fireEvent.click(screen.getByRole('option', { name: '50 messages' }));

    expect(authState.setDefaultMaxContextMessages).toHaveBeenCalledWith(50);
  });

  it('AI toggles call their respective store setters', () => {
    const authState = buildAuthState();
    authState.messageRetrievalEnabled = true;
    authState.aiSummaryEnabled = false;
    authState.replyPredictionEnabled = false;
    mockUseAuthStore.mockReturnValue(authState);

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /ai intelligence/i }));

    fireEvent.click(screen.getByLabelText(/message retrieval tool/i));
    fireEvent.click(screen.getByLabelText(/ai message summaries/i));
    fireEvent.click(screen.getByLabelText(/reply prediction/i));

    expect(authState.setMessageRetrievalEnabled).toHaveBeenCalledWith(false);
    expect(authState.setAiSummaryEnabled).toHaveBeenCalledWith(true);
    expect(authState.setReplyPredictionEnabled).toHaveBeenCalledWith(true);
  });

  it('does not offer semantic search or local type-ahead controls', () => {
    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /ai intelligence/i }));

    expect(screen.queryByLabelText(/semantic search/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/type-ahead suggestions/i)).not.toBeInTheDocument();
  });

  it('does not offer local model downloads', () => {
    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /ai intelligence/i }));

    expect(screen.queryByText('Local Browser Model')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /download/i })).not.toBeInTheDocument();
    expect(screen.queryByTestId('local-model-select')).not.toBeInTheDocument();
  });

  // ── Tab 3: Prompts & Data ──

  it('displays scratchpad helper text with limit', () => {
    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    expect(screen.getByText(/Instructions for long-term memory scratchpad/)).toBeInTheDocument();
  });

  it('reset rules button resets the scratchpad textarea to defaults', () => {
    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    fireEvent.click(screen.getByRole('button', { name: 'Reset Rules' }));

    const textarea = screen.getByLabelText(/Scratchpad Rules/i);

    const textareaEl = textarea as HTMLTextAreaElement;
    expect(textareaEl.value).toBe(DEFAULT_SCRATCHPAD_RULES);
  });

  it('edits an existing predefined prompt', async () => {
    const authState = buildAuthState();
    const existingPrompt = { id: 'p1', name: 'Old Name', content: 'Old content' };
    authState.predefinedPrompts = [existingPrompt];
    mockUseAuthStore.mockReturnValue(authState);

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));

    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
    expect(screen.getByDisplayValue('Old Name')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Old content')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/^Name$/), { target: { value: 'New Name' } });
    fireEvent.change(screen.getByLabelText(/^Content$/), { target: { value: 'New content' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(authState.updatePredefinedPrompt).toHaveBeenCalledWith({
        id: 'p1',
        name: 'New Name',
        content: 'New content',
      });
    });
  });

  it('cancels editing a prompt', () => {
    const authState = buildAuthState();
    authState.predefinedPrompts = [{ id: 'p1', name: 'Prompt', content: 'content' }];
    mockUseAuthStore.mockReturnValue(authState);

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add Prompt' })).toBeInTheDocument();
  });

  it('deletes a predefined prompt with confirmation', async () => {
    const authState = buildAuthState();
    authState.predefinedPrompts = [{ id: 'p1', name: 'My Prompt', content: 'content' }];
    mockUseAuthStore.mockReturnValue(authState);

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));

    expect(authState.deletePredefinedPrompt).toHaveBeenCalledWith('p1');
  });

  it('delete button does nothing if confirm is cancelled', async () => {
    const authState = buildAuthState();
    authState.predefinedPrompts = [{ id: 'p1', name: 'My Prompt', content: 'content' }];
    mockUseAuthStore.mockReturnValue(authState);

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    expect(authState.deletePredefinedPrompt).not.toHaveBeenCalled();
  });

  it('export JSON button calls downloadBackup', async () => {
    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    fireEvent.click(screen.getByRole('button', { name: /export json/i }));

    await waitFor(() => {
      expect(mockBackupService.downloadBackup).toHaveBeenCalled();
    });
  });

  it('export failure shows alert', async () => {
    const errSpy = jest.spyOn(console, 'error').mockImplementation((): void => undefined);
    mockBackupService.downloadBackup.mockRejectedValueOnce(new Error('fail'));
    const alertSpy = jest.spyOn(window, 'alert').mockImplementation(() => undefined);

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    fireEvent.click(screen.getByRole('button', { name: /export json/i }));

    await waitFor(() => {
      expect(alertSpy).toHaveBeenCalledWith('Failed to export backup.');
    });
    alertSpy.mockRestore();
    errSpy.mockRestore();
  });

  it('import button opens ImportDialog', () => {
    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    const fileInput = document.querySelector('input[type="file"]');
    expect(fileInput).toBeInTheDocument();

    const file = new File(['{"data":{}}'], 'backup.json', { type: 'application/json' });
    if (fileInput) {
      fireEvent.change(fileInput, { target: { files: [file] } });
    }

    expect(screen.getByTestId('import-dialog')).toBeInTheDocument();
  });

  it('renders analytics-only export/import with a no-conversations privacy note', () => {
    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    expect(screen.getByText('Analytics Sharing')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export Analytics Only' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Import Analytics Only' })).toBeInTheDocument();
    expect(screen.getByText(/does not include conversations/i)).toBeInTheDocument();
  });

  it('export analytics only calls exportAnalytics and not the full backup', async () => {
    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Export Analytics Only' }));

    await waitFor(() => expect(mockExportAnalytics).toHaveBeenCalledWith('Alex'));
    expect(mockBackupService.downloadBackup).not.toHaveBeenCalled();
    expect(useNotificationStore.getState().notifications).toEqual(
      expect.arrayContaining([expect.objectContaining({ title: 'Analytics exported', severity: 'success' })]),
    );
  });

  it('import analytics only imports without opening the full backup dialog', async () => {
    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    const input = screen.getByTestId<HTMLInputElement>('analytics-import-input');
    Object.defineProperty(input, 'value', {
      value: 'C:\\fakepath\\analytics.json',
      writable: true,
      configurable: true,
    });
    const file = new File(['{"format":"athena-analytics-v2"}'], 'analytics.json', { type: 'application/json' });
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => expect(mockImportAnalytics).toHaveBeenCalledWith(file));
    expect(screen.queryByTestId('import-dialog')).not.toBeInTheDocument();
    expect(input.value).toBe('');
    expect(useNotificationStore.getState().notifications).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ title: 'Analytics imported', message: 'Imported analytics.', severity: 'success' }),
      ]),
    );
  });

  it('shows an error notification when analytics import fails', async () => {
    mockImportAnalytics.mockResolvedValueOnce({ success: false, message: 'Invalid analytics file format.' });

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    const file = new File(['{}'], 'analytics.json', { type: 'application/json' });
    fireEvent.change(screen.getByTestId('analytics-import-input'), { target: { files: [file] } });

    await waitFor(() =>
      expect(useNotificationStore.getState().notifications).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            title: 'Analytics import failed',
            message: 'Invalid analytics file format.',
            severity: 'error',
          }),
        ]),
      ),
    );
    expect(screen.queryByTestId('import-dialog')).not.toBeInTheDocument();
  });

  it('external auto-backup toggle ON calls selectAutoBackupFile and sets backup mode', async () => {
    const authState = buildAuthState();
    mockUseAuthStore.mockReturnValue(authState);
    mockBackupService.selectAutoBackupFile.mockResolvedValueOnce(true);

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    fireEvent.click(screen.getByTestId('backup-external-toggle'));

    await waitFor(() => {
      expect(mockBackupService.selectAutoBackupFile).toHaveBeenCalled();
      expect(backupStoreState.setBackupMode).toHaveBeenCalledWith('external');
    });
  });

  it('external auto-backup toggle ON shows alert on failure', async () => {
    const errSpy = jest.spyOn(console, 'error').mockImplementation((): void => undefined);
    const authState = buildAuthState();
    mockUseAuthStore.mockReturnValue(authState);
    mockBackupService.selectAutoBackupFile.mockRejectedValueOnce(new Error('fail'));
    const alertSpy = jest.spyOn(window, 'alert').mockImplementation(() => undefined);

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    fireEvent.click(screen.getByTestId('backup-external-toggle'));

    await waitFor(() => {
      expect(alertSpy).toHaveBeenCalledWith(expect.stringContaining('Failed to setup'));
    });
    alertSpy.mockRestore();
    errSpy.mockRestore();
  });

  it('external auto-backup toggle OFF with confirm clears handle', async () => {
    backupStoreState.backupMode = 'external';
    mockUseBackupStore.mockReturnValue(backupStoreState);
    mockBackupService.clearAutoBackupHandle.mockResolvedValueOnce(undefined);

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    fireEvent.click(screen.getByTestId('backup-external-toggle'));

    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Disable' }));

    await waitFor(() => {
      expect(mockBackupService.clearAutoBackupHandle).toHaveBeenCalled();
      expect(backupStoreState.setBackupMode).toHaveBeenCalledWith('none');
    });
  });

  it('external auto-backup toggle OFF does nothing if confirm cancelled', async () => {
    backupStoreState.backupMode = 'external';
    mockUseBackupStore.mockReturnValue(backupStoreState);

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    fireEvent.click(screen.getByTestId('backup-external-toggle'));

    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    expect(mockBackupService.clearAutoBackupHandle).not.toHaveBeenCalled();
  });

  it('internal auto-backup toggle ON performs backup', async () => {
    const authState = buildAuthState();
    mockUseAuthStore.mockReturnValue(authState);
    mockBackupService.performAutoBackup.mockResolvedValueOnce(undefined);

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    fireEvent.click(screen.getByTestId('backup-internal-toggle'));

    expect(backupStoreState.setBackupMode).toHaveBeenCalledWith('internal');

    await waitFor(() => {
      expect(mockBackupService.performAutoBackup).toHaveBeenCalled();
    });
  });

  it('internal auto-backup toggle OFF with confirm sets mode to none', async () => {
    backupStoreState.backupMode = 'internal';
    mockUseBackupStore.mockReturnValue(backupStoreState);

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    fireEvent.click(screen.getByTestId('backup-internal-toggle'));

    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Disable' }));

    expect(backupStoreState.setBackupMode).toHaveBeenCalledWith('none');
  });

  it('internal auto-backup toggle OFF does nothing if confirm cancelled', async () => {
    backupStoreState.backupMode = 'internal';
    mockUseBackupStore.mockReturnValue(backupStoreState);

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    fireEvent.click(screen.getByTestId('backup-internal-toggle'));

    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    expect(backupStoreState.setBackupMode).not.toHaveBeenCalledWith('none');
  });

  it('shows backup active status when external backup is on', () => {
    backupStoreState.backupMode = 'external';
    backupStoreState.status = 'success';
    mockUseBackupStore.mockReturnValue(backupStoreState);

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    expect(screen.getByText('Active')).toBeInTheDocument();
  });

  it('shows "Authorization Required" and Authorize Now button', () => {
    backupStoreState.backupMode = 'external';
    backupStoreState.status = 'permission_required';
    mockUseBackupStore.mockReturnValue(backupStoreState);

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    expect(screen.getByText('Authorization Required')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Authorize Now' })).toBeInTheDocument();
  });

  it('Authorize Now button calls performAutoBackup with interactive=true', async () => {
    backupStoreState.backupMode = 'external';
    backupStoreState.status = 'permission_required';
    mockUseBackupStore.mockReturnValue(backupStoreState);
    mockBackupService.performAutoBackup.mockResolvedValueOnce(undefined);

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    fireEvent.click(screen.getByRole('button', { name: 'Authorize Now' }));

    await waitFor(() => {
      expect(mockBackupService.performAutoBackup).toHaveBeenCalledWith(true);
    });
  });

  it('shows "Backing up..." when backup is in progress', () => {
    backupStoreState.backupMode = 'external';
    backupStoreState.status = 'in-progress';
    mockUseBackupStore.mockReturnValue(backupStoreState);

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    expect(screen.getByText('Backing up...')).toBeInTheDocument();
  });

  it('Change Location button calls selectAutoBackupFile', async () => {
    backupStoreState.backupMode = 'external';
    mockUseBackupStore.mockReturnValue(backupStoreState);
    mockBackupService.selectAutoBackupFile.mockResolvedValueOnce(true);

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    fireEvent.click(screen.getByRole('button', { name: 'Change Location' }));

    await waitFor(() => {
      expect(mockBackupService.selectAutoBackupFile).toHaveBeenCalled();
    });
  });

  it('internal backup download button downloads a backup file', async () => {
    backupStoreState.backupMode = 'internal';
    mockUseBackupStore.mockReturnValue(backupStoreState);
    const mockFile = new File(['backup-data'], 'backup.json', { type: 'application/json' });
    mockBackupService.getInternalBackupFile.mockResolvedValueOnce(mockFile);

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    fireEvent.click(screen.getByRole('button', { name: 'Download Current Backup' }));

    await waitFor(() => {
      expect(mockBackupService.getInternalBackupFile).toHaveBeenCalled();
    });
  });

  it('internal backup download shows alert when no file found', async () => {
    backupStoreState.backupMode = 'internal';
    mockUseBackupStore.mockReturnValue(backupStoreState);
    mockBackupService.getInternalBackupFile.mockResolvedValueOnce(null);
    const alertSpy = jest.spyOn(window, 'alert').mockImplementation(() => undefined);

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    fireEvent.click(screen.getByRole('button', { name: 'Download Current Backup' }));

    await waitFor(() => {
      expect(alertSpy).toHaveBeenCalledWith('No internal backup found.');
    });
    alertSpy.mockRestore();
  });

  it('shows backup frequency selector when backup is active', () => {
    backupStoreState.backupMode = 'external';
    mockUseBackupStore.mockReturnValue(backupStoreState);

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    expect(getComboboxByLabel('Frequency')).toBeInTheDocument();
  });

  it('backup frequency selector calls setBackupInterval on change', () => {
    const authState = buildAuthState();
    mockUseAuthStore.mockReturnValue(authState);
    backupStoreState.backupMode = 'external';
    mockUseBackupStore.mockReturnValue(backupStoreState);

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    const select = getComboboxByLabel('Frequency');
    fireEvent.mouseDown(select);
    fireEvent.click(screen.getByRole('option', { name: '1 Minute' }));

    expect(authState.setBackupInterval).toHaveBeenCalledWith(1);
  });

  it('shows last backup time when available', () => {
    backupStoreState.backupMode = 'external';
    backupStoreState.lastBackupTime = '2024-01-01T12:00:00.000Z';
    mockUseBackupStore.mockReturnValue(backupStoreState);

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    expect(screen.getByText(/Last backup:/)).toBeInTheDocument();
  });

  it('shows "No backup yet" when no backup time', () => {
    backupStoreState.backupMode = 'external';
    backupStoreState.lastBackupTime = null;
    mockUseBackupStore.mockReturnValue(backupStoreState);

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    expect(screen.getByText('No backup yet')).toBeInTheDocument();
  });

  it('hides backup frequency when mode is none', () => {
    backupStoreState.backupMode = 'none';
    mockUseBackupStore.mockReturnValue(backupStoreState);

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    expect(screen.queryByText('Frequency')).not.toBeInTheDocument();
  });

  it('disables external backup toggle when File System API not supported', () => {
    const orig = window.showSaveFilePicker;
    delete (window as unknown as Record<string, unknown>).showSaveFilePicker;

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    expect(screen.getByTestId('backup-external-toggle')).toBeDisabled();

    (window as unknown as Record<string, unknown>).showSaveFilePicker = orig;
  });

  it('shows Brave warning when FS API not supported and Brave detected', () => {
    const origShowSave = window.showSaveFilePicker;
    delete (window as unknown as Record<string, unknown>).showSaveFilePicker;
    (navigator as unknown as Record<string, unknown>).brave = {};

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    expect(screen.getByText('Brave Privacy Tip')).toBeInTheDocument();

    (window as unknown as Record<string, unknown>).showSaveFilePicker = origShowSave;
  });

  it('disables internal backup toggle when OPFS not supported', () => {
    const storageDesc = Object.getOwnPropertyDescriptor(navigator, 'storage');
    Object.defineProperty(navigator, 'storage', { value: {}, writable: true, configurable: true });

    render(<Settings />);

    fireEvent.click(screen.getByRole('tab', { name: /data/i }));

    expect(screen.getByTestId('backup-internal-toggle')).toBeDisabled();

    if (storageDesc) {
      Object.defineProperty(navigator, 'storage', storageDesc);
    }
  });

  describe('drafts survive saving another field', () => {
    it('keeps unsaved instruction drafts when the user name is saved on blur', () => {
      const authState = buildAuthState();
      mockUseAuthStore.mockReturnValue(authState);
      const { rerender } = render(<Settings />);

      fireEvent.click(screen.getByRole('tab', { name: /data/i }));
      fireEvent.change(screen.getByLabelText('Custom Instructions (System Prompt)'), {
        target: { value: 'Draft instructions' },
      });
      fireEvent.change(screen.getByLabelText(/Scratchpad Rules/i), { target: { value: 'Draft rules' } });

      fireEvent.click(screen.getByRole('tab', { name: /general/i }));
      const nameInput = screen.getByLabelText('User Name');
      fireEvent.change(nameInput, { target: { value: 'Sam' } });
      fireEvent.blur(nameInput);
      expect(authState.setUserName).toHaveBeenCalledWith('Sam');

      // The store now holds the new name and the page re-renders with it.
      mockUseAuthStore.mockReturnValue({ ...authState, userName: 'Sam' });
      rerender(<Settings />);

      fireEvent.click(screen.getByRole('tab', { name: /data/i }));
      expect(screen.getByLabelText('Custom Instructions (System Prompt)')).toHaveValue('Draft instructions');
      expect(screen.getByLabelText(/Scratchpad Rules/i)).toHaveValue('Draft rules');
      fireEvent.click(screen.getByRole('tab', { name: /general/i }));
      expect(screen.getByLabelText('User Name')).toHaveValue('Sam');
    });

    it('still shows a stored value that changes elsewhere', () => {
      const authState = buildAuthState();
      mockUseAuthStore.mockReturnValue(authState);
      const { rerender } = render(<Settings />);
      fireEvent.click(screen.getByRole('tab', { name: /data/i }));

      mockUseAuthStore.mockReturnValue({ ...authState, customInstructions: 'Changed elsewhere' });
      rerender(<Settings />);

      expect(screen.getByLabelText('Custom Instructions (System Prompt)')).toHaveValue('Changed elsewhere');
    });
  });

  describe('turning internal backup off', () => {
    it('leaves backups off even when an external file handle is still stored', async () => {
      mockBackupService.getAutoBackupHandle.mockResolvedValue({ name: 'athena-backup.json' });
      backupStoreState.backupMode = 'internal';
      mockUseBackupStore.mockReturnValue(backupStoreState);
      const { rerender } = render(<Settings />);
      await waitFor(() => expect(mockBackupService.getAutoBackupHandle).toHaveBeenCalled());

      fireEvent.click(screen.getByRole('tab', { name: /data/i }));
      fireEvent.click(screen.getByTestId('backup-internal-toggle'));
      const dialog = await screen.findByRole('dialog');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Disable' }));
      expect(backupStoreState.setBackupMode).toHaveBeenCalledWith('none');

      // The store now reports no backup mode and the page re-renders with it.
      mockUseBackupStore.mockReturnValue({ ...backupStoreState, backupMode: 'none' });
      rerender(<Settings />);
      await waitFor(() => expect(screen.getByTestId('backup-internal-toggle')).not.toBeChecked());
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(backupStoreState.setBackupMode).not.toHaveBeenCalledWith('external');
      expect(mockBackupService.clearAutoBackupHandle).toHaveBeenCalled();
    });

    it('still adopts a stored external handle when the page opens with backups off', async () => {
      mockBackupService.getAutoBackupHandle.mockResolvedValue({ name: 'athena-backup.json' });

      render(<Settings />);

      await waitFor(() => expect(backupStoreState.setBackupMode).toHaveBeenCalledWith('external'));
    });
  });
});
