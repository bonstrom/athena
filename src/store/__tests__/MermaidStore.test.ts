import type { MermaidDiagramDocument } from '../../database/AthenaDb';
import { ACTIVE_DIAGRAM_KEY, LEGACY_DRAFT_KEY, SAVE_DEBOUNCE_MS, useMermaidStore } from '../MermaidStore';
import { useNotificationStore } from '../NotificationStore';

// An in-memory table built from plain functions: the Jest config has
// `resetMocks`, which would wipe jest.fn() implementations before every test.
let mockRows = new Map<string, MermaidDiagramDocument>();
let mockPuts: MermaidDiagramDocument[] = [];
let mockPut = (diagram: MermaidDiagramDocument): Promise<void> => {
  mockRows.set(diagram.id, diagram);
  return Promise.resolve();
};
let mockDelete = (id: string): Promise<void> => {
  mockRows.delete(id);
  return Promise.resolve();
};

jest.mock('../../database/AthenaDb', () => ({
  athenaDb: {
    mermaidDiagrams: {
      put: (diagram: MermaidDiagramDocument): Promise<void> => {
        mockPuts.push(diagram);
        return mockPut(diagram);
      },
      delete: (id: string): Promise<void> => mockDelete(id),
      orderBy: (): { reverse: () => { toArray: () => Promise<MermaidDiagramDocument[]> } } => ({
        reverse: (): { toArray: () => Promise<MermaidDiagramDocument[]> } => ({
          toArray: (): Promise<MermaidDiagramDocument[]> =>
            Promise.resolve([...mockRows.values()].sort((a, b) => b.updatedOn.localeCompare(a.updatedOn))),
        }),
      }),
    },
  },
}));

function row(id: string, name: string, updatedOn: string, definition = `graph TD\n  ${id}`): MermaidDiagramDocument {
  return { id, name, definition, createdOn: updatedOn, updatedOn };
}

function seed(...diagrams: MermaidDiagramDocument[]): void {
  for (const diagram of diagrams) mockRows.set(diagram.id, diagram);
}

function names(): string[] {
  return useMermaidStore.getState().diagrams.map((diagram) => diagram.name);
}

async function create(options?: { name?: string; definition?: string }): Promise<string> {
  const id = await useMermaidStore.getState().createDiagram(options);
  if (!id) throw new Error('diagram was not created');
  return id;
}

beforeEach(async () => {
  // Drop any debounced save left over from the previous test.
  await useMermaidStore.getState().flushPendingSave();
  mockRows = new Map();
  mockPuts = [];
  mockPut = (diagram): Promise<void> => {
    mockRows.set(diagram.id, diagram);
    return Promise.resolve();
  };
  mockDelete = (id): Promise<void> => {
    mockRows.delete(id);
    return Promise.resolve();
  };
  localStorage.clear();
  useMermaidStore.setState({ diagrams: [], activeDiagramId: null, isLoaded: false });
  useNotificationStore.setState({ notifications: [] });
});

afterEach(() => {
  jest.useRealTimers();
});

