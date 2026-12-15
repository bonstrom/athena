import { fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithTheme } from '../testUtils';
import MermaidViewer, { MERMAID_DRAFT_KEY, stripMermaidFence } from './MermaidViewer';

const mockMermaidRender = jest.fn<Promise<{ svg: string }>, [string, string]>();

jest.mock('mermaid', () => ({
  __esModule: true,
  default: {
    initialize: jest.fn(),
    render: (id: string, definition: string): Promise<{ svg: string }> => mockMermaidRender(id, definition),
  },
}));

jest.mock('../store/AuthStore', () => ({
  useAuthStore: (selector: (state: { themeMode: string }) => string): string => selector({ themeMode: 'light' }),
}));

describe('stripMermaidFence', () => {
  it('removes a ```mermaid fence', () => {
    expect(stripMermaidFence('```mermaid\ngraph TD\n  A --> B\n```')).toBe('graph TD\n  A --> B');
  });

  it('takes the first mermaid block out of surrounding prose', () => {
    expect(stripMermaidFence('Here you go:\n\n```mermaid\ngraph TD\n  A --> B\n```\n\nHope that helps.')).toBe(
      'graph TD\n  A --> B',
    );
  });

  it('leaves a bare definition alone', () => {
    expect(stripMermaidFence('graph TD\n  A --> B')).toBe('graph TD\n  A --> B');
  });
});

describe('MermaidViewer', () => {
  beforeEach(() => {
    localStorage.clear();
    mockMermaidRender.mockReset();
    mockMermaidRender.mockImplementation(
      (_id: string, definition: string): Promise<{ svg: string }> =>
        Promise.resolve({ svg: `<svg data-testid="rendered"><text>${String(definition.length)}</text></svg>` }),
    );
  });

  it('renders a pasted chart and saves it as the draft', async () => {
    renderWithTheme(<MermaidViewer />);

    fireEvent.change(screen.getByLabelText('Mermaid definition'), {
      target: { value: '```mermaid\nsequenceDiagram\n  A->>B: hi\n```' },
    });

    await waitFor(() => {
      expect(mockMermaidRender).toHaveBeenCalledWith(expect.any(String), 'sequenceDiagram\n  A->>B: hi');
    });
    expect(await screen.findByTestId('rendered')).toBeInTheDocument();
    expect(localStorage.getItem(MERMAID_DRAFT_KEY)).toBe('```mermaid\nsequenceDiagram\n  A->>B: hi\n```');
  });

  it('renders again once a broken definition is fixed', async () => {
    mockMermaidRender.mockImplementation(
      (_id: string, definition: string): Promise<{ svg: string }> =>
        definition.includes('bad')
          ? Promise.reject(new Error('Parse error'))
          : Promise.resolve({ svg: '<svg data-testid="rendered"></svg>' }),
    );
    renderWithTheme(<MermaidViewer />);
    const input = screen.getByLabelText('Mermaid definition');

    fireEvent.change(input, { target: { value: 'bad' } });
    expect(await screen.findByText('Parse error')).toBeInTheDocument();

    fireEvent.change(input, { target: { value: 'graph TD\n  A --> B' } });

    expect(await screen.findByTestId('rendered')).toBeInTheDocument();
    expect(screen.queryByText('Parse error')).not.toBeInTheDocument();
  });

  it('shows a hint when cleared', () => {
    localStorage.setItem(MERMAID_DRAFT_KEY, 'graph TD\n  A --> B');
    renderWithTheme(<MermaidViewer />);

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));

    expect(screen.getByText(/Paste a chart on the left/)).toBeInTheDocument();
  });
});
