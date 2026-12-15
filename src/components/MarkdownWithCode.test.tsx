import React from 'react';
import { act, render, screen, waitFor, fireEvent } from '@testing-library/react';
import { readFileSync } from 'fs';
import { join } from 'path';

const mockMermaidRender = jest
  .fn<Promise<{ svg: string }>, [string, string]>()
  .mockResolvedValue({ svg: '<svg></svg>' });
const mockMermaidInitialize = jest.fn();

jest.mock('mermaid', () => {
  const mermaidModule = {
    initialize: mockMermaidInitialize,
    render: mockMermaidRender,
  };
  return {
    __esModule: true,
    default: mermaidModule,
  };
});

jest.mock('react-markdown', () => ({
  __esModule: true,
  default: ({
    children = '',
    components,
  }: {
    children?: string;
    components?: {
      pre?: (props: { children?: React.ReactNode }) => React.ReactElement;
      a?: React.ComponentType<React.ComponentPropsWithoutRef<'a'> & { node?: unknown }>;
    };
  }): React.ReactElement => {
    const preRenderer = components?.pre;
    const segments = children.split(/(```[\s\S]*?```)/g).filter((segment) => segment.length > 0);

    return (
      <div data-testid="markdown-root">
        {segments.map((segment, index) => {
          const match = /^```([\w+-]+)?\n([\s\S]*?)```$/s.exec(segment);
          if (!match || !preRenderer) {
            const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(segment);
            if (link) {
              const Anchor = components?.a ?? 'a';
              return (
                <Anchor
                  key={`link-${String(index)}`}
                  href={link[2]}>
                  {link[1]}
                </Anchor>
              );
            }
            return <span key={`text-${String(index)}`}>{segment}</span>;
          }

          const language = match[1];
          const codeElement = <code className={language ? `language-${language}` : undefined}>{match[2]}</code>;
          return <span key={`code-${String(index)}`}>{preRenderer({ children: codeElement })}</span>;
        })}
      </div>
    );
  },
}));

jest.mock('remark-gfm', () => jest.fn());

jest.mock('../store/AuthStore', () => ({
  useAuthStore: jest.fn((selector?: (state: { themeMode: string }) => string) => {
    const state = { themeMode: 'dark' as const };
    return selector ? selector(state) : state;
  }),
}));

const {
  default: MarkdownWithCode,
  MarkdownAnchor,
  MermaidDiagram,
  externalLinkProps,
} = jest.requireActual<typeof import('./MarkdownWithCode')>('./MarkdownWithCode');

