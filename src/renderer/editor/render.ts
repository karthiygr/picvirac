import { HSL_BAND_HUES, HSL_BANDS, IDENTITY_CURVE, canvas, getRaster, type Adjustments, type CurvePoint, type Doc, type Layer } from './model';

const smoothstep = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** Monotone cubic (Fritsch–Carlson) interpolation of curve points into a 256-entry table. */
export function curveTable(points: CurvePoint[]): Float32Array {
  const pts = [...points].sort((a, b) => a[0] - b[0]);
  const n = pts.length;
  const out = new Float32Array(256);
  if (n < 2) {
    for (let i = 0; i < 256; i++) out[i] = i / 255;
    return out;
  }
  const dx: number[] = [];
  const slope: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    dx.push(pts[i + 1][0] - pts[i][0] || 1e-6);
    slope.push((pts[i + 1][1] - pts[i][1]) / dx[i]);
  }
  const m = new Array<number>(n);
  m[0] = slope[0];
  m[n - 1] = slope[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = slope[i - 1] * slope[i] <= 0 ? 0 : (slope[i - 1] + slope[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (slope[i] === 0) {
      m[i] = m[i + 1] = 0;
      continue;
    }
    const a = m[i] / slope[i];
    const b = m[i + 1] / slope[i];
    const s = a * a + b * b;
    if (s > 9) {
      const t = 3 / Math.sqrt(s);
      m[i] = t * a * slope[i];
      m[i + 1] = t * b * slope[i];
    }
  }
  let seg = 0;
  for (let i = 0; i < 256; i++) {
    const x = i / 255;
    if (x <= pts[0][0]) {
      out[i] = pts[0][1];
      continue;
    }
    if (x >= pts[n - 1][0]) {
      out[i] = pts[n - 1][1];
      continue;
    }
    while (seg < n - 2 && x > pts[seg + 1][0]) seg++;
    const h = dx[seg];
    const t = (x - pts[seg][0]) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    out[i] =
      (2 * t3 - 3 * t2 + 1) * pts[seg][1] +
      (t3 - 2 * t2 + t) * h * m[seg] +
      (-2 * t3 + 3 * t2) * pts[seg + 1][1] +
      (t3 - t2) * h * m[seg + 1];
  }
  return out;
}

function toneLut(a: Adjustments): Uint8ClampedArray {
  const curve = a.curve === IDENTITY_CURVE ? null : curveTable(a.curve);
  const gain = Math.pow(2, a.exposure);
  const c = a.contrast / 100;
  const contrast = c >= 0 ? 1 + c * 1.5 : 1 + c;
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) {
    let x = (v / 255) * gain;
    x = (x - 0.5) * contrast + 0.5;
    x += (a.shadows / 100) * 0.3 * (1 - smoothstep(0, 0.55, x));
    x += (a.highlights / 100) * 0.3 * smoothstep(0.45, 1, x);
    x = Math.min(1, Math.max(0, x));
    if (curve) x = curve[Math.round(x * 255)];
    lut[v] = Math.round(x * 255);
  }
  return lut;
}

export function isIdentity(a: Adjustments): boolean {
  return (
    !a.exposure && !a.contrast && !a.highlights && !a.shadows && !a.temperature && !a.tint && !a.vibrance &&
    !a.saturation && !a.vignette && a.curve.length === 2 && a.curve[0][0] === 0 && a.curve[0][1] === 0 &&
    a.curve[1][0] === 1 && a.curve[1][1] === 1 && HSL_BANDS.every((b) => !a.hsl[b].h && !a.hsl[b].s && !a.hsl[b].l)
  );
}

