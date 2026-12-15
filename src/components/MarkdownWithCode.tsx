import { Box, Typography, IconButton, ToggleButton, ToggleButtonGroup, Tooltip } from '@mui/material';
import { ContentCopy, Check, LightMode, DarkMode, CheckBoxOutlineBlank, Edit, OpenInNew } from '@mui/icons-material';
import ReactMarkdown, { Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { PrismLight as SyntaxHighlighter } from 'react-syntax-highlighter';
import { oneDark, oneLight } from 'react-syntax-highlighter/dist/esm/styles/prism';
import javascript from 'react-syntax-highlighter/dist/esm/languages/prism/javascript';
import typescript from 'react-syntax-highlighter/dist/esm/languages/prism/typescript';
import python from 'react-syntax-highlighter/dist/esm/languages/prism/python';
import json from 'react-syntax-highlighter/dist/esm/languages/prism/json';
import bash from 'react-syntax-highlighter/dist/esm/languages/prism/bash';
import css from 'react-syntax-highlighter/dist/esm/languages/prism/css';
import markup from 'react-syntax-highlighter/dist/esm/languages/prism/markup';
import java from 'react-syntax-highlighter/dist/esm/languages/prism/java';
import csharp from 'react-syntax-highlighter/dist/esm/languages/prism/csharp';
import c from 'react-syntax-highlighter/dist/esm/languages/prism/c';
import cpp from 'react-syntax-highlighter/dist/esm/languages/prism/cpp';
import objectivec from 'react-syntax-highlighter/dist/esm/languages/prism/objectivec';
import sql from 'react-syntax-highlighter/dist/esm/languages/prism/sql';
import yaml from 'react-syntax-highlighter/dist/esm/languages/prism/yaml';
import markdown from 'react-syntax-highlighter/dist/esm/languages/prism/markdown';
import jsx from 'react-syntax-highlighter/dist/esm/languages/prism/jsx';
import tsx from 'react-syntax-highlighter/dist/esm/languages/prism/tsx';
import { useState, useEffect, useRef, CSSProperties, useMemo, memo, Children } from 'react';
import { useTheme, alpha } from '@mui/material/styles';
import DOMPurify from 'dompurify';
import { useAuthStore } from '../store/AuthStore';
import type { MermaidDiagramConfig } from '../database/AthenaDb';
import { buildMermaidInitializeConfig, normalizeMermaidConfig } from '../utils/mermaidConfig';
import type { MermaidInitializeConfig } from '../utils/mermaidConfig';

interface MermaidApi {
  initialize: (config: MermaidInitializeConfig) => void;
  render: (id: string, definition: string) => Promise<{ svg: string }>;
}

const svgSanitizer = DOMPurify as unknown as { sanitize: (svg: string, config: DOMPurify.Config) => string };

SyntaxHighlighter.registerLanguage('javascript', javascript);
SyntaxHighlighter.registerLanguage('js', javascript);
SyntaxHighlighter.registerLanguage('typescript', typescript);
SyntaxHighlighter.registerLanguage('ts', typescript);
SyntaxHighlighter.registerLanguage('python', python);
SyntaxHighlighter.registerLanguage('json', json);
SyntaxHighlighter.registerLanguage('bash', bash);
SyntaxHighlighter.registerLanguage('shell', bash);
SyntaxHighlighter.registerLanguage('css', css);
SyntaxHighlighter.registerLanguage('html', markup);
SyntaxHighlighter.registerLanguage('xml', markup);
SyntaxHighlighter.registerLanguage('java', java);
SyntaxHighlighter.registerLanguage('csharp', csharp);
SyntaxHighlighter.registerLanguage('c', c);
SyntaxHighlighter.registerLanguage('cpp', cpp);
SyntaxHighlighter.registerLanguage('objectivec', objectivec);
SyntaxHighlighter.alias('cpp', 'c++');
SyntaxHighlighter.alias('objectivec', 'objective-c');
SyntaxHighlighter.registerLanguage('sql', sql);
SyntaxHighlighter.registerLanguage('yaml', yaml);
SyntaxHighlighter.registerLanguage('yml', yaml);
SyntaxHighlighter.registerLanguage('markdown', markdown);
SyntaxHighlighter.registerLanguage('md', markdown);
SyntaxHighlighter.registerLanguage('jsx', jsx);
SyntaxHighlighter.registerLanguage('tsx', tsx);

interface MarkdownProps {
  children: string;
  fontSize?: number;
  disableMermaid?: boolean;
  disableSvg?: boolean;
  onEditSvg?: (svgSource: string) => void;
  /** When set, rendered Mermaid diagrams get an "Open in Mermaid viewer" button. */
  onOpenMermaid?: (definition: string) => void;
}

const CopyButton: React.FC<{ text: string }> = ({ text }) => {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => (): void => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    [],
  );

  const handleCopy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      console.error('Failed to copy!', err);
    }
  };

  return (
    <IconButton
      onClick={(): void => {
        void handleCopy();
      }}
      size="small"
      aria-label={copied ? 'Copied!' : 'Copy code to clipboard'}
      className="copy-button"
      sx={{
        position: 'absolute',
        top: 8,
        right: 8,
        opacity: 0,
        transition: 'opacity 0.2s',
        color: (theme) => (theme.palette.mode === 'dark' ? 'rgba(255, 255, 255, 0.6)' : 'rgba(0, 0, 0, 0.5)'),
        '&:hover': {
          color: (theme) => (theme.palette.mode === 'dark' ? 'white' : 'black'),
          backgroundColor: (theme) =>
            theme.palette.mode === 'dark' ? 'rgba(255, 255, 255, 0.1)' : 'rgba(0, 0, 0, 0.05)',
        },
        zIndex: 1,
      }}>
      {copied ? <Check fontSize="small" /> : <ContentCopy fontSize="small" />}
    </IconButton>
  );
};

