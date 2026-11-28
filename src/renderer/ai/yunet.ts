import type * as ortTypes from 'onnxruntime-web';

export interface Face {
  x: number;
  y: number;
  w: number;
  h: number;
  score: number;
  landmarks: [number, number][];
}

const SIZE = 640;
const STRIDES = [8, 16, 32];

function iou(a: Face, b: Face): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return inter / (a.w * a.h + b.w * b.h - inter);
}

export function nms(faces: Face[], threshold: number, topK = 100): Face[] {
  const sorted = [...faces].sort((a, b) => b.score - a.score);
  const keep: Face[] = [];
  for (const f of sorted) {
    if (keep.every((k) => iou(k, f) < threshold)) keep.push(f);
    if (keep.length >= topK) break;
  }
  return keep;
}

export async function detectFaces(
  ort: typeof ortTypes,
  session: ortTypes.InferenceSession,
  bitmap: ImageBitmap,
  scoreThreshold = 0.6,
): Promise<Face[]> {
  const scale = Math.min(SIZE / bitmap.width, SIZE / bitmap.height);
  const canvas = new OffscreenCanvas(SIZE, SIZE);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, SIZE, SIZE);
  ctx.drawImage(bitmap, 0, 0, Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
  const { data } = ctx.getImageData(0, 0, SIZE, SIZE);
  const plane = SIZE * SIZE;
  const input = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    input[i] = data[i * 4 + 2];
    input[plane + i] = data[i * 4 + 1];
    input[2 * plane + i] = data[i * 4];
  }
  const out = await session.run({ input: new ort.Tensor('float32', input, [1, 3, SIZE, SIZE]) });
  const faces: Face[] = [];
  for (const st of STRIDES) {
    const cols = SIZE / st;
    const cls = out[`cls_${st}`].data as Float32Array;
    const obj = out[`obj_${st}`].data as Float32Array;
    const bbox = out[`bbox_${st}`].data as Float32Array;
    const kps = out[`kps_${st}`].data as Float32Array;
    for (let i = 0; i < cls.length; i++) {
      const score = Math.sqrt(Math.min(Math.max(cls[i], 0), 1) * Math.min(Math.max(obj[i], 0), 1));
      if (score < scoreThreshold) continue;
      const r = Math.floor(i / cols);
      const c = i % cols;
      const cx = (c + bbox[i * 4]) * st;
      const cy = (r + bbox[i * 4 + 1]) * st;
      const w = Math.exp(bbox[i * 4 + 2]) * st;
      const h = Math.exp(bbox[i * 4 + 3]) * st;
      const landmarks: [number, number][] = [];
      for (let n = 0; n < 5; n++) {
        landmarks.push([((kps[i * 10 + 2 * n] + c) * st) / scale, ((kps[i * 10 + 2 * n + 1] + r) * st) / scale]);
      }
      faces.push({ x: (cx - w / 2) / scale, y: (cy - h / 2) / scale, w: w / scale, h: h / scale, score, landmarks });
    }
  }
  return nms(faces, 0.3);
}
