import piexif from 'piexifjs';
import { api } from './api';

export async function loadBitmap(path: string): Promise<ImageBitmap> {
  const res = await fetch(api.fileUrl(path));
  if (!res.ok) throw new Error(`Cannot open ${path}`);
  return createImageBitmap(await res.blob());
}

export function bytesToBinary(bytes: Uint8Array): string {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) s += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return s;
}

export function binaryToBytes(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function isJpeg(bytes: Uint8Array): boolean {
  return bytes[0] === 0xff && bytes[1] === 0xd8;
}

const XMP_HEADERS = ['http://ns.adobe.com/xap/1.0/', 'http://ns.adobe.com/xmp/extension/'];

/** Removes JPEG header segments (before the image data) for which `drop(marker, payload)` is true. */
function dropJpegSegments(bytes: Uint8Array, drop: (marker: number, payload: Uint8Array) => boolean): Uint8Array {
  if (!isJpeg(bytes)) return bytes;
  const keep: Uint8Array[] = [bytes.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= bytes.length && bytes[i] === 0xff) {
    const marker = bytes[i + 1];
    if (marker === 0xda) break; // start of scan: the rest is image data
    const len = (bytes[i + 2] << 8) | bytes[i + 3];
    const end = i + 2 + len;
    if (len < 2 || end > bytes.length) break;
    if (!drop(marker, bytes.subarray(i + 4, end))) keep.push(bytes.subarray(i, end));
    i = end;
  }
  keep.push(bytes.subarray(i));
  const out = new Uint8Array(keep.reduce((n, k) => n + k.length, 0));
  let o = 0;
  for (const k of keep) {
    out.set(k, o);
    o += k.length;
  }
  return out;
}

const isXmp = (marker: number, payload: Uint8Array) =>
  marker === 0xe1 && XMP_HEADERS.some((h) => bytesToBinary(payload.subarray(0, h.length)) === h);

/**
 * Returns a JPEG copy without GPS data, or without any metadata when `all`
 * (EXIF, XMP, IPTC/Photoshop and comments; the colour profile is kept).
 * XMP can repeat GPS coordinates, so the GPS-only copy drops XMP as well.
 */
export function stripJpegMetadata(bytes: Uint8Array, all: boolean): Uint8Array {
  if (all) return dropJpegSegments(bytes, (m) => m === 0xe1 || m === 0xed || m === 0xfe);
  const bin = bytesToBinary(bytes);
  const exif = piexif.load(bin);
  exif.GPS = {};
  return dropJpegSegments(binaryToBytes(piexif.insert(piexif.dump(exif), bin)), isXmp);
}

/** Copies EXIF from a source JPEG into freshly encoded JPEG bytes. */
export function copyExif(source: Uint8Array, target: Uint8Array, stripGps: boolean): Uint8Array {
  const exif = piexif.load(bytesToBinary(source));
  if (exif['0th']) exif['0th'][piexif.ImageIFD.Orientation] = 1;
  exif['1st'] = {};
  exif.thumbnail = null;
  if (stripGps) exif.GPS = {};
  return binaryToBytes(piexif.insert(piexif.dump(exif), bytesToBinary(target)));
}

export async function canvasToBytes(c: HTMLCanvasElement, type: string, quality?: number): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((r) => c.toBlob(r, type, quality));
  if (!blob) throw new Error('Encoding failed');
  return new Uint8Array(await blob.arrayBuffer());
}