interface MermaidProps {
  children: string;
  /** When set, the diagram shows an "Open in Mermaid viewer" button. */
  onOpenMermaid?: (definition: string) => void;
  /**
   * Layout and appearance settings (the Mermaid viewer's per-diagram config).
   * Chat diagrams pass nothing and render with the app's base config.
   */
  config?: MermaidDiagramConfig;
}

const MERMAID_DEBOUNCE_MS = 300;

// Mermaid builds temporary DOM before returning SVG, so resource-capable HTML
// labels must be rejected before render() is called, not only sanitized after.
const MERMAID_RESOURCE_TAG = /<\s*(?:img|image|input|feimage|iframe|object|embed|video|audio|source|link|style)\b/i;
const MERMAID_EXTERNAL_URL = /(?:src|srcset|href|xlink:href)\s*=\s*["']?\s*(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

/** Text of a fenced code block's children (react-markdown passes a string; arrays are joined without commas). */
function codeText(children: React.ReactNode): string {
  if (typeof children === 'string' || typeof children === 'number') {
    return String(children);
  }
  if (Array.isArray(children)) {
    return children.map((child: React.ReactNode) => codeText(child)).join('');
  }
  return '';
}

function decodeResourceEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string): string => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#([0-9]+);/g, (_match, decimal: string): string => {
      const code = Number.parseInt(decimal, 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&sol;|&Tab;|&NewLine;|&colon;|&period;|&amp;/gi, (entity): string => {
      switch (entity.toLowerCase()) {
        case '&sol;':
          return '/';
        case '&tab;':
          return '\t';
        case '&newline;':
          return '\n';
        case '&colon;':
          return ':';
        case '&period;':
          return '.';
        default:
          return '&';
      }
    });
}

function stripCharacters(value: string, removeSpaces: boolean): string {
  let result = '';
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    const isRemovedControl = code <= 31 || code === 127;
    if (removeSpaces ? code <= 32 || code === 127 : isRemovedControl) continue;
    result += character;
  }
  return result;
}

function normalizeResourceText(value: string): string {
  return stripCharacters(decodeResourceEntities(value).replace(/\\/g, '/'), false);
}

function hasUnsafeMermaidResource(definition: string): boolean {
  const normalized = normalizeResourceText(definition);
  return MERMAID_RESOURCE_TAG.test(normalized) || MERMAID_EXTERNAL_URL.test(normalized);
}

export const MermaidDiagram: React.FC<MermaidProps> = ({ children, onOpenMermaid, config }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const themeMode = useAuthStore((s) => s.themeMode);
  // Compared by value: a new object with the same settings must not re-render the diagram.
  const configKey = JSON.stringify(normalizeMermaidConfig(config) ?? null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let cancelled = false;

    const renderDiagram = async (): Promise<void> => {
      try {
        if (hasUnsafeMermaidResource(children)) {
          if (!cancelled) {
            container.replaceChildren();
            setError('External resources are not allowed in diagrams.');
          }
          return;
        }
        const mermaidModule = (await import('mermaid')) as unknown as { default: MermaidApi };
        const mermaid = mermaidModule.default;
        const parsedConfig: unknown = JSON.parse(configKey);
        mermaid.initialize(buildMermaidInitializeConfig(themeMode, normalizeMermaidConfig(parsedConfig)));
        const id = `mermaid-${crypto.randomUUID()}`;
        try {
          const { svg } = await mermaid.render(id, children.trim());
          if (cancelled) return;
          container.innerHTML = sanitizeSvg(svg, id);
          setError(null);
        } finally {
          // Mermaid may leave its body-level `d<id>` staging container behind
          // when parsing fails. It is outside React's ownership; remove it.
          const orphan = document.getElementById(`d${id}`);
          if (orphan) orphan.remove();
        }
      } catch (err) {
        if (cancelled) return;
        // The old drawing no longer matches the definition; it must not be exported.
        container.replaceChildren();
        setError(err instanceof Error ? err.message : 'Failed to render diagram');
      }
    };

    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
    }
    debounceRef.current = setTimeout(() => {
      void renderDiagram();
    }, MERMAID_DEBOUNCE_MS);

    return (): void => {
      cancelled = true;
      if (debounceRef.current) {
        clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }
    };
  }, [children, themeMode, configKey]);

  // The container stays mounted while an error is shown: the effect needs its
  // ref to render the next definition, so unmounting it would make an error permanent.
  return (
    <Box sx={{ position: 'relative' }}>
      {onOpenMermaid && (
        <Tooltip title="Open in Mermaid viewer">
          <IconButton
            size="small"
            aria-label="Open in Mermaid viewer"
            onClick={(): void => onOpenMermaid(children.trim())}
            sx={{
              position: 'absolute',
              top: 0,
              right: 0,
              zIndex: 1,
              color: 'text.secondary',
              bgcolor: 'background.paper',
              opacity: 0.85,
              '&:hover': { opacity: 1, bgcolor: 'background.paper' },
            }}>
            <OpenInNew fontSize="small" />
          </IconButton>
        </Tooltip>
      )}
      {error && (
        <Box
          sx={{
            my: 1,
            p: 2,
            border: '1px solid',
            borderColor: 'error.main',
            borderRadius: 1,
            backgroundColor: 'error.dark',
            color: 'error.contrastText',
            fontSize: '0.875rem',
            fontFamily: 'monospace',
          }}>
          {error}
        </Box>
      )}
      <Box
        ref={containerRef}
        sx={{
          my: 2,
          display: error ? 'none' : 'flex',
          justifyContent: 'center',
          '& svg': {
            maxWidth: '100%',
            height: 'auto',
          },
        }}
      />
    </Box>
  );
};