describe('MermaidStore loading', () => {
  it('loads diagrams newest first and opens the newest', async () => {
    seed(
      row('old', 'Old', '2024-01-01T00:00:00.000Z'),
      row('new', 'New', '2024-03-01T00:00:00.000Z'),
      row('mid', 'Mid', '2024-02-01T00:00:00.000Z'),
    );

    await useMermaidStore.getState().loadDiagrams();

    const state = useMermaidStore.getState();
    expect(state.isLoaded).toBe(true);
    expect(names()).toEqual(['New', 'Mid', 'Old']);
    expect(state.activeDiagramId).toBe('new');
    expect(localStorage.getItem(ACTIVE_DIAGRAM_KEY)).toBe('new');
  });

  it('restores the remembered active diagram', async () => {
    seed(row('a', 'A', '2024-01-01T00:00:00.000Z'), row('b', 'B', '2024-02-01T00:00:00.000Z'));
    localStorage.setItem(ACTIVE_DIAGRAM_KEY, 'a');

    await useMermaidStore.getState().loadDiagrams();

    expect(useMermaidStore.getState().activeDiagramId).toBe('a');
  });

  it('falls back to the newest diagram when the remembered one is gone', async () => {
    seed(row('a', 'A', '2024-01-01T00:00:00.000Z'), row('b', 'B', '2024-02-01T00:00:00.000Z'));
    localStorage.setItem(ACTIVE_DIAGRAM_KEY, 'deleted');

    await useMermaidStore.getState().loadDiagrams();

    expect(useMermaidStore.getState().activeDiagramId).toBe('b');
    expect(localStorage.getItem(ACTIVE_DIAGRAM_KEY)).toBe('b');
  });

  it('keeps a diagram created before the load active', async () => {
    seed(row('a', 'A', '2024-01-01T00:00:00.000Z'));
    localStorage.setItem(ACTIVE_DIAGRAM_KEY, 'a');
    const id = await create({ name: 'From chat', definition: 'graph LR\n  X --> Y' });

    await useMermaidStore.getState().loadDiagrams();

    const state = useMermaidStore.getState();
    expect(state.activeDiagramId).toBe(id);
    expect(names()).toEqual(['From chat', 'A']);
  });

  it('keeps a diagram created before the load even if the read missed it', async () => {
    let releaseRead = (): void => undefined;
    const readGate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    seed(row('a', 'A', '2024-01-01T00:00:00.000Z'));
    // Hold the created row back from the table, as if its write landed after the read.
    mockPut = (): Promise<void> => readGate;

    const created = useMermaidStore.getState().createDiagram({ name: 'From chat' });
    releaseRead();
    const id = await created;
    mockPut = (): Promise<void> => Promise.resolve();
    await useMermaidStore.getState().loadDiagrams();

    expect(useMermaidStore.getState().activeDiagramId).toBe(id);
    expect(names()).toEqual(['From chat', 'A']);
  });

  it('keeps an edit whose save is still pending when the diagrams are loaded again', async () => {
    jest.useFakeTimers();
    seed(row('a', 'Stored', '2026-01-01T00:00:00.000Z', 'graph TD'));
    await useMermaidStore.getState().loadDiagrams();

    useMermaidStore.getState().updateDefinition('a', 'graph TD\n  A --> B');
    await useMermaidStore.getState().loadDiagrams();

    expect(useMermaidStore.getState().diagrams[0].definition).toBe('graph TD\n  A --> B');
    jest.advanceTimersByTime(SAVE_DEBOUNCE_MS);
    await Promise.resolve();
    expect(mockRows.get('a')?.definition).toBe('graph TD\n  A --> B');
  });

  it('notifies when loading fails', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const { athenaDb } = jest.requireMock<{
      athenaDb: { mermaidDiagrams: { orderBy: () => unknown } };
    }>('../../database/AthenaDb');
    const original = athenaDb.mermaidDiagrams.orderBy;
    athenaDb.mermaidDiagrams.orderBy = (): never => {
      throw new Error('IndexedDB unavailable');
    };

    await useMermaidStore.getState().loadDiagrams();

    athenaDb.mermaidDiagrams.orderBy = original;
    expect(useMermaidStore.getState().isLoaded).toBe(true);
    expect(spy).toHaveBeenCalledWith('[mermaid] failed to load diagrams', expect.any(Error));
    expect(useNotificationStore.getState().notifications.at(-1)?.title).toBe('Could not load diagrams');
    spy.mockRestore();
  });
});

describe('MermaidStore draft migration', () => {
  it('turns the old draft into a diagram when there are none', async () => {
    localStorage.setItem(LEGACY_DRAFT_KEY, 'graph TD\n  Old --> Draft');

    await useMermaidStore.getState().loadDiagrams();

    const state = useMermaidStore.getState();
    expect(state.diagrams).toHaveLength(1);
    expect(state.diagrams[0].name).toBe('Untitled diagram');
    expect(state.diagrams[0].definition).toBe('graph TD\n  Old --> Draft');
    expect(state.activeDiagramId).toBe(state.diagrams[0].id);
    expect(mockRows.has(state.diagrams[0].id)).toBe(true);
    expect(localStorage.getItem(LEGACY_DRAFT_KEY)).toBeNull();
  });

  it('still migrates the draft when a chat diagram was opened before the first load', async () => {
    localStorage.setItem(LEGACY_DRAFT_KEY, 'graph TD\n  Old --> Draft');
    const fromChat = await create({ name: 'From chat', definition: 'graph LR\n  X' });

    await useMermaidStore.getState().loadDiagrams();

    const state = useMermaidStore.getState();
    expect(state.activeDiagramId).toBe(fromChat);
    expect(state.diagrams.map((diagram) => diagram.definition).sort()).toEqual([
      'graph LR\n  X',
      'graph TD\n  Old --> Draft',
    ]);
    expect(mockRows.size).toBe(2);
    expect(localStorage.getItem(LEGACY_DRAFT_KEY)).toBeNull();
  });

  it('ignores a blank draft but still removes it', async () => {
    localStorage.setItem(LEGACY_DRAFT_KEY, '   \n ');

    await useMermaidStore.getState().loadDiagrams();

    expect(useMermaidStore.getState().diagrams).toHaveLength(0);
    expect(useMermaidStore.getState().activeDiagramId).toBeNull();
    expect(localStorage.getItem(LEGACY_DRAFT_KEY)).toBeNull();
  });

  it('does not migrate when diagrams already exist, and removes the draft', async () => {
    seed(row('a', 'A', '2024-01-01T00:00:00.000Z'));
    localStorage.setItem(LEGACY_DRAFT_KEY, 'graph TD\n  Old --> Draft');

    await useMermaidStore.getState().loadDiagrams();

    expect(names()).toEqual(['A']);
    expect(localStorage.getItem(LEGACY_DRAFT_KEY)).toBeNull();
  });
});

