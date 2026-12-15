# Mermaid Viewer Workspace

Turn the Mermaid viewer page (`/mermaid`) from a single scratch editor into a small workspace: saved diagrams, a collapsible editor, an AI prompt that generates or edits the diagram (with one-click revert), and an "Open in Mermaid viewer" button on diagrams in chat, and per-diagram layout and appearance settings (direction, look, theme, edge style, spacing). Export (SVG/PNG), fit-to-screen, "fix with AI" on errors, fullscreen, syntax highlighting and templates are out of scope.

## For Future Agents

As work proceeds: mark checkboxes `- [x]` as items complete; when a phase is done, set its status to `Complete` and write its **Phase Summary** (what was done, key decisions, anything needed to continue with zero context); run the phase's **Verification Plan** and record the result before moving on. When all phases are done, fill in **Final Recap** and **Deployment Plan**.

Read `AGENTS.md` first. Rules for this plan:

- **Starting state.** The working tree already holds uncommitted pan/zoom work (`src/components/PanZoom.tsx`, its test, and its use in `src/pages/MermaidViewer.tsx`). It is finished and passing; build on it, do not revert or rewrite it.
- **Do not commit, push or deploy.** The work is reviewed first; the user decides when to commit.
- **`npm run check` must pass at the end of every phase**, and a green test run must print nothing (`npm test -- --ci 2>&1 | grep -B2 -A12 "console\.\(error\|warn\|log\)"` prints nothing). No new `eslint-disable`, no skipped tests.
- **Tests for every item** that has behaviour. Use the fixtures and store-mock patterns from `AGENTS.md` and `src/testUtils/index.ts`. jsdom has no `PointerEvent` and no IndexedDB-free Dexie: see `src/components/PanZoom.test.tsx` and `src/store/__tests__/` for how existing tests cope.
- **No Windows paths.** Work only inside the WSL Linux filesystem; never touch `/mnt/<drive>` or run `.exe` files.
- **Follow the pixel-art precedent** where a pattern is needed: `pixelDocuments` table in `src/database/AthenaDb.ts`, `src/store/PixelStore.ts` (load / create / delete / persist, error notifications), `onEditSvg` in `src/components/MarkdownWithCode.tsx` and `src/components/MessageBubble.tsx` (callback prop from chat into a diagram).
- Phases build on each other; do them in order.

Decisions already made by the user:

| Question                        | Decision                                                                                                                           |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Where saved diagrams live       | IndexedDB: a new Dexie table in schema version 24. Backup/restore iterates `athenaDb.tables`, so it is covered with no extra work. |
| Model for the AI prompt         | A model selector next to the prompt box on the viewer page; the last choice is remembered.                                         |
| AI prompt behaviour             | Single-shot: each request sends the instruction plus the current definition only. No conversation history.                         |
| Undo for AI edits               | One-click revert to the definition from before the last generation.                                                                |
| "Open in Mermaid viewer" (chat) | Creates a new saved diagram every time, named after the chat topic, and opens it. Never overwrites an existing diagram.            |
| Hiding the definition           | A toggle that collapses the editor so the diagram uses the full width.                                                             |

## Phase 1: Saved diagrams — data layer

Status: Complete

- [x] Add `MermaidDiagramDocument` (`id`, `name`, `definition`, `createdOn`, `updatedOn`; ISO strings) to `src/database/AthenaDb.ts` and a `mermaidDiagrams: 'id, name, updatedOn'` table in a new `version(24)` (repeat the full v23 store list; do not edit v23). Declare the `Table` property. No data upgrade is needed.
- [x] Add `'mermaid_generate'` to `LlmOperationType` and to every place that enumerates the type (labels in analytics UI, exhaustive switches; `npm run typecheck` will point at them).
- [x] Create `src/store/MermaidStore.ts` (Zustand): state `diagrams` (newest `updatedOn` first), `activeDiagramId`, `isLoaded`; actions `loadDiagrams`, `createDiagram({ name?, definition? })` → id (default name `Untitled diagram`, made unique with ` 2`, ` 3`, …), `renameDiagram`, `duplicateDiagram`, `deleteDiagram`, `setActiveDiagram`, `updateDefinition(id, definition)`. Persist failures notify through `useNotificationStore` like `PixelStore` does. `deleteDiagram` must drop the diagram from state before awaiting the row delete, and a late `updateDefinition` for a deleted id must not re-create the row.
- [x] `updateDefinition` updates state immediately and debounces the IndexedDB write (about 400 ms); pending writes are flushed when the active diagram changes and on `pagehide`/unmount (expose a `flushPendingSave` action).
- [x] One-time draft migration in `loadDiagrams`: if the table is empty and localStorage has `athena.mermaidViewer.draft` with non-blank content, create a diagram from it; remove the localStorage key afterwards in every case. Remember the active diagram id in localStorage (`athena.mermaidViewer.activeId`) and restore it on load, falling back to the newest diagram. In `AuthStore.clearAuth`, replace the removal of the draft key with removal of the new key.
- [x] Tests in `src/store/__tests__/MermaidStore.test.ts`: load ordering, create with unique names, rename, duplicate, delete (including the late-update race), debounced save and flush, draft migration, active-id restore.

