import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { MermaidDiagramDocument } from '../database/AthenaDb';
import type { UserChatModel } from '../types/provider';
import type { GenerateMermaidOptions } from '../services/mermaidAi';
import { createUserChatModel, renderWithTheme } from '../testUtils';
import appTheme from '../theme';
import { ACTIVE_DIAGRAM_KEY, useMermaidStore } from '../store/MermaidStore';
import { useNotificationStore } from '../store/NotificationStore';
import type { ExportSvg } from '../utils/mermaidExport';
import MermaidViewer, {
  EDITOR_HIDDEN_KEY,
  EXAMPLE_DEFINITION,
  rewriteSourceDirection,
  stripMermaidFence,
} from './MermaidViewer';

const mockMermaidRender = jest.fn<Promise<{ svg: string }>, [string, string]>();
const mockMermaidInitialize = jest.fn<undefined, [unknown]>();

jest.mock('mermaid', () => ({
  __esModule: true,
  default: {
    initialize: (config: unknown): undefined => mockMermaidInitialize(config),
    render: (id: string, definition: string): Promise<{ svg: string }> => mockMermaidRender(id, definition),
  },
}));

jest.mock('../store/AuthStore', () => ({
  useAuthStore: (selector: (state: { themeMode: string; currency: string }) => string): string =>
    selector({ themeMode: 'light', currency: 'USD' }),
}));

// The real file building runs; drawing to a canvas, the clipboard and the download do not exist in jsdom.
const mockSvgToPngBlob = jest.fn<Promise<Blob>, [ExportSvg]>();
const mockCopyPng = jest.fn<Promise<void>, [Promise<Blob>]>();
const mockDownloadBlob = jest.fn<undefined, [Blob, string]>();
let mockCanCopyImage = true;

jest.mock('../utils/mermaidExport', () => ({
  ...jest.requireActual<typeof import('../utils/mermaidExport')>('../utils/mermaidExport'),
  svgToPngBlob: (exported: ExportSvg): Promise<Blob> => mockSvgToPngBlob(exported),
  copyPngToClipboard: (png: Promise<Blob>): Promise<void> => mockCopyPng(png),
  downloadBlob: (blob: Blob, filename: string): undefined => mockDownloadBlob(blob, filename),
  canCopyImage: (): boolean => mockCanCopyImage,
}));

const mockGenerate = jest.fn<Promise<string>, [GenerateMermaidOptions]>();

jest.mock('../services/mermaidAi', () => ({
  generateMermaidDiagram: (options: GenerateMermaidOptions): Promise<string> => mockGenerate(options),
}));

let mockModels: UserChatModel[] = [];

interface ProviderSlice {
  models: UserChatModel[];
  providers: { id: string; name: string }[];
  getAvailableModels: () => UserChatModel[];
}

jest.mock('../store/ProviderStore', () => {
  const state = (): ProviderSlice => ({
    models: mockModels,
    providers: [{ id: 'p1', name: 'Provider One' }],
    getAvailableModels: (): UserChatModel[] => mockModels,
  });
  return { useProviderStore: Object.assign((): ProviderSlice => state(), { getState: state }) };
});

let mockSelectedModel: UserChatModel | undefined;

jest.mock('../store/ChatStore', () => ({
  useChatStore: (selector: (state: { selectedModel: UserChatModel | undefined }) => unknown): unknown =>
    selector({ selectedModel: mockSelectedModel }),
}));

const fastModel = createUserChatModel({ id: 'fast', label: 'Fast model', apiModelId: 'fast-1', providerId: 'p1' });
const smartModel = createUserChatModel({ id: 'smart', label: 'Smart model', apiModelId: 'smart-1', providerId: 'p1' });

/** A generation the test finishes by hand. */
function deferredGeneration(): {
  options: () => GenerateMermaidOptions;
  resolve: (definition: string) => void;
  reject: (error: Error) => void;
} {
  let resolve: (definition: string) => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  mockGenerate.mockImplementation(
    (options): Promise<string> =>
      new Promise<string>((res, rej) => {
        resolve = res;
        reject = rej;
        options.signal?.addEventListener('abort', () => {
          rej(new DOMException('Request aborted', 'AbortError'));
        });
      }),
  );
  return {
    options: (): GenerateMermaidOptions => mockGenerate.mock.calls[0][0],
    resolve: (definition): void => {
      resolve(definition);
    },
    reject: (error): void => {
      reject(error);
    },
  };
}

// In-memory diagrams table from plain functions (the Jest config resets jest.fn() mocks).
let mockRows = new Map<string, MermaidDiagramDocument>();

jest.mock('../database/AthenaDb', () => ({
  athenaDb: {
    mermaidDiagrams: {
      put: (diagram: MermaidDiagramDocument): Promise<void> => {
        mockRows.set(diagram.id, diagram);
        return Promise.resolve();
      },
      delete: (id: string): Promise<void> => {
        mockRows.delete(id);
        return Promise.resolve();
      },
      orderBy: (): { reverse: () => { toArray: () => Promise<MermaidDiagramDocument[]> } } => ({
        reverse: (): { toArray: () => Promise<MermaidDiagramDocument[]> } => ({
          toArray: (): Promise<MermaidDiagramDocument[]> =>
            Promise.resolve([...mockRows.values()].sort((a, b) => b.updatedOn.localeCompare(a.updatedOn))),
        }),
      }),
    },
  },
}));

