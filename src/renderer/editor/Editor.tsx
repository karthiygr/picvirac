import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { OpenRequest } from '../App';
import { ai } from '../ai/client';
import type { Face } from '../ai/yunet';
import { api, basename } from '../api';
import { canvasToBytes, copyExif, isJpeg, loadBitmap } from '../image';
import { ensureDownloaded } from '../models';
import { Curves } from './Curves';
import { useHistory } from './history';
import {
  BLEND_MODES, HSL_BANDS, PRESETS, activeLayer, canvas, cropDoc, defaultAdjustments, getRaster, makeLayer, newDoc,
  pruneRasters, putRaster, transformDoc, updateLayer, type Adjustments, type BlendMode, type Doc, type HslBand, type Layer, type Rect,
} from './model';
import { renderDoc, renderFull } from './render';

type Tool = 'move' | 'crop' | 'mask' | 'faces';
type Panel = 'light' | 'color' | 'hsl' | 'curves' | 'presets';

const PREVIEW_MAX = 1600;
const ASPECTS: [string, number | null][] = [['Free', null], ['1:1', 1], ['4:5', 4 / 5], ['4:3', 4 / 3], ['3:2', 3 / 2], ['16:9', 16 / 9]];
const BAND_COLORS: Record<HslBand, string> = {
  red: '#ef4444', orange: '#f97316', yellow: '#eab308', green: '#22c55e', aqua: '#06b6d4', blue: '#3b82f6', purple: '#8b5cf6', magenta: '#d946ef',
};

