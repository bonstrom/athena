import { screen } from '@testing-library/react';
import { renderWithTheme } from '../../testUtils';

jest.mock('../MarkdownWithCode', () => ({
  __esModule: true,
  default: ({ children }: { children: string }): React.ReactElement => <div>{children}</div>,
}));

import ChecklistComposer from '../ChecklistComposer';

const baseProps = {
  editing: false,
  streamingContent: '',
  lastEditSummary: 'Renamed the task.',
  toolLog: '',
  lastToolLog: 'update_checklist_item → Success: Updated item "Handle Error: timeout".',
  toolCallFailed: false,
  canEdit: true,
  onSend: (_content: string): void => undefined,
  onStop: (): void => undefined,
};

describe('ChecklistComposer tool warning', () => {
  it('shows no warning for a successful edit of a task titled "Handle Error: timeout"', () => {
    renderWithTheme(<ChecklistComposer {...baseProps} />);

    expect(screen.queryByTestId('WarningAmberIcon')).not.toBeInTheDocument();
    expect(screen.getByTestId('InfoOutlinedIcon')).toBeInTheDocument();
  });

  it('shows the warning when the store reports a failed tool call', () => {
    renderWithTheme(
      <ChecklistComposer
        {...baseProps}
        lastToolLog="update_checklist_item → item not found."
        toolCallFailed
      />,
    );

    expect(screen.getByTestId('WarningAmberIcon')).toBeInTheDocument();
  });

  it('still warns when a finished edit made no tool calls', () => {
    renderWithTheme(
      <ChecklistComposer
        {...baseProps}
        lastToolLog=""
      />,
    );

    expect(screen.getByTestId('WarningAmberIcon')).toBeInTheDocument();
  });
});
