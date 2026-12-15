import type {
  MermaidBackground,
  MermaidCurve,
  MermaidDiagramConfig,
  MermaidLayout,
  MermaidLook,
  MermaidTheme,
} from '../database/AthenaDb';

/**
 * Option lists for the viewer's Layout panel, checked against Mermaid 12.4's
 * `config.type.d.ts`. Every look and theme here was rendered in a browser
 * through the app's SVG sanitizer before it was offered. The `null` theme
 * (no theme CSS at all) is left out on purpose.
 */
export const MERMAID_LOOKS: readonly { value: MermaidLook; label: string }[] = [
  { value: 'classic', label: 'Classic' },
  { value: 'handDrawn', label: 'Hand-drawn' },
  { value: 'neo', label: 'Neo' },
];

/**
 * Both engines ship inside Mermaid 12. ELK draws edges at right angles and is
 * Mermaid's default; Dagre was the default up to Mermaid 11.
 */
export const MERMAID_LAYOUTS: readonly { value: MermaidLayout; label: string }[] = [
  { value: 'elk', label: 'ELK' },
  { value: 'dagre', label: 'Dagre' },
];

export const MERMAID_BACKGROUNDS: readonly { value: MermaidBackground; label: string }[] = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

/** The colours a chosen background is drawn with, in the preview and in exports. */
export const MERMAID_BACKGROUND_COLORS: Record<MermaidBackground, string> = {
  light: '#ffffff',
  dark: '#1e1e1e',
};

export const MERMAID_THEMES: readonly { value: MermaidTheme; label: string }[] = [
  { value: 'default', label: 'Default' },
  { value: 'neutral', label: 'Neutral' },
  { value: 'dark', label: 'Dark' },
  { value: 'forest', label: 'Forest' },
  { value: 'base', label: 'Base' },
  { value: 'neo', label: 'Neo' },
  { value: 'neo-dark', label: 'Neo dark' },
  { value: 'redux', label: 'Redux' },
  { value: 'redux-dark', label: 'Redux dark' },
  { value: 'redux-color', label: 'Redux color' },
  { value: 'redux-dark-color', label: 'Redux dark color' },
];

export const MERMAID_CURVES: readonly { value: MermaidCurve; label: string }[] = [
  { value: 'basis', label: 'Basis (smooth)' },
  { value: 'rounded', label: 'Rounded corners' },
  { value: 'linear', label: 'Straight' },
  { value: 'step', label: 'Step' },
  { value: 'stepBefore', label: 'Step before' },
  { value: 'stepAfter', label: 'Step after' },
  { value: 'cardinal', label: 'Cardinal' },
  { value: 'catmullRom', label: 'Catmull–Rom' },
  { value: 'natural', label: 'Natural' },
  { value: 'monotoneX', label: 'Monotone X' },
  { value: 'monotoneY', label: 'Monotone Y' },
  { value: 'bumpX', label: 'Bump X' },
  { value: 'bumpY', label: 'Bump Y' },
];

/**
 * Mermaid 12's root defaults (`defaultConfig`). Mermaid also has per-type
 * defaults (flowcharts would get the `neo` look); the app sends `look` and
 * `layout` with every render, so these apply to every diagram type.
 */
export const DEFAULT_LOOK: MermaidLook = 'classic';
export const DEFAULT_LAYOUT: MermaidLayout = 'elk';
export const DEFAULT_CURVE: MermaidCurve = 'basis';
export const DEFAULT_NODE_SPACING = 50;
export const DEFAULT_RANK_SPACING = 50;
export const SPACING_MIN = 10;
export const SPACING_MAX = 200;

function isOneOf<T extends string>(options: readonly { value: T }[], value: unknown): value is T {
  return options.some((option) => option.value === value);
}

function spacing(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.min(SPACING_MAX, Math.max(SPACING_MIN, Math.round(value)));
}

/**
 * Keeps only the options the viewer manages, with valid values. Anything else
 * (for example `securityLevel` from a hand-edited backup) is dropped. Returns
 * undefined when nothing is left, meaning "Mermaid's defaults".
 */
export function normalizeMermaidConfig(value: unknown): MermaidDiagramConfig | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const source = value as Record<string, unknown>;
  const config: MermaidDiagramConfig = {};
  if (isOneOf(MERMAID_LOOKS, source.look)) config.look = source.look;
  if (isOneOf(MERMAID_LAYOUTS, source.layout)) config.layout = source.layout;
  if (isOneOf(MERMAID_BACKGROUNDS, source.background)) config.background = source.background;
  if (isOneOf(MERMAID_THEMES, source.theme)) config.theme = source.theme;

  const flowchartSource =
    typeof source.flowchart === 'object' && source.flowchart !== null
      ? (source.flowchart as Record<string, unknown>)
      : {};
  const flowchart: NonNullable<MermaidDiagramConfig['flowchart']> = {};
  if (isOneOf(MERMAID_CURVES, flowchartSource.curve)) flowchart.curve = flowchartSource.curve;
  const nodeSpacing = spacing(flowchartSource.nodeSpacing);
  if (nodeSpacing !== undefined) flowchart.nodeSpacing = nodeSpacing;
  const rankSpacing = spacing(flowchartSource.rankSpacing);
  if (rankSpacing !== undefined) flowchart.rankSpacing = rankSpacing;
  if (Object.keys(flowchart).length > 0) config.flowchart = flowchart;

  return Object.keys(config).length > 0 ? config : undefined;
}