function Slider(props: { label: string; value: number; min: number; max: number; step?: number; onChange: (v: number) => void }) {
  const { label, value, min, max, step = 1, onChange } = props;
  return (
    <label className="slider" onDoubleClick={() => onChange(Math.min(max, Math.max(min, 0)))} title="Double-click to reset">
      <span>{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      <output>{step < 1 ? value.toFixed(2) : value}</output>
    </label>
  );
}

export function Editor({ open, onInspect }: { open: OpenRequest | null; onInspect: (path: string) => void }) {
  const history = useHistory();
  const [transient, setTransient] = useState<Doc | null>(null);
  const doc = transient ?? history.doc;
  const [tool, setTool] = useState<Tool>('move');
  const [panel, setPanel] = useState<Panel>('light');
  const [zoom, setZoom] = useState<number | 'fit'>('fit');
  const [fitScale, setFitScale] = useState(1);
  const [faces, setFaces] = useState<Face[]>([]);
  const [faceThreshold, setFaceThreshold] = useState(0.6);
  const [crop, setCrop] = useState<Rect | null>(null);
  const [aspect, setAspect] = useState<number | null>(null);
  const [brush, setBrush] = useState({ size: 80, mode: 'hide' as 'hide' | 'reveal' });
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportOpts, setExportOpts] = useState({ format: 'image/jpeg', quality: 0.92, keepMeta: true, stripGps: true });
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ kind: string; start: [number, number]; origin?: Layer; maskCanvas?: HTMLCanvasElement; last?: [number, number] } | null>(null);

  const previewScale = doc ? Math.min(1, PREVIEW_MAX / Math.max(doc.width, doc.height)) : 1;
  const displayScale = zoom === 'fit' ? fitScale : zoom;

  const editedRef = useRef(false);
  editedRef.current = history.entries.length > 1;
  const openPath = useCallback(
    async (path: string) => {
      if (editedRef.current && !window.confirm('Open another photo? Unexported edits and undo history will be lost.')) return;
      setBusy(true);
      setStatus(null);
      try {
        const bmp = await loadBitmap(path);
        history.reset(newDoc(basename(path), bmp, path), 'Open');
        setFaces([]);
        setCrop(null);
        setZoom('fit');
      } catch (e) {
        setStatus(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [history.reset],
  );

  useEffect(() => {
    pruneRasters(history.entries.map((e) => e.doc));
  }, [history.entries]);

  useEffect(() => {
    if (open) openPath(open.path);
  }, [open, openPath]);

  useEffect(() => {
    if (doc && canvasRef.current) {
      const id = requestAnimationFrame(() => renderDoc(doc, previewScale, canvasRef.current!));
      return () => cancelAnimationFrame(id);
    }
  }, [doc, previewScale]);

  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el || !doc) return;
    const update = () => setFitScale(Math.min((el.clientWidth - 48) / doc.width, (el.clientHeight - 48) / doc.height, 4));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [doc?.width, doc?.height, !!doc]);

  const commit = (next: Doc, label: string, coalesce = false) => {
    setTransient(null);
    history.commit(next, label, coalesce);
  };

  const layer = doc ? activeLayer(doc) : null;

  const setAdjust = (patch: Partial<Adjustments>, label: string) => {
    if (!doc || !layer) return;
    commit(updateLayer(doc, layer.id, { adjust: { ...layer.adjust, ...patch } }), label, true);
  };
  const setLayer = (patch: Partial<Layer>, label: string, coalesce = false) => {
    if (!doc || !layer) return;
    commit(updateLayer(doc, layer.id, patch), label, coalesce);
  };

  const openDialog = async () => {
    const [p] = await api.openImages(false);
    if (p) openPath(p);
  };

  const addImageLayer = async () => {
    if (!doc) return;
    const [p] = await api.openImages(false);
    if (!p) return;
    const bmp = await loadBitmap(p);
    const s = Math.min(1, doc.width / bmp.width, doc.height / bmp.height);
    const w = bmp.width * s;
    const h = bmp.height * s;
    const l = makeLayer(basename(p), putRaster(bmp), w, h, (doc.width - w) / 2, (doc.height - h) / 2);
    commit({ ...doc, layers: [...doc.layers, l], activeId: l.id }, 'Add layer');
  };

  const duplicateLayer = () => {
    if (!doc || !layer) return;
    const copy = { ...makeLayer(layer.name + ' copy', layer.sourceId, layer.width, layer.height, layer.x, layer.y), adjust: layer.adjust, blend: layer.blend, opacity: layer.opacity, maskId: layer.maskId };
    const idx = doc.layers.findIndex((l) => l.id === layer.id);
    const layers = [...doc.layers];
    layers.splice(idx + 1, 0, copy);
    commit({ ...doc, layers, activeId: copy.id }, 'Duplicate layer');
  };

  const deleteLayer = () => {
    if (!doc || !layer || doc.layers.length < 2) return;
    const layers = doc.layers.filter((l) => l.id !== layer.id);
    commit({ ...doc, layers, activeId: layers[layers.length - 1].id }, 'Delete layer');
  };

  const moveLayer = (dir: 1 | -1) => {
    if (!doc || !layer) return;
    const i = doc.layers.findIndex((l) => l.id === layer.id);
    const j = i + dir;
    if (j < 0 || j >= doc.layers.length) return;
    const layers = [...doc.layers];
    [layers[i], layers[j]] = [layers[j], layers[i]];
    commit({ ...doc, layers }, dir > 0 ? 'Move layer up' : 'Move layer down');
  };

  const maskAction = (kind: 'add' | 'remove' | 'invert') => {
    if (!layer) return;
    if (kind === 'remove') return setLayer({ maskId: null }, 'Remove mask');
    const src = getRaster(layer.sourceId);
    const c = canvas(src.width, src.height);
    const ctx = c.getContext('2d')!;
    if (kind === 'add') {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, c.width, c.height);
      setTool('mask');
      return setLayer({ maskId: putRaster(c) }, 'Add mask');
    }
    if (!layer.maskId) return;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.globalCompositeOperation = 'destination-out';
    ctx.drawImage(getRaster(layer.maskId), 0, 0, c.width, c.height);
    setLayer({ maskId: putRaster(c) }, 'Invert mask');
  };

  const transform = (kind: 'cw' | 'ccw' | 'flipH' | 'flipV') => {
    if (!doc) return;
    setFaces([]);
    commit(transformDoc(doc, kind), { cw: 'Rotate right', ccw: 'Rotate left', flipH: 'Flip horizontal', flipV: 'Flip vertical' }[kind]);
  };

  const detect = async () => {
    if (!doc || !canvasRef.current) return;
    setBusy(true);
    setStatus('Detecting faces…');
    try {
      await ensureDownloaded('yunet');
      const bmp = await createImageBitmap(canvasRef.current);
      const found = await ai().faces(bmp, faceThreshold);
      const f = found.map((x) => ({
        ...x, x: x.x / previewScale, y: x.y / previewScale, w: x.w / previewScale, h: x.h / previewScale,
        landmarks: x.landmarks.map(([a, b]) => [a / previewScale, b / previewScale] as [number, number]),
      }));
      setFaces(f);
      setStatus(`${f.length} face${f.length === 1 ? '' : 's'} found`);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const blurFaces = () => {
    if (!doc || !faces.length) return;
    const full = renderFull(doc);
    const c = canvas(doc.width, doc.height);
    const ctx = c.getContext('2d')!;
    for (const f of faces) {
      const pad = 0.15;
      const x = Math.max(0, f.x - f.w * pad);
      const y = Math.max(0, f.y - f.h * pad);
      const w = Math.min(doc.width - x, f.w * (1 + 2 * pad));
      const h = Math.min(doc.height - y, f.h * (1 + 2 * pad));
      const tiny = canvas(Math.max(1, w / 16), Math.max(1, h / 16));
      tiny.getContext('2d')!.drawImage(full, x, y, w, h, 0, 0, tiny.width, tiny.height);
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
      ctx.clip();
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(tiny, x, y, w, h);
      ctx.restore();
    }
    const l = makeLayer('Blurred faces', putRaster(c), doc.width, doc.height);
    commit({ ...doc, layers: [...doc.layers, l], activeId: l.id }, 'Blur faces');
  };

  const cropToFace = (f: Face) => {
    if (!doc) return;
    const size = Math.max(f.w, f.h) * 2.6;
    let w = Math.min(doc.width, size * 0.8);
    let h = Math.min(doc.height, size);
    const r = Math.min(w / 0.8, h);
    w = r * 0.8;
    h = r;
    const x = Math.min(Math.max(0, f.x + f.w / 2 - w / 2), doc.width - w);
    const y = Math.min(Math.max(0, f.y + f.h * 0.6 - h / 2), doc.height - h);
    setFaces([]);
    commit(cropDoc(doc, { x, y, w, h }), 'Crop to face');
  };

  const doExport = async () => {
    if (!doc) return;
    setBusy(true);
    try {
      const full = renderFull(doc);
      let bytes = await canvasToBytes(full, exportOpts.format, exportOpts.quality);
      const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[exportOpts.format]!;
      if (exportOpts.format === 'image/jpeg' && exportOpts.keepMeta && doc.sourcePath) {
        const src = await api.readFile(doc.sourcePath);
        if (isJpeg(src)) {
          try {
            bytes = copyExif(src, bytes, exportOpts.stripGps);
          } catch {
            /* source has unreadable EXIF; export without it */
          }
        }
      }
      const name = doc.name.replace(/\.[^.]+$/, '') + '-edited.' + ext;
      const saved = await api.saveFile(name, bytes, [{ name: ext.toUpperCase(), extensions: [ext] }]);
      if (saved) setStatus(`Exported ${basename(saved)}`);
      setExportOpen(false);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if ((e.target as HTMLElement).tagName === 'INPUT' && (e.target as HTMLInputElement).type !== 'range') return;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) history.redo();
        else history.undo();
      } else if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        history.redo();
      } else if (mod && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        openDialog();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const docPoint = (e: React.PointerEvent): [number, number] => {
    const r = canvasRef.current!.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * doc!.width, ((e.clientY - r.top) / r.height) * doc!.height];
  };

  const paintDab = (c: HTMLCanvasElement, l: Layer, from: [number, number], to: [number, number]) => {
    const ctx = c.getContext('2d')!;
    const sx = c.width / l.width;
    const sy = c.height / l.height;
    const radius = Math.max(0.5, (brush.size / 2) * sx);
    ctx.globalCompositeOperation = brush.mode === 'hide' ? 'destination-out' : 'source-over';
    const dist = Math.hypot(to[0] - from[0], to[1] - from[1]) * sx;
    const steps = Math.max(1, Math.ceil(dist / (radius * 0.25)));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const px = (from[0] + (to[0] - from[0]) * t - l.x) * sx;
      const py = (from[1] + (to[1] - from[1]) * t - l.y) * sy;
      const g = ctx.createRadialGradient(px, py, 0, px, py, radius);
      g.addColorStop(0, 'rgba(255,255,255,0.5)');
      g.addColorStop(0.6, 'rgba(255,255,255,0.3)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(px - radius, py - radius, radius * 2, radius * 2);
    }
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (!doc || !layer) return;
    const p = docPoint(e);
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    if (tool === 'move') drag.current = { kind: 'move', start: p, origin: layer };
    else if (tool === 'crop') {
      drag.current = { kind: 'crop', start: p };
      setCrop({ x: p[0], y: p[1], w: 0, h: 0 });
    } else if (tool === 'mask') {
      const src = getRaster(layer.sourceId);
      const c = canvas(src.width, src.height);
      const ctx = c.getContext('2d')!;
      if (layer.maskId) ctx.drawImage(getRaster(layer.maskId), 0, 0, c.width, c.height);
      else {
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, c.width, c.height);
      }
      paintDab(c, layer, p, p);
      drag.current = { kind: 'mask', start: p, last: p, maskCanvas: c, origin: layer };
      setTransient(updateLayer(doc, layer.id, { maskId: putRaster(c, 'working-mask') }));
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || !doc) return;
    const p = docPoint(e);
    if (d.kind === 'move' && d.origin) {
      setTransient(updateLayer(history.doc!, d.origin.id, { x: d.origin.x + p[0] - d.start[0], y: d.origin.y + p[1] - d.start[1] }));
    } else if (d.kind === 'crop') {
      let w = p[0] - d.start[0];
      let h = p[1] - d.start[1];
      if (aspect) h = (Math.sign(h) || 1) * Math.abs(w) / aspect;
      const x = Math.max(0, Math.min(d.start[0], d.start[0] + w));
      const y = Math.max(0, Math.min(d.start[1], d.start[1] + h));
      setCrop({ x, y, w: Math.min(Math.abs(w), doc.width - x), h: Math.min(Math.abs(h), doc.height - y) });
    } else if (d.kind === 'mask' && d.maskCanvas && d.origin && d.last) {
      paintDab(d.maskCanvas, d.origin, d.last, p);
      d.last = p;
      setTransient(updateLayer(history.doc!, d.origin.id, { maskId: putRaster(d.maskCanvas, 'working-mask') }));
    }
  };

  const onPointerUp = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.kind === 'move' && transient) commit(transient, 'Move layer');
    else if (d.kind === 'mask' && d.maskCanvas && d.origin) {
      commit(updateLayer(history.doc!, d.origin.id, { maskId: putRaster(d.maskCanvas) }), 'Paint mask');
    } else setTransient(null);
  };

  if (!doc || !layer) {
    return (
      <div className="empty" onDragOver={(e) => e.preventDefault()} onDrop={(e) => {
        e.preventDefault();
        const f = e.dataTransfer.files[0];
        if (f) openPath(api.pathForFile(f));
      }}>
        <div className="card center">
          <h2>Open a photo to start editing</h2>
          <p className="muted">Drop an image here, or</p>
          <button className="primary" onClick={openDialog} disabled={busy}>Open image… (Ctrl/⌘+O)</button>
          {status && <div className="error">{status}</div>}
        </div>
      </div>
    );
  }

  const a = layer.adjust;
  const W = doc.width * displayScale;
  const H = doc.height * displayScale;

  return (
    <div className="editor">
      <div className="toolbar">
        <button onClick={openDialog} title="Open (Ctrl/⌘+O)">Open</button>
        <button onClick={() => setExportOpen((v) => !v)} className={exportOpen ? 'active' : ''}>Export</button>
        <span className="sep" />
        <button onClick={history.undo} disabled={!history.canUndo} title="Undo (Ctrl/⌘+Z)">Undo</button>
        <button onClick={history.redo} disabled={!history.canRedo} title="Redo (Ctrl/⌘+Shift+Z)">Redo</button>
        <span className="sep" />
        {(['move', 'crop', 'mask', 'faces'] as Tool[]).map((t) => (
          <button key={t} className={tool === t ? 'active' : ''} onClick={() => setTool(t)}>
            {{ move: 'Move', crop: 'Crop', mask: 'Mask brush', faces: 'Faces' }[t]}
          </button>
        ))}
        <span className="sep" />
        <button onClick={() => transform('ccw')} title="Rotate left">⟲</button>
        <button onClick={() => transform('cw')} title="Rotate right">⟳</button>
        <button onClick={() => transform('flipH')} title="Flip horizontal">⇋</button>
        <button onClick={() => transform('flipV')} title="Flip vertical">⇵</button>
        <span className="sep" />
        <button onClick={() => setZoom('fit')} className={zoom === 'fit' ? 'active' : ''}>Fit</button>
        <button onClick={() => setZoom(1)}>100%</button>
        <button onClick={() => setZoom(Math.min(8, displayScale * 1.25))}>+</button>
        <button onClick={() => setZoom(Math.max(0.05, displayScale / 1.25))}>−</button>
        <span className="muted small">{Math.round(displayScale * 100)}% · {doc.width}×{doc.height}</span>
        <span className="grow" />
        {doc.sourcePath && <button onClick={() => onInspect(doc.sourcePath!)}>Photo info</button>}
      </div>

      {exportOpen && (
        <div className="popover export">
          <label className="field">
            <span>Format</span>
            <select value={exportOpts.format} onChange={(e) => setExportOpts({ ...exportOpts, format: e.target.value })}>
              <option value="image/jpeg">JPEG</option>
              <option value="image/png">PNG</option>
              <option value="image/webp">WebP</option>
            </select>
          </label>
          {exportOpts.format !== 'image/png' && (
            <Slider label="Quality" value={exportOpts.quality} min={0.5} max={1} step={0.01} onChange={(v) => setExportOpts({ ...exportOpts, quality: v })} />
          )}
          {exportOpts.format === 'image/jpeg' && (
            <>
              <label className="check"><input type="checkbox" checked={exportOpts.keepMeta} onChange={(e) => setExportOpts({ ...exportOpts, keepMeta: e.target.checked })} /> Keep camera metadata (EXIF)</label>
              <label className="check"><input type="checkbox" checked={exportOpts.stripGps} disabled={!exportOpts.keepMeta} onChange={(e) => setExportOpts({ ...exportOpts, stripGps: e.target.checked })} /> Remove GPS location</label>
            </>
          )}
          <button className="primary" onClick={doExport} disabled={busy}>Save…</button>
        </div>
      )}

      <div className="workspace">
        <div ref={stageRef} className={`stage tool-${tool}`}>
          <div className="canvas-wrap" style={{ width: W, height: H }}>
            <canvas ref={canvasRef} style={{ width: W, height: H }} />
            <svg
              className="overlay"
              viewBox={`0 0 ${doc.width} ${doc.height}`}
              style={{ width: W, height: H }}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
            >
              {tool === 'move' && (
                <rect x={layer.x} y={layer.y} width={layer.width} height={layer.height} className="layer-outline" vectorEffect="non-scaling-stroke" />
              )}
              {crop && tool === 'crop' && (
                <>
                  <path className="crop-shade" fillRule="evenodd" d={`M0 0H${doc.width}V${doc.height}H0Z M${crop.x} ${crop.y}h${crop.w}v${crop.h}h${-crop.w}Z`} />
                  <rect x={crop.x} y={crop.y} width={crop.w} height={crop.h} className="crop-rect" vectorEffect="non-scaling-stroke" />
                </>
              )}
              {faces.map((f, i) => (
                <g key={i} className="face">
                  <rect x={f.x} y={f.y} width={f.w} height={f.h} vectorEffect="non-scaling-stroke" />
                  {f.landmarks.map(([x, y], j) => (
                    <circle key={j} cx={x} cy={y} r={Math.max(2, f.w / 40)} />
                  ))}
                  <text x={f.x} y={f.y - 6} fontSize={Math.max(12, doc.width / 80)}>{Math.round(f.score * 100)}%</text>
                </g>
              ))}
            </svg>
          </div>
        </div>

        <aside className="side">
          {tool === 'crop' && (
            <section>
              <h4>Crop</h4>
              <div className="chips">
                {ASPECTS.map(([label, v]) => (
                  <button key={label} className={aspect === v ? 'active' : ''} onClick={() => setAspect(v)}>{label}</button>
                ))}
              </div>
              <p className="muted small">Drag on the image to select the area to keep.</p>
              <div className="row">
                <button className="primary" disabled={!crop || crop.w < 2 || crop.h < 2} onClick={() => { commit(cropDoc(doc, crop!), 'Crop'); setCrop(null); }}>Apply crop</button>
                <button onClick={() => setCrop(null)}>Cancel</button>
              </div>
            </section>
          )}
          {tool === 'mask' && (
            <section>
              <h4>Mask brush — {layer.name}</h4>
              <div className="chips">
                <button className={brush.mode === 'hide' ? 'active' : ''} onClick={() => setBrush({ ...brush, mode: 'hide' })}>Hide</button>
                <button className={brush.mode === 'reveal' ? 'active' : ''} onClick={() => setBrush({ ...brush, mode: 'reveal' })}>Reveal</button>
              </div>
              <Slider label="Size" value={brush.size} min={5} max={600} onChange={(v) => setBrush({ ...brush, size: v })} />
              <p className="muted small">Paint on the image to hide or reveal parts of the active layer.</p>
            </section>
          )}
          {tool === 'faces' && (
            <section>
              <h4>Face detection (YuNet, on-device)</h4>
              <Slider label="Confidence" value={faceThreshold} min={0.3} max={0.95} step={0.05} onChange={setFaceThreshold} />
              <div className="row">
                <button className="primary" onClick={detect} disabled={busy}>Detect faces</button>
                <button onClick={blurFaces} disabled={!faces.length}>Blur faces</button>
                <button onClick={() => setFaces([])} disabled={!faces.length}>Clear</button>
              </div>
              {faces.map((f, i) => (
                <div key={i} className="face-row">
                  Face {i + 1} · {Math.round(f.score * 100)}% · {Math.round(f.w)}×{Math.round(f.h)}
                  <button onClick={() => cropToFace(f)}>Crop to face</button>
                </div>
              ))}
            </section>
          )}

          <section>
            <h4>Layers</h4>
            <div className="layers">
              {[...doc.layers].reverse().map((l) => (
                <div key={l.id} className={l.id === layer.id ? 'layer active' : 'layer'} onClick={() => commit({ ...doc, activeId: l.id }, 'Select layer', true)}>
                  <input type="checkbox" checked={l.visible} title="Visible" onClick={(e) => e.stopPropagation()} onChange={(e) => commit(updateLayer(doc, l.id, { visible: e.target.checked }), 'Toggle visibility')} />
                  <span className="name">{l.name}</span>
                  {l.maskId && <span className="badge">mask</span>}
                </div>
              ))}
            </div>
            <div className="row wrap">
              <button onClick={addImageLayer}>+ Image</button>
              <button onClick={duplicateLayer}>Duplicate</button>
              <button onClick={() => moveLayer(1)}>Up</button>
              <button onClick={() => moveLayer(-1)}>Down</button>
              <button onClick={deleteLayer} disabled={doc.layers.length < 2}>Delete</button>
            </div>
            <label className="field inline">
              <span>Name</span>
              <input value={layer.name} onChange={(e) => setLayer({ name: e.target.value }, 'Rename layer', true)} />
            </label>
            <label className="field inline">
              <span>Blend</span>
              <select value={layer.blend} onChange={(e) => setLayer({ blend: e.target.value as BlendMode }, 'Blend mode')}>
                {BLEND_MODES.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
              </select>
            </label>
            <Slider label="Opacity" value={Math.round(layer.opacity * 100)} min={0} max={100} onChange={(v) => setLayer({ opacity: v / 100 }, 'Opacity', true)} />
            <div className="row wrap">
              {layer.maskId ? (
                <>
                  <button onClick={() => maskAction('invert')}>Invert mask</button>
                  <button onClick={() => maskAction('remove')}>Remove mask</button>
                </>
              ) : (
                <button onClick={() => maskAction('add')}>Add mask</button>
              )}
            </div>
          </section>

          <section>
            <div className="tabs">
              {(['light', 'color', 'hsl', 'curves', 'presets'] as Panel[]).map((p) => (
                <button key={p} className={panel === p ? 'active' : ''} onClick={() => setPanel(p)}>
                  {{ light: 'Light', color: 'Color', hsl: 'HSL', curves: 'Curves', presets: 'Presets' }[p]}
                </button>
              ))}
            </div>
            {panel === 'light' && (
              <>
                <Slider label="Exposure" value={a.exposure} min={-3} max={3} step={0.05} onChange={(v) => setAdjust({ exposure: v }, 'Exposure')} />
                <Slider label="Contrast" value={a.contrast} min={-100} max={100} onChange={(v) => setAdjust({ contrast: v }, 'Contrast')} />
                <Slider label="Highlights" value={a.highlights} min={-100} max={100} onChange={(v) => setAdjust({ highlights: v }, 'Highlights')} />
                <Slider label="Shadows" value={a.shadows} min={-100} max={100} onChange={(v) => setAdjust({ shadows: v }, 'Shadows')} />
                <Slider label="Vignette" value={a.vignette} min={-100} max={100} onChange={(v) => setAdjust({ vignette: v }, 'Vignette')} />
              </>
            )}
            {panel === 'color' && (
              <>
                <Slider label="Temperature" value={a.temperature} min={-100} max={100} onChange={(v) => setAdjust({ temperature: v }, 'Temperature')} />
                <Slider label="Tint" value={a.tint} min={-100} max={100} onChange={(v) => setAdjust({ tint: v }, 'Tint')} />
                <Slider label="Vibrance" value={a.vibrance} min={-100} max={100} onChange={(v) => setAdjust({ vibrance: v }, 'Vibrance')} />
                <Slider label="Saturation" value={a.saturation} min={-100} max={100} onChange={(v) => setAdjust({ saturation: v }, 'Saturation')} />
              </>
            )}
            {panel === 'hsl' && (
              <div className="hsl">
                {HSL_BANDS.map((b) => (
                  <div key={b} className="band">
                    <span className="dot" style={{ background: BAND_COLORS[b] }} /> <b>{b}</b>
                    {(['h', 's', 'l'] as const).map((k) => (
                      <Slider key={k} label={{ h: 'Hue', s: 'Sat', l: 'Lum' }[k]} value={a.hsl[b][k]} min={-100} max={100}
                        onChange={(v) => setAdjust({ hsl: { ...a.hsl, [b]: { ...a.hsl[b], [k]: v } } }, `HSL ${b} ${k}`)} />
                    ))}
                  </div>
                ))}
              </div>
            )}
            {panel === 'curves' && (
              <>
                <Curves points={a.curve} onChange={(c) => setAdjust({ curve: c }, 'Curves')} />
                <p className="muted small">Click to add a point, drag to move, double-click to remove.</p>
                <button onClick={() => setAdjust({ curve: defaultAdjustments().curve }, 'Reset curve')}>Reset curve</button>
              </>
            )}
            {panel === 'presets' && (
              <div className="chips">
                {PRESETS.map((p) => (
                  <button key={p.name} onClick={() => setAdjust({ ...defaultAdjustments(), ...p.adjust }, `Preset: ${p.name}`)}>{p.name}</button>
                ))}
              </div>
            )}
            <button className="link" onClick={() => setAdjust(defaultAdjustments(), 'Reset adjustments')}>Reset all adjustments</button>
          </section>

          <section>
            <h4>History</h4>
            <ol className="history">
              {history.entries.map((h, i) => (
                <li key={i} className={i === history.index ? 'active' : i > history.index ? 'future' : ''} onClick={() => history.jump(i)}>
                  {h.label}
                </li>
              ))}
            </ol>
          </section>
        </aside>
      </div>
      {status && <div className="statusbar">{status}</div>}
    </div>
  );
}
