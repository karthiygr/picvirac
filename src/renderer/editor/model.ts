export type BlendMode =
  | 'source-over' | 'multiply' | 'screen' | 'overlay' | 'darken' | 'lighten' | 'color-dodge' | 'color-burn'
  | 'hard-light' | 'soft-light' | 'difference' | 'exclusion' | 'hue' | 'saturation' | 'color' | 'luminosity';

export const BLEND_MODES: { id: BlendMode; label: string }[] = [
  { id: 'source-over', label: 'Normal' },
  { id: 'multiply', label: 'Multiply' },
  { id: 'screen', label: 'Screen' },
  { id: 'overlay', label: 'Overlay' },
  { id: 'darken', label: 'Darken' },
  { id: 'lighten', label: 'Lighten' },
  { id: 'color-dodge', label: 'Color Dodge' },
  { id: 'color-burn', label: 'Color Burn' },
  { id: 'hard-light', label: 'Hard Light' },
  { id: 'soft-light', label: 'Soft Light' },
  { id: 'difference', label: 'Difference' },
  { id: 'exclusion', label: 'Exclusion' },
  { id: 'hue', label: 'Hue' },
  { id: 'saturation', label: 'Saturation' },
  { id: 'color', label: 'Color' },
  { id: 'luminosity', label: 'Luminosity' },
];

export const HSL_BANDS = ['red', 'orange', 'yellow', 'green', 'aqua', 'blue', 'purple', 'magenta'] as const;
export type HslBand = (typeof HSL_BANDS)[number];
export const HSL_BAND_HUES: Record<HslBand, number> = {
  red: 0, orange: 30, yellow: 60, green: 120, aqua: 180, blue: 240, purple: 270, magenta: 300,
};

export interface HslShift {
  h: number;
  s: number;
  l: number;
}

export type CurvePoint = [number, number];

export interface Adjustments {
  exposure: number;
  contrast: number;
  highlights: number;
  shadows: number;
  temperature: number;
  tint: number;
  vibrance: number;
  saturation: number;
  vignette: number;
  curve: CurvePoint[];
  hsl: Record<HslBand, HslShift>;
}

export const IDENTITY_CURVE: CurvePoint[] = [[0, 0], [1, 1]];

export function defaultAdjustments(): Adjustments {
  return {
    exposure: 0, contrast: 0, highlights: 0, shadows: 0, temperature: 0, tint: 0,
    vibrance: 0, saturation: 0, vignette: 0,
    curve: IDENTITY_CURVE,
    hsl: Object.fromEntries(HSL_BANDS.map((b) => [b, { h: 0, s: 0, l: 0 }])) as Record<HslBand, HslShift>,
  };
}

export interface Layer {
  id: string;
  name: string;
  sourceId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  opacity: number;
  blend: BlendMode;
  visible: boolean;
  adjust: Adjustments;
  maskId: string | null;
}

export interface Doc {
  width: number;
  height: number;
  layers: Layer[];
  activeId: string;
  sourcePath: string | null;
  name: string;
}

export type Raster = ImageBitmap | HTMLCanvasElement | OffscreenCanvas;

