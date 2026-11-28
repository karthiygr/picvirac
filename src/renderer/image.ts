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

/** Returns a JPEG copy without GPS data (or without any metadata when `all`). */
export function stripJpegMetadata(bytes: Uint8Array, all: boolean): Uint8Array {
  const bin = bytesToBinary(bytes);
  if (all) return binaryToBytes(piexif.remove(bin));
  const exif = piexif.load(bin);
  exif.GPS = {};
  return binaryToBytes(piexif.insert(piexif.dump(exif), bin));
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
