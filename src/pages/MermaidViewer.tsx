import React, { useEffect, useRef, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Popover,
  Select,
  Stack,
  TextField,
  Tooltip,
  Typography,
  useTheme,
} from '@mui/material';
import FileDownloadOutlinedIcon from '@mui/icons-material/FileDownloadOutlined';
import ImageOutlinedIcon from '@mui/icons-material/ImageOutlined';
import PolylineOutlinedIcon from '@mui/icons-material/PolylineOutlined';
import AddIcon from '@mui/icons-material/Add';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import DeleteIcon from '@mui/icons-material/Delete';
import DriveFileRenameOutlineIcon from '@mui/icons-material/DriveFileRenameOutline';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import StopIcon from '@mui/icons-material/Stop';
import UndoIcon from '@mui/icons-material/Undo';
import TuneIcon from '@mui/icons-material/Tune';
import ViewSidebarIcon from '@mui/icons-material/ViewSidebar';
import ViewSidebarOutlinedIcon from '@mui/icons-material/ViewSidebarOutlined';
import { MermaidDiagram } from '../components/MarkdownWithCode';
import { PanZoom } from '../components/PanZoom';
import ConfirmDialog from '../components/ConfirmDialog';
import MermaidLayoutPanel from '../components/MermaidLayoutPanel';
import { getFlowchartDirection, MERMAID_BACKGROUND_COLORS, setFlowchartDirection } from '../utils/mermaidConfig';
import {
  buildExportSvg,
  canCopyImage,
  copyPngToClipboard,
  downloadBlob,
  exportFileName,
  svgBlob,
  svgToPngBlob,
} from '../utils/mermaidExport';
import { useNotificationStore } from '../store/NotificationStore';
import type { FlowchartDirection } from '../utils/mermaidConfig';
import { useMermaidStore } from '../store/MermaidStore';
import { useChatStore } from '../store/ChatStore';
import { useProviderStore } from '../store/ProviderStore';
import { generateMermaidDiagram } from '../services/mermaidAi';

export const EDITOR_HIDDEN_KEY = 'athena.mermaidViewer.editorHidden';

export const EXAMPLE_DEFINITION = `graph TD
    A[Paste a chart] --> B{Valid Mermaid?}
    B -->|Yes| C[See it here]
    B -->|No| D[Read the error]`;

/**
 * Accepts a bare definition, or text copied from a chat: the first ```mermaid
 * fenced block is used, whatever prose surrounds it.
 */