describe('MermaidStore editing', () => {
  it('creates diagrams with unique default names and opens each one', async () => {
    const first = await create();
    const second = await create();
    const third = await create({ name: '  untitled DIAGRAM ' });

    expect(names()).toEqual(['untitled DIAGRAM 3', 'Untitled diagram 2', 'Untitled diagram']);
    expect(useMermaidStore.getState().activeDiagramId).toBe(third);
    expect(localStorage.getItem(ACTIVE_DIAGRAM_KEY)).toBe(third);
    expect(mockRows.has(first)).toBe(true);
    expect(mockRows.has(second)).toBe(true);
  });

  it('reports a failed create and leaves state alone', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    mockPut = (): Promise<void> => Promise.reject(new Error('Quota exceeded'));

    const id = await useMermaidStore.getState().createDiagram();

    expect(id).toBeNull();
    expect(useMermaidStore.getState().diagrams).toHaveLength(0);
    expect(spy).toHaveBeenCalledWith('[mermaid] failed to create diagram', expect.any(Error));
    expect(useNotificationStore.getState().notifications.at(-1)).toMatchObject({
      title: 'Could not create diagram',
      message: 'Quota exceeded',
    });
    spy.mockRestore();
  });

  it('renames a diagram and rejects blank names', async () => {
    const id = await create({ name: 'Flow' });

    await useMermaidStore.getState().renameDiagram(id, '   ');
    expect(names()).toEqual(['Flow']);

    await useMermaidStore.getState().renameDiagram(id, '  Login flow ');
    expect(names()).toEqual(['Login flow']);
    expect(mockRows.get(id)?.name).toBe('Login flow');
  });

  it('notifies when a rename cannot be saved', async () => {
    const id = await create({ name: 'Flow' });
    const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    mockPut = (): Promise<void> => Promise.reject(new Error('Disk full'));

    await useMermaidStore.getState().renameDiagram(id, 'Renamed');

    expect(names()).toEqual(['Renamed']);
    expect(spy).toHaveBeenCalledWith('[mermaid] failed to persist diagram', expect.any(Error));
    expect(useNotificationStore.getState().notifications.at(-1)?.title).toBe('Could not save diagram');
    spy.mockRestore();
  });

  it('duplicates a diagram under a unique name and opens the copy', async () => {
    const id = await create({ name: 'Flow', definition: 'graph TD\n  A --> B' });
    const copy = await useMermaidStore.getState().duplicateDiagram(id);
    const secondCopy = await useMermaidStore.getState().duplicateDiagram(id);

    const state = useMermaidStore.getState();
    expect(state.activeDiagramId).toBe(secondCopy);
    expect(names()).toEqual(['Flow copy 2', 'Flow copy', 'Flow']);
    expect(state.diagrams.find((diagram) => diagram.id === copy)?.definition).toBe('graph TD\n  A --> B');
    expect(await useMermaidStore.getState().duplicateDiagram('missing')).toBeNull();
  });

  it('deletes a diagram and opens the newest remaining one', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2024-01-01T00:00:00.000Z'));
    const older = await create({ name: 'Older' });
    jest.setSystemTime(new Date('2024-01-02T00:00:00.000Z'));
    const newer = await create({ name: 'Newer' });
    jest.setSystemTime(new Date('2024-01-03T00:00:00.000Z'));
    const active = await create({ name: 'Active' });

    await useMermaidStore.getState().deleteDiagram(active);

    expect(names()).toEqual(['Newer', 'Older']);
    expect(useMermaidStore.getState().activeDiagramId).toBe(newer);
    expect(localStorage.getItem(ACTIVE_DIAGRAM_KEY)).toBe(newer);
    expect(mockRows.has(active)).toBe(false);

    await useMermaidStore.getState().deleteDiagram(older);
    expect(useMermaidStore.getState().activeDiagramId).toBe(newer);

    await useMermaidStore.getState().deleteDiagram(newer);
    expect(useMermaidStore.getState().activeDiagramId).toBeNull();
    expect(localStorage.getItem(ACTIVE_DIAGRAM_KEY)).toBeNull();
  });

  it('drops a deleted diagram from state before the row delete finishes, and ignores late edits', async () => {
    jest.useFakeTimers();
    const id = await create({ name: 'Doomed', definition: 'graph TD' });
    let finishDelete = (): void => undefined;
    mockDelete = (rowId): Promise<void> =>
      new Promise<void>((resolve) => {
        finishDelete = (): void => {
          mockRows.delete(rowId);
          resolve();
        };
      });

    const deleting = useMermaidStore.getState().deleteDiagram(id);
    expect(useMermaidStore.getState().diagrams).toHaveLength(0);

    // An edit that lands while the delete is in flight.
    useMermaidStore.getState().updateDefinition(id, 'graph TD\n  Late --> Edit');
    finishDelete();
    await deleting;
    jest.advanceTimersByTime(SAVE_DEBOUNCE_MS * 2);
    await useMermaidStore.getState().flushPendingSave();

    expect(useMermaidStore.getState().diagrams).toHaveLength(0);
    expect(mockRows.has(id)).toBe(false);
  });

  it('cancels a pending save of a diagram that is deleted', async () => {
    jest.useFakeTimers();
    const id = await create({ name: 'Doomed', definition: 'graph TD' });
    mockPuts = [];

    useMermaidStore.getState().updateDefinition(id, 'graph TD\n  A --> B');
    await useMermaidStore.getState().deleteDiagram(id);
    jest.advanceTimersByTime(SAVE_DEBOUNCE_MS * 2);

    expect(mockPuts).toHaveLength(0);
    expect(mockRows.has(id)).toBe(false);
  });

  it('notifies when a delete fails', async () => {
    const id = await create({ name: 'Stuck' });
    const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    mockDelete = (): Promise<void> => Promise.reject(new Error('Locked'));

    await useMermaidStore.getState().deleteDiagram(id);

    expect(spy).toHaveBeenCalledWith('[mermaid] failed to delete diagram', expect.any(Error));
    expect(useNotificationStore.getState().notifications.at(-1)?.title).toBe('Could not delete diagram');
    spy.mockRestore();
  });
});

