import type * as ortTypes from 'onnxruntime-web';

const SIZE = 224;
const MEAN = [0.48145466, 0.4578275, 0.40821073];
const STD = [0.26862954, 0.26130258, 0.27577711];

export async function clipEmbedding(
  ort: typeof ortTypes,
  session: ortTypes.InferenceSession,
  bitmap: ImageBitmap,
): Promise<Float32Array> {
  const side = Math.min(bitmap.width, bitmap.height);
  const sx = (bitmap.width - side) / 2;
  const sy = (bitmap.height - side) / 2;
  const canvas = new OffscreenCanvas(SIZE, SIZE);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, SIZE, SIZE);
  const { data } = ctx.getImageData(0, 0, SIZE, SIZE);
  const plane = SIZE * SIZE;
  const input = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    for (let ch = 0; ch < 3; ch++) input[ch * plane + i] = (data[i * 4 + ch] / 255 - MEAN[ch]) / STD[ch];
  }
  const out = await session.run({ pixel_values: new ort.Tensor('float32', input, [1, 3, SIZE, SIZE]) });
  const emb = new Float32Array(out.image_embeds.data as Float32Array);
  let norm = 0;
  for (const v of emb) norm += v * v;
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < emb.length; i++) emb[i] /= norm;
  return emb;
}

export function cosine(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}