describe('MarkdownWithCode', () => {
  beforeEach(() => {
    Object.assign(navigator, {
      clipboard: {
        writeText: jest.fn(() => Promise.resolve()),
      },
    });
    jest
      .requireMock<{ useAuthStore: jest.Mock }>('../store/AuthStore')
      .useAuthStore.mockImplementation((selector?: (state: { themeMode: string }) => string) => {
        const state = { themeMode: 'dark' as const };
        return selector ? selector(state) : state;
      });
    mockMermaidRender.mockResolvedValue({ svg: '<svg></svg>' });
    mockMermaidInitialize.mockClear();
    mockMermaidRender.mockClear();
  });

  it('renders markdown content container', () => {
    render(<MarkdownWithCode># Hello markdown</MarkdownWithCode>);

    expect(screen.getByTestId('markdown-root')).toHaveTextContent('# Hello markdown');
  });

  it('renders syntax highlighter for fenced code blocks', () => {
    render(<MarkdownWithCode>{'```javascript\nconst x = 1;\n```'}</MarkdownWithCode>);

    expect(screen.getByTestId('syntax-highlighter')).toBeInTheDocument();
    expect(screen.getByTestId('syntax-highlighter')).toHaveTextContent('const x = 1;');
  });

  it('passes the detected language to the syntax highlighter', () => {
    render(<MarkdownWithCode>{'```python\nprint("hello")\n```'}</MarkdownWithCode>);

    expect(screen.getByTestId('syntax-highlighter')).toHaveAttribute('data-language', 'python');
  });

  it('passes hyphenated language names to the syntax highlighter intact', () => {
    render(<MarkdownWithCode>{'```objective-c\n[self doThing];\n```'}</MarkdownWithCode>);

    expect(screen.getByTestId('syntax-highlighter')).toHaveAttribute('data-language', 'objective-c');
  });

  it('renders a copy button for language-less code blocks', () => {
    render(<MarkdownWithCode>{'```\nplain text block\n```'}</MarkdownWithCode>);

    expect(screen.getByRole('button', { name: 'Copy code to clipboard' })).toBeInTheDocument();
    expect(screen.getByText('plain text block')).toBeInTheDocument();
  });

  it('renders multiple code blocks in one message', () => {
    render(<MarkdownWithCode>{'```javascript\nconst a = 1;\n```\n```python\nprint("b")\n```'}</MarkdownWithCode>);

    expect(screen.getAllByTestId('syntax-highlighter')).toHaveLength(2);
  });

  it('handles empty markdown content', () => {
    render(<MarkdownWithCode>{''}</MarkdownWithCode>);

    expect(screen.getByTestId('markdown-root')).toBeInTheDocument();
  });

  it('accepts a custom font size prop', () => {
    render(<MarkdownWithCode fontSize={16}>Test</MarkdownWithCode>);

    expect(screen.getByTestId('markdown-root')).toHaveTextContent('Test');
  });
});

describe('MarkdownWithCode — mermaid', () => {
  let useAuthStoreMock: jest.Mock;

  beforeEach(() => {
    useAuthStoreMock = jest.requireMock<{ useAuthStore: jest.Mock }>('../store/AuthStore').useAuthStore;
    useAuthStoreMock.mockImplementation((selector?: (state: { themeMode: string }) => string) => {
      const state = { themeMode: 'dark' as const };
      return selector ? selector(state) : state;
    });
    mockMermaidRender.mockResolvedValue({ svg: '<svg></svg>' });
    mockMermaidInitialize.mockClear();
    mockMermaidRender.mockClear();
  });

  it('shows no "Open in Mermaid viewer" button without the callback', async () => {
    mockMermaidRender.mockResolvedValue({ svg: '<svg data-testid="mermaid-svg"></svg>' });

    render(<MarkdownWithCode>{'```mermaid\ngraph TD\n    A --> B\n```'}</MarkdownWithCode>);

    expect(await screen.findByTestId('mermaid-svg')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open in Mermaid viewer' })).not.toBeInTheDocument();
  });

  it('opens a chat diagram in the Mermaid viewer with its definition', async () => {
    mockMermaidRender.mockResolvedValue({ svg: '<svg data-testid="mermaid-svg"></svg>' });
    const onOpenMermaid = jest.fn<undefined, [string]>();

    render(
      <MarkdownWithCode onOpenMermaid={onOpenMermaid}>
        {'Intro\n\n```mermaid\ngraph TD\n    A --> B\n```\n\n```svg\n<svg></svg>\n```'}
      </MarkdownWithCode>,
    );
    expect(await screen.findByTestId('mermaid-svg')).toBeInTheDocument();

    const buttons = screen.getAllByRole('button', { name: 'Open in Mermaid viewer' });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]);

    expect(onOpenMermaid).toHaveBeenCalledWith('graph TD\n    A --> B');
  });

  it('keeps the "Open in Mermaid viewer" button when the diagram fails to render', async () => {
    mockMermaidRender.mockRejectedValue(new Error('Parse error'));
    const onOpenMermaid = jest.fn<undefined, [string]>();

    render(<MarkdownWithCode onOpenMermaid={onOpenMermaid}>{'```mermaid\ngraph TD\n    A -->\n```'}</MarkdownWithCode>);
    expect(await screen.findByText('Parse error')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Open in Mermaid viewer' }));
    expect(onOpenMermaid).toHaveBeenCalledWith('graph TD\n    A -->');
  });

  describe('per-diagram config', () => {
    const chatConfig = { startOnLoad: false, theme: 'dark', look: 'classic', layout: 'elk', securityLevel: 'loose' };

    it('passes the base config, unchanged, for chat diagrams', async () => {
      render(<MarkdownWithCode>{'```mermaid\ngraph TD\n    A --> B\n```'}</MarkdownWithCode>);

      await waitFor(() => {
        expect(mockMermaidRender).toHaveBeenCalled();
      });
      expect(mockMermaidInitialize).toHaveBeenCalledWith(chatConfig);
    });

    it('merges a diagram config into initialize', async () => {
      render(
        <MermaidDiagram
          config={{ look: 'handDrawn', theme: 'forest', flowchart: { curve: 'linear', rankSpacing: 90 } }}>
          {'graph TD\n  A --> B'}
        </MermaidDiagram>,
      );

      await waitFor(() => {
        expect(mockMermaidRender).toHaveBeenCalled();
      });
      expect(mockMermaidInitialize).toHaveBeenLastCalledWith({
        startOnLoad: false,
        securityLevel: 'loose',
        theme: 'forest',
        layout: 'elk',
        look: 'handDrawn',
        flowchart: { curve: 'linear', nodeSpacing: 50, rankSpacing: 90 },
      });
    });

    it('never takes securityLevel or startOnLoad from a config', async () => {
      const hostile = JSON.parse('{"securityLevel":"antiscript","startOnLoad":true,"look":"neo"}') as NonNullable<
        React.ComponentProps<typeof MermaidDiagram>['config']
      >;
      render(<MermaidDiagram config={hostile}>{'graph TD\n  A --> B'}</MermaidDiagram>);

      await waitFor(() => {
        expect(mockMermaidRender).toHaveBeenCalled();
      });
      expect(mockMermaidInitialize).toHaveBeenLastCalledWith(
        expect.objectContaining({ startOnLoad: false, securityLevel: 'loose', look: 'neo' }),
      );
    });

    it('does not leak viewer settings into a chat diagram rendered afterwards', async () => {
      const viewer = render(
        <MermaidDiagram config={{ look: 'handDrawn', theme: 'forest', flowchart: { nodeSpacing: 120 } }}>
          {'graph TD\n  Viewer'}
        </MermaidDiagram>,
      );
      await waitFor(() => {
        expect(mockMermaidRender).toHaveBeenCalledWith(expect.any(String), 'graph TD\n  Viewer');
      });
      viewer.unmount();

      render(<MarkdownWithCode>{'```mermaid\ngraph TD\n    Chat\n```'}</MarkdownWithCode>);

      await waitFor(() => {
        expect(mockMermaidRender).toHaveBeenCalledWith(expect.any(String), 'graph TD\n    Chat');
      });
      expect(mockMermaidInitialize).toHaveBeenLastCalledWith(chatConfig);
    });

    it('does not re-render for an equal config object, and does for a changed one', async () => {
      const { rerender } = render(
        <MermaidDiagram config={{ theme: 'neutral', flowchart: { curve: 'step' } }}>{'graph TD\n  A'}</MermaidDiagram>,
      );
      await waitFor(() => {
        expect(mockMermaidRender).toHaveBeenCalledTimes(1);
      });

      rerender(
        <MermaidDiagram config={{ theme: 'neutral', flowchart: { curve: 'step' } }}>{'graph TD\n  A'}</MermaidDiagram>,
      );
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 400));
      });
      expect(mockMermaidRender).toHaveBeenCalledTimes(1);

      rerender(
        <MermaidDiagram config={{ theme: 'neutral', flowchart: { curve: 'linear' } }}>
          {'graph TD\n  A'}
        </MermaidDiagram>,
      );
      await waitFor(() => {
        expect(mockMermaidRender).toHaveBeenCalledTimes(2);
      });
      expect(mockMermaidInitialize).toHaveBeenLastCalledWith(
        expect.objectContaining({ flowchart: { curve: 'linear', nodeSpacing: 50, rankSpacing: 50 } }),
      );
    });
  });

  it('renders mermaid diagram for mermaid code blocks', async () => {
    mockMermaidRender.mockResolvedValue({ svg: '<svg data-testid="mermaid-svg"></svg>' });

    render(<MarkdownWithCode>{'```mermaid\ngraph TD\n    A --> B\n```'}</MarkdownWithCode>);

    await waitFor(() => {
      expect(screen.getByTestId('mermaid-svg')).toBeInTheDocument();
    });
  });

  it('sanitizes mermaid SVG output before injecting it', async () => {
    mockMermaidRender.mockResolvedValue({
      svg: '<svg data-testid="mermaid-svg"><script>alert("xss")</script><text>hi</text></svg>',
    });

    const { container } = render(<MarkdownWithCode>{'```mermaid\ngraph TD\n    A --> B\n```'}</MarkdownWithCode>);

    await waitFor(() => {
      expect(screen.getByTestId('mermaid-svg')).toBeInTheDocument();
    });

    expect(container.innerHTML).not.toContain('<script>');
    expect(container.innerHTML).not.toContain('alert');
  });

  it('preserves mermaid HTML labels inside foreignObject while sanitizing', async () => {
    mockMermaidRender.mockResolvedValue({
      svg: '<svg data-testid="mermaid-svg"><foreignObject><div><span class="nodeLabel">Node A</span><img src="x" onerror="alert(1)"/></div></foreignObject></svg>',
    });

    const { container } = render(<MarkdownWithCode>{'```mermaid\ngraph TD\n    A --> B\n```'}</MarkdownWithCode>);

    await waitFor(() => {
      expect(screen.getByTestId('mermaid-svg')).toBeInTheDocument();
    });

    expect(container.innerHTML).toContain('Node A');
    expect(container.innerHTML).not.toContain('onerror');
  });

  it('REN-02 blocks unapproved external resources in Mermaid output', async (): Promise<void> => {
    mockMermaidRender.mockResolvedValue({
      svg: '<svg data-testid="external-mermaid"><foreignObject><img src="https://render-review.invalid/mermaid.png"/></foreignObject></svg>',
    });
    const { container } = render(
      <MarkdownWithCode>{'```mermaid\nflowchart TD\n A["external image"]\n```'}</MarkdownWithCode>,
    );

    expect(await screen.findByTestId('external-mermaid')).toBeInTheDocument();
    expect(container.innerHTML).not.toContain('https://render-review.invalid/');
  });

  it('REN-02 rejects resource-capable Mermaid definitions before render', async (): Promise<void> => {
    render(
      <MarkdownWithCode>
        {'```mermaid\nflowchart TD\n A["<img src=\'https://render-review.invalid/tracker.png\'>"]\n```'}
      </MarkdownWithCode>,
    );

    expect(await screen.findByText('External resources are not allowed in diagrams.')).toBeInTheDocument();
    expect(mockMermaidRender).not.toHaveBeenCalled();
  });

  it('REN-02 decodes entity-obfuscated image inputs before Mermaid renders', async (): Promise<void> => {
    render(
      <MarkdownWithCode>
        {
          "```mermaid\nflowchart TD\n A[\"<input type='image' src='https:&sol;&sol;render-review.invalid/tracker.png'>\"]\n```"
        }
      </MarkdownWithCode>,
    );

    expect(await screen.findByText('External resources are not allowed in diagrams.')).toBeInTheDocument();
    expect(mockMermaidRender).not.toHaveBeenCalled();
  });

  it('calls mermaid render with diagram content', async () => {
    render(<MarkdownWithCode>{'```mermaid\nflowchart LR\n    X --> Y\n```'}</MarkdownWithCode>);

    await waitFor(() => {
      expect(mockMermaidRender).toHaveBeenCalledWith(expect.stringContaining('mermaid-'), 'flowchart LR\n    X --> Y');
    });
  });

  it('does not render syntax highlighter for mermaid blocks', () => {
    render(<MarkdownWithCode>{'```mermaid\ngraph TD\n    A --> B\n```'}</MarkdownWithCode>);

    expect(screen.queryByTestId('syntax-highlighter')).not.toBeInTheDocument();
  });

  it('renders syntax highlighter for non-mermaid code blocks', () => {
    render(<MarkdownWithCode>{'```javascript\nconst x = 1;\n```'}</MarkdownWithCode>);

    expect(screen.getByTestId('syntax-highlighter')).toBeInTheDocument();
  });

  it('shows error when mermaid diagram is invalid', async () => {
    mockMermaidRender.mockRejectedValueOnce(new Error('Parse error: expected valid mermaid syntax'));

    render(<MarkdownWithCode>{'```mermaid\ninvalidsyntax!!!!\n```'}</MarkdownWithCode>);

    await waitFor(() => {
      expect(screen.getByText(/Parse error/)).toBeInTheDocument();
    });
  });

  it('REN-03 removes temporary Mermaid DOM after a rejected render and unmount', async (): Promise<void> => {
    const temporary = document.createElement('div');
    temporary.setAttribute('data-render-review-orphan', 'true');
    mockMermaidRender.mockImplementationOnce((id: string): Promise<{ svg: string }> => {
      temporary.id = `d${id}`;
      temporary.innerHTML = '<svg><text>Unowned error diagram</text></svg>';
      document.body.appendChild(temporary);
      return Promise.reject(new Error('Parse error: invalid diagram'));
    });
    const { unmount } = render(<MarkdownWithCode>{'```mermaid\nflowchart TD\n A[\n```'}</MarkdownWithCode>);

    try {
      expect(await screen.findByText('Parse error: invalid diagram')).toBeInTheDocument();
      unmount();

      expect(document.querySelector('[data-render-review-orphan]')).toBeNull();
    } finally {
      temporary.remove();
    }
  });

  it('REN-control ignores a stale Mermaid result after the source changes', async (): Promise<void> => {
    let resolveOld!: (result: { svg: string }) => void;
    const oldRender = new Promise<{ svg: string }>((resolve) => {
      resolveOld = resolve;
    });
    mockMermaidRender
      .mockReturnValueOnce(oldRender)
      .mockResolvedValueOnce({ svg: '<svg data-testid="current-diagram"></svg>' });
    const { rerender } = render(<MarkdownWithCode>{'```mermaid\nflowchart TD\n A --> B\n```'}</MarkdownWithCode>);
    await waitFor(() => {
      expect(mockMermaidRender).toHaveBeenCalledTimes(1);
    });

    rerender(<MarkdownWithCode>{'```mermaid\nflowchart TD\n C --> D\n```'}</MarkdownWithCode>);
    expect(await screen.findByTestId('current-diagram')).toBeInTheDocument();
    await act(async (): Promise<void> => {
      resolveOld({ svg: '<svg data-testid="stale-diagram"></svg>' });
      await oldRender;
    });

    expect(screen.queryByTestId('stale-diagram')).not.toBeInTheDocument();
    expect(screen.getByTestId('current-diagram')).toBeInTheDocument();
  });

  it('initializes mermaid with light theme', async () => {
    useAuthStoreMock.mockImplementation((selector?: (state: { themeMode: string }) => string) => {
      const state = { themeMode: 'light' as const };
      return selector ? selector(state) : state;
    });

    render(<MarkdownWithCode>{'```mermaid\ngraph TD\n    A --> B\n```'}</MarkdownWithCode>);

    await waitFor(() =>
      expect(mockMermaidInitialize).toHaveBeenCalledWith(expect.objectContaining({ theme: 'default' })),
    );
  });

  it('initializes mermaid with dark theme on mount', async () => {
    render(<MarkdownWithCode>{'```mermaid\ngraph TD\n    A --> B\n```'}</MarkdownWithCode>);

    await waitFor(() =>
      expect(mockMermaidInitialize).toHaveBeenCalledWith(
        expect.objectContaining({ theme: 'dark', startOnLoad: false, securityLevel: 'loose' }),
      ),
    );
  });

  it('auto-closes unclosed SVG code fence so following markdown is not swallowed', () => {
    const content = `Some text before.

\`\`\`svg
<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg"><circle cx="50" cy="50" r="40" fill="blue" /></svg>

---

## This heading should be formatted

Normal paragraph text after.`;

    render(<MarkdownWithCode>{content}</MarkdownWithCode>);

    expect(screen.getByText('Some text before.')).toBeInTheDocument();
    expect(screen.getByTestId('markdown-root')).toBeInTheDocument();
  });

  it('uses overflowWrap instead of deprecated wordBreak: break-word on the wrapper', () => {
    const { container } = render(<MarkdownWithCode>0.00001 per translation via an API</MarkdownWithCode>);

    const wrapper = container.firstChild as HTMLElement;
    expect(wrapper).toBeInTheDocument();

    const styleTags = document.querySelectorAll('style');
    let combinedCSS = '';
    styleTags.forEach((tag) => {
      combinedCSS += tag.textContent;
    });

    expect(combinedCSS).not.toContain('word-break:break-word');
  });

  it('renders text with dollar amounts without confusing them as math', () => {
    render(<MarkdownWithCode>{'$0.00001 per translation via an API'}</MarkdownWithCode>);
    const root = screen.getByTestId('markdown-root');
    expect(root).toBeInTheDocument();
    expect(root.textContent).toContain('0.00001');
    expect(root.textContent).toContain('per translation');
  });

  it('renders intentional inline math normally', () => {
    render(<MarkdownWithCode>{'$E = mc^2$'}</MarkdownWithCode>);
    const root = screen.getByTestId('markdown-root');
    expect(root).toBeInTheDocument();
    expect(root.textContent).not.toMatch(/\\\$/);
  });

  it('preserves LaTeX commands in math mode', () => {
    render(<MarkdownWithCode>{'$\\frac{1}{2}$'}</MarkdownWithCode>);
    const root = screen.getByTestId('markdown-root');
    expect(root).toBeInTheDocument();
    expect(root.textContent).not.toMatch(/\\\$/);
  });

  it('preserves inline math that starts with a digit', () => {
    render(<MarkdownWithCode>{'$2x + 3y = 5$'}</MarkdownWithCode>);
    const root = screen.getByTestId('markdown-root');
    expect(root).toBeInTheDocument();
    expect(root.textContent).not.toMatch(/\\\$/);
  });

  it('preserves $$ display math delimiters when the equation starts with a digit', () => {
    render(<MarkdownWithCode>{'$$2(x_2 - x_1)h + 2(y_2 - y_1)k = x_2^2 + y_2^2$$'}</MarkdownWithCode>);
    const root = screen.getByTestId('markdown-root');
    expect(root).toBeInTheDocument();
    expect(root.textContent).not.toMatch(/\\\$/);
    expect(root.textContent).toContain('$$2(x_2 - x_1)h');
  });

  it('escapes standalone currency dollar signs still', () => {
    render(<MarkdownWithCode>{'It costs $5 and $10.50'}</MarkdownWithCode>);
    const root = screen.getByTestId('markdown-root');
    expect(root).toBeInTheDocument();
    expect(root.textContent).toContain('\\$5');
    expect(root.textContent).toContain('\\$10.50');
  });

  it('does not duplicate closing fence when SVG block is properly closed', () => {
    const content = `\`\`\`svg
<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg"><circle cx="50" cy="50" r="40" fill="blue" /></svg>
\`\`\`

Some text after.`;

    render(<MarkdownWithCode>{content}</MarkdownWithCode>);

    expect(screen.getByText('Some text after.')).toBeInTheDocument();
  });

  it('sanitizes SVG content to strip script tags', async () => {
    const { container } = render(
      <MarkdownWithCode>{'```svg\n<svg><script>alert("xss")</script></svg>\n```'}</MarkdownWithCode>,
    );

    await waitFor(() => {
      const svgContainer = container.querySelector('[class*="MuiBox-root"]');
      expect(svgContainer).toBeInTheDocument();
    });

    const innerHTML = container.innerHTML;
    expect(innerHTML).not.toContain('<script>');
    expect(innerHTML).not.toContain('alert');
  });

  it('sanitizes SVG content to strip onload event handlers', async () => {
    const { container } = render(
      <MarkdownWithCode>
        {'```svg\n<svg onload="alert(1)"><circle cx="50" cy="50" r="40" fill="red"/></svg>\n```'}
      </MarkdownWithCode>,
    );

    await waitFor(() => {
      const svgContainer = container.querySelector('[class*="MuiBox-root"]');
      expect(svgContainer).toBeInTheDocument();
    });

    const innerHTML = container.innerHTML;
    expect(innerHTML).not.toContain('onload');
  });

  it('REN-01 does not insert document-wide CSS from an untrusted SVG fence', (): void => {
    const { container } = render(
      <MarkdownWithCode>
        {'```svg\n<svg><style>body { display: none; }</style><rect width="10" height="10"/></svg>\n```'}
      </MarkdownWithCode>,
    );

    expect(container.querySelector('svg style')?.textContent ?? '').not.toContain('body');
  });

  it.each([
    ['SVG image', '<svg data-testid="resource-svg"><image href="https://render-review.invalid/pixel.svg"/></svg>'],
    [
      'HTML image in foreignObject',
      '<svg data-testid="resource-svg"><foreignObject><img src="https://render-review.invalid/pixel.png"/></foreignObject></svg>',
    ],
    [
      'srcset image',
      '<svg data-testid="resource-svg"><foreignObject><img srcset="https://render-review.invalid/tracker.png 1x"/></foreignObject></svg>',
    ],
    [
      'image input',
      '<svg data-testid="resource-svg"><foreignObject><input type="image" src="https://render-review.invalid/input.png"/></foreignObject></svg>',
    ],
    ['feImage', '<svg data-testid="resource-svg"><feImage href="https://render-review.invalid/feimage.png"/></svg>'],
    [
      'CSS import',
      '<svg data-testid="resource-svg"><style>@import url("https://render-review.invalid/style.css");</style></svg>',
    ],
  ])('REN-02 blocks an unapproved external resource in %s', (_kind: string, svg: string): void => {
    const { container } = render(<MarkdownWithCode>{'```svg\n' + svg + '\n```'}</MarkdownWithCode>);

    expect(screen.getByTestId('resource-svg')).toBeInTheDocument();
    expect(container.innerHTML).not.toContain('https://render-review.invalid/');
  });

  it.each([
    ['backslash', '<svg data-testid="resource-svg"><image href="https:\\\\render-review.invalid\\\\pixel.svg"/></svg>'],
    ['entity', '<svg data-testid="resource-svg"><image href="https:&sol;&sol;render-review.invalid/pixel.svg"/></svg>'],
    ['embedded tab', '<svg data-testid="resource-svg"><image href="https:\t//render-review.invalid/pixel.svg"/></svg>'],
  ])('REN-02 blocks a %s-normalized external SVG image URL', (_kind: string, svg: string): void => {
    const { container } = render(<MarkdownWithCode>{'```svg\n' + svg + '\n```'}</MarkdownWithCode>);

    expect(screen.getByTestId('resource-svg')).toBeInTheDocument();
    expect(container.innerHTML).not.toContain('render-review.invalid');
  });

  it('REN-control strips JavaScript SVG links and SMIL href retargeting', (): void => {
    const { container } = render(
      <MarkdownWithCode>
        {
          '```svg\n<svg><a href="javascript:alert(1)"><text>open</text><animate attributeName="href" values="javascript:alert(1)"/></a></svg>\n```'
        }
      </MarkdownWithCode>,
    );

    expect(container.querySelector('svg a')?.getAttribute('href')).toBeNull();
    expect(container.querySelector('svg animate')?.getAttribute('attributeName') ?? null).toBeNull();
  });

  it('renders an Edit button and calls onEditSvg with the SVG source', () => {
    const onEditSvg = jest.fn();

    render(<MarkdownWithCode onEditSvg={onEditSvg}>{'```svg\n<svg><circle r="40" /></svg>\n```'}</MarkdownWithCode>);

    const button = screen.getByRole('button', { name: 'Edit SVG' });
    expect(button).toBeInTheDocument();
    fireEvent.click(button);

    expect(onEditSvg).toHaveBeenCalledWith('<svg><circle r="40" /></svg>');
  });

  it('does not render an Edit button when onEditSvg is not provided', () => {
    render(<MarkdownWithCode>{'```svg\n<svg><circle r="40" /></svg>\n```'}</MarkdownWithCode>);

    expect(screen.queryByRole('button', { name: 'Edit SVG' })).not.toBeInTheDocument();
  });

  describe('links', () => {
    it.each([
      ['https://example.com/page'],
      ['http://example.com'],
      ['//example.com/page'],
      ['  https://example.com  '],
    ])('opens the external URL %s in a new tab so an installed PWA stays put', (href: string): void => {
      expect(externalLinkProps(href)).toEqual({ target: '_blank', rel: 'noopener noreferrer' });
    });

    it.each([['#/chat/abc'], ['/settings'], ['./docs'], ['mailto:someone@example.com'], [''], [undefined]])(
      'keeps the in-app destination %s in the current browsing context',
      (href: string | undefined): void => {
        expect(externalLinkProps(href)).toEqual({});
      },
    );

    it('keeps absolute links to the app shell in the current context, but opens other paths and origins', (): void => {
      const originalUrl = window.location.href;
      window.history.replaceState(null, '', '/athena/#/chat/current');
      try {
        const origin = window.location.origin;
        expect(externalLinkProps(`${origin}/athena/#/chat/abc`)).toEqual({});
        expect(externalLinkProps(`${origin}/athena#/settings`)).toEqual({});
        expect(externalLinkProps(`${origin}/other`)).toEqual({ target: '_blank', rel: 'noopener noreferrer' });
        expect(externalLinkProps('https://example.com/athena/#/chat/abc')).toEqual({
          target: '_blank',
          rel: 'noopener noreferrer',
        });
      } finally {
        window.history.replaceState(null, '', originalUrl);
      }
    });

    it('passes the anchor renderer to react-markdown', (): void => {
      const { rerender } = render(<MarkdownWithCode>{'[external](https://example.com)'}</MarkdownWithCode>);
      expect(screen.getByRole('link', { name: 'external' })).toHaveAttribute('target', '_blank');
      expect(screen.getByRole('link', { name: 'external' })).toHaveAttribute('rel', 'noopener noreferrer');

      rerender(<MarkdownWithCode>{'[internal](#/chat/abc)'}</MarkdownWithCode>);
      expect(screen.getByRole('link', { name: 'internal' })).not.toHaveAttribute('target');
    });

    it('renders external anchors with target and rel, keeping in-app anchors untouched', (): void => {
      const { container } = render(
        <>
          <MarkdownAnchor href="https://example.com">external</MarkdownAnchor>
          <MarkdownAnchor href="#/chat/abc">internal</MarkdownAnchor>
        </>,
      );

      const external = screen.getByText('external');
      expect(external).toHaveAttribute('href', 'https://example.com');
      expect(external).toHaveAttribute('target', '_blank');
      expect(external).toHaveAttribute('rel', 'noopener noreferrer');

      const internal = screen.getByText('internal');
      expect(internal).not.toHaveAttribute('target');
      expect(internal).not.toHaveAttribute('rel');
      expect(container.querySelectorAll('a')).toHaveLength(2);
    });

    it('does not forward the react-markdown node prop to the DOM', (): void => {
      const { container } = render(
        <MarkdownAnchor
          href="https://example.com"
          {...{ node: { type: 'element' } }}>
          external
        </MarkdownAnchor>,
      );

      expect(container.querySelector('a')).not.toHaveAttribute('node');
    });
  });
});

