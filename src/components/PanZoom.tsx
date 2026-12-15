import React, { useEffect, useRef, useState } from 'react';
import { Box, IconButton, Paper, Tooltip, Typography } from '@mui/material';
import RestartAltIcon from '@mui/icons-material/RestartAlt';
import ZoomInIcon from '@mui/icons-material/ZoomIn';
import ZoomOutIcon from '@mui/icons-material/ZoomOut';

const MIN_SCALE = 0.2;
const MAX_SCALE = 10;
const BUTTON_STEP = 1.25;
const WHEEL_SENSITIVITY = 0.0015;
const WHEEL_LINE_HEIGHT_PX = 16;
const DOM_DELTA_LINE = 1;

interface View {
  scale: number;
  x: number;
  y: number;
}

interface Point {
  x: number;
  y: number;
}

const INITIAL_VIEW: View = { scale: 1, x: 0, y: 0 };

/** Scales the view by `factor`, keeping the point (px, py) of the viewport fixed on screen. */
function zoomAt(view: View, factor: number, px: number, py: number): View {
  const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, view.scale * factor));
  const ratio = scale / view.scale;
  return { scale, x: px - (px - view.x) * ratio, y: py - (py - view.y) * ratio };
}

interface PanZoomProps {
  children: React.ReactNode;
}

/**
 * Fills its nearest positioned ancestor and lets the user zoom (wheel, pinch,
 * buttons) and pan (drag) its children.
 */
export const PanZoom: React.FC<PanZoomProps> = ({ children }) => {
  const viewportRef = useRef<HTMLDivElement>(null);
  const pointersRef = useRef<Map<number, Point>>(new Map<number, Point>());
  const [view, setView] = useState<View>(INITIAL_VIEW);
  const [dragging, setDragging] = useState<boolean>(false);

  // React registers wheel listeners as passive, so preventDefault (which stops
  // the page from scrolling while zooming) needs a native listener.
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;

    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const delta = event.deltaMode === DOM_DELTA_LINE ? event.deltaY * WHEEL_LINE_HEIGHT_PX : event.deltaY;
      const rect = viewport.getBoundingClientRect();
      const px = event.clientX - rect.left;
      const py = event.clientY - rect.top;
      setView((current) => zoomAt(current, Math.exp(-delta * WHEEL_SENSITIVITY), px, py));
    };

    viewport.addEventListener('wheel', onWheel, { passive: false });
    return (): void => {
      viewport.removeEventListener('wheel', onWheel);
    };
  }, []);

  const zoomFromCentre = (factor: number): void => {
    const rect = viewportRef.current?.getBoundingClientRect();
    const px = (rect?.width ?? 0) / 2;
    const py = (rect?.height ?? 0) / 2;
    setView((current) => zoomAt(current, factor, px, py));
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    setDragging(true);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    const pointers = pointersRef.current;
    const previous = pointers.get(event.pointerId);
    if (!previous) return;

    const current: Point = { x: event.clientX, y: event.clientY };
    pointers.set(event.pointerId, current);
    const dx = current.x - previous.x;
    const dy = current.y - previous.y;

    const other = [...pointers.entries()].find(([id]) => id !== event.pointerId)?.[1];
    if (!other) {
      setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy }));
      return;
    }

    // Two fingers: zoom by the change in their distance, around their midpoint,
    // and follow the midpoint as it moves.
    const before = Math.hypot(previous.x - other.x, previous.y - other.y);
    const after = Math.hypot(current.x - other.x, current.y - other.y);
    if (before === 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const midX = (current.x + other.x) / 2 - rect.left;
    const midY = (current.y + other.y) / 2 - rect.top;
    setView((v) => {
      const zoomed = zoomAt(v, after / before, midX, midY);
      return { ...zoomed, x: zoomed.x + dx / 2, y: zoomed.y + dy / 2 };
    });
  };

  const handlePointerEnd = (event: React.PointerEvent<HTMLDivElement>): void => {
    pointersRef.current.delete(event.pointerId);
    setDragging(pointersRef.current.size > 0);
  };

  const isInitial = view.scale === 1 && view.x === 0 && view.y === 0;

  return (
    <Box sx={{ position: 'absolute', inset: 0 }}>
      <Box
        ref={viewportRef}
        data-testid="pan-zoom-viewport"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        sx={{
          position: 'absolute',
          inset: 0,
          overflow: 'hidden',
          cursor: dragging ? 'grabbing' : 'grab',
          touchAction: 'none',
          userSelect: 'none',
        }}>
        <Box
          data-testid="pan-zoom-content"
          style={{ transform: `translate(${String(view.x)}px, ${String(view.y)}px) scale(${String(view.scale)})` }}
          sx={{ transformOrigin: '0 0', p: 1 }}>
          {children}
        </Box>
      </Box>

      {/* Outside the viewport, so pressing a button does not start a drag. */}
      <Paper
        elevation={2}
        sx={{ position: 'absolute', top: 8, right: 8, display: 'flex', alignItems: 'center', gap: 0.5, px: 0.5 }}>
        <Tooltip title="Zoom out">
          <span>
            <IconButton
              size="small"
              aria-label="Zoom out"
              disabled={view.scale <= MIN_SCALE}
              onClick={(): void => zoomFromCentre(1 / BUTTON_STEP)}>
              <ZoomOutIcon fontSize="small" />
            </IconButton>
          </span>
        </Tooltip>
        <Typography
          variant="caption"
          aria-label="Zoom level"
          sx={{ minWidth: 40, textAlign: 'center' }}>
          {`${String(Math.round(view.scale * 100))}%`}
        </Typography>
        <Tooltip title="Zoom in">
          <span>
            <IconButton
              size="small"
              aria-label="Zoom in"
              disabled={view.scale >= MAX_SCALE}
              onClick={(): void => zoomFromCentre(BUTTON_STEP)}>
              <ZoomInIcon fontSize="small" />
            </IconButton>
          </span>
        </Tooltip>
        <Tooltip title="Reset view">
          <span>
            <IconButton
              size="small"
              aria-label="Reset view"
              disabled={isInitial}
              onClick={(): void => setView(INITIAL_VIEW)}>
              <RestartAltIcon fontSize="small" />
            </IconButton>
          </span>
        </Tooltip>
      </Paper>
    </Box>
  );
};