export interface MermaidInitializeConfig {
  startOnLoad: false;
  securityLevel: 'loose';
  theme: MermaidTheme;
  look: MermaidLook;
  layout: MermaidLayout;
  flowchart?: { curve: MermaidCurve; nodeSpacing: number; rankSpacing: number };
}

/**
 * The complete object for one `mermaid.initialize` call. `initialize` is
 * global, so every render builds this from scratch: a diagram without a config
 * (every chat diagram) gets exactly the app's base config, and a diagram with
 * one spells out every managed option, so nothing carries over between renders.
 * `look` and `layout` are always sent, or Mermaid's per-type defaults would
 * give a flowchart a different look from the one the Layout panel shows.
 * `startOnLoad` and `securityLevel` are fixed here and never read from `config`.
 */
export function buildMermaidInitializeConfig(
  themeMode: 'light' | 'dark',
  config?: MermaidDiagramConfig,
): MermaidInitializeConfig {
  const base: MermaidInitializeConfig = {
    startOnLoad: false,
    theme: themeMode === 'dark' ? 'dark' : 'default',
    look: DEFAULT_LOOK,
    layout: DEFAULT_LAYOUT,
    securityLevel: 'loose',
  };
  const safe = normalizeMermaidConfig(config);
  if (!safe) return base;
  // A chosen background stands in for the app's mode: a light background gets
  // the light theme even when the app is dark.
  const automaticTheme: MermaidTheme = (safe.background ?? themeMode) === 'dark' ? 'dark' : 'default';
  return {
    ...base,
    theme: safe.theme ?? automaticTheme,
    look: safe.look ?? DEFAULT_LOOK,
    layout: safe.layout ?? DEFAULT_LAYOUT,
    flowchart: {
      curve: safe.flowchart?.curve ?? DEFAULT_CURVE,
      nodeSpacing: safe.flowchart?.nodeSpacing ?? DEFAULT_NODE_SPACING,
      rankSpacing: safe.flowchart?.rankSpacing ?? DEFAULT_RANK_SPACING,
    },
  };
}

export type FlowchartDirection = 'TB' | 'BT' | 'LR' | 'RL';

export const FLOWCHART_DIRECTIONS: readonly { value: FlowchartDirection; label: string }[] = [
  { value: 'TB', label: 'Top-down' },
  { value: 'BT', label: 'Bottom-up' },
  { value: 'LR', label: 'Left-right' },
  { value: 'RL', label: 'Right-left' },
];

const FRONTMATTER = /^[ \t]*---[ \t]*\r?\n[\s\S]*?\r?\n[ \t]*---[ \t]*(?:\r?\n|$)/;
// Blank lines, `%%{ … }%%` directives (possibly over several lines) and `%%` comments.
const PREAMBLE_LINE = /^(?:[ \t]*\r?\n|[ \t]*%%\{[\s\S]*?\}%%[ \t]*(?:\r?\n|$)|[ \t]*%%[^\n]*(?:\n|$))/;
const FLOWCHART_HEADER = /^([ \t]*(?:graph|flowchart))(?:([ \t]+)(TB|TD|BT|LR|RL))?(?=[ \t]*(?:;|\r?\n|$))/i;

interface FlowchartHeader {
  /** Where the header line starts in the definition. */
  offset: number;
  match: RegExpExecArray;
}

function findFlowchartHeader(definition: string): FlowchartHeader | null {
  let offset = 0;
  const frontmatter = FRONTMATTER.exec(definition);
  if (frontmatter) offset = frontmatter[0].length;
  for (;;) {
    const preamble = PREAMBLE_LINE.exec(definition.slice(offset));
    if (!preamble || preamble[0].length === 0) break;
    offset += preamble[0].length;
  }
  const match = FLOWCHART_HEADER.exec(definition.slice(offset));
  return match ? { offset, match } : null;
}

/**
 * The direction of a `graph` / `flowchart` definition (TD is reported as TB;
 * a header without a token is TB, Mermaid's default), or null when the
 * definition is not a flowchart.
 */
export function getFlowchartDirection(definition: string): FlowchartDirection | null {
  const header = findFlowchartHeader(definition);
  if (!header) return null;
  // An optional group that did not match is undefined at runtime (typed as string).
  const token = (header.match[3] || 'TB').toUpperCase();
  return token === 'TD' ? 'TB' : (token as FlowchartDirection);
}

/**
 * Rewrites the direction token in a flowchart's header (adding one when it is
 * missing). Anything that is not a `graph` / `flowchart` definition comes back
 * unchanged. Top-down is written as `TD`, the form most definitions use.
 */
export function setFlowchartDirection(definition: string, direction: FlowchartDirection): string {
  const header = findFlowchartHeader(definition);
  if (!header) return definition;
  const [whole, keyword, gap] = header.match;
  const token = direction === 'TB' ? 'TD' : direction;
  // `gap` is undefined at runtime when the header has no direction token.
  const replacement = `${keyword}${gap || ' '}${token}`;
  return definition.slice(0, header.offset) + replacement + definition.slice(header.offset + whole.length);
}