/**
 * A real flowchart rendered by the installed `mermaid` package under jsdom
 * (only the text-measurement APIs were stubbed), so its <style> block is what
 * Mermaid actually emits: every rule prefixed by the diagram's id, plus
 * @keyframes.
 */
const MERMAID_FIXTURE_ID = 'mermaid-3f2c1a9e-7b4d-4e8a-9c1f-2a6b5d4e3f10';
const MERMAID_FIXTURE = readFileSync(join(__dirname, '../testUtils/mermaidFlowchart.svg'), 'utf8');

interface CssRule {
  prelude: string;
  body: string;
}

/** Splits a stylesheet into its top-level rules by brace depth. */
function topLevelRules(css: string): CssRule[] {
  const rules: CssRule[] = [];
  let depth = 0;
  let start = 0;
  let open = -1;
  for (let i = 0; i < css.length; i++) {
    if (css[i] === '{') {
      if (depth === 0) open = i;
      depth++;
    } else if (css[i] === '}') {
      depth--;
      if (depth === 0) {
        rules.push({ prelude: css.slice(start, open).trim(), body: css.slice(open + 1, i) });
        start = i + 1;
      }
    }
  }
  return rules;
}

describe('MarkdownWithCode — mermaid styling', () => {
  beforeEach(() => {
    jest
      .requireMock<{ useAuthStore: jest.Mock }>('../store/AuthStore')
      .useAuthStore.mockImplementation((selector?: (state: { themeMode: string }) => string) => {
        const state = { themeMode: 'light' as const };
        return selector ? selector(state) : state;
      });
  });

  async function renderDiagram(extraCss = ''): Promise<{ container: HTMLElement; id: string; css: string }> {
    mockMermaidRender.mockImplementation(
      (id: string): Promise<{ svg: string }> =>
        Promise.resolve({
          svg: MERMAID_FIXTURE.replace('</style>', `${extraCss}</style>`).split(MERMAID_FIXTURE_ID).join(id),
        }),
    );
    const { container } = render(<MarkdownWithCode>{'```mermaid\nflowchart TD\n A --> B\n```'}</MarkdownWithCode>);
    await waitFor(() => expect(container.querySelector('svg.flowchart')).toBeInTheDocument());
    const id = container.querySelector('svg.flowchart')?.id ?? '';
    return { container, id, css: container.querySelector('svg.flowchart style')?.textContent ?? '' };
  }

  it('keeps the diagram stylesheet Mermaid emits, scoped to the diagram id', async (): Promise<void> => {
    expect(MERMAID_FIXTURE).toContain(`<style>#${MERMAID_FIXTURE_ID}{`);

    const { container, id, css } = await renderDiagram();

    expect(id).toMatch(/^mermaid-/);
    expect(id).not.toBe(MERMAID_FIXTURE_ID);
    expect(container.querySelectorAll('svg.flowchart style')).toHaveLength(1);
    // The rules that draw node boxes and edges survive.
    expect(css).toContain(`#${id} .node rect`);
    expect(css).toContain('fill:#ECECFF');
    expect(css).toContain(`#${id} .flowchart-link{stroke:#333333;fill:none}`);

    const rules = topLevelRules(css);
    expect(rules.length).toBeGreaterThan(40);
    for (const rule of rules) {
      if (rule.prelude.startsWith('@')) {
        // Keyframe names are global, so they are namespaced by the diagram id.
        expect(rule.prelude).toMatch(new RegExp(`^@keyframes ${id}-[\\w-]+$`));
        continue;
      }
      for (const selector of rule.prelude.split(',')) {
        expect(selector.trim().startsWith(`#${id}`)).toBe(true);
      }
    }
    expect(css).toContain(`animation:${id}-dash 50s linear infinite`);
    expect(css).not.toMatch(/@import|url\(/i);
    expect(container.innerHTML).not.toContain(MERMAID_FIXTURE_ID);
  });

  it('drops Mermaid CSS that could reach outside the diagram or load a resource', async (): Promise<void> => {
    const hostile = [
      'body{display:none}',
      '@import url("https://render-review.invalid/a.css");',
      '#ID .node{background:url(https://render-review.invalid/b.png)}',
      '#ID .node,body{color:red}',
      '#ID-other .node{color:red}',
      '@font-face{font-family:x;src:url(https://render-review.invalid/f.woff)}',
      '@media screen{body{display:none}}',
      '#ID{position:fixed;z-index:99999;inset:0;top:0;stroke:#123456}',
      '#ID .a{&:has(~ body){display:none}}',
      '#ID .b{background:image-set("https://render-review.invalid/c.png" 1x)}',
      '#ID .c{background:\\75rl(https://render-review.invalid/d.png)}',
      '#ID .d{color:red;/* } body{display:none} */}',
      '@keyframes spin{to{transform:rotate(360deg)}}',
      '@keyframes x{to{background:url(https://render-review.invalid/e.png)}}',
      '#ID .e{font-family:"}body{display:none}"}',
      '</style><style>html{display:none}',
    ]
      .join('')
      .split('#ID')
      .join(`#${MERMAID_FIXTURE_ID}`);

    const { container, id, css } = await renderDiagram(hostile);

    expect(container.querySelectorAll('style')).toHaveLength(1);
    expect(container.innerHTML).not.toContain('render-review.invalid');
    expect(css).not.toMatch(/@import|@font-face|@media|url\(|image-set|display:none|\\/i);
    expect(css).not.toMatch(/position|z-index|inset|top:/);
    // The harmless declaration next to the overlay ones is kept.
    expect(css).toContain(`#${id}{stroke:#123456}`);
    expect(css).toContain(`@keyframes ${id}-spin{to{transform:rotate(360deg)}}`);
    for (const rule of topLevelRules(css)) {
      if (rule.prelude.startsWith('@keyframes ')) continue;
      for (const selector of rule.prelude.split(',')) {
        expect(selector.trim()).toMatch(new RegExp(`^#${id}(?![\\w-])`));
      }
    }
  });

  it('REN-01 still removes an id-scoped <style> from a plain svg fence', (): void => {
    const { container } = render(
      <MarkdownWithCode>
        {`\`\`\`svg\n<svg id="${MERMAID_FIXTURE_ID}"><style>#${MERMAID_FIXTURE_ID} rect{fill:red}</style><rect width="10" height="10"/></svg>\n\`\`\``}
      </MarkdownWithCode>,
    );

    expect(container.querySelector('svg rect')).toBeInTheDocument();
    expect(container.querySelector('svg style')).toBeNull();
  });
});

describe('MarkdownWithCode — inline style cannot overlay the app', () => {
  it.each([
    ['plain', 'position:fixed;z-index:99999;inset:0;top:0;left:0;right:0;bottom:0;opacity:0.5'],
    ['spaced and upper-case', 'POSITION : fixed ; Z-INDEX : 99999; opacity:0.5'],
    ['comment-split', 'position/**/:fixed;/**/z-index:99999;opacity:0.5'],
    ['logical insets', 'position:fixed;inset-block-start:0;inset-inline:0;opacity:0.5'],
  ])('drops positioning declarations from a %s svg style attribute', (_kind: string, style: string): void => {
    const { container } = render(
      <MarkdownWithCode>
        {`\`\`\`svg\n<svg data-testid="overlay-svg" style="${style}"><rect style="position:absolute;top:0;fill:red" width="10" height="10"/></svg>\n\`\`\``}
      </MarkdownWithCode>,
    );

    const svg = screen.getByTestId('overlay-svg');
    const svgStyle = svg.getAttribute('style') ?? '';
    const rectStyle = container.querySelector('svg rect')?.getAttribute('style') ?? '';
    expect(`${svgStyle};${rectStyle}`).not.toMatch(/position|z-index|inset|top|left|right|bottom/i);
    expect(svgStyle).toMatch(/opacity:\s*0\.5/);
    expect(rectStyle).toMatch(/fill:\s*red/);
  });

  it('drops an inline style that hides a positioning declaration behind a CSS escape', (): void => {
    render(
      <MarkdownWithCode>
        {
          '```svg\n<svg data-testid="overlay-svg" style="pos\\69tion:fixed;z-index:99999"><rect width="10" height="10"/></svg>\n```'
        }
      </MarkdownWithCode>,
    );

    expect(screen.getByTestId('overlay-svg').getAttribute('style') ?? '').not.toMatch(/fixed|z-index|\\/);
  });

  it('applies the same rule to Mermaid output', async (): Promise<void> => {
    mockMermaidRender.mockResolvedValue({
      svg: '<svg data-testid="overlay-mermaid" style="max-width: 120px; position: fixed; z-index: 99999;"></svg>',
    });

    render(<MarkdownWithCode>{'```mermaid\nflowchart TD\n A --> B\n```'}</MarkdownWithCode>);

    const svg = await screen.findByTestId('overlay-mermaid');
    expect(svg.getAttribute('style')).toMatch(/max-width:\s*120px/);
    expect(svg.getAttribute('style')).not.toMatch(/position|z-index/);
  });
});