### Verification Plan

- `npm run check` passes.
- `npm test -- --ci --testPathPatterns="MermaidStore"` passes and prints no console output.
- `grep -n "version(24)" src/database/AthenaDb.ts` shows the new version, and `git diff src/database/AthenaDb.ts` shows no change inside `version(23)` or earlier.

### Phase Summary

**Done.**

- `src/database/AthenaDb.ts`: `MermaidDiagramDocument` interface, `mermaidDiagrams` `Table` property, `version(24)` repeating the v23 store list plus `mermaidDiagrams: 'id, name, updatedOn'` (no upgrade function). `'mermaid_generate'` added to `LlmOperationType`. No other place enumerates the type: the analytics "by operation" table shows the raw `operationType` string, so there is no label map or exhaustive switch to extend.
- `src/store/MermaidStore.ts` (`useMermaidStore`): state `diagrams` (sorted newest `updatedOn` first after every change), `activeDiagramId`, `isLoaded`; actions `loadDiagrams`, `createDiagram({ name?, definition? })`, `renameDiagram`, `duplicateDiagram`, `deleteDiagram`, `setActiveDiagram`, `updateDefinition`, `flushPendingSave`. Exported helpers and constants: `uniqueDiagramName`, `DEFAULT_DIAGRAM_NAME`, `SAVE_DEBOUNCE_MS` (400), `LEGACY_DRAFT_KEY`, `ACTIVE_DIAGRAM_KEY`.
  - `createDiagram` / `duplicateDiagram` return the new id, or `null` when the IndexedDB write fails (same as `PixelStore.createDocument`). Both flush any pending save first and make the new diagram active. Duplicates are named `<name> copy` (then `copy 2`, …). Names are compared case-insensitively for uniqueness.
  - Debounce: one pending save at a time (module-level), and a save for another id flushes the pending one first. The timer writes the diagram as it is in state when it fires. If the diagram has been deleted by then, nothing is written. `deleteDiagram` cancels a pending save for that id and removes the diagram from state before it awaits the row delete. `updateDefinition` for an unknown id is a no-op.
  - `loadDiagrams` merges diagrams already in state that the read did not return (created this session before the load). It chooses the active diagram in this order: the current `activeDiagramId` if it still exists, then the id remembered in localStorage, then the newest. The chosen id is written back to localStorage. Draft migration runs only when both the table and state are empty, and the legacy key is removed in every case.
  - The page will need to call `flushPendingSave` on `pagehide` and on unmount (Phase 2).
- `src/store/AuthStore.ts` `clearAuth` removes `athena.mermaidViewer.activeId` instead of the draft key (test extended in `AuthStore.test.ts`).
- Tests: `src/store/__tests__/MermaidStore.test.ts` (21 tests) covers load order, active-id restore and fallback, create-before-load (including a read that misses the new row), unique names, rename, duplicate, delete (including the late-edit race and cancelling a pending save), debounce/flush, draft migration, and the error notifications.
- **Outside the plan, needed for a green run:** `src/services/__tests__/backupRestore.integration.test.ts` assumed that `verno - 1` was the version before the v23 attribution backfill. With v24 it no longer is, so two tests now export as version 22 explicitly. A new test restores a v23 backup that has no `mermaidDiagrams` table. The same file also printed a `console.warn` from Dexie in the "deletes the staging database" test, already at HEAD. `importDB` keeps its connection when staging fails, so `Dexie.delete` closes it and warns. That test now spies on `console.warn` and asserts the expected message, per AGENTS.md. `backupService.ts` is unchanged.

**Verification:** `npm run check` passes (88 suites, 1752 tests). The console-noise grep prints nothing. `npm test -- --ci --testPathPatterns="MermaidStore"` passes silently. `grep -n "version(24)"` shows line 526, and `git diff src/database/AthenaDb.ts` adds lines only after the end of `version(23)`.

## Phase 2: Viewer page — saved diagrams and collapsible editor

Status: Complete

