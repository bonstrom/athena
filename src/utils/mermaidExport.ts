const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

/** PNGs are drawn at twice the diagram's size so they stay sharp in a document. */
export const PNG_SCALE = 2;
/** Browsers refuse canvases much larger than this on a side. */
const MAX_CANVAS_SIDE = 8192;

export interface ExportSvg {
  /** A standalone SVG document. */
  markup: string;
  width: number;
  height: number;
}

interface ViewBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

function readViewBox(svg: SVGSVGElement): ViewBox | null {
  const parts = (svg.getAttribute('viewBox') ?? '')
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (parts.length === 4 && parts.every(Number.isFinite) && parts[2] > 0 && parts[3] > 0) {
    return { x: parts[0], y: parts[1], width: parts[2], height: parts[3] };
  }
  const width = Number.parseFloat(svg.getAttribute('width') ?? '');
  const height = Number.parseFloat(svg.getAttribute('height') ?? '');
  if (width > 0 && height > 0 && !/%/.test(`${svg.getAttribute('width') ?? ''}${svg.getAttribute('height') ?? ''}`)) {
    return { x: 0, y: 0, width, height };
  }
  return null;
}

/**
 * Turns a diagram rendered in the page into a standalone SVG document at the
 * diagram's natural size, painted on `background` (null leaves it transparent).
 * The element in the page is not changed.
 */
export function buildExportSvg(svg: SVGSVGElement, background: string | null): ExportSvg {
  const box = readViewBox(svg);
  if (!box) throw new Error('The diagram has no size to export.');

  const clone = svg.cloneNode(true) as SVGSVGElement;
  // The serializer declares the SVG namespace itself; a copied attribute would declare it twice in some engines.
  clone.removeAttribute('xmlns');
  clone.setAttribute('viewBox', `${String(box.x)} ${String(box.y)} ${String(box.width)} ${String(box.height)}`);
  // Mermaid sizes its output to the page (width="100%" and a max-width style).
  clone.setAttribute('width', String(box.width));
  clone.setAttribute('height', String(box.height));
  clone.style.removeProperty('max-width');
  if (!clone.getAttribute('style')) clone.removeAttribute('style');

  if (background) {
    const rect = svg.ownerDocument.createElementNS(SVG_NAMESPACE, 'rect');
    rect.setAttribute('x', String(box.x));
    rect.setAttribute('y', String(box.y));
    rect.setAttribute('width', String(box.width));
    rect.setAttribute('height', String(box.height));
    rect.setAttribute('fill', background);
    clone.insertBefore(rect, clone.firstChild);
  }

  return { markup: new XMLSerializer().serializeToString(clone), width: box.width, height: box.height };
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = (): void => {
      resolve(image);
    };
    image.onerror = (): void => {
      reject(new Error('The browser could not draw the diagram as an image.'));
    };
    image.src = src;
  });
}

/** Draws a standalone SVG to a PNG, `scale` times its size (less for a very large diagram). */
export async function svgToPngBlob(exported: ExportSvg, scale: number = PNG_SCALE): Promise<Blob> {
  const fit = Math.min(scale, MAX_CANVAS_SIDE / exported.width, MAX_CANVAS_SIDE / exported.height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(exported.width * fit));
  canvas.height = Math.max(1, Math.round(exported.height * fit));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('The browser could not create a canvas for the image.');

  // A data: URL, not a blob: URL: Chromium treats an SVG with <foreignObject>
  // (Mermaid's labels) loaded from a blob as cross-origin and locks the canvas.
  const image = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(exported.markup)}`);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);

  return new Promise<Blob>((resolve, reject) => {
    try {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('The browser could not encode the image.'));
      }, 'image/png');
    } catch {
      // A locked ("tainted") canvas throws instead of calling back.
      reject(new Error('This browser does not allow saving the diagram as an image. Download the SVG instead.'));
    }
  });
}

export function svgBlob(exported: ExportSvg): Blob {
  return new Blob([`<?xml version="1.0" encoding="UTF-8"?>\n${exported.markup}`], {
    type: 'image/svg+xml;charset=utf-8',
  });
}

/** Whether the browser can put an image on the clipboard. */
export function canCopyImage(): boolean {
  return (
    typeof ClipboardItem !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    typeof (navigator.clipboard as Clipboard | undefined)?.write === 'function'
  );
}

/**
 * Copies a PNG. The clipboard is handed the pending image at once, because
 * Safari only allows a clipboard write started directly by the click.
 */
export async function copyPngToClipboard(png: Promise<Blob>): Promise<void> {
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
}

/** A file name from a diagram's name: characters file systems reject are replaced. */
export function exportFileName(name: string, extension: 'png' | 'svg'): string {
  const base = name
    .replace(/[\\/:*?"<>|]/g, ' ')
    .split('')
    .filter((character) => character.charCodeAt(0) >= 32)
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 80)
    .trim();
  return `${base || 'diagram'}.${extension}`;
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
