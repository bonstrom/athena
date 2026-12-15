import {
  buildMermaidInitializeConfig,
  getFlowchartDirection,
  normalizeMermaidConfig,
  setFlowchartDirection,
  SPACING_MAX,
  SPACING_MIN,
} from '../mermaidConfig';

describe('getFlowchartDirection', () => {
  it.each([
    ['graph TD\n  A --> B', 'TB'],
    ['graph TB\n  A --> B', 'TB'],
    ['flowchart LR\n  A --> B', 'LR'],
    ['flowchart RL;A-->B', 'RL'],
    ['  flowchart bt\n  A', 'BT'],
    ['graph\n  A --> B', 'TB'],
    ['flowchart', 'TB'],
  ])('reads %j as %s', (definition, direction) => {
    expect(getFlowchartDirection(definition)).toBe(direction);
  });

  it('skips frontmatter, comments, directives and blank lines', () => {
    const definition = [
      '---',
      'title: Login',
      'config:',
      '  look: handDrawn',
      '---',
      '',
      '%% a comment',
      '%%{init: {',
      '  "theme": "forest"',
      '}}%%',
      'flowchart RL',
      '  A --> B',
    ].join('\n');

    expect(getFlowchartDirection(definition)).toBe('RL');
  });

  it.each([
    'sequenceDiagram\n  A->>B: hi',
    'classDiagram\n  A <|-- B',
    'stateDiagram-v2\n  [*] --> A',
    'flowchart-elk TD\n  A --> B',
    'graphTD\n  A',
    '%% graph TD\nsequenceDiagram',
    '',
  ])('returns null for a definition that is not a flowchart: %j', (definition) => {
    expect(getFlowchartDirection(definition)).toBeNull();
  });
});

describe('setFlowchartDirection', () => {
  it('replaces the token in a graph header', () => {
    expect(setFlowchartDirection('graph TD\n  A --> B', 'LR')).toBe('graph LR\n  A --> B');
  });

  it('replaces the token in a flowchart header and keeps a trailing semicolon', () => {
    expect(setFlowchartDirection('flowchart LR;\n  A --> B', 'BT')).toBe('flowchart BT;\n  A --> B');
  });

  it('writes top-down as TD and keeps the spacing', () => {
    expect(setFlowchartDirection('flowchart   RL\n  A', 'TB')).toBe('flowchart   TD\n  A');
  });

  it('adds a token when the header has none', () => {
    expect(setFlowchartDirection('graph\n  A --> B', 'RL')).toBe('graph RL\n  A --> B');
    expect(setFlowchartDirection('flowchart', 'LR')).toBe('flowchart LR');
  });

  it('rewrites the header after frontmatter and an init directive, and nothing else', () => {
    const before = '---\ntitle: graph TD\n---\n%%{init: {"theme": "dark"}}%%\ngraph TD\n  A[graph TD] --> B';
    const after = '---\ntitle: graph TD\n---\n%%{init: {"theme": "dark"}}%%\ngraph LR\n  A[graph TD] --> B';

    expect(setFlowchartDirection(before, 'LR')).toBe(after);
  });

  it('leaves other diagram types untouched', () => {
    const sequence = 'sequenceDiagram\n  A->>B: graph TD';
    expect(setFlowchartDirection(sequence, 'LR')).toBe(sequence);
  });
});

describe('normalizeMermaidConfig', () => {
  it('keeps only managed options with valid values', () => {
    expect(
      normalizeMermaidConfig({
        look: 'handDrawn',
        layout: 'dagre',
        background: 'light',
        theme: 'forest',
        securityLevel: 'strict',
        startOnLoad: true,
        flowchart: { curve: 'linear', nodeSpacing: 80, rankSpacing: 30, htmlLabels: false },
      }),
    ).toEqual({
      look: 'handDrawn',
      layout: 'dagre',
      background: 'light',
      theme: 'forest',
      flowchart: { curve: 'linear', nodeSpacing: 80, rankSpacing: 30 },
    });
  });

  it('drops invalid values and clamps spacing', () => {
    expect(
      normalizeMermaidConfig({
        look: 'sketchy',
        layout: 'elk.stress',
        background: 'transparent',
        theme: 'null',
        flowchart: { curve: 'zigzag', nodeSpacing: 9999, rankSpacing: -5 },
      }),
    ).toEqual({ flowchart: { nodeSpacing: SPACING_MAX, rankSpacing: SPACING_MIN } });
  });

  it('returns undefined when nothing is left', () => {
    expect(normalizeMermaidConfig({})).toBeUndefined();
    expect(normalizeMermaidConfig({ flowchart: {} })).toBeUndefined();
    expect(normalizeMermaidConfig({ securityLevel: 'loose' })).toBeUndefined();
    expect(normalizeMermaidConfig(null)).toBeUndefined();
    expect(normalizeMermaidConfig('dark')).toBeUndefined();
  });
});

describe('buildMermaidInitializeConfig', () => {
  it('gives a diagram without config exactly the base config', () => {
    expect(buildMermaidInitializeConfig('light')).toEqual({
      startOnLoad: false,
      theme: 'default',
      look: 'classic',
      layout: 'elk',
      securityLevel: 'loose',
    });
    expect(buildMermaidInitializeConfig('dark', {})).toEqual({
      startOnLoad: false,
      theme: 'dark',
      look: 'classic',
      layout: 'elk',
      securityLevel: 'loose',
    });
  });

  it('spells out every managed option when a config is set', () => {
    expect(buildMermaidInitializeConfig('dark', { flowchart: { nodeSpacing: 90 } })).toEqual({
      startOnLoad: false,
      theme: 'dark',
      securityLevel: 'loose',
      look: 'classic',
      layout: 'elk',
      flowchart: { curve: 'basis', nodeSpacing: 90, rankSpacing: 50 },
    });
  });

  it('uses the chosen layout engine', () => {
    expect(buildMermaidInitializeConfig('light', { layout: 'dagre' })).toMatchObject({ layout: 'dagre' });
    expect(buildMermaidInitializeConfig('light', { layout: 'elk' })).toMatchObject({ layout: 'elk' });
  });

  it('picks the automatic theme from a chosen background, not the app mode', () => {
    expect(buildMermaidInitializeConfig('dark', { background: 'light' })).toMatchObject({ theme: 'default' });
    expect(buildMermaidInitializeConfig('light', { background: 'dark' })).toMatchObject({ theme: 'dark' });
    expect(buildMermaidInitializeConfig('dark', { background: 'light', theme: 'forest' })).toMatchObject({
      theme: 'forest',
    });
  });

  it('never passes the background to Mermaid', () => {
    expect(buildMermaidInitializeConfig('dark', { background: 'light' })).not.toHaveProperty('background');
  });

  it('never takes startOnLoad or securityLevel from the config', () => {
    const hostile = JSON.parse('{"theme":"neo","securityLevel":"antiscript","startOnLoad":true}') as Parameters<
      typeof buildMermaidInitializeConfig
    >[1];

    expect(buildMermaidInitializeConfig('light', hostile)).toMatchObject({
      startOnLoad: false,
      securityLevel: 'loose',
      theme: 'neo',
    });
  });
});
