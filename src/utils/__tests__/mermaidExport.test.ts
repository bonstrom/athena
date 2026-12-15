import {
  buildExportSvg,
  canCopyImage,
  copyPngToClipboard,
  downloadBlob,
  exportFileName,
  PNG_SCALE,
  svgBlob,
  svgToPngBlob,
} from '../mermaidExport';
import type { ExportSvg } from '../mermaidExport';

function svgElement(markup: string): SVGSVGElement {
  const host = document.createElement('div');
  host.innerHTML = markup;
  const svg = host.querySelector('svg');
  if (!svg) throw new Error('The test markup has no <svg>.');
  return svg;
}

function parse(markup: string): Element {
  const parsed = new DOMParser().parseFromString(markup, 'image/svg+xml');
  expect(parsed.querySelector('parsererror')).toBeNull();
  return parsed.documentElement;
}

function readText(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (): void => {
      resolve(typeof reader.result === 'string' ? reader.result : '');
    };
    reader.onerror = (): void => {
      reject(new Error('Could not read the blob.'));
    };
    reader.readAsText(blob);
  });
}

const MERMAID_LIKE =
  '<svg id="mermaid-1" width="100%" style="max-width: 300px;" viewBox="-8 -8 300 150.5">' +
  '<style>#mermaid-1 .node{fill:#eee}</style>' +
  '<g class="node"><rect width="50" height="20"></rect>' +
  '<foreignObject width="50" height="20"><div>Yes<br>or no</div></foreignObject></g></svg>';

describe('buildExportSvg', () => {
  it('makes a standalone document at the natural size, painted on the background', () => {
    const exported = buildExportSvg(svgElement(MERMAID_LIKE), '#ffffff');

    expect(exported.width).toBe(300);
    expect(exported.height).toBe(150.5);
    const root = parse(exported.markup);
    expect(root.namespaceURI).toBe('http://www.w3.org/2000/svg');
    expect(root.getAttribute('width')).toBe('300');
    expect(root.getAttribute('height')).toBe('150.5');
    expect(root.getAttribute('viewBox')).toBe('-8 -8 300 150.5');
    expect(root.getAttribute('style') ?? '').not.toContain('max-width');

    const background = root.firstElementChild;
    expect(background?.tagName).toBe('rect');
    expect(background?.getAttribute('x')).toBe('-8');
    expect(background?.getAttribute('y')).toBe('-8');
    expect(background?.getAttribute('width')).toBe('300');
    expect(background?.getAttribute('height')).toBe('150.5');
    expect(background?.getAttribute('fill')).toBe('#ffffff');
  });

  it('keeps the stylesheet and writes HTML labels as well-formed XML', () => {
    const exported = buildExportSvg(svgElement(MERMAID_LIKE), '#ffffff');

    const root = parse(exported.markup);
    expect(root.querySelector('style')?.textContent).toBe('#mermaid-1 .node{fill:#eee}');
    const label = root.querySelector('foreignObject > *');
    expect(label?.namespaceURI).toBe('http://www.w3.org/1999/xhtml');
    expect(label?.textContent).toBe('Yesor no');
  });

  it('leaves the background out when there is none', () => {
    const exported = buildExportSvg(svgElement(MERMAID_LIKE), null);

    expect(parse(exported.markup).firstElementChild?.tagName).toBe('style');
  });

  it('does not change the diagram in the page', () => {
    const svg = svgElement(MERMAID_LIKE);
    const before = svg.outerHTML;

    buildExportSvg(svg, '#ffffff');

    expect(svg.outerHTML).toBe(before);
  });

  it('falls back to width and height attributes without a viewBox', () => {
    const exported = buildExportSvg(svgElement('<svg width="120" height="80"></svg>'), null);

    expect(exported.width).toBe(120);
    expect(exported.height).toBe(80);
    expect(parse(exported.markup).getAttribute('viewBox')).toBe('0 0 120 80');
  });

  it('refuses a diagram without a usable size', () => {
    expect(() => buildExportSvg(svgElement('<svg width="100%"></svg>'), null)).toThrow('no size');
    expect(() => buildExportSvg(svgElement('<svg viewBox="0 0 0 10"></svg>'), null)).toThrow('no size');
  });
});