function seed(id: string, name: string, updatedOn: string, definition: string): void {
  mockRows.set(id, { id, name, definition, createdOn: updatedOn, updatedOn });
}

function activeDiagram(): MermaidDiagramDocument | undefined {
  const state = useMermaidStore.getState();
  return state.diagrams.find((diagram) => diagram.id === state.activeDiagramId);
}

async function renderViewer(): Promise<ReturnType<typeof renderWithTheme>> {
  const view = renderWithTheme(<MermaidViewer />);
  // The title is in the shared page header; the page itself is ready once its spinner is gone.
  await waitFor(() => {
    expect(screen.queryByLabelText('Loading diagrams')).not.toBeInTheDocument();
  });
  return view;
}

async function chooseDiagram(name: string): Promise<void> {
  fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Open diagram' }));
  const listbox = await screen.findByRole('listbox');
  fireEvent.click(within(listbox).getByRole('option', { name }));
}

describe('stripMermaidFence', () => {
  it('removes a ```mermaid fence', () => {
    expect(stripMermaidFence('```mermaid\ngraph TD\n  A --> B\n```')).toBe('graph TD\n  A --> B');
  });

  it('takes the first mermaid block out of surrounding prose', () => {
    expect(stripMermaidFence('Here you go:\n\n```mermaid\ngraph TD\n  A --> B\n```\n\nHope that helps.')).toBe(
      'graph TD\n  A --> B',
    );
  });

  it('leaves a bare definition alone', () => {
    expect(stripMermaidFence('graph TD\n  A --> B')).toBe('graph TD\n  A --> B');
  });
});

describe('rewriteSourceDirection', () => {
  it('rewrites a bare definition', () => {
    expect(rewriteSourceDirection('graph TD\n  A --> B', 'LR')).toBe('graph LR\n  A --> B');
  });

  it('rewrites inside a ```mermaid fence and keeps the prose around it', () => {
    expect(rewriteSourceDirection('Here:\n\n```mermaid\nflowchart TD\n  A\n```\nDone.', 'RL')).toBe(
      'Here:\n\n```mermaid\nflowchart RL\n  A\n```\nDone.',
    );
  });
});

