import React, { useEffect, useState } from 'react';
import { Box, Button, Stack, TextField, Typography } from '@mui/material';
import { MermaidDiagram } from '../components/MarkdownWithCode';

export const MERMAID_DRAFT_KEY = 'athena.mermaidViewer.draft';

const EXAMPLE = `graph TD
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

function readDraft(): string {
  try {
    return localStorage.getItem(MERMAID_DRAFT_KEY) ?? EXAMPLE;
  } catch {
    return EXAMPLE;
  }
}

const MermaidViewer: React.FC = () => {
  const [source, setSource] = useState<string>(readDraft);
  const definition = stripMermaidFence(source).trim();

  useEffect((): void => {
    try {
      localStorage.setItem(MERMAID_DRAFT_KEY, source);
    } catch {
      // Storage full or unavailable: the draft just won't survive a reload.
    }
  }, [source]);

  return (
    <Box sx={{ p: 2, height: '100%', overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 2 }}>
      <Stack
        direction="row"
        alignItems="center"
        justifyContent="space-between">
        <Typography variant="h6">Mermaid Viewer</Typography>
        <Button
          size="small"
          onClick={(): void => setSource('')}
          disabled={source === ''}>
          Clear
        </Button>
      </Stack>

      <Box
        sx={{
          display: 'grid',
          gap: 2,
          gridTemplateColumns: { xs: '1fr', md: 'minmax(280px, 2fr) 3fr' },
          flexGrow: 1,
          minHeight: 0,
        }}>
        <TextField
          label="Mermaid definition"
          placeholder="Paste a Mermaid chart (with or without a ```mermaid fence)"
          multiline
          minRows={12}
          value={source}
          onChange={(event): void => setSource(event.target.value)}
          slotProps={{ htmlInput: { spellCheck: false, style: { fontFamily: 'monospace', fontSize: '0.875rem' } } }}
        />

        <Box
          data-testid="mermaid-preview"
          sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 1, overflow: 'auto', minHeight: 200 }}>
          {definition ? (
            <MermaidDiagram>{definition}</MermaidDiagram>
          ) : (
            <Typography
              color="text.secondary"
              sx={{ p: 2 }}>
              Paste a chart on the left to preview it here.
            </Typography>
          )}
        </Box>
      </Box>
    </Box>
  );
};

export default MermaidViewer;