const SVG_SANITIZE_CONFIG: DOMPurify.Config = {
  ADD_TAGS: [
    'svg',
    'circle',
    'rect',
    'path',
    'line',
    'polygon',
    'polyline',
    'ellipse',
    'text',
    'tspan',
    'g',
    'defs',
    'linearGradient',
    'radialGradient',
    'stop',
    'use',
    'clipPath',
    'mask',
    'pattern',
    'symbol',
    'marker',
    'animate',
    'animateTransform',
    'animateMotion',
    'filter',
    'feGaussianBlur',
    'feOffset',
    'feMerge',
    'feMergeNode',
    'feColorMatrix',
    'feBlend',
    'image',
    'foreignObject',
    'switch',
    'title',
    'desc',
    'metadata',
  ],
  // SVG <style> elements apply document-wide selectors, not just to the SVG.
  // Untrusted generated diagrams must not be able to restyle the application.
  FORBID_TAGS: ['style'],
  ADD_ATTR: [
    'd',
    'cx',
    'cy',
    'r',
    'rx',
    'ry',
    'x',
    'y',
    'x1',
    'x2',
    'y1',
    'y2',
    'width',
    'height',
    'viewBox',
    'fill',
    'stroke',
    'stroke-width',
    'stroke-linecap',
    'stroke-linejoin',
    'stroke-dasharray',
    'opacity',
    'transform',
    'dx',
    'dy',
    'text-anchor',
    'font-size',
    'font-family',
    'font-weight',
    'font-style',
    'text-decoration',
    'dominant-baseline',
    'alignment-baseline',
    'clip-path',
    'clip-rule',
    'fill-rule',
    'fill-opacity',
    'stroke-opacity',
    'marker-end',
    'marker-start',
    'marker-mid',
    'filter',
    'offset',
    'stdDeviation',
    'in',
    'in2',
    'mode',
    'result',
    'values',
    'keyTimes',
    'keySplines',
    'repeatCount',
    'begin',
    'dur',
    'attributeName',
    'from',
    'to',
    'gradientUnits',
    'gradientTransform',
    'xlink:href',
    'href',
    'style',
    'class',
    'id',
    'vector-effect',
    'shape-rendering',
    'text-rendering',
  ],
  // Allow sanitizing (rather than dropping) HTML content inside
  // <foreignObject> — mermaid renders flowchart labels there. Content is
  // still sanitized under normal HTML rules (scripts, on* handlers, etc.
  // are stripped), so this remains safe.
  HTML_INTEGRATION_POINTS: { 'annotation-xml': true, foreignobject: true },
};

/**
 * Browsers normalize backslashes in URLs, so classify a normalized reference
 * instead of matching only literal `https://`.
 */
function isExternalResourceReference(raw: string): boolean {
  const value = stripCharacters(normalizeResourceText(raw), true);
  if (!value || value.startsWith('#')) return false;
  if (/^(?:data|blob):/i.test(value)) return false;
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return true;
  return value.startsWith('//');
}

function srcsetHasExternalResource(value: string): boolean {
  return value.split(',').some((candidate) => {
    const url = candidate.trim().split(/\s+/)[0] ?? '';
    return isExternalResourceReference(url);
  });
}

const RESOURCE_URL_ATTRIBUTES = [
  'src',
  'href',
  'xlink:href',
  'srcset',
  'poster',
  'data',
  'action',
  'formaction',
  'background',
  'longdesc',
  'cite',
];

/**
 * Apply a restrictive resource policy to every element: external URLs are
 * removed from attributes that can trigger automatic loading. Ordinary
 * user-activated <a> links are kept distinct from resource sinks.
 */
