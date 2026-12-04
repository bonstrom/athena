import { fireEvent, render, screen } from '@testing-library/react';
import { SidebarHeader } from './SiderbarHeader';
import { useUiStore } from '../store/UiStore';

jest.mock('../store/UiStore', () => ({
  useUiStore: jest.fn(),
}));

const mockUseUiStore = useUiStore as unknown as jest.Mock<{ isMobile: boolean; closeDrawer: () => void }>;

describe('SidebarHeader', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('shows close button on mobile and closes drawer when clicked', () => {
    const closeDrawer: jest.MockedFunction<() => void> = jest.fn();
    mockUseUiStore.mockReturnValue({ isMobile: true, closeDrawer });

    render(<SidebarHeader />);

    fireEvent.click(screen.getByRole('button', { name: 'Close sidebar' }));

    expect(closeDrawer).toHaveBeenCalledTimes(1);
  });

  it('hides the close button on desktop', () => {
    mockUseUiStore.mockReturnValue({ isMobile: false, closeDrawer: jest.fn() });

    render(<SidebarHeader />);

    expect(screen.getByText('Athena')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Close sidebar' })).not.toBeInTheDocument();
  });
});