describe('svgToPngBlob', () => {
  const OriginalImage = globalThis.Image;
  let loadedSources: string[] = [];
  let imageFails = false;

  class FakeImage {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;

    set src(value: string) {
      loadedSources.push(value);
      queueMicrotask(() => {
        if (imageFails) this.onerror?.();
        else this.onload?.();
      });
    }
  }

  const exported: ExportSvg = {
    markup: '<svg xmlns="http://www.w3.org/2000/svg"><text>é #1</text></svg>',
    width: 300,
    height: 150,
  };

  function stubCanvas(toBlob: (callback: BlobCallback, type?: string) => void): {
    drawImage: jest.Mock;
    canvases: HTMLCanvasElement[];
  } {
    const drawImage = jest.fn();
    const canvases: HTMLCanvasElement[] = [];
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement,
    ): CanvasRenderingContext2D {
      canvases.push(this);
      return { drawImage } as unknown as CanvasRenderingContext2D;
    });
    jest.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(toBlob);
    return { drawImage, canvases };
  }

  beforeEach(() => {
    loadedSources = [];
    imageFails = false;
    globalThis.Image = FakeImage as unknown as typeof Image;
  });

  afterEach(() => {
    globalThis.Image = OriginalImage;
    jest.restoreAllMocks();
  });

  it('draws the SVG from a data URL at twice its size', async () => {
    const png = new Blob(['png'], { type: 'image/png' });
    const { drawImage, canvases } = stubCanvas((callback, type): void => {
      expect(type).toBe('image/png');
      callback(png);
    });

    await expect(svgToPngBlob(exported)).resolves.toBe(png);

    expect(loadedSources).toEqual([`data:image/svg+xml;charset=utf-8,${encodeURIComponent(exported.markup)}`]);
    expect(canvases[0].width).toBe(300 * PNG_SCALE);
    expect(canvases[0].height).toBe(150 * PNG_SCALE);
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 600, 300);
  });

  it('scales a very large diagram down to what a canvas allows', async () => {
    const { canvases } = stubCanvas((callback): void => {
      callback(new Blob(['png']));
    });

    await svgToPngBlob({ ...exported, width: 16384, height: 4096 });

    expect(canvases[0].width).toBe(8192);
    expect(canvases[0].height).toBe(2048);
  });

  it('fails when the browser cannot load the SVG', async () => {
    imageFails = true;
    stubCanvas((callback): void => {
      callback(new Blob(['png']));
    });

    await expect(svgToPngBlob(exported)).rejects.toThrow('could not draw the diagram');
  });

  it('fails when the canvas gives no image, or is locked', async () => {
    stubCanvas((callback): void => {
      callback(null);
    });
    await expect(svgToPngBlob(exported)).rejects.toThrow('could not encode');

    jest.restoreAllMocks();
    stubCanvas((): void => {
      throw new DOMException('Tainted canvases may not be exported.', 'SecurityError');
    });
    await expect(svgToPngBlob(exported)).rejects.toThrow('Download the SVG instead');
  });

  it('fails when there is no 2D canvas', async () => {
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);

    await expect(svgToPngBlob(exported)).rejects.toThrow('could not create a canvas');
  });
});

describe('svgBlob', () => {
  it('wraps the markup in an SVG file', async () => {
    const blob = svgBlob({ markup: '<svg xmlns="http://www.w3.org/2000/svg"/>', width: 1, height: 1 });

    expect(blob.type).toBe('image/svg+xml;charset=utf-8');
    await expect(readText(blob)).resolves.toBe(
      '<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>',
    );
  });
});

describe('clipboard', () => {
  const originalClipboardItem = (globalThis as { ClipboardItem?: unknown }).ClipboardItem;
  const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

  class FakeClipboardItem {
    constructor(public readonly items: Record<string, Promise<Blob>>) {}
  }

  afterEach(() => {
    (globalThis as { ClipboardItem?: unknown }).ClipboardItem = originalClipboardItem;
    if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
    else Reflect.deleteProperty(navigator, 'clipboard');
  });

  it('reports whether images can be copied', () => {
    (globalThis as { ClipboardItem?: unknown }).ClipboardItem = undefined;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write: jest.fn() } });
    expect(canCopyImage()).toBe(false);

    (globalThis as { ClipboardItem?: unknown }).ClipboardItem = FakeClipboardItem;
    expect(canCopyImage()).toBe(true);

    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    expect(canCopyImage()).toBe(false);
  });

  it('hands the clipboard the pending PNG', async () => {
    const write = jest.fn((_items: FakeClipboardItem[]): Promise<void> => Promise.resolve());
    (globalThis as { ClipboardItem?: unknown }).ClipboardItem = FakeClipboardItem;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write } });
    const png = Promise.resolve(new Blob(['png'], { type: 'image/png' }));

    await copyPngToClipboard(png);

    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0][0][0].items['image/png']).toBe(png);
  });
});

describe('exportFileName', () => {
  it('uses the diagram name', () => {
    expect(exportFileName('Order flow', 'png')).toBe('Order flow.png');
    expect(exportFileName('Order flow', 'svg')).toBe('Order flow.svg');
  });

  it('replaces characters file systems reject', () => {
    expect(exportFileName('  a/b\\c: "d" <e>|f?*\tg\n', 'png')).toBe('a b c d e f g.png');
    expect(exportFileName('..hidden', 'svg')).toBe('hidden.svg');
  });

  it('falls back to a default and limits the length', () => {
    expect(exportFileName(' /: ', 'png')).toBe('diagram.png');
    expect(exportFileName('x'.repeat(200), 'png')).toBe(`${'x'.repeat(80)}.png`);
  });
});

describe('downloadBlob', () => {
  const originalCreate = (URL as { createObjectURL?: unknown }).createObjectURL;
  const originalRevoke = (URL as { revokeObjectURL?: unknown }).revokeObjectURL;

  afterEach(() => {
    Object.assign(URL, { createObjectURL: originalCreate, revokeObjectURL: originalRevoke });
    jest.restoreAllMocks();
  });

  it('clicks a temporary download link and releases the URL', () => {
    const createObjectURL = jest.fn((_blob: Blob): string => 'blob:test');
    const revokeObjectURL = jest.fn((_url: string): void => undefined);
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    const clicked: { href: string; download: string }[] = [];
    jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement): void {
      clicked.push({ href: this.href, download: this.download });
    });
    const blob = new Blob(['x']);

    downloadBlob(blob, 'Order flow.png');

    expect(createObjectURL).toHaveBeenCalledWith(blob);
    expect(clicked).toEqual([{ href: 'blob:test', download: 'Order flow.png' }]);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:test');
    expect(document.querySelector('a[download]')).toBeNull();
  });
});