function removeExternalResources(html: string): string {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');

  doc.querySelectorAll('style').forEach((element) => element.remove());
  for (const element of doc.body.querySelectorAll('*')) {
    const tagName = element.tagName.toLowerCase();
    for (const attribute of RESOURCE_URL_ATTRIBUTES) {
      if (tagName === 'a' && (attribute === 'href' || attribute === 'xlink:href')) continue;
      const value = element.getAttribute(attribute);
      if (value === null) continue;
      if (attribute === 'srcset' ? srcsetHasExternalResource(value) : isExternalResourceReference(value)) {
        element.removeAttribute(attribute);
      }
    }
    const style = element.getAttribute('style');
    if (style !== null) {
      const normalized = stripCharacters(normalizeResourceText(style), true);
      if (/url\(['"]?(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(normalized)) {
        element.removeAttribute('style');
      } else {
        const safeStyle = sanitizeInlineStyle(style);
        if (safeStyle) element.setAttribute('style', safeStyle);
        else element.removeAttribute('style');
      }
    }
  }

  return doc.body.innerHTML;
}

// Declarations that let generated content leave its box and cover the app.
const OVERLAY_PROPERTY = /^(?:position|z-index|top|right|bottom|left|inset(?:-[a-z-]+)?)$/;
// CSS functions that can fetch a resource (some accept a bare string as the URL).
const CSS_RESOURCE_FUNCTION = /(?:url|image|image-set|src|cross-fade|element)\s*\(/i;
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

/** Removes CSS comments. Returns null when a comment is left unterminated. */
function stripCssComments(css: string): string | null {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, ' ');
  return stripped.includes('/*') ? null : stripped;
}

/**
 * Keeps the declarations of a comment-free block except positioning ones.
 *
 * The block is split on every `;`, including ones a browser would read as part
 * of a string or bracket: a browser's declarations can only start where one of
 * these pieces starts, so dropping each piece that names a positioning
 * property removes every such declaration however the rest is tokenized.
 * Escapes could spell a property name differently, so they reject the block.
 */
function filterCssDeclarations(block: string): string[] | null {
  if (block.includes('\\')) return null;
  const kept: string[] = [];
  for (const piece of block.split(';')) {
    const property = /^\s*([\w-]+)\s*:/.exec(piece)?.[1];
    if (!property || OVERLAY_PROPERTY.test(property.toLowerCase())) continue;
    kept.push(piece.trim());
  }
  return kept;
}

function sanitizeInlineStyle(style: string): string | null {
  const withoutComments = stripCssComments(style);
  const declarations = withoutComments === null ? null : filterCssDeclarations(withoutComments);
  return declarations && declarations.length > 0 ? declarations.join('; ') : null;
}

/** True when strings close on their own line and brackets pair up, as a browser's CSS tokenizer needs. */
function isBalancedCssText(text: string): boolean {
  const closers: string[] = [];
  let quote: string | null = null;
  for (const char of text) {
    if (quote) {
      if (char === '\n' || char === '\r' || char === '\f') return false;
      if (char === quote) quote = null;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '(') {
      closers.push(')');
    } else if (char === '[') {
      closers.push(']');
    } else if (char === ')' || char === ']') {
      if (closers.pop() !== char) return false;
    }
  }
  return quote === null && closers.length === 0;
}

interface CssBlock {
  prelude: string;
  body: string;
}

/** Splits comment-free CSS into `prelude { body }` blocks by brace depth. Stray text is skipped. */
function splitCssBlocks(css: string): CssBlock[] {
  const blocks: CssBlock[] = [];
  let depth = 0;
  let start = 0;
  let open = -1;
  for (let i = 0; i < css.length; i++) {
    if (css[i] === '{') {
      if (depth === 0) open = i;
      depth++;
    } else if (css[i] === '}') {
      if (depth === 0) {
        start = i + 1;
        continue;
      }
      depth--;
      if (depth === 0) {
        blocks.push({ prelude: css.slice(start, open).trim(), body: css.slice(open + 1, i) });
        start = i + 1;
      }
    }
  }
  return blocks;
}

/** Declarations of one rule body, or null when the body nests rules, loads a resource, or is malformed. */
function sanitizeCssDeclarationBlock(body: string): string[] | null {
  if (/[{}<@]/.test(body) || CSS_RESOURCE_FUNCTION.test(body)) return null;
  const declarations = filterCssDeclarations(body);
  if (!declarations || declarations.length === 0) return null;
  return isBalancedCssText(declarations.join(';')) ? declarations : null;
}

// Type, class, id, attribute and pseudo-class selectors joined by descendant
// or child combinators. Sibling combinators are left out: they select
// elements next to the diagram rather than inside it.
const SCOPED_SELECTOR_BODY = /^(?:[\w\s.#>*:()-]|\[[\w-]+(?:[~|^$*]?=(?:"[\w\s-]*"|[\w-]+))?\])*$/;
const KEYFRAMES_PRELUDE = /^@keyframes\s+([a-z_][\w-]*)$/i;
const KEYFRAME_SELECTOR = /^(?:from|to|\d+(?:\.\d+)?%)(?:\s*,\s*(?:from|to|\d+(?:\.\d+)?%))*$/i;

function isSelectorScopedTo(selector: string, scope: string): boolean {
  if (!selector.startsWith(scope)) return false;
  const rest = selector.slice(scope.length);
  return !/^[\w-]/.test(rest) && SCOPED_SELECTOR_BODY.test(rest) && isBalancedCssText(rest);
}

/**
 * Reduces a diagram's stylesheet to what cannot affect anything outside the
 * element with the given id:
 *
 * - style rules whose every selector starts with `#id`, without nested rules;
 * - `@keyframes`, renamed to `id-name` (keyframe names are document-wide) with
 *   the kept rules' `animation` references renamed to match.
 *
 * Other at-rules (`@import`, `@font-face`, `@media`, …), resource-loading
 * functions, escapes and positioning declarations are dropped. The result is
 * rebuilt from the validated pieces, never copied from the input.
 */
function sanitizeScopedCss(css: string, id: string): string {
  const withoutComments = stripCssComments(css);
  if (withoutComments === null) return '';
  const scope = `#${id}`;
  const blocks = splitCssBlocks(withoutComments);
  const keyframeNames = new Set<string>();
  const keyframes: string[] = [];
  const rules: string[] = [];

  for (const block of blocks) {
    const name = KEYFRAMES_PRELUDE.exec(block.prelude)?.[1];
    if (!name) continue;
    const frames: string[] = [];
    let valid = true;
    for (const frame of splitCssBlocks(block.body)) {
      const declarations = KEYFRAME_SELECTOR.test(frame.prelude) ? sanitizeCssDeclarationBlock(frame.body) : null;
      if (!declarations) {
        valid = false;
        break;
      }
      frames.push(`${frame.prelude}{${declarations.join(';')}}`);
    }
    if (!valid || frames.length === 0) continue;
    keyframeNames.add(name);
    keyframes.push(`@keyframes ${id}-${name}{${frames.join('')}}`);
  }

  const renameAnimation = (declaration: string): string => {
    const match = /^(animation(?:-name)?\s*:)([\s\S]*)$/i.exec(declaration);
    if (!match) return declaration;
    const value = match[2].replace(/(?<![\w-])[a-z_][\w-]*/gi, (word: string): string =>
      keyframeNames.has(word) ? `${id}-${word}` : word,
    );
    return `${match[1]}${value}`;
  };

  for (const block of blocks) {
    if (block.prelude.startsWith('@')) continue;
    const selectors = block.prelude.split(',').map((selector) => selector.trim());
    if (!selectors.every((selector) => isSelectorScopedTo(selector, scope))) continue;
    const declarations = sanitizeCssDeclarationBlock(block.body);
    if (!declarations) continue;
    rules.push(`${selectors.join(',')}{${declarations.map(renameAnimation).join(';')}}`);
  }

  return [...keyframes, ...rules].join('\n');
}

/**
 * Sanitizes generated SVG. Every <style> is removed: its selectors apply to
 * the whole document, not just the SVG.
 *
 * Mermaid draws its diagrams with a stylesheet whose rules are all prefixed
 * with the diagram's id, so for Mermaid output only (`scopedStyleId`), that
 * stylesheet is put back after being reduced to the rules scoped to the id.
 */
function sanitizeSvg(svg: string, scopedStyleId?: string): string {
  const clean = removeExternalResources(svgSanitizer.sanitize(svg, SVG_SANITIZE_CONFIG));
  if (!scopedStyleId || !/^[\w-]+$/.test(scopedStyleId)) return clean;

  const source = new DOMParser().parseFromString(`<body>${svg}</body>`, 'text/html');
  const sourceCss = Array.from(source.body.querySelectorAll('svg style'), (style) => style.textContent).join('\n');
  const css = sanitizeScopedCss(sourceCss, scopedStyleId);
  if (!css) return clean;

  const doc = new DOMParser().parseFromString(`<body>${clean}</body>`, 'text/html');
  const root = doc.body.querySelector('svg');
  if (root?.id !== scopedStyleId) return clean;
  const style = doc.createElementNS(SVG_NAMESPACE, 'style');
  style.textContent = css;
  root.insertBefore(style, root.firstChild);
  return doc.body.innerHTML;
}

type SvgBackground = 'light' | 'dark' | 'transparent';

const SVG_BACKGROUND_COLORS: Record<SvgBackground, string> = {
  light: '#ffffff',
  dark: '#1e1e1e',
  transparent: 'transparent',
};

interface SvgDiagramProps {
  children: string;
  onEditSvg?: (svgSource: string) => void;
}

const SvgDiagram: React.FC<SvgDiagramProps> = ({ children, onEditSvg }) => {
  const [background, setBackground] = useState<SvgBackground>('transparent');

  const sanitized = useMemo(() => sanitizeSvg(children.trim()), [children]);

  const handleBackgroundChange = (_event: React.MouseEvent<HTMLElement>, value: SvgBackground | null): void => {
    if (value !== null) {
      setBackground(value);
    }
  };

  return (
    <Box sx={{ my: 2 }}>
      <Box sx={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 0.5, mb: 0.5 }}>
        <ToggleButtonGroup
          value={background}
          exclusive
          size="small"
          onChange={handleBackgroundChange}>
          <Tooltip title="Light background">
            <ToggleButton
              value="light"
              aria-label="Light background">
              <LightMode fontSize="small" />
            </ToggleButton>
          </Tooltip>
          <Tooltip title="Dark background">
            <ToggleButton
              value="dark"
              aria-label="Dark background">
              <DarkMode fontSize="small" />
            </ToggleButton>
          </Tooltip>
          <Tooltip title="Transparent background">
            <ToggleButton
              value="transparent"
              aria-label="Transparent background">
              <CheckBoxOutlineBlank fontSize="small" />
            </ToggleButton>
          </Tooltip>
        </ToggleButtonGroup>
        {onEditSvg && (
          <Tooltip title="Edit with AI">
            <IconButton
              size="small"
              aria-label="Edit SVG"
              onClick={(): void => onEditSvg(children.trim())}
              sx={{
                color: 'text.secondary',
                '&:hover': {
                  bgcolor: (theme) =>
                    theme.palette.mode === 'dark' ? 'rgba(255, 255, 255, 0.1)' : 'rgba(0, 0, 0, 0.05)',
                },
              }}>
              <Edit fontSize="small" />
            </IconButton>
          </Tooltip>
        )}
      </Box>
      <Box
        dangerouslySetInnerHTML={{ __html: sanitized }}
        sx={{
          display: 'flex',
          justifyContent: 'center',
          '& svg': {
            maxWidth: '100%',
            height: 'auto',
            backgroundColor: SVG_BACKGROUND_COLORS[background],
            borderRadius: 1,
          },
        }}
      />
    </Box>
  );
};

/**
 * A parsed code-fence marker (``` or ~~~).
 */
interface FenceMarker {
  char: '`' | '~';
  length: number;
  info: string;
}

function parseFenceMarker(trimmed: string): FenceMarker | null {
  const match = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
  if (!match) return null;
  const marker = match[1];
  return { char: marker[0] as '`' | '~', length: marker.length, info: match[2].trim() };
}

function isOpeningFence(marker: FenceMarker): boolean {
  // A backtick fence's info string must not contain a backtick (CommonMark).
  return marker.char === '~' || !marker.info.includes('`');
}

function isClosingFence(marker: FenceMarker, open: FenceMarker): boolean {
  return marker.char === open.char && marker.length >= open.length && marker.info === '';
}

/**
 * Escapes $ signs that appear to be currency markers (followed by a digit)
 * so remark-math doesn't misinterpret them as inline math delimiters.
 *
 * A `$` followed by a digit is ambiguous: `$5` is currency, but `$3\pi$` is
 * inline math that happens to start with a digit. To disambiguate, valid
 * inline math spans (and inline code spans) are located first and their `$`
 * signs are exempted from escaping. Only the remaining digit-leading `$`
 * signs are treated as currency.
 *
 * A `$` that is part of a $$ display-math delimiter or already escaped is left
 * alone, so display math like $$2x = 4$$ starting with a digit still renders.
 */
function escapeCurrencyInProse(text: string): string {
  // Matches inline code spans (`...`) and valid `$...$` inline math spans.
  // Inline math must open with a non-space/non-$ char and close with a
  // non-space/non-backslash char, mirroring remark-math's rules.
  const spanPattern =
    /(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)|(\${2,})(?!\$)[\s\S]*?(?<!\$)\2(?!\$)|\$(?![\s$])(?:\\.|[^\\$])*?(?<![\s\\])\$/g;
  const protectedIndexes = new Set<number>();

  let span: RegExpExecArray | null;
  while ((span = spanPattern.exec(text)) !== null) {
    const end = span.index + span[0].length;
    // `$5-$10`: a span that opens on `$<digit>` and whose closing `$` is also
    // followed by a digit is two prices, not maths. Leave both unprotected and
    // let the closing `$` open the next candidate span.
    const isInlineMath = span[0].startsWith('$') && !span[0].startsWith('$$');
    if (isInlineMath && /\d/.test(text[span.index + 1] ?? '') && /\d/.test(text[end] ?? '')) {
      spanPattern.lastIndex = end - 1;
      continue;
    }
    for (let i = span.index; i < end; i++) {
      protectedIndexes.add(i);
    }
  }

  let result = '';
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const isCurrencyDollar =
      char === '$' && text[i - 1] !== '$' && text[i - 1] !== '\\' && !protectedIndexes.has(i) && /\d/.test(text[i + 1]);
    result += isCurrencyDollar ? '\\$' : char;
  }
  return result;
}

/**
 * Support explicit LaTeX delimiters without guessing whether prose is math.
 * One replacement pass protects code and existing math, including multiline
 * spans, and never reprocesses the dollar-delimited math it generates.
 * Fenced code is handled separately by preprocessMarkdown.
 */
function normalizeLatexDelimiters(text: string): string {
  const spanPattern =
    /\\[\\`$]|(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)|(?<!\$)(\$+)(?!\$)(?:\\[\s\S]|[^\\])*?(?<!\$)\2(?!\$)|\\\(((?:\\[\s\S]|[^\\])*?)\\\)|\\\[((?:\\[\s\S]|[^\\])*?)\\\]/g;
  return text.replace(
    spanPattern,
    (
      match: string,
      _ticks: string | undefined,
      _dollars: string | undefined,
      inline: string | undefined,
      display: string | undefined,
      offset: number,
    ): string => {
      if (inline?.trim()) return `$${inline.trim()}$`;
      if (display?.trim()) {
        const end = offset + match.length;
        const lineEnd = text.indexOf('\n', end);
        const before = text.slice(text.lastIndexOf('\n', offset - 1) + 1, offset);
        const after = text.slice(end, lineEnd === -1 ? text.length : lineEnd);
        const expression = display.trim();
        // On its own line(s) `\[…\]` is unambiguous display maths.
        if (before.trim() === '' && after.trim() === '') return `\n$$\n${expression}\n$$\n`;
        // Mid-line it is usually a Markdown-escaped bracket (`array\[0\]`,
        // `\[1\]`); only treat it as maths when it follows a non-word
        // character and contains LaTeX syntax.
        if (/\w$/.test(before) || !/[\\^={}]/.test(expression)) return match;
        // A table row cannot hold a multi-line block, so keep it inline there.
        if (/^\s*\|/.test(before)) return `$${expression.replace(/\s*\n\s*/g, ' ')}$`;
        return `\n$$\n${expression}\n$$\n`;
      }
      return match;
    },
  );
}

/**
 * Preprocesses markdown before parsing:
 *
 * 1. Balances fenced code blocks (``` and ~~~) using CommonMark matching
 *    (same char, closing length >= opening length), so an unclosed fence
 *    can't swallow the rest of the message as a code block.
 * 2. Auto-closes a ```svg fence right after its </svg> tag so trailing
 *    markdown renders normally (searches the whole document for a real
 *    closing fence rather than a fixed window).
 * 3. Normalizes explicit LaTeX delimiters and escapes currency-style $ only
 *    outside code fences, inline code spans, and existing math.
 */
function preprocessMarkdown(content: string): string {
  const lines = content.split('\n');
  const result: string[] = [];
  const openFences: FenceMarker[] = [];
  const proseLines: string[] = [];
  let displayMathFenceLength = 0;

  const flushProse = (): void => {
    if (proseLines.length === 0) return;
    // Resolve currency before looking for math so prices cannot hide a later
    // explicit LaTeX delimiter inside an apparent dollar-delimited span.
    result.push(normalizeLatexDelimiters(escapeCurrencyInProse(proseLines.join('\n'))));
    proseLines.length = 0;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (openFences.length > 0) {
      const open = openFences[openFences.length - 1];
      const marker = parseFenceMarker(trimmed);

      if (marker && isClosingFence(marker, open)) {
        openFences.pop();
        result.push(line);
        continue;
      }

      const isSvgFence = open.char === '`' && open.info.toLowerCase() === 'svg';
      if (isSvgFence && trimmed.endsWith('</svg>')) {
        const hasCloseAhead = lines.slice(i + 1).some((l) => {
          const next = parseFenceMarker(l.trim());
          return next !== null && isClosingFence(next, open);
        });
        result.push(line);
        if (!hasCloseAhead) {
          result.push(open.char.repeat(open.length));
          openFences.pop();
        }
        continue;
      }

      result.push(line);
      continue;
    }

    if (displayMathFenceLength > 0) {
      result.push(line);
      const closingMathFence = /^\${2,}\s*$/.exec(trimmed);
      if (closingMathFence && trimmed.length >= displayMathFenceLength) displayMathFenceLength = 0;
      continue;
    }

    // Standalone indented code is literal too. Indentation in a continuing
    // paragraph/math span must not split the prose buffer.
    if (/^(?: {4}|\t)/.test(line) && (proseLines.length === 0 || proseLines[proseLines.length - 1].trim() === '')) {
      flushProse();
      result.push(line);
      continue;
    }

    const openingMathFence = /^(\${2,})([^$]*)$/.exec(trimmed);
    if (openingMathFence) {
      flushProse();
      displayMathFenceLength = openingMathFence[1].length;
      result.push(line);
      continue;
    }

    const marker = parseFenceMarker(trimmed);
    if (marker && isOpeningFence(marker)) {
      flushProse();
      openFences.push(marker);
      result.push(line);
      continue;
    }

    proseLines.push(line);
  }

  flushProse();

  while (openFences.length > 0) {
    const open = openFences.pop();
    if (open) {
      result.push(open.char.repeat(open.length));
    }
  }

  return result.join('\n');
}