describe('MermaidStore saving', () => {
  it('updates state at once and debounces the write', async () => {
    jest.useFakeTimers();
    const id = await create({ definition: 'graph TD' });
    mockPuts = [];

    useMermaidStore.getState().updateDefinition(id, 'graph TD\n  A');
    jest.advanceTimersByTime(SAVE_DEBOUNCE_MS - 100);
    useMermaidStore.getState().updateDefinition(id, 'graph TD\n  A --> B');

    expect(useMermaidStore.getState().diagrams[0].definition).toBe('graph TD\n  A --> B');
    jest.advanceTimersByTime(SAVE_DEBOUNCE_MS - 1);
    expect(mockPuts).toHaveLength(0);

    jest.advanceTimersByTime(1);
    await Promise.resolve();
    expect(mockPuts.map((diagram) => diagram.definition)).toEqual(['graph TD\n  A --> B']);
    expect(mockRows.get(id)?.definition).toBe('graph TD\n  A --> B');
  });

  it('flushes a pending save on demand, once', async () => {
    jest.useFakeTimers();
    const id = await create({ definition: 'graph TD' });
    mockPuts = [];

    useMermaidStore.getState().updateDefinition(id, 'graph LR');
    await useMermaidStore.getState().flushPendingSave();
    expect(mockRows.get(id)?.definition).toBe('graph LR');

    jest.advanceTimersByTime(SAVE_DEBOUNCE_MS * 2);
    expect(mockPuts).toHaveLength(1);
  });

  it('flushes the pending save when another diagram is opened', async () => {
    jest.useFakeTimers();
    const first = await create({ name: 'First', definition: 'graph TD' });
    const second = await create({ name: 'Second' });
    useMermaidStore.getState().setActiveDiagram(first);

    useMermaidStore.getState().updateDefinition(first, 'graph TD\n  Saved --> Now');
    useMermaidStore.getState().setActiveDiagram(second);
    await Promise.resolve();

    expect(mockRows.get(first)?.definition).toBe('graph TD\n  Saved --> Now');
    expect(useMermaidStore.getState().activeDiagramId).toBe(second);
    expect(localStorage.getItem(ACTIVE_DIAGRAM_KEY)).toBe(second);
  });

  it('flushes the pending save before creating another diagram', async () => {
    jest.useFakeTimers();
    const first = await create({ definition: 'graph TD' });

    useMermaidStore.getState().updateDefinition(first, 'graph TD\n  Kept');
    await create({ name: 'Next' });

    expect(mockRows.get(first)?.definition).toBe('graph TD\n  Kept');
  });

  it('moves an edited diagram to the top of the list', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2024-01-01T00:00:00.000Z'));
    const older = await create({ name: 'Older' });
    jest.setSystemTime(new Date('2024-01-02T00:00:00.000Z'));
    await create({ name: 'Newer' });
    jest.setSystemTime(new Date('2024-01-03T00:00:00.000Z'));

    useMermaidStore.getState().updateDefinition(older, 'graph TD');

    expect(names()).toEqual(['Older', 'Newer']);
  });

  it('notifies when a debounced save fails', async () => {
    jest.useFakeTimers();
    const id = await create();
    const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    mockPut = (): Promise<void> => Promise.reject(new Error('Disk full'));

    useMermaidStore.getState().updateDefinition(id, 'graph TD');
    await useMermaidStore.getState().flushPendingSave();

    expect(spy).toHaveBeenCalledWith('[mermaid] failed to persist diagram', expect.any(Error));
    expect(useNotificationStore.getState().notifications.at(-1)).toMatchObject({
      title: 'Could not save diagram',
      message: 'Disk full',
    });
    spy.mockRestore();
  });
});

