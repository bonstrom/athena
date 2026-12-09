import { JSX } from 'react';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderWithTheme } from '../testUtils';
import { createDocument } from '../pixel/ops';

jest.mock('../database/AthenaDb', () => ({
  athenaDb: {},
}));

jest.mock('../store/TopicStore', () => ({
  useTopicStore: { getState: jest.fn() },
}));

jest.mock('../components/SpriteChat', () => ({
  __esModule: true,
  default: (): JSX.Element => <div data-testid="sprite-chat" />,
}));

jest.mock('../components/PixelCanvas', () => ({
  PixelCanvas: (): JSX.Element => <div data-testid="pixel-canvas" />,
}));

import { usePixelStore } from '../store/PixelStore';
import PixelArt from './PixelArt';

describe('PixelArt sprite deletion', () => {
  let deletedIds: string[] = [];

  beforeEach(() => {
    deletedIds = [];
    const sprite = { ...createDocument({ name: 'hero', width: 4, height: 4 }), id: 'sprite-1' };
    usePixelStore.setState({
      documents: [sprite],
      activeDocumentId: sprite.id,
      savedPalettes: [],
      undoStacks: {},
      redoStacks: {},
      isLoaded: true,
      palettesLoaded: true,
      loadDocuments: (): Promise<void> => Promise.resolve(),
      loadSavedPalettes: (): Promise<void> => Promise.resolve(),
      deleteDocument: (id: string): Promise<void> => {
        deletedIds.push(id);
        return Promise.resolve();
      },
    });
  });

  it('asks for confirmation and deletes nothing until confirmed', async () => {
    renderWithTheme(<PixelArt />);

    fireEvent.click(screen.getByRole('button', { name: 'Delete sprite' }));

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/hero/)).toBeInTheDocument();
    expect(within(dialog).getByText(/chat/i)).toBeInTheDocument();
    expect(deletedIds).toEqual([]);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));

    expect(deletedIds).toEqual(['sprite-1']);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('deletes nothing when the confirmation is cancelled', async () => {
    renderWithTheme(<PixelArt />);

    fireEvent.click(screen.getByRole('button', { name: 'Delete sprite' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(deletedIds).toEqual([]);
  });
});
