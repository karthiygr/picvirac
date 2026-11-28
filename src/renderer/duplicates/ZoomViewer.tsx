import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

interface Props {
  src: string;
  className?: string;
  /** Called with +1/-1 when the user scrolls while the photo is at fit size. */
  onStep: (dir: number) => void;
  children?: ReactNode;
}

interface View {
  s: number;
  x: number;
  y: number;
}

const FIT: View = { s: 1, x: 0, y: 0 };
const MIN_MAX_SCALE = 8;
const STEP_MS = 180;

/**
 * Large photo display with zoom (pinch, Ctrl+wheel, double-click, buttons, + / - / 0 keys) and drag-to-pan.
 * Scale 1 means "fit to the box"; the transform origin is the image centre.
 */
export function ZoomViewer({ src, className, onStep, children }: Props) {
  const boxRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const [view, setView] = useState<View>(FIT);
  const viewRef = useRef(view);
  viewRef.current = view;
  const stepRef = useRef(onStep);
  stepRef.current = onStep;
  const lastStep = useRef(0);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ dist: number; view: View } | null>(null);
  const [dragging, setDragging] = useState(false);

  useEffect(() => setView(FIT), [src]);

  /** On-screen size of the photo at fit (the <img> fills the box with object-fit: contain). */
  const fitSize = () => {
    const box = boxRef.current;
    const img = imgRef.current;
    if (!box || !img?.naturalWidth) return undefined;
    const k = Math.min(box.clientWidth / img.naturalWidth, box.clientHeight / img.naturalHeight);
    return { w: img.naturalWidth * k, h: img.naturalHeight * k, k };
  };
  /** Largest useful scale: 8x fit, or 2x the photo's real pixels if that is bigger. */
  const maxScale = () => {
    const f = fitSize();
    return f ? Math.max(MIN_MAX_SCALE, 2 / f.k) : MIN_MAX_SCALE;
  };

  const clamp = useCallback((v: View): View => {
    const box = boxRef.current;
    const f = fitSize();
    const s = Math.min(maxScale(), Math.max(1, v.s));
    if (!box || !f || s <= 1.0001) return FIT;
    const mx = Math.max(0, (f.w * s - box.clientWidth) / 2);
    const my = Math.max(0, (f.h * s - box.clientHeight) / 2);
    return { s, x: Math.min(mx, Math.max(-mx, v.x)), y: Math.min(my, Math.max(-my, v.y)) };
  }, []);

  /** Zoom to `s`, keeping the screen point (cx, cy) fixed. Defaults to the box centre. */
  const zoomTo = useCallback(
    (s: number, cx?: number, cy?: number, from: View = viewRef.current) => {
      const box = boxRef.current;
      if (!box) return;
      const r = box.getBoundingClientRect();
      const px = (cx ?? r.left + r.width / 2) - (r.left + r.width / 2);
      const py = (cy ?? r.top + r.height / 2) - (r.top + r.height / 2);
      const k = s / from.s;
      setView(clamp({ s, x: px - (px - from.x) * k, y: py - (py - from.y) * k }));
    },
    [clamp],
  );

  // Native, non-passive wheel listener so pinch (ctrlKey wheel) does not zoom the whole window.
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const v = viewRef.current;
      if (e.ctrlKey || e.metaKey) {
        // Trackpad pinch sends small deltas; a mouse wheel notch is ~100, so cap each event at ~1.3x.
        zoomTo(v.s * Math.exp(-Math.max(-25, Math.min(25, e.deltaY)) * 0.01), e.clientX, e.clientY);
      } else if (v.s > 1) {
        setView(clamp({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }));
      } else {
        const now = performance.now();
        if (now - lastStep.current < STEP_MS || Math.abs(e.deltaY) + Math.abs(e.deltaX) < 4) return;
        lastStep.current = now;
        stepRef.current(e.deltaY + e.deltaX > 0 ? 1 : -1);
      }
    };
    box.addEventListener('wheel', onWheel, { passive: false });
    return () => box.removeEventListener('wheel', onWheel);
  }, [zoomTo, clamp]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, select, textarea')) return;
      if (e.key === '+' || e.key === '=') zoomTo(viewRef.current.s * 1.5);
      else if (e.key === '-' || e.key === '_') zoomTo(viewRef.current.s / 1.5);
      else if (e.key === '0') setView(FIT);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [zoomTo]);

  const onPointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('button')) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      pinch.current = { dist: Math.hypot(a.x - b.x, a.y - b.y), view: viewRef.current };
    }
    setDragging(true);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size >= 2 && pinch.current) {
      const [a, b] = [...pointers.current.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      zoomTo(pinch.current.view.s * (dist / pinch.current.dist), (a.x + b.x) / 2, (a.y + b.y) / 2, pinch.current.view);
    } else if (viewRef.current.s > 1) {
      const v = viewRef.current;
      setView(clamp({ ...v, x: v.x + e.clientX - prev.x, y: v.y + e.clientY - prev.y }));
    }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    if (pointers.current.size === 0) setDragging(false);
  };

  const fit = fitSize();
  const actual = () => fit && zoomTo(1 / fit.k);
  const zoomed = view.s > 1;
  const pct = fit ? Math.round(fit.k * view.s * 100) : 100;

  return (
    <div
      ref={boxRef}
      className={`dup-viewer zoom-viewer ${zoomed ? 'zoomed' : ''} ${dragging && zoomed ? 'dragging' : ''} ${className ?? ''}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={(e) => (zoomed ? setView(FIT) : zoomTo(2.5, e.clientX, e.clientY))}
    >
      <img
        ref={imgRef}
        src={src}
        decoding="async"
        draggable={false}
        onLoad={() => setView((v) => ({ ...v }))}
        style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})` }}
      />
      <div className="zoom-controls" onDoubleClick={(e) => e.stopPropagation()}>
        <button className="icon" title="Zoom out (-)" onClick={() => zoomTo(view.s / 1.5)} disabled={!zoomed}>−</button>
        <span className="zoom-pct small" title="Zoom relative to the photo's real pixels">{pct}%</span>
        <button className="icon" title="Zoom in (+)" onClick={() => zoomTo(view.s * 1.5)}>+</button>
        <button className="icon" title="Fit to box (0)" onClick={() => setView(FIT)} disabled={!zoomed}>Fit</button>
        <button className="icon" title="Actual pixels (100%)" onClick={actual} disabled={!fit || fit.k >= 1}>1:1</button>
      </div>
      {children}
    </div>
  );
}