/**
 * Ask for a new browsing context for external web URLs. Installed PWA behavior
 * varies by browser and platform; this does not guarantee a default-browser
 * handoff. Links to the current app shell and non-web links keep normal behavior.
 */
export function externalLinkProps(href: string | undefined): { target?: string; rel?: string } {
  if (typeof href !== 'string') return {};
  const value = href.trim();
  if (!/^(?:https?:)?\/\//i.test(value)) return {};
  try {
    const url = new URL(value, window.location.href);
    const normalizePath = (path: string): string => path.replace(/\/+$/, '') || '/';
    if (
      url.origin === window.location.origin &&
      normalizePath(url.pathname) === normalizePath(window.location.pathname)
    ) {
      return {};
    }
  } catch {
    return {};
  }
  return { target: '_blank', rel: 'noopener noreferrer' };
}

export const MarkdownAnchor: React.FC<React.ComponentPropsWithoutRef<'a'> & { node?: unknown }> = ({
  href,
  children,
  node: _node,
  ...props
}) => (
  <a
    href={href}
    {...externalLinkProps(href)}
    {...props}>
    {children}
  </a>
);

const MarkdownWithCode: React.FC<MarkdownProps> = memo(function MarkdownWithCode({
  children,
  fontSize = 16,
  disableMermaid = false,
  disableSvg = false,
  onEditSvg,
  onOpenMermaid,
}) {
  const theme = useTheme();
  const markdownComponents: Components = useMemo(
    () => ({
      p: ({ children }) => (
        <Typography
          variant="body2"
          sx={{ lineHeight: 1.6, mb: 1.25, fontSize: `${fontSize}px` }}
          component="p">
          {children}
        </Typography>
      ),
      h1: ({ children }) => (
        <Typography
          variant="h5"
          sx={{ fontWeight: 'bold', mt: 2, mb: 1, fontSize: `${fontSize * 1.5}px` }}>
          {children}
        </Typography>
      ),
      h2: ({ children }) => (
        <Typography
          variant="h6"
          sx={{ fontWeight: 'bold', mt: 1.5, mb: 1, fontSize: `${fontSize * 1.3}px` }}>
          {children}
        </Typography>
      ),
      h3: ({ children }) => (
        <Typography
          variant="subtitle1"
          sx={{ fontWeight: 'bold', mt: 1, mb: 0.5, fontSize: `${fontSize * 1.1}px` }}>
          {children}
        </Typography>
      ),
      li: ({ children }) => (
        <li style={{ marginBottom: '0.3em', lineHeight: 1.6, fontSize: `${fontSize}px` }}>
          <Typography
            variant="body2"
            component="span"
            sx={{ fontSize: 'inherit' }}>
            {children}
          </Typography>
        </li>
      ),

      a: MarkdownAnchor,

      pre({ children }: React.ComponentPropsWithoutRef<'pre'>): React.ReactElement {
        const codeElement = Children.only(children) as React.ReactElement<{
          className?: string;
          children?: React.ReactNode;
        }>;
        const className = codeElement.props.className ?? '';
        const match = /language-([\w+-]+)/.exec(className);
        const language = match ? match[1] : '';
        const codeString = codeText(codeElement.props.children).replace(/\n$/, '');

        if (language === 'mermaid' && !disableMermaid) {
          return (
            <MermaidDiagram
              key={codeString}
              onOpenMermaid={onOpenMermaid}>
              {codeString}
            </MermaidDiagram>
          );
        }
        if (language === 'svg' && !disableSvg) {
          return (
            <SvgDiagram
              key={codeString}
              onEditSvg={onEditSvg}>
              {codeString}
            </SvgDiagram>
          );
        }

        const darkSyntaxStyle: Record<string, CSSProperties> = {
          ...oneDark,
          comment: { ...oneDark.comment, color: '#7f8ea3' },
          'block-comment': { ...oneDark['block-comment'], color: '#7f8ea3' },
          prolog: { ...oneDark.prolog, color: '#7f8ea3' },
        };
        const lightSyntaxStyle = oneLight as Record<string, CSSProperties>;
        const syntaxStyle: Record<string, CSSProperties> =
          theme.palette.mode === 'dark' ? darkSyntaxStyle : lightSyntaxStyle;

        return (
          <Box
            sx={{
              position: 'relative',
              overflowX: 'auto',
              my: 1,
              fontSize: `${Math.max(12, fontSize - 2)}px`,
              borderRadius: 1,
              '&:hover .copy-button': { opacity: 1 },
            }}>
            <CopyButton text={codeString} />
            {language ? (
              <SyntaxHighlighter
                language={language}
                style={syntaxStyle}
                PreTag="div"
                customStyle={{
                  whiteSpace: 'pre',
                  padding: '1em',
                  margin: 0,
                  lineHeight: '1.4',
                }}
                wrapLongLines={false}>
                {codeString}
              </SyntaxHighlighter>
            ) : (
              <Box
                component="pre"
                sx={{
                  whiteSpace: 'pre',
                  overflowX: 'auto',
                  padding: '1em',
                  margin: 0,
                  lineHeight: '1.4',
                  fontFamily: 'monospace',
                  backgroundColor: theme.palette.mode === 'dark' ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.04)',
                }}>
                {codeString}
              </Box>
            )}
          </Box>
        );
      },

      table({ children: tableChildren }): React.ReactElement {
        return (
          <Box
            role="region"
            aria-label="Table"
            tabIndex={0}
            sx={{ maxWidth: '100%', overflowX: 'auto', my: 2 }}>
            <Box
              component="table"
              sx={{ borderCollapse: 'collapse', width: '100%', minWidth: 320 }}>
              {tableChildren}
            </Box>
          </Box>
        );
      },
      code({
        className,
        children,
        node: _node,
        ...props
      }: React.ComponentPropsWithoutRef<'code'> & { node?: unknown }): React.ReactElement {
        return (
          <code
            className={className}
            style={{
              backgroundColor: theme.palette.mode === 'dark' ? '#333' : alpha(theme.palette.primary.main, 0.08),
              color: theme.palette.mode === 'dark' ? '#e0e0e0' : theme.palette.primary.main,
              padding: '0.2em 0.4em',
              borderRadius: 4,
              fontSize: `${Math.max(12, fontSize - 2)}px`,
            }}
            {...props}>
            {children}
          </code>
        );
      },
    }),
    [fontSize, theme.palette.mode, theme.palette.primary.main, onEditSvg, onOpenMermaid, disableMermaid, disableSvg],
  );

  return (
    <Box
      sx={{
        minWidth: 0,
        overflowWrap: 'break-word',
        wordBreak: 'normal',
        '& th, & td': {
          px: 1.5,
          py: 1,
          textAlign: 'left',
          verticalAlign: 'top',
          borderBottom: 1,
          borderColor: 'divider',
        },
        '& th': {
          fontWeight: 600,
          bgcolor: (theme) => alpha(theme.palette.primary.main, theme.palette.mode === 'dark' ? 0.16 : 0.08),
        },
        '& tr:last-child td': { borderBottom: 0 },
      }}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex]}
        components={markdownComponents}>
        {preprocessMarkdown(children)}
      </ReactMarkdown>
    </Box>
  );
});

export default MarkdownWithCode;