export function applyAdjustments(img: ImageData, a: Adjustments) {
  if (isIdentity(a)) return;
  const { data, width, height } = img;
  const lut = toneLut(a);
  const tR = 1 + (a.temperature / 100) * 0.25;
  const tB = 1 - (a.temperature / 100) * 0.25;
  const tG = 1 + (a.tint / 100) * 0.2;
  const satMul = 1 + a.saturation / 100;
  const vib = a.vibrance / 100;
  const bands = HSL_BANDS.map((b) => ({ hue: HSL_BAND_HUES[b], ...a.hsl[b] }));
  const useHsl = bands.some((b) => b.h || b.s || b.l);
  const useColor = useHsl || satMul !== 1 || vib !== 0;
  const vig = a.vignette / 100;
  const cx = width / 2;
  const cy = height / 2;
  const maxD = Math.sqrt(cx * cx + cy * cy);

  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      let r = lut[data[i]] * tR;
      let g = lut[data[i + 1]] * tG;
      let b = lut[data[i + 2]] * tB;
      if (useColor) {
        r /= 255;
        g /= 255;
        b /= 255;
        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        let l = (max + min) / 2;
        let s = 0;
        let h = 0;
        const d = max - min;
        if (d > 1e-6) {
          s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
          if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
          else if (max === g) h = ((b - r) / d + 2) * 60;
          else h = ((r - g) / d + 4) * 60;
        }
        if (useHsl && s > 0) {
          let dh = 0;
          let ds = 0;
          let dl = 0;
          for (const band of bands) {
            let dist = Math.abs(h - band.hue);
            if (dist > 180) dist = 360 - dist;
            const w = Math.max(0, 1 - dist / 45);
            if (w > 0) {
              dh += band.h * w;
              ds += band.s * w;
              dl += band.l * w;
            }
          }
          h = (h + dh * 0.3 + 360) % 360;
          s = Math.min(1, Math.max(0, s * (1 + ds / 100)));
          l = Math.min(1, Math.max(0, l + (dl / 100) * 0.25 * s));
        }
        s = s * satMul;
        if (vib) s += vib * (1 - s) * s * 1.5;
        s = Math.min(1, Math.max(0, s));
        if (s <= 1e-6) {
          r = g = b = l * 255;
        } else {
          const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
          const p = 2 * l - q;
          const hk = h / 360;
          r = hue2rgb(p, q, hk + 1 / 3) * 255;
          g = hue2rgb(p, q, hk) * 255;
          b = hue2rgb(p, q, hk - 1 / 3) * 255;
        }
      }
      if (vig) {
        const dx = x - cx;
        const dy = y - cy;
        const f = 1 + vig * smoothstep(0.35, 1, Math.sqrt(dx * dx + dy * dy) / maxD);
        r *= f;
        g *= f;
        b *= f;
      }
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
    }
  }
}

function hue2rgb(p: number, q: number, t: number) {
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

const processedCache = new Map<string, { key: string; canvas: HTMLCanvasElement }>();

function processedLayer(layer: Layer, scale: number, cacheTag: string): HTMLCanvasElement {
  const w = Math.max(1, Math.round(layer.width * scale));
  const h = Math.max(1, Math.round(layer.height * scale));
  const key = `${layer.sourceId}|${w}x${h}|${JSON.stringify(layer.adjust)}`;
  const cacheKey = `${cacheTag}:${layer.id}`;
  const hit = processedCache.get(cacheKey);
  if (hit && hit.key === key) return hit.canvas;
  const c = canvas(w, h);
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(getRaster(layer.sourceId), 0, 0, w, h);
  if (!isIdentity(layer.adjust)) {
    const img = ctx.getImageData(0, 0, w, h);
    applyAdjustments(img, layer.adjust);
    ctx.putImageData(img, 0, 0);
  }
  processedCache.set(cacheKey, { key, canvas: c });
  return c;
}

/** Renders the document at the given scale into `target` (resized to fit). */
export function renderDoc(doc: Doc, scale: number, target: HTMLCanvasElement, cacheTag = 'preview') {
  const W = Math.max(1, Math.round(doc.width * scale));
  const H = Math.max(1, Math.round(doc.height * scale));
  if (target.width !== W) target.width = W;
  if (target.height !== H) target.height = H;
  const ctx = target.getContext('2d')!;
  ctx.clearRect(0, 0, W, H);
  for (const layer of doc.layers) {
    if (!layer.visible || layer.opacity <= 0) continue;
    let src: HTMLCanvasElement = processedLayer(layer, scale, cacheTag);
    if (layer.maskId) {
      const masked = canvas(src.width, src.height);
      const mctx = masked.getContext('2d')!;
      mctx.drawImage(src, 0, 0);
      mctx.globalCompositeOperation = 'destination-in';
      mctx.drawImage(getRaster(layer.maskId), 0, 0, src.width, src.height);
      src = masked;
    }
    ctx.save();
    ctx.globalAlpha = layer.opacity;
    ctx.globalCompositeOperation = layer.blend;
    ctx.drawImage(src, Math.round(layer.x * scale), Math.round(layer.y * scale));
    ctx.restore();
  }
  if (cacheTag !== 'preview') for (const k of [...processedCache.keys()]) if (k.startsWith(cacheTag + ':')) processedCache.delete(k);
}

export function renderFull(doc: Doc): HTMLCanvasElement {
  const c = canvas(doc.width, doc.height);
  renderDoc(doc, 1, c, 'full');
  return c;
}
