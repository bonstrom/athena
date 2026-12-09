import { fireEvent, screen } from '@testing-library/react';
import { renderWithTheme } from '../../testUtils';
import { PixelCanvas, PixelTool } from '../PixelCanvas';
import { applyOps, createDocument } from '../../pixel/ops';
import { PixelDocument, PixelOp, TRANSPARENT } from '../../pixel/types';

function paintedSprite(): PixelDocument {
  const blank = createDocument({ name: 'hero', width: 4, height: 4 });
  return applyOps(blank, [{ type: 'flood_fill', x: 0, y: 0, color: 1 }]).document;
}

function renderCanvas(tool: PixelTool, canPaint: boolean): { applied: PixelOp[][]; picked: number[] } {
  const applied: PixelOp[][] = [];
  const picked: number[] = [];
  renderWithTheme(
    <PixelCanvas
      sprite={paintedSprite()}
      zoom={8}
      tool={tool}
      colorIndex={2}
      canPaint={canPaint}
      selection={null}
      onSelectionChange={(): void => undefined}
      onApply={(ops): void => {
        applied.push(ops);
      }}
      onPickColor={(index): void => {
        picked.push(index);
      }}
    />,
  );
  return { applied, picked };
}

// jsdom has no PointerEvent, so Testing Library would dispatch a bare Event
// without `button`. A MouseEvent carries the fields the canvas reads.
function pointer(type: 'pointerdown' | 'pointerup'): MouseEvent {
  return new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: 0, clientY: 0 });
}

function clickCanvas(): void {
  const canvas = screen.getByLabelText('hero pixel canvas');
  fireEvent(canvas, pointer('pointerdown'));
  fireEvent(canvas, pointer('pointerup'));
}

describe('PixelCanvas with an empty active palette', () => {
  beforeEach(() => {
    // jsdom has neither a 2D context nor pointer capture; drawing is not under test here.
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', {
      configurable: true,
      value: (_pointerId: number): void => undefined,
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('still erases', () => {
    const { applied } = renderCanvas('eraser', false);

    clickCanvas();

    expect(applied).toEqual([[{ type: 'set_pixels', points: [[0, 0]], color: TRANSPARENT }]]);
  });

  it('still picks a colour with the eyedropper', () => {
    const { picked } = renderCanvas('eyedropper', false);

    clickCanvas();

    expect(picked).toEqual([1]);
  });

  it.each<PixelTool>(['pencil', 'fill'])('ignores the %s tool, which needs a colour', (tool) => {
    const { applied } = renderCanvas(tool, false);

    clickCanvas();

    expect(applied).toEqual([]);
  });

  it('erases when painting is available too', () => {
    const { applied } = renderCanvas('eraser', true);

    clickCanvas();

    expect(applied).toEqual([[{ type: 'set_pixels', points: [[0, 0]], color: TRANSPARENT }]]);
  });
});