const store = new Map<string, Raster>();
let counter = 0;
export function newId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${(counter++).toString(36)}`;
}
export function putRaster(r: Raster, id = newId('r')): string {
  store.set(id, r);
  return id;
}
/** Frees rasters that none of `docs` reference (the in-progress mask stroke is kept). */
export function pruneRasters(docs: Doc[]) {
  const live = new Set<string>(['working-mask']);
  for (const d of docs) for (const l of d.layers) {
    live.add(l.sourceId);
    if (l.maskId) live.add(l.maskId);
  }
  for (const id of store.keys()) if (!live.has(id)) store.delete(id);
}
export function getRaster(id: string): Raster {
  const r = store.get(id);
  if (!r) throw new Error(`Missing raster ${id}`);
  return r;
}

export function makeLayer(name: string, sourceId: string, width: number, height: number, x = 0, y = 0): Layer {
  return {
    id: newId('layer'), name, sourceId, x, y, width, height, opacity: 1, blend: 'source-over', visible: true,
    adjust: defaultAdjustments(), maskId: null,
  };
}

export function newDoc(name: string, bitmap: Raster, sourcePath: string | null): Doc {
  const layer = makeLayer('Background', putRaster(bitmap), bitmap.width, bitmap.height);
  return { width: bitmap.width, height: bitmap.height, layers: [layer], activeId: layer.id, sourcePath, name };
}

export function canvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

function transformRaster(id: string, kind: 'cw' | 'ccw' | 'flipH' | 'flipV'): string {
  const src = getRaster(id);
  const rotate = kind === 'cw' || kind === 'ccw';
  const c = canvas(rotate ? src.height : src.width, rotate ? src.width : src.height);
  const ctx = c.getContext('2d')!;
  if (kind === 'cw') {
    ctx.translate(c.width, 0);
    ctx.rotate(Math.PI / 2);
  } else if (kind === 'ccw') {
    ctx.translate(0, c.height);
    ctx.rotate(-Math.PI / 2);
  } else if (kind === 'flipH') {
    ctx.translate(c.width, 0);
    ctx.scale(-1, 1);
  } else {
    ctx.translate(0, c.height);
    ctx.scale(1, -1);
  }
  ctx.drawImage(src, 0, 0);
  return putRaster(c);
}

export function transformDoc(doc: Doc, kind: 'cw' | 'ccw' | 'flipH' | 'flipV'): Doc {
  const W = doc.width;
  const H = doc.height;
  const rotate = kind === 'cw' || kind === 'ccw';
  const layers = doc.layers.map((l) => {
    let { x, y, width, height } = l;
    if (kind === 'cw') [x, y, width, height] = [H - l.y - l.height, l.x, l.height, l.width];
    else if (kind === 'ccw') [x, y, width, height] = [l.y, W - l.x - l.width, l.height, l.width];
    else if (kind === 'flipH') x = W - l.x - l.width;
    else y = H - l.y - l.height;
    return {
      ...l, x, y, width, height,
      sourceId: transformRaster(l.sourceId, kind),
      maskId: l.maskId ? transformRaster(l.maskId, kind) : null,
    };
  });
  return { ...doc, width: rotate ? H : W, height: rotate ? W : H, layers };
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function cropDoc(doc: Doc, r: Rect): Doc {
  const x = Math.round(r.x);
  const y = Math.round(r.y);
  return {
    ...doc,
    width: Math.max(1, Math.round(r.w)),
    height: Math.max(1, Math.round(r.h)),
    layers: doc.layers.map((l) => ({ ...l, x: l.x - x, y: l.y - y })),
  };
}

export function activeLayer(doc: Doc): Layer {
  return doc.layers.find((l) => l.id === doc.activeId) ?? doc.layers[doc.layers.length - 1];
}

export function updateLayer(doc: Doc, id: string, patch: Partial<Layer>): Doc {
  return { ...doc, layers: doc.layers.map((l) => (l.id === id ? { ...l, ...patch } : l)) };
}

export const PRESETS: { name: string; adjust: Partial<Adjustments> }[] = [
  { name: 'Original', adjust: {} },
  { name: 'Vivid', adjust: { contrast: 20, vibrance: 40, saturation: 10, shadows: 10 } },
  { name: 'Black & White', adjust: { saturation: -100, contrast: 25 } },
  { name: 'Warm', adjust: { temperature: 35, tint: 5, vibrance: 15 } },
  { name: 'Cool', adjust: { temperature: -35, vibrance: 10 } },
  { name: 'Matte', adjust: { contrast: -15, curve: [[0, 0.12], [0.5, 0.5], [1, 0.92]], saturation: -10 } },
  { name: 'Faded Film', adjust: { curve: [[0, 0.1], [0.3, 0.32], [0.7, 0.72], [1, 0.95]], saturation: -25, temperature: 15, vignette: -30 } },
  { name: 'Dramatic', adjust: { contrast: 45, highlights: -40, shadows: 25, vibrance: 20, vignette: -45 } },
  { name: 'Portrait Glow', adjust: { exposure: 0.15, contrast: -10, highlights: -20, temperature: 12 } },
];