export function stripMermaidFence(source: string): string {
  const match = /^[ \t]*(`{3,}|~{3,})[ \t]*mermaid[^\n]*\n([\s\S]*?)\n?[ \t]*\1[ \t]*$/im.exec(source);
  return match ? match[2] : source;
}

/** Rewrites a flowchart's direction, inside the ```mermaid fence when the source has one. */
export function rewriteSourceDirection(source: string, direction: FlowchartDirection): string {
  const inner = stripMermaidFence(source);
  if (inner === source) return setFlowchartDirection(source, direction);
  const start = source.indexOf(inner);
  return source.slice(0, start) + setFlowchartDirection(inner, direction) + source.slice(start + inner.length);
}

function readEditorHidden(): boolean {
  try {
    return localStorage.getItem(EDITOR_HIDDEN_KEY) === 'true';
  } catch {
    return false;
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

interface Generation {
  diagramId: string;
  controller: AbortController;
  /** Text streamed so far, shown in the read-only editor. */
  streamed: string;
}

/** What one-click revert restores: the definition from before the last generation. */
interface RevertPoint {
  diagramId: string;
  previous: string;
}

function writeEditorHidden(hidden: boolean): void {
  try {
    if (hidden) localStorage.setItem(EDITOR_HIDDEN_KEY, 'true');
    else localStorage.removeItem(EDITOR_HIDDEN_KEY);
  } catch {
    // Storage unavailable: the editor just opens again next time.
  }
}

const MermaidViewer: React.FC = () => {
  const diagrams = useMermaidStore((state) => state.diagrams);
  const activeDiagramId = useMermaidStore((state) => state.activeDiagramId);
  const isLoaded = useMermaidStore((state) => state.isLoaded);
  const loadDiagrams = useMermaidStore((state) => state.loadDiagrams);
  const createDiagram = useMermaidStore((state) => state.createDiagram);
  const renameDiagram = useMermaidStore((state) => state.renameDiagram);
  const duplicateDiagram = useMermaidStore((state) => state.duplicateDiagram);
  const deleteDiagram = useMermaidStore((state) => state.deleteDiagram);
  const setActiveDiagram = useMermaidStore((state) => state.setActiveDiagram);
  const updateDefinition = useMermaidStore((state) => state.updateDefinition);
  const updateConfig = useMermaidStore((state) => state.updateConfig);
  const flushPendingSave = useMermaidStore((state) => state.flushPendingSave);

  const [editorHidden, setEditorHidden] = useState<boolean>(readEditorHidden);
  const [renameDraft, setRenameDraft] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null);
  const [layoutAnchor, setLayoutAnchor] = useState<HTMLElement | null>(null);
  const [exportAnchor, setExportAnchor] = useState<HTMLElement | null>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const theme = useTheme();

  // The model is the app-wide one, chosen in the page header like in the chat views.
  const selectedModel = useChatStore((state) => state.selectedModel);
  const hasAvailableModel = useProviderStore().getAvailableModels().length > 0;
  const model = hasAvailableModel ? selectedModel : null;
  const [prompt, setPrompt] = useState<string>('');
  const [generation, setGeneration] = useState<Generation | null>(null);
  const [generationError, setGenerationError] = useState<string | null>(null);
  const [revertPoint, setRevertPoint] = useState<RevertPoint | null>(null);
  const generationRef = useRef<Generation | null>(null);

  const activeDiagram = diagrams.find((diagram) => diagram.id === activeDiagramId) ?? null;
  const source = activeDiagram?.definition ?? '';
  const definition = stripMermaidFence(source).trim();
  const generating = generation !== null && generation.diagramId === activeDiagram?.id;

  useEffect((): void => {
    void loadDiagrams();
  }, [loadDiagrams]);

  // Typing is saved after a short pause; write the last edit before the page
  // goes away (tab closed, app navigated elsewhere).
  useEffect(() => {
    const flush = (): void => {
      void flushPendingSave();
    };
    window.addEventListener('pagehide', flush);
    return (): void => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [flushPendingSave]);

  // Opening another diagram cancels a running generation and drops the revert
  // point, which belongs to the diagram it was made for.
  useEffect((): void => {
    if (generationRef.current && generationRef.current.diagramId !== activeDiagramId) {
      generationRef.current.controller.abort();
    }
    setRevertPoint((point) => (point && point.diagramId !== activeDiagramId ? null : point));
    setGenerationError(null);
  }, [activeDiagramId]);

  useEffect(
    () => (): void => {
      generationRef.current?.controller.abort();
    },
    [],
  );

  const generate = async (): Promise<void> => {
    const instruction = prompt.trim();
    if (!activeDiagram || !model || !instruction || generationRef.current) return;
    const diagramId = activeDiagram.id;
    const previous = activeDiagram.definition;
    const current: Generation = { diagramId, controller: new AbortController(), streamed: '' };
    generationRef.current = current;
    setGeneration(current);
    setGenerationError(null);
    try {
      const next = await generateMermaidDiagram({
        model,
        instruction,
        currentDefinition: stripMermaidFence(previous),
        diagramId,
        signal: current.controller.signal,
        onToken: (token: string): void => {
          current.streamed += token;
          setGeneration({ ...current });
        },
      });
      if (current.controller.signal.aborted) return;
      updateDefinition(diagramId, next);
      setRevertPoint({ diagramId, previous });
      setPrompt('');
    } catch (error) {
      if (current.controller.signal.aborted || isAbortError(error)) return;
      setGenerationError(error instanceof Error ? error.message : String(error));
    } finally {
      if (generationRef.current === current) generationRef.current = null;
      setGeneration((running) => (running?.controller === current.controller ? null : running));
    }
  };

  const stopGeneration = (): void => {
    generationRef.current?.controller.abort();
  };

  const revert = (): void => {
    if (!revertPoint) return;
    updateDefinition(revertPoint.diagramId, revertPoint.previous);
    setRevertPoint(null);
  };

  // A chosen background is painted behind the diagram; otherwise the preview
  // shows the app's own page colour, and an export is painted with that.
  const chosenBackground = activeDiagram?.config?.background;
  const exportBackground = chosenBackground
    ? MERMAID_BACKGROUND_COLORS[chosenBackground]
    : theme.palette.background.default;

  const exportDiagram = async (format: 'copy' | 'png' | 'svg'): Promise<void> => {
    setExportAnchor(null);
    const { addNotification } = useNotificationStore.getState();
    try {
      const svg = previewRef.current?.querySelector<SVGSVGElement>('[data-testid="pan-zoom-content"] svg');
      if (!svg || !activeDiagram) throw new Error('There is no rendered diagram to export yet.');
      const exported = buildExportSvg(svg, exportBackground);
      if (format === 'svg') {
        downloadBlob(svgBlob(exported), exportFileName(activeDiagram.name, 'svg'));
      } else if (format === 'png') {
        downloadBlob(await svgToPngBlob(exported), exportFileName(activeDiagram.name, 'png'));
      } else {
        await copyPngToClipboard(svgToPngBlob(exported));
        addNotification('Diagram copied as an image', undefined, 'success');
      }
    } catch (error) {
      addNotification('Could not export the diagram', error instanceof Error ? error.message : String(error), 'error');
    }
  };

  const toggleEditor = (): void => {
    setEditorHidden((hidden) => {
      writeEditorHidden(!hidden);
      return !hidden;
    });
  };

  const commitRename = (): void => {
    if (!activeDiagram || renameDraft === null || !renameDraft.trim()) return;
    void renameDiagram(activeDiagram.id, renameDraft);
    setRenameDraft(null);
  };

  const canRevert = revertPoint !== null && revertPoint.diagramId === activeDiagram?.id && !generating;
  // Without an API key there is no model to ask, so the prompt is not shown at all.
  const promptPanel = !model ? null : (
    <Stack
      spacing={1}
      data-testid="mermaid-prompt">
      <TextField
        label="Describe a diagram or a change"
        multiline
        minRows={2}
        maxRows={6}
        value={prompt}
        disabled={generating}
        onChange={(event): void => setPrompt(event.target.value)}
        onKeyDown={(event): void => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void generate();
          }
        }}
      />
      <Stack
        direction="row"
        alignItems="center"
        useFlexGap
        sx={{ flexWrap: 'wrap', gap: 1, justifyContent: 'flex-end' }}>
        {canRevert && (
          <Button
            size="small"
            startIcon={<UndoIcon />}
            onClick={revert}>
            Revert
          </Button>
        )}
        {generating ? (
          <Button
            size="small"
            variant="outlined"
            color="error"
            startIcon={<StopIcon />}
            onClick={stopGeneration}>
            Stop
          </Button>
        ) : (
          <Button
            size="small"
            variant="contained"
            startIcon={<AutoAwesomeIcon />}
            disabled={!prompt.trim()}
            onClick={(): void => {
              void generate();
            }}>
            Generate
          </Button>
        )}
      </Stack>
      {generationError && (
        <Alert
          severity="error"
          onClose={(): void => setGenerationError(null)}>
          {generationError}
        </Alert>
      )}
    </Stack>
  );

  if (!isLoaded) {
    return (
      <Stack
        alignItems="center"
        justifyContent="center"
        spacing={2}
        sx={{ height: '100%', p: 2 }}>
        <CircularProgress aria-label="Loading diagrams" />
      </Stack>
    );
  }

  if (!activeDiagram) {
    return (
      <Stack
        alignItems="center"
        justifyContent="center"
        spacing={2}
        sx={{ height: '100%', p: 2, textAlign: 'center' }}>
        <Typography color="text.secondary">No saved diagrams yet. Start one from an example.</Typography>
        <Button
          variant="contained"
          startIcon={<AddIcon />}
          onClick={(): void => {
            void createDiagram({ definition: EXAMPLE_DEFINITION });
          }}>
          New diagram
        </Button>
      </Stack>
    );
  }

  return (
    <Box sx={{ p: 2, height: '100%', overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 2 }}>
      {/* Each control sits next to what it acts on: the definition toggle on the
          editor's side, the diagram actions beside the picker, and the layout
          settings on the preview's side. */}
      <Stack
        direction="row"
        alignItems="center"
        useFlexGap
        sx={{ flexWrap: 'wrap', gap: 1 }}>
        <Tooltip title={editorHidden ? 'Show definition' : 'Hide definition'}>
          <IconButton
            edge="start"
            aria-label={editorHidden ? 'Show definition' : 'Hide definition'}
            aria-pressed={!editorHidden}
            onClick={toggleEditor}>
            {/* The stock icon has its panel on the right; the editor is on the left. */}
            {editorHidden ? (
              <ViewSidebarOutlinedIcon sx={{ transform: 'scaleX(-1)' }} />
            ) : (
              <ViewSidebarIcon sx={{ transform: 'scaleX(-1)' }} />
            )}
          </IconButton>
        </Tooltip>
        <Select
          size="small"
          value={activeDiagram.id}
          onChange={(event): void => setActiveDiagram(String(event.target.value))}
          inputProps={{ 'aria-label': 'Open diagram' }}
          sx={{ minWidth: 140, maxWidth: { xs: '100%', sm: 280 }, flex: { xs: '1 1 160px', sm: '0 1 auto' } }}>
          {diagrams.map((diagram) => (
            <MenuItem
              key={diagram.id}
              value={diagram.id}>
              {diagram.name}
            </MenuItem>
          ))}
        </Select>
        <Stack
          direction="row"
          alignItems="center">
          <Tooltip title="Rename">
            <IconButton
              aria-label="Rename diagram"
              onClick={(): void => setRenameDraft(activeDiagram.name)}>
              <DriveFileRenameOutlineIcon />
            </IconButton>
          </Tooltip>
          <Tooltip title="Duplicate">
            <IconButton
              aria-label="Duplicate diagram"
              onClick={(): void => {
                void duplicateDiagram(activeDiagram.id);
              }}>
              <ContentCopyIcon />
            </IconButton>
          </Tooltip>
          <Tooltip title="Delete">
            <IconButton
              aria-label="Delete diagram"
              onClick={(): void => setDeleteTarget({ id: activeDiagram.id, name: activeDiagram.name })}>
              <DeleteIcon />
            </IconButton>
          </Tooltip>
          <Tooltip title="New diagram">
            <IconButton
              aria-label="New diagram"
              onClick={(): void => {
                void createDiagram();
              }}>
              <AddIcon />
            </IconButton>
          </Tooltip>
        </Stack>
        <Button
          size="small"
          color="inherit"
          startIcon={<TuneIcon />}
          aria-label="Layout settings"
          aria-haspopup="dialog"
          onClick={(event): void => setLayoutAnchor(event.currentTarget)}
          sx={{ ml: 'auto', textTransform: 'none' }}>
          Layout
        </Button>
        <Button
          size="small"
          color="inherit"
          startIcon={<FileDownloadOutlinedIcon />}
          aria-label="Export diagram"
          aria-haspopup="menu"
          disabled={!definition}
          onClick={(event): void => setExportAnchor(event.currentTarget)}
          sx={{ textTransform: 'none' }}>
          Export
        </Button>
      </Stack>

      <Box
        sx={{
          display: 'grid',
          gap: 2,
          gridTemplateColumns: editorHidden ? '1fr' : { xs: '1fr', md: 'minmax(280px, 2fr) 3fr' },
          gridTemplateRows: editorHidden ? '1fr' : undefined,
          flexGrow: 1,
          minHeight: 0,
        }}>
        {!editorHidden && (
          <Stack
            spacing={2}
            sx={{ minWidth: 0 }}>
            <TextField
              label="Mermaid definition"
              placeholder="Paste a Mermaid chart (with or without a ```mermaid fence)"
              multiline
              minRows={12}
              value={generating ? generation.streamed : source}
              onChange={(event): void => {
                setRevertPoint(null);
                updateDefinition(activeDiagram.id, event.target.value);
              }}
              slotProps={{
                htmlInput: {
                  readOnly: generating,
                  spellCheck: false,
                  style: { fontFamily: 'monospace', fontSize: '0.875rem' },
                },
              }}
            />
            {promptPanel}
          </Stack>
        )}

        <Box
          ref={previewRef}
          data-testid="mermaid-preview"
          sx={{
            bgcolor: definition && chosenBackground ? MERMAID_BACKGROUND_COLORS[chosenBackground] : undefined,
            position: 'relative',
            border: 1,
            borderColor: 'divider',
            borderRadius: 1,
            overflow: 'hidden',
            minHeight: { xs: 360, md: 200 },
          }}>
          {definition ? (
            <PanZoom key={activeDiagram.id}>
              <MermaidDiagram config={activeDiagram.config}>{definition}</MermaidDiagram>
            </PanZoom>
          ) : (
            <Typography
              color="text.secondary"
              sx={{ p: 2 }}>
              {editorHidden
                ? 'This diagram is empty. Show the definition to write one.'
                : 'Paste a chart on the left to preview it here.'}
            </Typography>
          )}
        </Box>
      </Box>

      {editorHidden && promptPanel}

      <Popover
        open={layoutAnchor !== null}
        anchorEl={layoutAnchor}
        onClose={(): void => setLayoutAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        slotProps={{ paper: { role: 'dialog', 'aria-label': 'Layout' } }}>
        <MermaidLayoutPanel
          config={activeDiagram.config}
          onConfigChange={(config): void => updateConfig(activeDiagram.id, config)}
          direction={getFlowchartDirection(stripMermaidFence(source))}
          directionDisabled={generating}
          onDirectionChange={(direction): void => {
            setRevertPoint(null);
            updateDefinition(activeDiagram.id, rewriteSourceDirection(source, direction));
          }}
        />
      </Popover>

      <Menu
        open={exportAnchor !== null}
        anchorEl={exportAnchor}
        onClose={(): void => setExportAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}>
        {canCopyImage() && (
          <MenuItem
            onClick={(): void => {
              void exportDiagram('copy');
            }}>
            <ListItemIcon>
              <ContentCopyIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText
              primary="Copy as image"
              secondary="Paste into Word, slides or mail"
            />
          </MenuItem>
        )}
        <MenuItem
          onClick={(): void => {
            void exportDiagram('png');
          }}>
          <ListItemIcon>
            <ImageOutlinedIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText
            primary="Download PNG"
            secondary="An image for documents"
          />
        </MenuItem>
        <MenuItem
          onClick={(): void => {
            void exportDiagram('svg');
          }}>
          <ListItemIcon>
            <PolylineOutlinedIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText
            primary="Download SVG"
            secondary="Scalable, for browsers and the web"
          />
        </MenuItem>
      </Menu>

      <Dialog
        open={renameDraft !== null}
        onClose={(): void => setRenameDraft(null)}
        maxWidth="xs"
        fullWidth>
        <DialogTitle>Rename diagram</DialogTitle>
        <DialogContent>
          <TextField
            fullWidth
            margin="dense"
            label="Name"
            value={renameDraft ?? ''}
            error={renameDraft !== null && !renameDraft.trim()}
            helperText={renameDraft !== null && !renameDraft.trim() ? 'A name is required.' : ' '}
            onChange={(event): void => setRenameDraft(event.target.value)}
            onKeyDown={(event): void => {
              if (event.key === 'Enter') {
                event.preventDefault();
                commitRename();
              }
            }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={(): void => setRenameDraft(null)}>Cancel</Button>
          <Button
            variant="contained"
            disabled={renameDraft === null || !renameDraft.trim()}
            onClick={commitRename}>
            Save
          </Button>
        </DialogActions>
      </Dialog>

      <ConfirmDialog
        open={deleteTarget !== null}
        title="Delete diagram?"
        message={`"${deleteTarget?.name ?? 'This diagram'}" will be deleted. This cannot be undone.`}
        destructive
        onCancel={(): void => setDeleteTarget(null)}
        onConfirm={(): void => {
          if (deleteTarget) void deleteDiagram(deleteTarget.id);
          setDeleteTarget(null);
        }}
      />
    </Box>
  );
};

export default MermaidViewer;
