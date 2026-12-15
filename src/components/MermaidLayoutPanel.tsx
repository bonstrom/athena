import React from 'react';
import {
  Box,
  Button,
  FormHelperText,
  MenuItem,
  Slider,
  Stack,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import type { MermaidBackground, MermaidDiagramConfig } from '../database/AthenaDb';
import {
  DEFAULT_CURVE,
  DEFAULT_LAYOUT,
  DEFAULT_LOOK,
  DEFAULT_NODE_SPACING,
  DEFAULT_RANK_SPACING,
  FLOWCHART_DIRECTIONS,
  MERMAID_BACKGROUNDS,
  MERMAID_CURVES,
  MERMAID_LAYOUTS,
  MERMAID_LOOKS,
  MERMAID_THEMES,
  normalizeMermaidConfig,
  SPACING_MAX,
  SPACING_MIN,
} from '../utils/mermaidConfig';
import type { FlowchartDirection } from '../utils/mermaidConfig';

const MATCH_APP = 'match-app';
const AUTOMATIC = 'automatic';

interface MermaidLayoutPanelProps {
  config: MermaidDiagramConfig | undefined;
  onConfigChange: (config: MermaidDiagramConfig | undefined) => void;
  /** The flowchart's direction, or null when the definition is not a flowchart (the control is hidden). */
  direction: FlowchartDirection | null;
  onDirectionChange: (direction: FlowchartDirection) => void;
  directionDisabled?: boolean;
}

function SpacingSlider({
  label,
  value,
  defaultValue,
  onChange,
}: {
  label: string;
  value: number;
  defaultValue: number;
  onChange: (value: number) => void;
}): React.ReactElement {
  return (
    <Box sx={{ px: 1 }}>
      <Typography variant="body2">
        {label}: {value}
      </Typography>
      <Slider
        size="small"
        min={SPACING_MIN}
        max={SPACING_MAX}
        step={5}
        value={value}
        marks={[{ value: defaultValue, label: 'Default' }]}
        valueLabelDisplay="auto"
        slotProps={{ input: { 'aria-label': label } }}
        onChange={(_event, next): void => {
          if (typeof next === 'number') onChange(next);
        }}
      />
    </Box>
  );
}

/** The viewer's per-diagram layout and appearance settings. */
const MermaidLayoutPanel: React.FC<MermaidLayoutPanelProps> = ({
  config,
  onConfigChange,
  direction,
  onDirectionChange,
  directionDisabled = false,
}) => {
  const flowchart = config?.flowchart ?? {};
  const layout = config?.layout ?? DEFAULT_LAYOUT;
  const update = (patch: MermaidDiagramConfig): void => {
    onConfigChange(
      normalizeMermaidConfig({
        ...config,
        ...patch,
        flowchart: { ...config?.flowchart, ...patch.flowchart },
      }),
    );
  };

  return (
    <Stack
      spacing={2}
      sx={{ p: 2, width: { xs: 'min(92vw, 340px)', sm: 340 } }}>
      <Typography
        variant="subtitle1"
        component="h2">
        Layout
      </Typography>

      {direction && (
        <Box>
          <Typography
            variant="body2"
            gutterBottom>
            Direction
          </Typography>
          <ToggleButtonGroup
            exclusive
            size="small"
            fullWidth
            aria-label="Direction"
            value={direction}
            disabled={directionDisabled}
            onChange={(_event, next: FlowchartDirection | null): void => {
              if (next) onDirectionChange(next);
            }}>
            {FLOWCHART_DIRECTIONS.map((option) => (
              <ToggleButton
                key={option.value}
                value={option.value}
                sx={{ textTransform: 'none', px: 0.5 }}>
                {option.label}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
          <FormHelperText>Flowcharts only. Changes the direction in the definition&apos;s first line.</FormHelperText>
        </Box>
      )}

      <TextField
        select
        size="small"
        label="Layout engine"
        value={layout}
        helperText="Flowcharts, class, state and ER diagrams. ELK draws edges at right angles; Dagre curves them."
        onChange={(event): void =>
          update({ layout: MERMAID_LAYOUTS.find((option) => option.value === event.target.value)?.value })
        }>
        {MERMAID_LAYOUTS.map((option) => (
          <MenuItem
            key={option.value}
            value={option.value}>
            {option.label}
          </MenuItem>
        ))}
      </TextField>

      <Box>
        <Typography
          variant="body2"
          gutterBottom>
          Background
        </Typography>
        <ToggleButtonGroup
          exclusive
          size="small"
          fullWidth
          aria-label="Background"
          value={config?.background ?? MATCH_APP}
          onChange={(_event, next: MermaidBackground | typeof MATCH_APP | null): void => {
            if (next) update({ background: next === MATCH_APP ? undefined : next });
          }}>
          <ToggleButton
            value={MATCH_APP}
            sx={{ textTransform: 'none', px: 0.5 }}>
            Match app
          </ToggleButton>
          {MERMAID_BACKGROUNDS.map((option) => (
            <ToggleButton
              key={option.value}
              value={option.value}
              sx={{ textTransform: 'none', px: 0.5 }}>
              {option.label}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
        <FormHelperText>Used in the preview and in exported images. Light suits documents.</FormHelperText>
      </Box>

      <TextField
        select
        size="small"
        label="Look"
        value={config?.look ?? DEFAULT_LOOK}
        helperText="Flowcharts, class, state and ER diagrams and mind maps. Neo also restyles sequence diagrams."
        onChange={(event): void =>
          update({ look: MERMAID_LOOKS.find((look) => look.value === event.target.value)?.value })
        }>
        {MERMAID_LOOKS.map((option) => (
          <MenuItem
            key={option.value}
            value={option.value}>
            {option.label}
          </MenuItem>
        ))}
      </TextField>

      <TextField
        select
        size="small"
        label="Theme"
        value={config?.theme ?? AUTOMATIC}
        helperText="All diagram types. Automatic picks a light or dark theme to suit the background."
        onChange={(event): void =>
          update({ theme: MERMAID_THEMES.find((theme) => theme.value === event.target.value)?.value })
        }>
        <MenuItem value={AUTOMATIC}>Automatic</MenuItem>
        {MERMAID_THEMES.map((option) => (
          <MenuItem
            key={option.value}
            value={option.value}>
            {option.label}
          </MenuItem>
        ))}
      </TextField>

      <TextField
        select
        size="small"
        label="Edge style"
        value={flowchart.curve ?? DEFAULT_CURVE}
        disabled={layout !== 'dagre'}
        helperText={
          layout === 'dagre'
            ? 'Flowcharts, class and state diagrams.'
            : 'Dagre only: ELK routes every edge at right angles.'
        }
        onChange={(event): void =>
          update({ flowchart: { curve: MERMAID_CURVES.find((curve) => curve.value === event.target.value)?.value } })
        }>
        {MERMAID_CURVES.map((option) => (
          <MenuItem
            key={option.value}
            value={option.value}>
            {option.label}
          </MenuItem>
        ))}
      </TextField>

      <Box>
        <SpacingSlider
          label="Node spacing"
          value={flowchart.nodeSpacing ?? DEFAULT_NODE_SPACING}
          defaultValue={DEFAULT_NODE_SPACING}
          onChange={(value): void => update({ flowchart: { nodeSpacing: value } })}
        />
        <SpacingSlider
          label="Rank spacing"
          value={flowchart.rankSpacing ?? DEFAULT_RANK_SPACING}
          defaultValue={DEFAULT_RANK_SPACING}
          onChange={(value): void => update({ flowchart: { rankSpacing: value } })}
        />
        <FormHelperText sx={{ px: 1 }}>Flowcharts and class diagrams.</FormHelperText>
      </Box>

      <FormHelperText>
        Settings written in the definition itself (frontmatter <code>config:</code> or an <code>%%{'{init}'}%%</code>{' '}
        directive) take precedence over these.
      </FormHelperText>

      <Button
        variant="outlined"
        size="small"
        disabled={!config}
        onClick={(): void => onConfigChange(undefined)}>
        Reset to defaults
      </Button>
    </Stack>
  );
};

export default MermaidLayoutPanel;
