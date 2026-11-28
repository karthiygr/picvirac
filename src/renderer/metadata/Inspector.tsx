import exifr from 'exifr';
import { useEffect, useState } from 'react';
import type { OpenRequest } from '../App';
import { ai } from '../ai/client';
import { sharpness } from '../ai/imageHash';
import { api, basename, formatBytes } from '../api';
import { canvasToBytes, isJpeg, loadBitmap, stripJpegMetadata } from '../image';
import { isInstalled } from '../models';

type Groups = Record<string, Record<string, unknown>>;

interface Computed {
  width: number;
  height: number;
  megapixels: number;
  histogram: { r: number[]; g: number[]; b: number[]; l: number[] };
  colors: string[];
  sharpness: number;
  faces: number | null;
}

const GROUP_LABELS: Record<string, string> = {
  ifd0: 'Image (TIFF/IFD0)', exif: 'Camera (EXIF)', gps: 'GPS location', iptc: 'IPTC', xmp: 'XMP', icc: 'Color profile (ICC)',
  ifd1: 'Thumbnail (IFD1)', interop: 'Interoperability', jfif: 'JFIF', ihdr: 'PNG header',
};

function formatValue(v: unknown): string {
  if (v == null) return '';
  if (v instanceof Date) return v.toLocaleString();
  if (v instanceof Uint8Array || v instanceof ArrayBuffer) return `<binary, ${formatBytes(v.byteLength)}>`;
  if (Array.isArray(v)) return v.length > 16 ? `[${v.slice(0, 16).map(formatValue).join(', ')}, …]` : v.map(formatValue).join(', ');
  if (typeof v === 'object') {
    const s = JSON.stringify(v);
    return s.length > 200 ? s.slice(0, 200) + '…' : s;
  }
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : v.toFixed(4).replace(/0+$/, '');
  return String(v);
}

function analyzePixels(bmp: ImageBitmap): Omit<Computed, 'faces'> {
  const s = Math.min(1, 512 / Math.max(bmp.width, bmp.height));
  const w = Math.max(3, Math.round(bmp.width * s));
  const h = Math.max(3, Math.round(bmp.height * s));
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  const hist = { r: new Array(256).fill(0), g: new Array(256).fill(0), b: new Array(256).fill(0), l: new Array(256).fill(0) };
  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>();
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
    hist.r[r]++;
    hist.g[g]++;
    hist.b[b]++;
    hist.l[Math.round(0.299 * r + 0.587 * g + 0.114 * b)]++;
    const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
    const e = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
    e.n++;
    e.r += r;
    e.g += g;
    e.b += b;
    buckets.set(key, e);
  }
  const colors = [...buckets.values()]
    .sort((a, b) => b.n - a.n)
    .slice(0, 8)
    .map((e) => `rgb(${Math.round(e.r / e.n)}, ${Math.round(e.g / e.n)}, ${Math.round(e.b / e.n)})`);
  return {
    width: bmp.width, height: bmp.height, megapixels: (bmp.width * bmp.height) / 1e6,
    histogram: hist, colors, sharpness: sharpness(bmp, w, h),
  };
}

function Histogram({ h }: { h: Computed['histogram'] }) {
  const max = Math.max(...h.l, ...h.r, ...h.g, ...h.b) || 1;
  const path = (arr: number[]) => 'M0,100 ' + arr.map((v, i) => `L${(i / 255) * 256},${100 - (v / max) * 100}`).join(' ') + ' L256,100 Z';
  return (
    <svg viewBox="0 0 256 100" className="histogram" preserveAspectRatio="none">
      <path d={path(h.r)} fill="#ef444466" />
      <path d={path(h.g)} fill="#22c55e66" />
      <path d={path(h.b)} fill="#3b82f666" />
      <path d={path(h.l)} fill="none" stroke="#fff" strokeWidth={0.6} />
    </svg>
  );
}