- [x] Rework `src/pages/MermaidViewer.tsx` to read and write through `MermaidStore`: load on mount, show a loading state until `isLoaded`, edit the active diagram's definition via `updateDefinition`. Remove the page's own localStorage draft code (`MERMAID_DRAFT_KEY`, `readDraft`) and update its tests. Keep `stripMermaidFence` and the `PanZoom` preview.
- [x] Header controls: a diagram picker (list of saved diagrams by name, newest first, showing which is open), `New`, `Rename` (inline or dialog; empty names rejected), `Duplicate`, `Delete` (confirmation dialog naming the diagram). After a delete, the newest remaining diagram opens. With no diagrams, show an empty state with a `New diagram` button and the existing example available as the starting content of the first diagram.
- [x] Remove the old `Clear` button (deleting or creating a diagram replaces it).
- [x] Editor toggle: an icon button (`aria-label` `Hide definition` / `Show definition`) that collapses the editor column so the preview takes the full width on desktop and the full height on mobile. Remember the choice in localStorage (`athena.mermaidViewer.editorHidden`). The pan/zoom view must not reset when toggling.
- [x] The layout must stay usable at the `xs` breakpoint: controls wrap rather than overflow, the preview keeps a minimum height of 360 px.
- [x] Tests in `src/pages/MermaidViewer.test.tsx`: renders the active diagram, switching diagrams, new / rename / duplicate / delete flows, empty state, editor toggle and its persistence, edits reach `updateDefinition`.

### Verification Plan

- `npm run check` passes; the console-noise grep prints nothing.
- `grep -rn "mermaidViewer.draft" src --include=*.tsx --include=*.ts | grep -v test` shows the key only in the migration code in `MermaidStore.ts`.
- `npm run build` succeeds.

### Phase Summary

**Done.**

- `src/pages/MermaidViewer.tsx` now reads and writes through `useMermaidStore`. It calls `loadDiagrams` on mount and shows a spinner (`aria-label` "Loading diagrams") until `isLoaded`. The editor is bound to the active diagram's `definition` through `updateDefinition`. It calls `flushPendingSave` on `pagehide` and on unmount. The page's own draft code (`MERMAID_DRAFT_KEY`, `readDraft`, the localStorage effect) and the `Clear` button are gone. `stripMermaidFence` and the `PanZoom` preview are kept. The stored definition is the raw editor text, fence included, and the preview strips the fence as before.
- Header (a wrapping flex row, so it wraps at `xs`): title, a `Select` diagram picker (`aria-label` "Open diagram", newest first, with the open diagram selected), then icon buttons `New diagram`, `Rename diagram` (dialog: empty or blank names disable Save and show "A name is required."; Enter saves), `Duplicate diagram`, `Delete diagram` (`ConfirmDialog` "Delete diagram?" naming the diagram), and the editor toggle. After a delete, the store opens the newest remaining diagram.
- Empty state: "No saved diagrams yet…" plus a `New diagram` button that creates the first diagram with the old example (`EXAMPLE_DEFINITION`, exported). The header's `New diagram` button creates an empty diagram.
- Editor toggle: icon button labelled `Hide definition` / `Show definition` (with `aria-pressed`). Hiding removes the editor from the grid, which drops to a single `1fr` column and row, so the preview fills the width on desktop and the height on mobile. The choice is stored in `athena.mermaidViewer.editorHidden` (`'true'`, or removed). The preview `Box` keeps its place in the tree, so `PanZoom` does not remount on toggle (tested via the zoom level). `PanZoom` is keyed by the diagram id, so switching diagrams starts with a fresh view.
- The preview keeps the existing `minHeight: { xs: 360, md: 200 }` from the pan/zoom work, so it is 360 px at `xs`.
- Small addition: `AuthStore.clearAuth` also removes `athena.mermaidViewer.editorHidden`, as it does for the other viewer keys (test extended).
- Tests: `src/pages/MermaidViewer.test.tsx` (18 tests) uses the real store with an in-memory `athenaDb.mermaidDiagrams` mock. It covers loading state and restore, picker order and switching, edits reaching the store and the renderer, broken then fixed definition, empty diagram hint and no `Clear` button, new / rename (blank rejected, Enter) / duplicate / delete (cancel, then confirm), the empty state with the example, empty state after the last delete, toggle with persistence and an unchanged zoom, and flush on `pagehide` and unmount.

**Verification:** `npm run check` passes (88 suites, 1764 tests), and the console-noise grep prints nothing. `grep -rn "mermaidViewer.draft" src … | grep -v test` shows only `src/store/MermaidStore.ts:10` (`LEGACY_DRAFT_KEY`, used by the migration). `npm run build` succeeds (only the existing chunk-size warning).

## Phase 3: AI prompt with revert

Status: Complete

