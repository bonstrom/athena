import { fireEvent, screen } from '@testing-library/react';
import { renderWithTheme } from '../testUtils';
import { PanZoom } from './PanZoom';

interface PointerInit {
  pointerId: number;
  pointerType?: string;
  clientX?: number;
  clientY?: number;
}

// jsdom has no PointerEvent, so fireEvent.pointerXxx drops the coordinates and
// pointer id. A MouseEvent of the same type carries them to React's handlers.
function firePointer(target: Element, type: string, init: PointerInit): void {
  const event = new MouseEvent(type, { bubbles: true, button: 0, clientX: init.clientX, clientY: init.clientY });
  Object.defineProperty(event, 'pointerId', { value: init.pointerId });
  Object.defineProperty(event, 'pointerType', { value: init.pointerType ?? 'mouse' });
  fireEvent(target, event);
}

describe('PanZoom', () => {
  const originalDescriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'setPointerCapture');

  beforeAll(() => {
    // jsdom does not implement pointer capture.
    Object.defineProperty(Element.prototype, 'setPointerCapture', {
      configurable: true,
      writable: true,
      value: (_pointerId: number): void => undefined,
    });
  });

  afterAll(() => {
    if (originalDescriptor) {
      Object.defineProperty(Element.prototype, 'setPointerCapture', originalDescriptor);
    } else {
      Reflect.deleteProperty(Element.prototype, 'setPointerCapture');
    }
  });

  const transform = (): string => screen.getByTestId('pan-zoom-content').style.transform;

  it('zooms with the buttons and resets', () => {
    renderWithTheme(<PanZoom>content</PanZoom>);
    expect(screen.getByRole('button', { name: 'Reset view' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(transform()).toBe('translate(0px, 0px) scale(1.25)');
    expect(screen.getByLabelText('Zoom level')).toHaveTextContent('125%');

    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
    expect(screen.getByLabelText('Zoom level')).toHaveTextContent('80%');

    fireEvent.click(screen.getByRole('button', { name: 'Reset view' }));
    expect(transform()).toBe('translate(0px, 0px) scale(1)');
  });

  it('zooms towards the cursor with the wheel', () => {
    renderWithTheme(<PanZoom>content</PanZoom>);

    fireEvent.wheel(screen.getByTestId('pan-zoom-viewport'), { deltaY: -100, clientX: 100, clientY: 50 });

    const scale = Math.exp(0.15);
    expect(transform()).toBe(
      `translate(${String(100 - 100 * scale)}px, ${String(50 - 50 * scale)}px) scale(${String(scale)})`,
    );
  });

  it('pans when dragged', () => {
    renderWithTheme(<PanZoom>content</PanZoom>);
    const viewport = screen.getByTestId('pan-zoom-viewport');

    firePointer(viewport, 'pointerdown', { pointerId: 1, clientX: 10, clientY: 10 });
    firePointer(viewport, 'pointermove', { pointerId: 1, clientX: 40, clientY: 30 });
    firePointer(viewport, 'pointerup', { pointerId: 1 });
    firePointer(viewport, 'pointermove', { pointerId: 1, clientX: 90, clientY: 90 });

    expect(transform()).toBe('translate(30px, 20px) scale(1)');
  });

  it('zooms when pinched', () => {
    renderWithTheme(<PanZoom>content</PanZoom>);
    const viewport = screen.getByTestId('pan-zoom-viewport');

    firePointer(viewport, 'pointerdown', { pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 100 });
    firePointer(viewport, 'pointerdown', { pointerId: 2, pointerType: 'touch', clientX: 200, clientY: 100 });
    firePointer(viewport, 'pointermove', { pointerId: 2, pointerType: 'touch', clientX: 300, clientY: 100 });

    expect(screen.getByLabelText('Zoom level')).toHaveTextContent('200%');
  });
});
