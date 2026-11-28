import exifr from 'exifr';
import { api, basename } from '../api';

export type DateSource = 'exif' | 'digitized' | 'xmp' | 'filename' | 'file';

export interface PhotoMeta {
  make?: string;
  model?: string;
  lens?: string;
  software?: string;
  date: Date;
  dateSource: DateSource;
  /** False when only a calendar day is known (e.g. IMG-20240312-WA0001). */
  hasTime: boolean;
}

export const DATE_SOURCE_LABEL: Record<DateSource, string> = {
  exif: 'from camera (EXIF)',
  digitized: 'EXIF digitized date',
  xmp: 'from XMP/IPTC',
  filename: 'from file name',
  file: 'file modified date, may be inaccurate',
};

const validDate = (d: unknown): d is Date => d instanceof Date && !Number.isNaN(d.getTime()) && d.getFullYear() > 1900;

function makeDate(y: number, mo: number, d: number, h = 0, mi = 0, s = 0): Date | undefined {
  if (y < 1990 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return undefined;
  return new Date(y, mo - 1, d, h, mi, s);
}

/** Dates embedded by phones and apps, e.g. IMG_20240312_140500, IMG-20240312-WA0001, Screenshot_2024-03-12-14-05-00, FB_IMG_1583423432123. */
export function dateFromFilename(name: string): Date | undefined {
  const stem = name.replace(/\.[^.]+$/, '');
  const full = stem.match(/(?<!\d)((?:19|20)\d{2})[-_.]?(\d{2})[-_.]?(\d{2})[ _T.-]?(\d{2})[-_.:h]?(\d{2})[-_.:m]?(\d{2})(?!\d)/);
  if (full) {
    const d = makeDate(+full[1], +full[2], +full[3], +full[4], +full[5], +full[6]);
    if (d) return d;
  }
  const day = stem.match(/(?<!\d)((?:19|20)\d{2})[-_.]?(\d{2})[-_.]?(\d{2})(?!\d)/);
  if (day) {
    const d = makeDate(+day[1], +day[2], +day[3]);
    if (d) return d;
  }
  const epoch = stem.match(/(?<!\d)(1\d{12}|1\d{9})(?!\d)/);
  if (epoch) {
    const ms = epoch[1].length === 13 ? +epoch[1] : +epoch[1] * 1000;
    const d = new Date(ms);
    if (d.getFullYear() >= 2005 && d.getTime() <= Date.now()) return d;
  }
  return undefined;
}

/** Random-looking names from cloud/backup/export tools: hex digests, UUIDs, long base64-like ids. */
export function isHashLikeName(name: string): boolean {
  const stem = name.replace(/\.[^.]+$/, '');
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(stem)) return true;
  if (/^[0-9a-f]{16,}$/i.test(stem) && /[a-f]/i.test(stem) && /\d/.test(stem)) return true;
  if (/^[A-Za-z0-9_-]{20,}$/.test(stem) && /\d/.test(stem) && /[a-z]/.test(stem) && /[A-Z]/.test(stem) && !/[-_]/.test(stem.slice(0, 4))) return true;
  return false;
}

export function shortName(name: string, max = 26): string {
  if (name.length <= max) return name;
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot) : '';
  const keep = Math.max(4, Math.floor((max - ext.length - 1) / 2));
  const stem = name.slice(0, name.length - ext.length);
  return `${stem.slice(0, keep)}…${stem.slice(-keep)}${ext}`;
}

export function formatDate(d: Date, hasTime = true): string {
  return hasTime ? d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : d.toLocaleDateString(undefined, { dateStyle: 'medium' });
}

export function formatMetaDate(m: PhotoMeta): string {
  return formatDate(m.date, m.hasTime);
}

/** Best guess at where a photo came from when there is no camera make/model. */
export function cameraHint(name: string, m: PhotoMeta): string {
  if (/^(IMG|VID)-\d{8}-WA\d+/i.test(name)) return 'WhatsApp (camera info removed)';
  if (/screen ?shot|^scr_|^screen_/i.test(name)) return 'Screenshot';
  if (/^PXL_\d{8}/i.test(name)) return 'Google Pixel (camera info removed)';
  if (/^FB_IMG/i.test(name)) return 'Facebook download (camera info removed)';
  if (/^signal-/i.test(name)) return 'Signal (camera info removed)';
  if (/telegram/i.test(name)) return 'Telegram (camera info removed)';
  if (m.software) return `No camera info (saved by ${m.software})`;
  if (isHashLikeName(name)) return 'No camera info (likely downloaded or exported)';
  return 'Unknown';
}

export function cameraLabel(name: string, m: PhotoMeta): { text: string; known: boolean } {
  const make = m.make?.trim();
  let model = m.model?.trim();
  if (make && model?.toLowerCase().startsWith(make.toLowerCase())) model = model.slice(make.length).trim();
  if (make || model) return { text: [make, model].filter(Boolean).join(' '), known: true };
  return { text: cameraHint(name, m), known: false };
}

/** Readable title: the file name, unless it is a random id, then the date taken. */
export function photoTitle(name: string, m?: PhotoMeta): string {
  if (!isHashLikeName(name)) return name;
  return m ? `Photo · ${formatMetaDate(m)}` : 'Photo';
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

export async function readPhotoMeta(path: string, mtimeMs: number): Promise<PhotoMeta> {
  let t: Record<string, unknown> = {};
  try {
    const bytes = await api.readFile(path);
    t = ((await exifr.parse(bytes, { tiff: true, exif: true, xmp: true, iptc: true, gps: false, interop: false, ifd1: false, mergeOutput: true })) ?? {}) as Record<string, unknown>;
  } catch {
    /* no readable metadata */
  }
  const base: Omit<PhotoMeta, 'date' | 'dateSource' | 'hasTime'> = {
    make: str(t.Make),
    model: str(t.Model),
    lens: str(t.LensModel) ?? str(t.Lens),
    software: str(t.Software) ?? str(t.CreatorTool),
  };
  const candidates: [unknown, DateSource][] = [
    [t.DateTimeOriginal, 'exif'],
    [t.CreateDate, 'digitized'],
    [t.DateCreated, 'xmp'],
    [t.DigitalCreationDate, 'xmp'],
    [dateFromFilename(basename(path)), 'filename'],
  ];
  for (const [d, src] of candidates) {
    if (!validDate(d)) continue;
    const midnight = d.getHours() === 0 && d.getMinutes() === 0 && d.getSeconds() === 0;
    return { ...base, date: d, dateSource: src, hasTime: !(src === 'filename' && midnight) };
  }
  return { ...base, date: new Date(mtimeMs), dateSource: 'file', hasTime: true };
}