describe('MermaidViewer', () => {
  beforeEach(async () => {
    await useMermaidStore.getState().flushPendingSave();
    mockRows = new Map();
    useMermaidStore.setState({ diagrams: [], activeDiagramId: null, isLoaded: false });
    localStorage.clear();
    mockModels = [fastModel, smartModel];
    mockSelectedModel = fastModel;
    mockCanCopyImage = true;
    useNotificationStore.setState({ notifications: [] });
    mockMermaidRender.mockReset();
    mockMermaidRender.mockImplementation(
      (_id: string, definition: string): Promise<{ svg: string }> =>
        Promise.resolve({ svg: `<svg data-testid="rendered"><text>${String(definition.length)}</text></svg>` }),
    );
  });

  it('shows a loading state, then the remembered diagram', async () => {
    seed('a', 'Alpha', '2024-01-01T00:00:00.000Z', 'graph TD\n  Alpha');
    seed('b', 'Beta', '2024-02-01T00:00:00.000Z', 'graph TD\n  Beta');
    localStorage.setItem(ACTIVE_DIAGRAM_KEY, 'a');

    renderWithTheme(<MermaidViewer />);
    expect(screen.getByLabelText('Loading diagrams')).toBeInTheDocument();

    expect(await screen.findByRole('combobox', { name: 'Open diagram' })).toHaveTextContent('Alpha');
    expect(screen.getByLabelText('Mermaid definition')).toHaveValue('graph TD\n  Alpha');
    await waitFor(() => {
      expect(mockMermaidRender).toHaveBeenCalledWith(expect.any(String), 'graph TD\n  Alpha');
    });
  });

  it('lists diagrams newest first and switches between them', async () => {
    seed('a', 'Alpha', '2024-01-01T00:00:00.000Z', 'graph TD\n  Alpha');
    seed('b', 'Beta', '2024-02-01T00:00:00.000Z', 'graph TD\n  Beta');
    await renderViewer();

    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Open diagram' }));
    const listbox = await screen.findByRole('listbox');
    const options = within(listbox).getAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['Beta', 'Alpha']);
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(options[1]);
    await waitFor(() => {
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    });
    await chooseDiagram('Beta');
    await waitFor(() => {
      expect(screen.getByLabelText('Mermaid definition')).toHaveValue('graph TD\n  Beta');
    });
    await chooseDiagram('Alpha');

    await waitFor(() => {
      expect(screen.getByLabelText('Mermaid definition')).toHaveValue('graph TD\n  Alpha');
    });
    expect(useMermaidStore.getState().activeDiagramId).toBe('a');
    expect(localStorage.getItem(ACTIVE_DIAGRAM_KEY)).toBe('a');
  });

  it('sends edits to the store and renders a pasted chart', async () => {
    seed('a', 'Alpha', '2024-01-01T00:00:00.000Z', 'graph TD');
    await renderViewer();

    fireEvent.change(screen.getByLabelText('Mermaid definition'), {
      target: { value: '```mermaid\nsequenceDiagram\n  A->>B: hi\n```' },
    });

    expect(activeDiagram()?.definition).toBe('```mermaid\nsequenceDiagram\n  A->>B: hi\n```');
    await waitFor(() => {
      expect(mockMermaidRender).toHaveBeenCalledWith(expect.any(String), 'sequenceDiagram\n  A->>B: hi');
    });
    expect(await screen.findByTestId('rendered')).toBeInTheDocument();
  });

  it('renders again once a broken definition is fixed', async () => {
    seed('a', 'Alpha', '2024-01-01T00:00:00.000Z', '');
    mockMermaidRender.mockImplementation(
      (_id: string, definition: string): Promise<{ svg: string }> =>
        definition.includes('bad')
          ? Promise.reject(new Error('Parse error'))
          : Promise.resolve({ svg: '<svg data-testid="rendered"></svg>' }),
    );
    await renderViewer();
    const input = screen.getByLabelText('Mermaid definition');

    fireEvent.change(input, { target: { value: 'graph TD\n  A --> B' } });
    expect(await screen.findByTestId('rendered')).toBeInTheDocument();

    fireEvent.change(input, { target: { value: 'bad' } });
    expect(await screen.findByText('Parse error')).toBeInTheDocument();
    // The drawing of the earlier definition is gone, so it cannot be exported by mistake.
    expect(screen.queryByTestId('rendered')).not.toBeInTheDocument();

    fireEvent.change(input, { target: { value: 'graph TD\n  A --> B' } });

    expect(await screen.findByTestId('rendered')).toBeInTheDocument();
    expect(screen.queryByText('Parse error')).not.toBeInTheDocument();
  });

  it('shows a hint for an empty diagram', async () => {
    seed('a', 'Alpha', '2024-01-01T00:00:00.000Z', '   ');
    await renderViewer();

    expect(screen.getByText(/Paste a chart on the left/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Clear' })).not.toBeInTheDocument();
  });

  it('creates a new empty diagram and opens it', async () => {
    seed('a', 'Untitled diagram', '2024-01-01T00:00:00.000Z', 'graph TD');
    await renderViewer();

    fireEvent.click(screen.getByRole('button', { name: 'New diagram' }));

    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: 'Open diagram' })).toHaveTextContent('Untitled diagram 2');
    });
    expect(screen.getByLabelText('Mermaid definition')).toHaveValue('');
    expect(useMermaidStore.getState().diagrams).toHaveLength(2);
  });

  it('renames the open diagram and rejects an empty name', async () => {
    seed('a', 'Alpha', '2024-01-01T00:00:00.000Z', 'graph TD');
    await renderViewer();

    fireEvent.click(screen.getByRole('button', { name: 'Rename diagram' }));
    const dialog = await screen.findByRole('dialog', { name: 'Rename diagram' });
    const nameInput = within(dialog).getByLabelText('Name');
    expect(nameInput).toHaveValue('Alpha');

    fireEvent.change(nameInput, { target: { value: '   ' } });
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(within(dialog).getByText('A name is required.')).toBeInTheDocument();
    fireEvent.keyDown(nameInput, { key: 'Enter' });
    expect(activeDiagram()?.name).toBe('Alpha');

    fireEvent.change(nameInput, { target: { value: 'Login flow' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: 'Open diagram' })).toHaveTextContent('Login flow');
    });
    expect(mockRows.get('a')?.name).toBe('Login flow');
  });

  it('renames with Enter', async () => {
    seed('a', 'Alpha', '2024-01-01T00:00:00.000Z', 'graph TD');
    await renderViewer();

    fireEvent.click(screen.getByRole('button', { name: 'Rename diagram' }));
    const nameInput = within(await screen.findByRole('dialog')).getByLabelText('Name');
    fireEvent.change(nameInput, { target: { value: 'Beta' } });
    fireEvent.keyDown(nameInput, { key: 'Enter' });

    await waitFor(() => {
      expect(activeDiagram()?.name).toBe('Beta');
    });
  });

  it('duplicates the open diagram and opens the copy', async () => {
    seed('a', 'Alpha', '2024-01-01T00:00:00.000Z', 'graph TD\n  Copied');
    await renderViewer();

    fireEvent.click(screen.getByRole('button', { name: 'Duplicate diagram' }));

    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: 'Open diagram' })).toHaveTextContent('Alpha copy');
    });
    expect(screen.getByLabelText('Mermaid definition')).toHaveValue('graph TD\n  Copied');
    expect(activeDiagram()?.id).not.toBe('a');
  });

  it('asks before deleting, then opens the newest remaining diagram', async () => {
    seed('a', 'Alpha', '2024-01-01T00:00:00.000Z', 'graph TD\n  Alpha');
    seed('b', 'Beta', '2024-02-01T00:00:00.000Z', 'graph TD\n  Beta');
    seed('c', 'Gamma', '2024-03-01T00:00:00.000Z', 'graph TD\n  Gamma');
    await renderViewer();

    fireEvent.click(screen.getByRole('button', { name: 'Delete diagram' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete diagram?' });
    expect(dialog).toHaveTextContent('"Gamma" will be deleted');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(useMermaidStore.getState().diagrams).toHaveLength(3);

    fireEvent.click(screen.getByRole('button', { name: 'Delete diagram' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));

    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: 'Open diagram' })).toHaveTextContent('Beta');
    });
    expect(mockRows.has('c')).toBe(false);
  });

  it('shows an empty state that starts the first diagram from the example', async () => {
    renderWithTheme(<MermaidViewer />);

    fireEvent.click(await screen.findByRole('button', { name: 'New diagram' }));

    await waitFor(() => {
      expect(screen.getByLabelText('Mermaid definition')).toHaveValue(EXAMPLE_DEFINITION);
    });
    expect(activeDiagram()?.name).toBe('Untitled diagram');
  });

  it('opens the empty state after the last diagram is deleted', async () => {
    seed('a', 'Alpha', '2024-01-01T00:00:00.000Z', 'graph TD');
    await renderViewer();

    fireEvent.click(screen.getByRole('button', { name: 'Delete diagram' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));

    expect(await screen.findByText(/No saved diagrams yet/)).toBeInTheDocument();
  });

  it('hides and shows the definition, remembers the choice and keeps the view', async () => {
    seed('a', 'Alpha', '2024-01-01T00:00:00.000Z', 'graph TD\n  A --> B');
    const { unmount } = await renderViewer();
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    const zoomLevel = screen.getByLabelText('Zoom level').textContent;
    expect(zoomLevel).not.toBe('100%');

    fireEvent.click(screen.getByRole('button', { name: 'Hide definition' }));

    expect(screen.queryByLabelText('Mermaid definition')).not.toBeInTheDocument();
    expect(localStorage.getItem(EDITOR_HIDDEN_KEY)).toBe('true');
    expect(screen.getByLabelText('Zoom level')).toHaveTextContent(zoomLevel);

    unmount();
    await renderViewer();
    expect(screen.queryByLabelText('Mermaid definition')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Show definition' }));
    expect(screen.getByLabelText('Mermaid definition')).toBeInTheDocument();
    expect(localStorage.getItem(EDITOR_HIDDEN_KEY)).toBeNull();
  });

  it('saves the last edit when the page is hidden', async () => {
    seed('a', 'Alpha', '2024-01-01T00:00:00.000Z', 'graph TD');
    await renderViewer();

    fireEvent.change(screen.getByLabelText('Mermaid definition'), { target: { value: 'graph LR' } });
    expect(mockRows.get('a')?.definition).toBe('graph TD');

    await act(async () => {
      window.dispatchEvent(new Event('pagehide'));
      await Promise.resolve();
    });
    expect(mockRows.get('a')?.definition).toBe('graph LR');
  });

  it('saves the last edit when the page unmounts', async () => {
    seed('a', 'Alpha', '2024-01-01T00:00:00.000Z', 'graph TD');
    const { unmount } = await renderViewer();

    fireEvent.change(screen.getByLabelText('Mermaid definition'), { target: { value: 'graph RL' } });
    unmount();
    await act(async () => {
      await Promise.resolve();
    });

    expect(mockRows.get('a')?.definition).toBe('graph RL');
  });
  describe('AI prompt', () => {
    function promptInput(): HTMLElement {
      return screen.getByLabelText('Describe a diagram or a change');
    }

    async function startGeneration(instruction: string): Promise<void> {
      fireEvent.change(promptInput(), { target: { value: instruction } });
      fireEvent.keyDown(promptInput(), { key: 'Enter' });
      await screen.findByRole('button', { name: 'Stop' });
    }

    it('streams into a read-only editor, keeps the old preview, then applies the result', async () => {
      seed('a', 'Alpha', '2024-01-01T00:00:00.000Z', '```mermaid\ngraph TD\n  Old\n```');
      const generation = deferredGeneration();
      await renderViewer();
      await waitFor(() => {
        expect(mockMermaidRender).toHaveBeenCalledWith(expect.any(String), 'graph TD\n  Old');
      });

      await startGeneration('Add a node');

      expect(generation.options()).toMatchObject({
        model: fastModel,
        instruction: 'Add a node',
        currentDefinition: 'graph TD\n  Old',
        diagramId: 'a',
      });
      const editor = screen.getByLabelText('Mermaid definition');
      expect(editor).toHaveAttribute('readonly');
      expect(promptInput()).toBeDisabled();

      act(() => {
        generation.options().onToken?.('graph TD\n  Hal');
      });
      expect(editor).toHaveValue('graph TD\n  Hal');
      expect(activeDiagram()?.definition).toBe('```mermaid\ngraph TD\n  Old\n```');
      expect(mockMermaidRender).not.toHaveBeenCalledWith(expect.any(String), 'graph TD\n  Hal');

      await act(async () => {
        generation.resolve('graph TD\n  Old --> New');
        await Promise.resolve();
      });

      expect(await screen.findByRole('button', { name: 'Generate' })).toBeInTheDocument();
      expect(activeDiagram()?.definition).toBe('graph TD\n  Old --> New');
      expect(screen.getByLabelText('Mermaid definition')).toHaveValue('graph TD\n  Old --> New');
      expect(screen.getByLabelText('Mermaid definition')).not.toHaveAttribute('readonly');
      expect(promptInput()).toHaveValue('');
      await waitFor(() => {
        expect(mockMermaidRender).toHaveBeenCalledWith(expect.any(String), 'graph TD\n  Old --> New');
      });
    });

    it('adds a line with Shift+Enter instead of submitting', async () => {
      seed('a', 'Alpha', '2024-01-01T00:00:00.000Z', 'graph TD');
      await renderViewer();

      fireEvent.change(promptInput(), { target: { value: 'Two boxes' } });
      fireEvent.keyDown(promptInput(), { key: 'Enter', shiftKey: true });
      expect(mockGenerate).not.toHaveBeenCalled();

      expect(screen.getByRole('button', { name: 'Generate' })).toBeEnabled();
      fireEvent.change(promptInput(), { target: { value: '  ' } });
      expect(screen.getByRole('button', { name: 'Generate' })).toBeDisabled();
    });

    it('stops a generation and leaves the definition as it was', async () => {
      seed('a', 'Alpha', '2024-01-01T00:00:00.000Z', 'graph TD\n  Keep');
      const generation = deferredGeneration();
      await renderViewer();
      await startGeneration('Rewrite it');
      act(() => {
        generation.options().onToken?.('graph LR');
      });

      fireEvent.click(screen.getByRole('button', { name: 'Stop' }));

      expect(await screen.findByRole('button', { name: 'Generate' })).toBeInTheDocument();
      expect(generation.options().signal?.aborted).toBe(true);
      expect(screen.getByLabelText('Mermaid definition')).toHaveValue('graph TD\n  Keep');
      expect(activeDiagram()?.definition).toBe('graph TD\n  Keep');
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(promptInput()).toHaveValue('Rewrite it');
    });

    it('shows a failure inline and leaves the definition as it was', async () => {
      seed('a', 'Alpha', '2024-01-01T00:00:00.000Z', 'graph TD\n  Keep');
      const generation = deferredGeneration();
      await renderViewer();
      await startGeneration('Rewrite it');

      await act(async () => {
        generation.reject(new Error('LLM Error 500: overloaded'));
        await Promise.resolve();
      });

      expect(await screen.findByRole('alert')).toHaveTextContent('LLM Error 500: overloaded');
      expect(screen.getByLabelText('Mermaid definition')).toHaveValue('graph TD\n  Keep');
      expect(activeDiagram()?.definition).toBe('graph TD\n  Keep');
      expect(promptInput()).toHaveValue('Rewrite it');
      expect(screen.queryByRole('button', { name: 'Revert' })).not.toBeInTheDocument();
    });

    it('reverts the last generation once', async () => {
      seed('a', 'Alpha', '2024-01-01T00:00:00.000Z', 'graph TD\n  Before');
      mockGenerate.mockResolvedValue('graph TD\n  After');
      await renderViewer();

      fireEvent.change(promptInput(), { target: { value: 'Change it' } });
      fireEvent.click(screen.getByRole('button', { name: 'Generate' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Revert' }));

      expect(activeDiagram()?.definition).toBe('graph TD\n  Before');
      expect(screen.getByLabelText('Mermaid definition')).toHaveValue('graph TD\n  Before');
      expect(screen.queryByRole('button', { name: 'Revert' })).not.toBeInTheDocument();
    });

    it('drops the revert point after a manual edit', async () => {
      seed('a', 'Alpha', '2024-01-01T00:00:00.000Z', 'graph TD\n  Before');
      mockGenerate.mockResolvedValue('graph TD\n  After');
      await renderViewer();

      fireEvent.change(promptInput(), { target: { value: 'Change it' } });
      fireEvent.click(screen.getByRole('button', { name: 'Generate' }));
      await screen.findByRole('button', { name: 'Revert' });

      fireEvent.change(screen.getByLabelText('Mermaid definition'), { target: { value: 'graph TD\n  Edited' } });

      expect(screen.queryByRole('button', { name: 'Revert' })).not.toBeInTheDocument();
    });

    it('drops the revert point when another diagram is opened', async () => {
      seed('a', 'Alpha', '2024-01-01T00:00:00.000Z', 'graph TD\n  Alpha');
      seed('b', 'Beta', '2024-02-01T00:00:00.000Z', 'graph TD\n  Beta');
      mockGenerate.mockResolvedValue('graph TD\n  Generated');
      await renderViewer();

      fireEvent.change(promptInput(), { target: { value: 'Change it' } });
      fireEvent.click(screen.getByRole('button', { name: 'Generate' }));
      await screen.findByRole('button', { name: 'Revert' });

      await chooseDiagram('Alpha');
      await waitFor(() => {
        expect(screen.getByLabelText('Mermaid definition')).toHaveValue('graph TD\n  Alpha');
      });
      await chooseDiagram('Beta');
      await waitFor(() => {
        expect(screen.getByLabelText('Mermaid definition')).toHaveValue('graph TD\n  Generated');
      });

      expect(screen.queryByRole('button', { name: 'Revert' })).not.toBeInTheDocument();
    });

    it('cancels a running generation when another diagram is opened', async () => {
      seed('a', 'Alpha', '2024-01-01T00:00:00.000Z', 'graph TD\n  Alpha');
      seed('b', 'Beta', '2024-02-01T00:00:00.000Z', 'graph TD\n  Beta');
      const generation = deferredGeneration();
      await renderViewer();
      await startGeneration('Change it');

      await chooseDiagram('Alpha');

      await waitFor(() => {
        expect(generation.options().signal?.aborted).toBe(true);
      });
      expect(await screen.findByRole('button', { name: 'Generate' })).toBeInTheDocument();
      expect(mockRows.get('b')?.definition).toBe('graph TD\n  Beta');
    });

    it('hides the prompt when no model is available', async () => {
      mockModels = [];
      seed('a', 'Alpha', '2024-01-01T00:00:00.000Z', 'graph TD');
      await renderViewer();

      expect(screen.getByLabelText('Mermaid definition')).toBeInTheDocument();
      expect(screen.queryByTestId('mermaid-prompt')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Generate' })).not.toBeInTheDocument();
    });

    it('generates with the model chosen in the page header', async () => {
      mockSelectedModel = smartModel;
      seed('a', 'Alpha', '2024-01-01T00:00:00.000Z', 'graph TD');
      mockGenerate.mockResolvedValue('graph TD\n  B');
      await renderViewer();
      expect(screen.queryByRole('combobox', { name: 'Model' })).not.toBeInTheDocument();

      fireEvent.change(promptInput(), { target: { value: 'Go' } });
      fireEvent.click(screen.getByRole('button', { name: 'Generate' }));
      await screen.findByRole('button', { name: 'Revert' });
      expect(mockGenerate.mock.calls[0][0].model).toBe(smartModel);
    });

    it('keeps the prompt available when the definition is hidden', async () => {
      seed('a', 'Alpha', '2024-01-01T00:00:00.000Z', 'graph TD');
      mockGenerate.mockResolvedValue('graph LR');
      await renderViewer();

      fireEvent.click(screen.getByRole('button', { name: 'Hide definition' }));
      fireEvent.change(promptInput(), { target: { value: 'Left to right' } });
      fireEvent.click(screen.getByRole('button', { name: 'Generate' }));

      expect(await screen.findByRole('button', { name: 'Revert' })).toBeInTheDocument();
      expect(activeDiagram()?.definition).toBe('graph LR');
    });
  });
  describe('Layout panel', () => {
    async function openLayout(): Promise<HTMLElement> {
      fireEvent.click(screen.getByRole('button', { name: 'Layout settings' }));
      return screen.findByRole('dialog', { name: 'Layout' });
    }

    async function choose(panel: HTMLElement, label: string, option: string): Promise<void> {
      fireEvent.mouseDown(within(panel).getByRole('combobox', { name: label }));
      fireEvent.click(within(await screen.findByRole('listbox')).getByRole('option', { name: option }));
      await waitFor(() => {
        expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
      });
    }

    it('shows the direction of a flowchart and rewrites its header', async () => {
      seed('a', 'Alpha', '2024-01-01T00:00:00.000Z', '%% note\ngraph TD\n  A --> B');
      await renderViewer();
      const panel = await openLayout();

      const group = within(panel).getByRole('group', { name: 'Direction' });
      expect(within(group).getByRole('button', { name: 'Top-down' })).toHaveAttribute('aria-pressed', 'true');

      fireEvent.click(within(group).getByRole('button', { name: 'Left-right' }));

      expect(activeDiagram()?.definition).toBe('%% note\ngraph LR\n  A --> B');
      expect(within(group).getByRole('button', { name: 'Left-right' })).toHaveAttribute('aria-pressed', 'true');
      expect(activeDiagram()?.config).toBeUndefined();
    });

    it('hides the direction control for other diagram types', async () => {
      seed('a', 'Alpha', '2024-01-01T00:00:00.000Z', 'sequenceDiagram\n  A->>B: hi');
      await renderViewer();
      const panel = await openLayout();

      expect(within(panel).queryByRole('group', { name: 'Direction' })).not.toBeInTheDocument();
      expect(within(panel).getByRole('combobox', { name: 'Look' })).toBeInTheDocument();
    });

    it('updates look, theme and edge style, and passes them to the preview', async () => {
      seed('a', 'Alpha', '2024-01-01T00:00:00.000Z', 'graph TD\n  A --> B');
      await renderViewer();
      const panel = await openLayout();

      await choose(panel, 'Look', 'Hand-drawn');
      expect(activeDiagram()?.config).toEqual({ look: 'handDrawn' });

      await choose(panel, 'Theme', 'Forest');
      // ELK, the default engine, routes edges itself, so the edge style belongs to Dagre.
      expect(within(panel).getByRole('combobox', { name: 'Edge style' })).toHaveAttribute('aria-disabled', 'true');
      await choose(panel, 'Layout engine', 'Dagre');
      await choose(panel, 'Edge style', 'Straight');
      expect(activeDiagram()?.config).toEqual({
        look: 'handDrawn',
        layout: 'dagre',
        theme: 'forest',
        flowchart: { curve: 'linear' },
      });

      await waitFor(() => {
        expect(mockMermaidInitialize).toHaveBeenLastCalledWith({
          startOnLoad: false,
          securityLevel: 'loose',
          theme: 'forest',
          look: 'handDrawn',
          layout: 'dagre',
          flowchart: { curve: 'linear', nodeSpacing: 50, rankSpacing: 50 },
        });
      });

      await choose(panel, 'Theme', 'Automatic');
      expect(activeDiagram()?.config).toEqual({ look: 'handDrawn', layout: 'dagre', flowchart: { curve: 'linear' } });

      await choose(panel, 'Layout engine', 'ELK');
      await waitFor(() => {
        expect(mockMermaidInitialize).toHaveBeenLastCalledWith(expect.objectContaining({ layout: 'elk' }));
      });
    });

    it('sets a light or dark background for the preview and the automatic theme', async () => {
      seed('a', 'Alpha', '2024-01-01T00:00:00.000Z', 'graph TD\n  A --> B');
      await renderViewer();
      const preview = screen.getByTestId('mermaid-preview');
      const appBackground = getComputedStyle(preview).backgroundColor;
      const panel = await openLayout();
      const group = within(panel).getByRole('group', { name: 'Background' });
      expect(within(group).getByRole('button', { name: 'Match app' })).toHaveAttribute('aria-pressed', 'true');

      // The app is in light mode in these tests; a dark background brings the dark theme with it.
      fireEvent.click(within(group).getByRole('button', { name: 'Dark' }));

      expect(activeDiagram()?.config).toEqual({ background: 'dark' });
      expect(preview).toHaveStyle({ backgroundColor: '#1e1e1e' });
      await waitFor(() => {
        expect(mockMermaidInitialize).toHaveBeenLastCalledWith(expect.objectContaining({ theme: 'dark' }));
      });

      fireEvent.click(within(group).getByRole('button', { name: 'Light' }));

      expect(activeDiagram()?.config).toEqual({ background: 'light' });
      expect(preview).toHaveStyle({ backgroundColor: '#ffffff' });
      await waitFor(() => {
        expect(mockMermaidInitialize).toHaveBeenLastCalledWith(expect.objectContaining({ theme: 'default' }));
      });

      fireEvent.click(within(group).getByRole('button', { name: 'Match app' }));

      expect(activeDiagram()?.config).toBeUndefined();
      expect(getComputedStyle(preview).backgroundColor).toBe(appBackground);
    });

    it('updates the spacing sliders', async () => {
      seed('a', 'Alpha', '2024-01-01T00:00:00.000Z', 'graph TD\n  A --> B');
      await renderViewer();
      const panel = await openLayout();

      const nodeSpacing = within(panel).getByRole('slider', { name: 'Node spacing' });
      expect(nodeSpacing).toHaveValue('50');
      fireEvent.change(nodeSpacing, { target: { value: '80' } });
      fireEvent.change(within(panel).getByRole('slider', { name: 'Rank spacing' }), { target: { value: '120' } });

      expect(activeDiagram()?.config).toEqual({ flowchart: { nodeSpacing: 80, rankSpacing: 120 } });
      expect(within(panel).getByText('Node spacing: 80')).toBeInTheDocument();
    });

    it('resets to defaults', async () => {
      mockRows.set('a', {
        id: 'a',
        name: 'Alpha',
        definition: 'graph TD\n  A --> B',
        createdOn: '2024-01-01T00:00:00.000Z',
        updatedOn: '2024-01-01T00:00:00.000Z',
        config: { look: 'neo', theme: 'dark' },
      });
      await renderViewer();
      const panel = await openLayout();
      expect(within(panel).getByRole('combobox', { name: 'Look' })).toHaveTextContent('Neo');

      fireEvent.click(within(panel).getByRole('button', { name: 'Reset to defaults' }));

      expect(activeDiagram()?.config).toBeUndefined();
      expect(within(panel).getByRole('combobox', { name: 'Look' })).toHaveTextContent('Classic');
      expect(within(panel).getByRole('combobox', { name: 'Theme' })).toHaveTextContent('Automatic');
      expect(within(panel).getByRole('button', { name: 'Reset to defaults' })).toBeDisabled();
    });

    it('is available when the definition is hidden', async () => {
      seed('a', 'Alpha', '2024-01-01T00:00:00.000Z', 'graph TD\n  A --> B');
      await renderViewer();
      fireEvent.click(screen.getByRole('button', { name: 'Hide definition' }));

      const panel = await openLayout();
      fireEvent.click(within(panel).getByRole('button', { name: 'Bottom-up' }));

      expect(activeDiagram()?.definition).toBe('graph BT\n  A --> B');
    });
  });
  describe('Export', () => {
    const SIZED_SVG = '<svg viewBox="0 0 200 100"><text>diagram</text></svg>';
    const png = new Blob(['png'], { type: 'image/png' });

    beforeEach(() => {
      mockMermaidRender.mockImplementation(
        (id: string): Promise<{ svg: string }> =>
          Promise.resolve({ svg: SIZED_SVG.replace('<svg', `<svg id="${id}"`) }),
      );
      mockSvgToPngBlob.mockImplementation((): Promise<Blob> => Promise.resolve(png));
      mockCopyPng.mockImplementation(async (pending): Promise<void> => {
        await pending;
      });
    });

    async function renderDiagram(config?: MermaidDiagramDocument['config']): Promise<void> {
      mockRows.set('a', {
        id: 'a',
        name: 'Order: flow',
        definition: 'graph TD\n  A --> B',
        createdOn: '2024-01-01T00:00:00.000Z',
        updatedOn: '2024-01-01T00:00:00.000Z',
        ...(config ? { config } : {}),
      });
      await renderViewer();
      await waitFor(() => {
        expect(screen.getByTestId('pan-zoom-content').querySelector('svg')).not.toBeNull();
      });
    }

    async function exportAs(item: string): Promise<void> {
      fireEvent.click(screen.getByRole('button', { name: 'Export diagram' }));
      fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: new RegExp(item) }));
      await waitFor(() => {
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
      });
    }

    function exportedBackground(exported: ExportSvg): string | null | undefined {
      const root = new DOMParser().parseFromString(exported.markup, 'image/svg+xml').documentElement;
      return root.querySelector('rect')?.getAttribute('fill');
    }

    it('downloads a PNG named after the diagram, on the chosen background', async () => {
      await renderDiagram({ background: 'light' });

      await exportAs('Download PNG');

      await waitFor(() => {
        expect(mockDownloadBlob).toHaveBeenCalledWith(png, 'Order flow.png');
      });
      const exported = mockSvgToPngBlob.mock.calls[0][0];
      expect(exported).toMatchObject({ width: 200, height: 100 });
      expect(exportedBackground(exported)).toBe('#ffffff');
      expect(useNotificationStore.getState().notifications).toEqual([]);
    });

    it("paints the app's page colour when the background matches the app", async () => {
      await renderDiagram();

      await exportAs('Download PNG');

      await waitFor(() => {
        expect(mockDownloadBlob).toHaveBeenCalled();
      });
      expect(exportedBackground(mockSvgToPngBlob.mock.calls[0][0])).toBe(appTheme.palette.background.default);
    });

    it('downloads an SVG file', async () => {
      await renderDiagram({ background: 'dark' });

      await exportAs('Download SVG');

      expect(mockDownloadBlob).toHaveBeenCalledTimes(1);
      const [blob, filename] = mockDownloadBlob.mock.calls[0];
      expect(filename).toBe('Order flow.svg');
      expect(blob.type).toBe('image/svg+xml;charset=utf-8');
      expect(mockSvgToPngBlob).not.toHaveBeenCalled();
    });

    it('copies the diagram as an image and says so', async () => {
      await renderDiagram({ background: 'light' });

      await exportAs('Copy as image');

      await waitFor(() => {
        expect(useNotificationStore.getState().notifications).toEqual([
          expect.objectContaining({ title: 'Diagram copied as an image', severity: 'success' }),
        ]);
      });
      await expect(mockCopyPng.mock.calls[0][0]).resolves.toBe(png);
      expect(mockDownloadBlob).not.toHaveBeenCalled();
    });

    it('leaves copying out when the browser cannot copy images', async () => {
      mockCanCopyImage = false;
      await renderDiagram();

      fireEvent.click(screen.getByRole('button', { name: 'Export diagram' }));
      const menu = await screen.findByRole('menu');

      expect(within(menu).queryByRole('menuitem', { name: /Copy as image/ })).not.toBeInTheDocument();
      expect(within(menu).getByRole('menuitem', { name: /Download PNG/ })).toBeInTheDocument();
    });

    it('reports a failed export', async () => {
      await renderDiagram();
      mockSvgToPngBlob.mockImplementation((): Promise<Blob> => Promise.reject(new Error('No canvas')));

      await exportAs('Download PNG');

      await waitFor(() => {
        expect(useNotificationStore.getState().notifications).toEqual([
          expect.objectContaining({ title: 'Could not export the diagram', message: 'No canvas', severity: 'error' }),
        ]);
      });
      expect(mockDownloadBlob).not.toHaveBeenCalled();
    });

    it('reports that there is nothing to export while the definition is broken', async () => {
      mockMermaidRender.mockImplementation((): Promise<{ svg: string }> => Promise.reject(new Error('Parse error')));
      seed('a', 'Alpha', '2024-01-01T00:00:00.000Z', 'bad');
      await renderViewer();
      expect(await screen.findByText('Parse error')).toBeInTheDocument();

      await exportAs('Download SVG');

      expect(useNotificationStore.getState().notifications).toEqual([
        expect.objectContaining({
          title: 'Could not export the diagram',
          message: 'There is no rendered diagram to export yet.',
        }),
      ]);
      expect(mockDownloadBlob).not.toHaveBeenCalled();
    });

    it('is disabled for an empty diagram', async () => {
      seed('a', 'Alpha', '2024-01-01T00:00:00.000Z', '');
      await renderViewer();

      expect(screen.getByRole('button', { name: 'Export diagram' })).toBeDisabled();
    });
  });
});