export function Inspector({ open, onOpen }: { open: OpenRequest | null; onOpen: (p: string) => void }) {
  const [path, setPath] = useState<string | null>(null);
  const [size, setSize] = useState(0);
  const [jpeg, setJpeg] = useState(false);
  const [groups, setGroups] = useState<Groups>({});
  const [computed, setComputed] = useState<Computed | null>(null);
  const [filter, setFilter] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = async (p: string) => {
    setPath(p);
    setMsg(null);
    setComputed(null);
    setGroups({});
    setBusy(true);
    try {
      const bytes = await api.readFile(p);
      setSize(bytes.byteLength);
      setJpeg(isJpeg(bytes));
      try {
        const meta = (await exifr.parse(bytes, {
          tiff: true, exif: true, gps: true, iptc: true, xmp: true, icc: true, ifd1: true, interop: true,
          jfif: true, ihdr: true, makerNote: false, userComment: true, mergeOutput: false, translateValues: true, reviveValues: true,
        })) as Groups | undefined;
        setGroups(meta ?? {});
      } catch {
        setGroups({});
      }
      const bmp = await loadBitmap(p);
      const px = analyzePixels(bmp);
      let faces: number | null = null;
      if (await isInstalled('yunet')) faces = (await ai().faces(bmp, 0.6)).length;
      else bmp.close();
      setComputed({ ...px, faces });
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (open) load(open.path);
  }, [open]);

  const choose = async () => {
    const [p] = await api.openImages(false);
    if (p) load(p);
  };

  const saveClean = async (all: boolean) => {
    if (!path) return;
    const bytes = await api.readFile(path);
    let out: Uint8Array;
    let ext = 'jpg';
    if (isJpeg(bytes)) out = stripJpegMetadata(bytes, all);
    else {
      const bmp = await loadBitmap(path);
      const c = document.createElement('canvas');
      c.width = bmp.width;
      c.height = bmp.height;
      c.getContext('2d')!.drawImage(bmp, 0, 0);
      out = await canvasToBytes(c, 'image/png');
      ext = 'png';
    }
    const name = basename(path).replace(/\.[^.]+$/, '') + (all ? '-clean.' : '-nogps.') + ext;
    const saved = await api.saveFile(name, out, [{ name: ext.toUpperCase(), extensions: [ext] }]);
    if (saved) setMsg(`Saved ${basename(saved)}`);
  };

  const gps = groups.gps as { latitude?: number; longitude?: number } | undefined;
  const total = Object.values(groups).reduce((n, g) => n + Object.keys(g ?? {}).length, 0);
  const f = filter.toLowerCase();

  return (
    <div className="page inspector">
      <div className="row">
        <button onClick={choose}>Open image…</button>
        {path && <code className="path">{path}</code>}
        <span className="grow" />
        {path && (
          <>
            <button onClick={() => onOpen(path)}>Open in editor</button>
            <button onClick={() => saveClean(false)} disabled={!gps?.latitude}>Save copy without GPS</button>
            <button onClick={() => saveClean(true)}>Save copy without metadata</button>
          </>
        )}
      </div>
      {msg && <div className="info">{msg}</div>}
      {busy && <div className="muted">Reading photo…</div>}
      {path && computed && (
        <div className="inspector-grid">
          <div className="panel">
            <img className="preview" src={api.fileUrl(path)} />
            <table className="table compact">
              <tbody>
                <tr><td>File</td><td>{basename(path)}</td></tr>
                <tr><td>Size</td><td>{formatBytes(size)}</td></tr>
                <tr><td>Dimensions</td><td>{computed.width} × {computed.height} ({computed.megapixels.toFixed(1)} MP)</td></tr>
                <tr><td>Format</td><td>{jpeg ? 'JPEG' : basename(path).split('.').pop()?.toUpperCase()}</td></tr>
                <tr><td>Sharpness</td><td>{computed.sharpness.toFixed(0)}</td></tr>
                <tr><td>Faces</td><td>{computed.faces ?? 'Download the face model in Settings'}</td></tr>
                <tr><td>Metadata fields</td><td>{total}</td></tr>
                {gps?.latitude != null && (
                  <tr><td>Location</td><td>
                    <a href={`https://www.openstreetmap.org/?mlat=${gps.latitude}&mlon=${gps.longitude}#map=15/${gps.latitude}/${gps.longitude}`} target="_blank" rel="noreferrer">
                      {gps.latitude.toFixed(5)}, {gps.longitude?.toFixed(5)}
                    </a>
                  </td></tr>
                )}
              </tbody>
            </table>
            <h4>Histogram</h4>
            <Histogram h={computed.histogram} />
            <h4>Dominant colors</h4>
            <div className="swatches">{computed.colors.map((c) => <span key={c} style={{ background: c }} title={c} />)}</div>
          </div>
          <div className="panel">
            <input className="filter" placeholder="Filter properties…" value={filter} onChange={(e) => setFilter(e.target.value)} />
            {!total && <div className="muted">This file has no embedded metadata.</div>}
            {Object.entries(groups).filter(([, g]) => g && Object.keys(g).length).map(([name, g]) => {
              const rows = Object.entries(g).filter(([k, v]) => !f || k.toLowerCase().includes(f) || formatValue(v).toLowerCase().includes(f));
              if (!rows.length) return null;
              return (
                <details key={name} open>
                  <summary>{GROUP_LABELS[name] ?? name} <span className="muted small">({rows.length})</span></summary>
                  <table className="table compact">
                    <tbody>
                      {rows.map(([k, v]) => <tr key={k}><td>{k}</td><td>{formatValue(v)}</td></tr>)}
                    </tbody>
                  </table>
                </details>
              );
            })}
          </div>
        </div>
      )}
      {!path && <div className="info">Open a photo to see all of its properties: camera EXIF, GPS, IPTC, XMP, color profile, plus histogram, dominant colors, sharpness and face count.</div>}
    </div>
  );
}