- [x] Create `src/services/mermaidAi.ts` with `generateMermaidDiagram({ model, instruction, currentDefinition, onToken, signal })` → the new definition. It calls `askLlmStream` (no tools, `includeCustomInstructions: false`, low temperature) with a system prompt that tells the model to return only one complete Mermaid definition, and a user message containing the instruction and, when non-blank, the current definition. Extract the result with a helper that takes the first `mermaid` fenced block, else the whole reply with any generic fence removed, trimmed. An empty result throws a clear error.
- [x] Record usage with `trackOperationUsage` / `trackOperationFailure` (`operationType: 'mermaid_generate'`, tokens, latency, model). Check how other non-chat operations fill `topicId` and cost (`ChecklistStore`, `pixelTools`/`PixelStore`, `usageTrackingService.ts`) and do the same; use the diagram id where a topic id is expected only if the analytics code tolerates ids that are not topics, otherwise follow what media operations do.
- [x] Prompt UI under the editor in `MermaidViewer.tsx`: a multiline prompt field (`Describe a diagram or a change`), a model selector limited to `useProviderStore().getAvailableModels()` with the last choice stored in localStorage (`athena.mermaidViewer.modelId`, falling back to the first available model), and a `Generate` button (Enter submits, Shift+Enter adds a line). With no available model, the prompt is disabled and a short hint links to Settings. The prompt stays reachable when the editor is hidden.
- [x] While generating: the button becomes `Stop` (aborts through `AbortController`), the editor is read-only, and streamed text is shown in the editor as it arrives; the preview keeps the previous diagram until the final definition is applied (do not render half-streamed definitions). On success the definition is replaced through `updateDefinition` and the prompt is cleared. On failure or abort the definition is left exactly as it was and the error is shown inline (abort shows nothing).
- [x] Revert: after a successful generation, a `Revert` button restores the definition from before that generation (one level; it disappears after use, after a manual edit of the definition, or when another diagram is opened). Keep this state in the page or store, not in IndexedDB.
- [x] Tests: `src/services/__tests__/mermaidAi.test.ts` (message construction with and without a current definition, fence extraction variants, empty reply, usage tracked on success and failure, abort propagates); page tests for generate, stop, failure leaves the definition untouched, revert and its disappearance, disabled state with no models, model choice persisted.

### Verification Plan

- `npm run check` passes; the console-noise grep prints nothing.
- `npm test -- --ci --testPathPatterns="mermaidAi|MermaidViewer"` passes.
- `grep -n "mermaid_generate" -r src | grep -v test` shows the type, the tracking call and any analytics label.

### Phase Summary

**Done.**