describe('MermaidStore layout config', () => {
  it('starts new diagrams without a config', async () => {
    await create({ name: 'Plain' });

    expect(useMermaidStore.getState().diagrams[0].config).toBeUndefined();
  });

  it('updates the config at once and saves it like a definition edit', async () => {
    jest.useFakeTimers();
    const id = await create({ definition: 'graph TD' });
    mockPuts = [];

    useMermaidStore.getState().updateConfig(id, { look: 'handDrawn', flowchart: { nodeSpacing: 80 } });

    expect(useMermaidStore.getState().diagrams[0].config).toEqual({
      look: 'handDrawn',
      flowchart: { nodeSpacing: 80 },
    });
    expect(mockPuts).toHaveLength(0);
    jest.advanceTimersByTime(SAVE_DEBOUNCE_MS);
    await Promise.resolve();
    expect(mockRows.get(id)?.config).toEqual({ look: 'handDrawn', flowchart: { nodeSpacing: 80 } });
  });

  it('stores only valid managed options', async () => {
    const id = await create();
    const hostile = JSON.parse('{"theme":"forest","securityLevel":"loose","look":"sketchy"}') as Parameters<
      ReturnType<typeof useMermaidStore.getState>['updateConfig']
    >[1];

    useMermaidStore.getState().updateConfig(id, hostile);

    expect(useMermaidStore.getState().diagrams[0].config).toEqual({ theme: 'forest' });
  });

  it('clears the config on reset', async () => {
    const id = await create();
    useMermaidStore.getState().updateConfig(id, { theme: 'dark' });

    useMermaidStore.getState().updateConfig(id, undefined);
    await useMermaidStore.getState().flushPendingSave();

    const diagram = useMermaidStore.getState().diagrams[0];
    expect(diagram.config).toBeUndefined();
    expect('config' in diagram).toBe(false);
    expect(mockRows.get(id)?.config).toBeUndefined();
  });

  it('ignores an unchanged config and an unknown diagram', async () => {
    const id = await create();
    useMermaidStore.getState().updateConfig(id, { theme: 'dark' });
    await useMermaidStore.getState().flushPendingSave();
    const before = useMermaidStore.getState().diagrams[0];
    mockPuts = [];

    useMermaidStore.getState().updateConfig(id, { theme: 'dark' });
    useMermaidStore.getState().updateConfig('missing', { theme: 'forest' });
    await useMermaidStore.getState().flushPendingSave();

    expect(useMermaidStore.getState().diagrams[0]).toBe(before);
    expect(mockPuts).toHaveLength(0);
  });

  it('copies the config into a duplicate', async () => {
    const id = await create({ name: 'Styled' });
    useMermaidStore.getState().updateConfig(id, { look: 'neo', flowchart: { curve: 'linear' } });

    const copy = await useMermaidStore.getState().duplicateDiagram(id);

    const diagrams = useMermaidStore.getState().diagrams;
    const original = diagrams.find((diagram) => diagram.id === id);
    const duplicate = diagrams.find((diagram) => diagram.id === copy);
    expect(duplicate?.config).toEqual({ look: 'neo', flowchart: { curve: 'linear' } });
    expect(duplicate?.config).not.toBe(original?.config);
    expect(mockRows.get(copy ?? '')?.config).toEqual({ look: 'neo', flowchart: { curve: 'linear' } });
  });
});
