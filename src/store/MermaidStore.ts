import { create } from 'zustand';
import { athenaDb } from '../database/AthenaDb';
import type { MermaidDiagramConfig, MermaidDiagramDocument } from '../database/AthenaDb';
import { useNotificationStore } from './NotificationStore';
import { normalizeMermaidConfig } from '../utils/mermaidConfig';

export const DEFAULT_DIAGRAM_NAME = 'Untitled diagram';
/** How long `updateDefinition` waits for typing to pause before writing to IndexedDB. */
export const SAVE_DEBOUNCE_MS = 400;
/** The single scratch draft the viewer kept before diagrams were saved in IndexedDB. */
export const LEGACY_DRAFT_KEY = 'athena.mermaidViewer.draft';
export const ACTIVE_DIAGRAM_KEY = 'athena.mermaidViewer.activeId';

export interface MermaidStoreState {
  /** Newest `updatedOn` first. */
  diagrams: MermaidDiagramDocument[];
  activeDiagramId: string | null;
  isLoaded: boolean;
  loadDiagrams: () => Promise<void>;
  /** Creates a diagram, makes it active and returns its id (null when it could not be saved). */
  createDiagram: (options?: { name?: string; definition?: string }) => Promise<string | null>;
  renameDiagram: (id: string, name: string) => Promise<void>;
  duplicateDiagram: (id: string) => Promise<string | null>;
  deleteDiagram: (id: string) => Promise<void>;
  setActiveDiagram: (id: string | null) => void;
  /** Updates state at once; the IndexedDB write is debounced. */
  updateDefinition: (id: string, definition: string) => void;
  /** Replaces the diagram's layout settings (undefined or empty clears them). Saved like `updateDefinition`. */
  updateConfig: (id: string, config: MermaidDiagramConfig | undefined) => void;
  /** Writes a pending debounced save now. */
  flushPendingSave: () => Promise<void>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function notifyError(title: string, error: unknown): void {
  useNotificationStore.getState().addNotification(title, errorMessage(error), 'error');
}

async function persist(diagram: MermaidDiagramDocument): Promise<void> {
  try {
    await athenaDb.mermaidDiagrams.put(diagram);
  } catch (error) {
    console.error('[mermaid] failed to persist diagram', error);
    notifyError('Could not save diagram', error);
  }
}

function sortNewestFirst(diagrams: MermaidDiagramDocument[]): MermaidDiagramDocument[] {
  return [...diagrams].sort((a, b) => b.updatedOn.localeCompare(a.updatedOn));
}

/** `base`, or `base 2`, `base 3`, … whichever is not taken yet (case-insensitive). */
export function uniqueDiagramName(base: string, diagrams: readonly MermaidDiagramDocument[]): string {
  const taken = new Set(diagrams.map((diagram) => diagram.name.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  let suffix = 2;
  while (taken.has(`${base} ${String(suffix)}`.toLowerCase())) suffix++;
  return `${base} ${String(suffix)}`;
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeActiveId(id: string | null): void {
  try {
    if (id) localStorage.setItem(ACTIVE_DIAGRAM_KEY, id);
    else localStorage.removeItem(ACTIVE_DIAGRAM_KEY);
  } catch {
    // Storage unavailable: the newest diagram opens next time instead.
  }
}

function removeLegacyDraft(): void {
  try {
    localStorage.removeItem(LEGACY_DRAFT_KEY);
  } catch {
    // Nothing to clean up if storage is unavailable.
  }
}

// One debounced save at a time: the viewer edits one diagram at a time, and a
// save for another diagram flushes the pending one first.
let pendingSave: { id: string; timer: ReturnType<typeof setTimeout> } | null = null;

export const useMermaidStore = create<MermaidStoreState>((set, get) => {
  /** Writes the diagram's current state, if it still exists. */
  const saveFromState = async (id: string): Promise<void> => {
    const diagram = get().diagrams.find((candidate) => candidate.id === id);
    // Deleted while the save was pending: writing it would bring the row back.
    if (!diagram) return;
    await persist(diagram);
  };

  const flushPendingSave = async (): Promise<void> => {
    if (!pendingSave) return;
    const { id, timer } = pendingSave;
    clearTimeout(timer);
    pendingSave = null;
    await saveFromState(id);
  };

  const cancelPendingSave = (id: string): void => {
    if (pendingSave?.id !== id) return;
    clearTimeout(pendingSave.timer);
    pendingSave = null;
  };

  /** Puts the changed diagram into state at once and debounces its IndexedDB write. */
  const replaceAndScheduleSave = (next: MermaidDiagramDocument): void => {
    const { id } = next;
    set((state) => ({
      diagrams: sortNewestFirst(state.diagrams.map((diagram) => (diagram.id === id ? next : diagram))),
    }));
    if (pendingSave && pendingSave.id !== id) void flushPendingSave();
    if (pendingSave) clearTimeout(pendingSave.timer);
    pendingSave = {
      id,
      timer: setTimeout((): void => {
        pendingSave = null;
        void saveFromState(id);
      }, SAVE_DEBOUNCE_MS),
    };
  };

  const insertDiagram = async (diagram: MermaidDiagramDocument, failureTitle: string): Promise<string | null> => {
    await flushPendingSave();
    try {
      await athenaDb.mermaidDiagrams.put(diagram);
    } catch (error) {
      console.error('[mermaid] failed to create diagram', error);
      notifyError(failureTitle, error);
      return null;
    }
    set((state) => ({
      diagrams: sortNewestFirst([diagram, ...state.diagrams.filter((candidate) => candidate.id !== diagram.id)]),
      activeDiagramId: diagram.id,
    }));
    writeActiveId(diagram.id);
    return diagram.id;
  };

  return {
    diagrams: [],
    activeDiagramId: null,
    isLoaded: false,

    loadDiagrams: async (): Promise<void> => {
      let stored: MermaidDiagramDocument[];
      try {
        stored = await athenaDb.mermaidDiagrams.orderBy('updatedOn').reverse().toArray();
      } catch (error) {
        console.error('[mermaid] failed to load diagrams', error);
        notifyError('Could not load diagrams', error);
        set({ isLoaded: true });
        return;
      }

      // One-time move of the old single-draft editor into a saved diagram, when
      // there are no saved diagrams yet. Diagrams created in this session before
      // the first load (for example from a chat) do not count, or opening a chat
      // diagram first would throw the draft away.
      const draft = readStorage(LEGACY_DRAFT_KEY);
      const sessionIds = new Set(get().diagrams.map((diagram) => diagram.id));
      if (draft?.trim() && stored.every((diagram) => sessionIds.has(diagram.id))) {
        const now = new Date().toISOString();
        const migrated: MermaidDiagramDocument = {
          id: crypto.randomUUID(),
          name: uniqueDiagramName(DEFAULT_DIAGRAM_NAME, stored),
          definition: draft,
          createdOn: now,
          updatedOn: now,
        };
        try {
          await athenaDb.mermaidDiagrams.put(migrated);
          stored = [...stored, migrated];
        } catch (error) {
          console.error('[mermaid] failed to migrate draft', error);
          notifyError('Could not save diagram', error);
        }
      }
      removeLegacyDraft();

      const rememberedId = readStorage(ACTIVE_DIAGRAM_KEY);
      set((state) => {
        // The read is a snapshot from when the load started. Keep what this
        // session did meanwhile: diagrams created before the load finished (for
        // example from a chat), and edits newer than the stored row whose
        // debounced save has not been written yet.
        const inState = new Map(state.diagrams.map((diagram) => [diagram.id, diagram]));
        const storedIds = new Set(stored.map((diagram) => diagram.id));
        const diagrams = sortNewestFirst([
          ...stored.map((diagram) => {
            const current = inState.get(diagram.id);
            return current && current.updatedOn >= diagram.updatedOn ? current : diagram;
          }),
          ...state.diagrams.filter((diagram) => !storedIds.has(diagram.id)),
        ]);
        const exists = (id: string | null): id is string =>
          id !== null && diagrams.some((diagram) => diagram.id === id);
        const activeDiagramId = exists(state.activeDiagramId)
          ? state.activeDiagramId
          : exists(rememberedId)
            ? rememberedId
            : (diagrams.at(0)?.id ?? null);
        return { diagrams, activeDiagramId, isLoaded: true };
      });
      writeActiveId(get().activeDiagramId);
    },

    createDiagram: async (options): Promise<string | null> => {
      const now = new Date().toISOString();
      const base = options?.name?.trim() ? options.name.trim() : DEFAULT_DIAGRAM_NAME;
      return insertDiagram(
        {
          id: crypto.randomUUID(),
          name: uniqueDiagramName(base, get().diagrams),
          definition: options?.definition ?? '',
          createdOn: now,
          updatedOn: now,
        },
        'Could not create diagram',
      );
    },

    renameDiagram: async (id, name): Promise<void> => {
      const trimmed = name.trim();
      if (!trimmed) return;
      const current = get().diagrams.find((diagram) => diagram.id === id);
      if (!current || current.name === trimmed) return;
      const next: MermaidDiagramDocument = { ...current, name: trimmed, updatedOn: new Date().toISOString() };
      set((state) => ({
        diagrams: sortNewestFirst(state.diagrams.map((diagram) => (diagram.id === id ? next : diagram))),
      }));
      await persist(next);
    },

    duplicateDiagram: async (id): Promise<string | null> => {
      const source = get().diagrams.find((diagram) => diagram.id === id);
      if (!source) return null;
      const now = new Date().toISOString();
      // A fresh object, so editing the copy's settings never touches the original's.
      const copiedConfig = normalizeMermaidConfig(source.config);
      return insertDiagram(
        {
          id: crypto.randomUUID(),
          name: uniqueDiagramName(`${source.name} copy`, get().diagrams),
          definition: source.definition,
          ...(copiedConfig ? { config: copiedConfig } : {}),
          createdOn: now,
          updatedOn: now,
        },
        'Could not duplicate diagram',
      );
    },

    deleteDiagram: async (id): Promise<void> => {
      cancelPendingSave(id);
      // Drop the diagram from state before the first await. Saves read the
      // diagram from state, so an edit landing while the row delete is pending
      // finds nothing to persist and cannot put the diagram back.
      set((state) => {
        const diagrams = state.diagrams.filter((diagram) => diagram.id !== id);
        return {
          diagrams,
          activeDiagramId: state.activeDiagramId === id ? (diagrams.at(0)?.id ?? null) : state.activeDiagramId,
        };
      });
      writeActiveId(get().activeDiagramId);
      try {
        await athenaDb.mermaidDiagrams.delete(id);
      } catch (error) {
        console.error('[mermaid] failed to delete diagram', error);
        notifyError('Could not delete diagram', error);
      }
    },

    setActiveDiagram: (id): void => {
      if (get().activeDiagramId === id) return;
      void flushPendingSave();
      set({ activeDiagramId: id });
      writeActiveId(id);
    },

    updateDefinition: (id, definition): void => {
      const current = get().diagrams.find((diagram) => diagram.id === id);
      // A late edit for a deleted diagram must not re-create it.
      if (!current || current.definition === definition) return;
      replaceAndScheduleSave({ ...current, definition, updatedOn: new Date().toISOString() });
    },

    updateConfig: (id, config): void => {
      const current = get().diagrams.find((diagram) => diagram.id === id);
      if (!current) return;
      const normalized = normalizeMermaidConfig(config);
      if (JSON.stringify(normalized) === JSON.stringify(normalizeMermaidConfig(current.config))) return;
      const { config: _previous, ...rest } = current;
      replaceAndScheduleSave({
        ...rest,
        ...(normalized ? { config: normalized } : {}),
        updatedOn: new Date().toISOString(),
      });
    },

    flushPendingSave,
  };
});