- `src/services/mermaidAi.ts`: `generateMermaidDiagram({ model, instruction, currentDefinition, diagramId, onToken, signal })` returns the new definition. It calls `askLlmStream` once with no tools, temperature `0.2` (`MERMAID_GENERATION_TEMPERATURE`) and `{ includeCustomInstructions: false }`. The messages are a system prompt (`MERMAID_SYSTEM_PROMPT`: reply with exactly one complete Mermaid definition in a single ` ```mermaid ` block, keep what the request does not change) and one user message built by `buildMermaidMessages`. That message is "Create a Mermaid diagram: …" when the current definition is blank, otherwise the current definition in a mermaid fence plus "Requested change: …". `extractMermaidDefinition` takes the first mermaid fenced block, otherwise strips a generic fence around the whole reply, and trims. An empty result throws "The model returned an empty diagram. Try rephrasing the request."
- **Deviation (signature):** the function also takes `diagramId`, used as the usage record's `topicId`. Analytics never joins operation rows to topics: `analyticsService` / `analyticsRollupService` aggregate by `operationType` and model only. `TopicStore` deletes operations by topic id, which a diagram id never matches, so cost history survives a diagram delete. Media operations use the chat's topic id, but the viewer has no topic, so the diagram id is the closest fit. Usage follows the `TopicStore`/`CuratorView` pattern: `trackOperationFailure` wraps the request (`failed: true, usageUnknown: true` on rejection), then `trackOperationUsage` records tokens, cached/cache-creation tokens, `calculateCostUSD` cost, `peakMultiplier` and latency. As with every other caller of `trackOperationFailure`, a user abort is also recorded as a failed operation.
- No analytics label was needed: the analytics operation table shows the raw type string, and there is no exhaustive switch over `LlmOperationType`.
- `src/pages/MermaidViewer.tsx` prompt panel (`data-testid="mermaid-prompt"`): a multiline `Describe a diagram or a change` field (Enter submits, Shift+Enter adds a line, IME composition is ignored), the existing compact `ModelSelector` (labelled `Model`, limited to `getAvailableModels()`), and a `Generate` button. The model id is stored in `athena.mermaidViewer.modelId`, falling back to the first available model. With no model, the field is disabled and the panel shows "No models available. Add an API key in Settings (`#/settings`) to generate diagrams." The panel sits under the editor, and below the preview when the editor is hidden.
- While generating, the button becomes `Stop` (aborts the `AbortController`). The editor is `readOnly` and shows the streamed text. The prompt is disabled. The preview keeps rendering the stored definition, which is untouched until the end. On success the definition goes through `updateDefinition` and the prompt is cleared. On failure the store is untouched, and the error shows in an inline `Alert` with the prompt kept. An abort shows nothing. The model receives the definition with any chat fence removed.
- Revert: after a successful generation, a `Revert` button restores the raw definition from before it. It is one level, kept in page state only, and disappears after use, after a manual edit, or when another diagram is opened.
- **Addition beyond the plan:** opening another diagram while a generation runs aborts it, so streamed text never shows in the wrong diagram. Unmounting the page also aborts. `AuthStore.clearAuth` removes `athena.mermaidViewer.modelId` too.
- Tests: `src/services/__tests__/mermaidAi.test.ts` (12) covers messages with and without a definition, fence variants, an empty block, the full `askLlmStream` call, usage on success, failure tracking and rethrow, abort propagation, and an empty reply (which still records usage). 12 new page tests cover streaming into a read-only editor while the preview keeps the old diagram, Shift+Enter, Stop, an inline failure, revert, revert dropped after a manual edit and after a diagram switch, generation cancelled by a diagram switch, the no-model state, the model choice remembered across a remount and used for the request, the fallback model, and the prompt with the editor hidden.

**Verification:** `npm run check` passes (89 suites, 1788 tests), and the console-noise grep prints nothing. `npm test -- --ci --testPathPatterns="mermaidAi|MermaidViewer"` passes. `grep -n "mermaid_generate" -r src | grep -v test` shows the type (`AthenaDb.ts`) and the two tracking calls (`mermaidAi.ts`). There is no analytics label to add.

## Phase 4: "Open in Mermaid viewer" from chat

Status: Complete

- [x] Add an optional `onOpenMermaid?: (definition: string) => void` prop to `MarkdownWithCode` and `MermaidDiagram`, mirroring `onEditSvg`. When provided, a rendered chat diagram shows a small icon button (`aria-label` `Open in Mermaid viewer`, with tooltip) in a corner of the diagram. The button is not shown by the viewer page itself, nor where the prop is absent (debate, curator, checklist views).
- [x] In `src/components/MessageBubble.tsx`, pass a handler under the same conditions as `onEditSvg` plus "the message is not currently streaming". The handler calls `useMermaidStore.getState().createDiagram({ name: <chat topic name>, definition })`, then navigates to `/mermaid` (closing the mobile drawer is not needed here). The new diagram becomes the active one, and unique naming from Phase 1 applies when the same topic is used twice.
- [x] Make sure opening works when the viewer store has not been loaded yet in this session (the created diagram must still be active after `loadDiagrams` runs), and that the pending debounced save of a previously open diagram is flushed first.
- [x] Tests: `MarkdownWithCode` shows the button only with the prop and calls it with the definition; `MessageBubble` creates a diagram named after the topic and navigates; store test for create-before-load keeping the new diagram active.

### Verification Plan

- `npm run check` passes; the console-noise grep prints nothing.
- `npm run build` succeeds.
- `npm test -- --ci --testPathPatterns="MarkdownWithCode|MessageBubble|MermaidStore"` passes.

### Phase Summary

**Done.**

- `src/components/MarkdownWithCode.tsx`: optional `onOpenMermaid?: (definition: string) => void` on `MarkdownWithCode` (added to the `useMemo` deps) and on `MermaidDiagram`. When set, the diagram is wrapped in a `position: relative` box and shows a small `OpenInNew` icon button in its top-right corner (`aria-label` and tooltip `Open in Mermaid viewer`). The button calls the callback with the trimmed definition. It stays visible when the diagram fails to render, so a broken chat diagram can be fixed in the viewer. The viewer page and the direct `MarkdownWithCode` uses in debate, curator and checklist views pass nothing, so they show no button.
- `src/components/MessageBubble.tsx`: `onOpenMermaid` is passed under the same condition as `onEditSvg` (assistant message, not collapsed) plus "not streaming", where streaming means `streaming.assistantMessageId === message.id`. The handler reads the topic name from `useTopicStore.getState().topics`, calls `useMermaidStore.getState().createDiagram({ name, definition })` and, if that returns an id, calls `navigate('/mermaid')` (`useNavigate`). If the topic is not found, the name falls back to `Untitled diagram`. Every click creates a new diagram, and the store's unique naming gives `<topic> 2`, … for repeats.
- **Clarification of the plan:** debate and curator views render chat messages through `MessageBubble`, so those message bubbles get the button, exactly as they already get `Edit SVG` ("same conditions as `onEditSvg`"). Only the views' own direct `MarkdownWithCode` uses (streaming text, checklist details, curator summaries) have no button.
- Create-before-load and flush-before-create were already handled in Phase 1: `createDiagram` flushes the pending save, and `loadDiagrams` keeps the current active id and merges diagrams created this session. **Fixed here:** the draft migration originally ran only when the table was empty. A user whose first action was "Open in Mermaid viewer" therefore lost the old draft, because the chat diagram was already in the table and the draft key was still deleted. The migration now runs when the table holds nothing except diagrams created this session before the load. The migrated diagram gets a unique name, and the chat diagram stays active. The store test "still migrates the draft when a chat diagram was opened before the first load" covers this.
- Tests: `MarkdownWithCode.test.tsx` (3 new) checks that there is no button without the prop, that the button with the prop calls back with the definition (mermaid blocks only, not SVG), and that the button stays on a render error. `MessageBubble.test.tsx` (5 new) checks that the diagram is named after the topic and `/mermaid` opens, that every click creates a new diagram, that a failed create does not navigate, and that there is no button on user messages or while streaming. The `MessageBubble` test now mocks `react-router-dom`'s `useNavigate` and `MermaidStore`, and gives the `TopicStore` mock a `getState` (pattern from AGENTS.md). The store tests "keeps a diagram created before the load active" and "…even if the read missed it" are in `MermaidStore.test.ts`.

**Verification:** `npm run check` passes (89 suites, 1797 tests), and the console-noise grep prints nothing. `npm run build` succeeds. `npm test -- --ci --testPathPatterns="MarkdownWithCode|MessageBubble|MermaidStore"` passes.

## Phase 5: Layout and appearance settings

Status: Complete

Added by the user after the work started. The user decided to leave out the ELK layout engine: do not add `@mermaid-js/layout-elk` or a layout-engine setting. Mermaid 11.17 (installed) takes these through `mermaid.initialize`; check names and allowed values against `node_modules/mermaid/dist/config.type.d.ts` rather than from memory.

- [x] Add an optional `config?: MermaidDiagramConfig` field to `MermaidDiagramDocument` (no index, so no new Dexie version beyond 24 is needed; if version 24 has not shipped it stays as is). `MermaidDiagramConfig` holds only the options below, all optional; absent means "Mermaid's default". Add a `updateConfig(id, config)` store action that persists like `updateDefinition`. `duplicateDiagram` copies the config; diagrams opened from chat start with none.
- [x] Extend `MermaidDiagram` in `src/components/MarkdownWithCode.tsx` with an optional `config` prop that is merged into the `mermaid.initialize` call and is part of the effect's dependencies (compare by value, so an unchanged config does not re-render the diagram). `securityLevel` and `startOnLoad` are never taken from this config. Chat diagrams pass nothing and must render exactly as before. Because `mermaid.initialize` is global, every render must pass the complete config so that settings from the viewer cannot leak into a chat diagram rendered afterwards; cover this with a test.
- [x] Settings exposed in the viewer, in a `Layout` panel or popover opened from the header (available when the editor is hidden), each with a short helper text saying which diagram types it affects:
  - **Direction**: Top-down / Bottom-up / Left-right / Right-left. Mermaid has no config option for this; it is the direction token in the definition's header. Show the control only when the definition starts with `graph` or `flowchart` (after any frontmatter, comments and `%%{init}%%` directive), and implement it by rewriting that token in the definition through `updateDefinition`. It reflects the current token.
  - **Look** (`look`): Classic / Hand-drawn (`handDrawn`). Offer `neo` only if it renders correctly in 11.17.
  - **Theme** (`theme`): `Match app` (default; current behaviour, follows the app's light/dark mode) plus Mermaid's built-in themes that render correctly in 11.17.
  - **Edge style** (`flowchart.curve`): a select of the curve values.
  - **Spacing** (`flowchart.nodeSpacing`, `flowchart.rankSpacing`): two sliders with sensible bounds and the default marked.
  - **Reset to defaults**: clears the diagram's config.
- [x] Config that the definition sets itself (frontmatter `config:` or an `%%{init}%%` directive) keeps taking precedence, as Mermaid does natively; say so in the panel's helper text. Do not write settings into the definition, except for Direction.
- [x] Tests: store (`updateConfig`, duplicate copies config), `MermaidDiagram` (config reaches `initialize`, forbidden keys ignored, no leak into a later chat render, unchanged config does not re-render), page (each control updates the config, Direction shows only for flowcharts and rewrites the header, reset), and the direction-rewrite helper on its own (header with frontmatter, `graph`/`flowchart`, missing direction token, non-flowchart untouched).

### Verification Plan

- `npm run check` passes; the console-noise grep prints nothing.
- `npm run build` succeeds.
- `npm test -- --ci --testPathPatterns="MarkdownWithCode|MermaidViewer|MermaidStore"` passes.

### Phase Summary

**Done.** No ELK: no package was installed, and `package.json` / `package-lock.json` are unchanged.

- Types (`src/database/AthenaDb.ts`): `MermaidDiagramDocument.config?: MermaidDiagramConfig`, containing `look?`, `theme?` and `flowchart?: { curve?, nodeSpacing?, rankSpacing? }`. `MermaidLook`, `MermaidTheme` and `MermaidCurve` are derived with a type-only import of `MermaidConfig` from `mermaid`, so they follow the installed version. The `'null'` theme is excluded. The field is unindexed, so version 24 is unchanged and there is no new version.
- `src/utils/mermaidConfig.ts`:
  - Option lists and Mermaid's flowchart defaults (look `classic`, curve `basis`, node and rank spacing 50, taken from the bundled `defaultConfig`). The spacing sliders run 10–200 in steps of 5, with the default marked.
  - `normalizeMermaidConfig` keeps only managed keys with valid values and clamps spacing. Everything else, such as `securityLevel` from a hand-edited backup, is dropped.
  - `buildMermaidInitializeConfig(themeMode, config)` builds the full `initialize` object each render. Without a config (all chat diagrams), it is exactly the old `{ startOnLoad: false, theme, securityLevel: 'loose' }`. With one, it spells out every managed option, so nothing carries over. `startOnLoad` and `securityLevel` are fixed and never read from the config. Mermaid 11's own `setSiteConfig` also resets to defaults on each `initialize`.
  - `getFlowchartDirection` / `setFlowchartDirection` skip frontmatter, `%%` comments, `%%{…}%%` directives (multi-line too) and blank lines, then read or rewrite the `graph` / `flowchart` header token. `TD` and `TB` both read as top-down, and top-down is written as `TD`. A missing token is added. Other diagram types come back unchanged.
- Store: `updateConfig(id, config)` normalizes, ignores unchanged configs and unknown ids, removes the field when the config is empty or undefined, and shares the debounced save with `updateDefinition` (both now use `replaceAndScheduleSave`). `duplicateDiagram` copies the config as a fresh object. `createDiagram` never sets one, so diagrams opened from chat start with none.
- `MermaidDiagram` takes an optional `config` prop. It is compared by value (a JSON key of the normalized config is in the effect deps), so an equal object does not re-render. The viewer passes `activeDiagram.config`; chat passes nothing.
- UI: a `Layout settings` header button (Tune icon, also there when the editor is hidden) opens a `Popover` (`role="dialog"`, labelled `Layout`) with `src/components/MermaidLayoutPanel.tsx`:
  - Direction toggle group (only for `graph` / `flowchart`, disabled while generating; rewrites the header via `updateDefinition`, inside the ` ```mermaid ` fence when there is one, through the page helper `rewriteSourceDirection`; drops the AI revert point like any manual edit).
  - Look, Theme (`Match app` plus the 11 named themes) and Edge style selects.
  - Node and rank spacing sliders.
  - A note that frontmatter `config:` and `%%{init}%%` in the definition take precedence.
  - `Reset to defaults`.
- **How the options were checked (11.17.2):** every look, theme and curve was rendered with the bundled `mermaid.min.js` in the Chrome headless shell under `~/.cache/ms-playwright`. All 27 variants rendered without errors and looked right in a screenshot. The looks and themes were also passed through the app's `MermaidDiagram` sanitize and scoped-CSS path (in a temporary jest harness, since deleted) and screenshotted again. They render the same as the raw output, so `neo` (look) and all 11 named themes are offered. The helper texts come from the same check:
  - `look` changes flowchart, class, state and ER diagrams and mind maps (neo also restyles sequence diagrams), and has no effect on pie or Gantt charts.
  - `flowchart.curve` changes flowchart, class and state diagrams.
  - Spacing changes flowchart and class diagrams.
- Tests:
  - `src/utils/__tests__/mermaidConfig.test.ts` (27): direction read and rewrite (frontmatter, comments, multi-line directive, `graph`/`flowchart`, `;`, missing token, non-flowcharts unchanged, text inside labels and frontmatter untouched), normalize, and the initialize builder.
  - `MermaidStore.test.ts` (+6): `updateConfig` with debounced save, filtering, reset, no-op, and duplicate copies the config.
  - `MarkdownWithCode.test.tsx` (+5): chat base config unchanged, config reaches `initialize`, forbidden keys ignored, no leak into a later chat render, equal config does not re-render and a changed one does.
  - `MermaidViewer.test.tsx` (+8): `rewriteSourceDirection` with a fence, Direction only for flowcharts and rewriting the header, look/theme/edge style updating the config and reaching `initialize`, `Match app` clearing the theme, sliders, reset, and the panel with the editor hidden.

**Verification:** `npm run check` passes (90 suites, 1843 tests), and the console-noise grep prints nothing. `npm run build` succeeds. `npm test -- --ci --testPathPatterns="MarkdownWithCode|MermaidViewer|MermaidStore"` passes.

**Not verified:** the full app in a real browser (popover layout on a phone, slider feel, the theme next to the app's dark mode). Rendering was checked only through Mermaid and the sanitizer in headless Chrome, as described above.

## Final Recap

The `/mermaid` page is now a small workspace (all changes uncommitted, for review):

- **Saved diagrams** (Phase 1–2): `mermaidDiagrams` Dexie table in schema v24 (`MermaidDiagramDocument`), `src/store/MermaidStore.ts` (create / rename / duplicate / delete, debounced saves flushed on diagram switch, create, `pagehide` and unmount, active id remembered, one-time migration of the old localStorage draft). The viewer header has a diagram picker, New, Rename, Duplicate, Delete (confirmed), Layout, and a Hide/Show definition toggle (remembered). There is an empty state that starts from the example. The old Clear button and draft code are gone. Backups cover the new table automatically.
- **AI prompt** (Phase 3): `src/services/mermaidAi.ts` sends single-shot requests through `askLlmStream`, extracts the mermaid fence, and tracks usage as `mermaid_generate`. The diagram id is the record's `topicId`. The prompt panel has a remembered model choice, Enter to submit, Stop, streaming into a read-only editor while the preview keeps the old diagram, inline errors, and one-level Revert.
- **Open in Mermaid viewer** (Phase 4): an icon button on rendered chat diagrams in `MessageBubble` (assistant messages, not collapsed, not streaming). Each click creates a new diagram named after the chat topic and navigates to `/mermaid`.
- **Layout and appearance** (Phase 5): an optional per-diagram `config` (look, theme, edge curve, node and rank spacing) passed to `MermaidDiagram`. Chat diagrams are unaffected. Direction rewrites the flowchart header. Reset clears the config. No ELK.

Changes outside the plan's file list:

- `backupRestore.integration.test.ts`: two tests assumed the previous schema version was the one before the v23 backfill, so they now name version 22. A new test restores a v23 backup without `mermaidDiagrams`. A Dexie `console.warn` that was already printed at HEAD is now asserted in its test.
- `AuthStore.clearAuth` removes all three new localStorage keys.

Known limits:

- Everything was tested in jsdom. Mermaid rendering of the Phase 5 options was also checked in headless Chrome, but the app as a whole was not clicked through in a real browser.
- An aborted generation is recorded as a failed `mermaid_generate` operation, like other `trackOperationFailure` callers.
- `mermaid.initialize` is global: two diagrams rendering at the same moment with different configs could in theory race. That cannot happen on the viewer page (one diagram), and chat diagrams all use the same base config, so this is the same as before.

### Review (after implementation)

- Reviewed the full diff. One fix: `loadDiagrams` replaced state with the rows it read, so an edit made while a reload was in flight (the page loads on every visit and is editable at once) could be overwritten before its debounced save ran. The merge now keeps the in-state diagram when it is not older than the stored row; covered by a new test in `MermaidStore.test.ts`.
- `npm run check` passes (90 suites, 1844 tests), no console output, `npm run build` succeeds.
- Smoke-tested the production build in headless Chrome: legacy draft migration, render, wheel zoom, drag pan, reset, editing, direction / look / theme settings, rename, duplicate, hide definition, persistence across reload, phone-width layout. Not exercised in a browser: AI generation (no API key there) and "Open in Mermaid viewer" from a chat.

- After the user tried it: the toolbar was regrouped (definition toggle at the far left, diagram actions beside the picker, Layout on the right), the model picker moved to the shared page header in `ChatLayout` and now uses the app-wide selected model (`useChatStore().selectedModel`; the viewer's own `athena.mermaidViewer.modelId` key is gone), and without an API key the header picker and the whole prompt box are hidden. This supersedes the "model selector next to the prompt box" decision and the Settings hint described in Phase 3.

## Deployment Plan

1. Review the uncommitted changes (`git status`, `git diff`; new files: `src/store/MermaidStore.ts`, `src/services/mermaidAi.ts`, `src/utils/mermaidConfig.ts`, `src/components/MermaidLayoutPanel.tsx`, the pan/zoom files, tests, and this plan).
2. Run `npm run check` and `npm run build`. Both must pass. Optionally run `npm start` and click through `/mermaid` and a chat diagram in a real browser: phone width, dark mode, Layout popover, Stop and Revert.
3. Commit on `main` (single-developer repo) and push when satisfied.
4. Deploy with `npm run deploy` (its `predeploy` runs the tests and the build), which publishes to GitHub Pages.
5. After deploy, open https://bonstrom.github.io/athena/#/mermaid once. Dexie upgrades the database to v24 (a new empty table, no data migration). Any old draft becomes "Untitled diagram". Check that an existing backup still restores (Settings → restore).
6. Rollback: redeploy the previous build. Version 24 only adds a table. Dexie 4.0.11 retries an open that fails with `VersionError` at the installed version (see `tryOpenDB` in `node_modules/dexie/dist/dexie.js`), so an older build should still open a database that is already at v24. That has not been tested here; check it in one browser before relying on it. Saved diagrams would simply be unused by the older build.
