import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { net } from 'electron';
import type { DownloadProgress, ModelId, ModelInfo } from '../shared/types';

interface ModelSpec {
  id: ModelId;
  name: string;
  description: string;
  license: string;
  file: string;
  url: string;
  bytes: number;
  sha256: string;
}

export const MODELS: ModelSpec[] = [
  {
    id: 'yunet',
    name: 'YuNet face detector',
    description: 'Detects faces and facial landmarks (OpenCV Zoo, 2023mar).',
    license: 'MIT',
    file: 'face_detection_yunet_2023mar.onnx',
    url: 'https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx',
    bytes: 232589,
    sha256: '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4',
  },
  {
    id: 'clip',
    name: 'CLIP ViT-B/32 image encoder',
    description: 'Image embeddings for finding visually similar photos (OpenAI CLIP, quantized ONNX).',
    license: 'MIT',
    file: 'clip-vit-base-patch32-vision-quantized.onnx',
    url: 'https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/main/onnx/vision_model_quantized.onnx',
    bytes: 89117001,
    sha256: '583fd1110a514667812fee7d684952aaf82a99b959760c8d7dca7e0ab9839299',
  },
];

function spec(id: ModelId): ModelSpec {
  const s = MODELS.find((m) => m.id === id);
  if (!s) throw new Error(`Unknown model ${id}`);
  return s;
}

export function modelPath(dataDir: string, id: ModelId): string {
  return join(dataDir, 'models', spec(id).file);
}

export function listModels(dataDir: string): ModelInfo[] {
  return MODELS.map((m) => {
    const p = join(dataDir, 'models', m.file);
    return {
      id: m.id,
      name: m.name,
      description: m.description,
      license: m.license,
      bytes: m.bytes,
      installed: existsSync(p) && statSync(p).size === m.bytes,
    };
  });
}

const inflight = new Map<ModelId, Promise<void>>();

export function downloadModel(
  dataDir: string,
  id: ModelId,
  onProgress: (p: DownloadProgress) => void,
): Promise<void> {
  const existing = inflight.get(id);
  if (existing) return existing;
  const job = doDownload(dataDir, id, onProgress).finally(() => inflight.delete(id));
  inflight.set(id, job);
  return job;
}

async function doDownload(dataDir: string, id: ModelId, onProgress: (p: DownloadProgress) => void) {
  const m = spec(id);
  const dir = join(dataDir, 'models');
  mkdirSync(dir, { recursive: true });
  const dest = join(dir, m.file);
  const part = dest + '.part';
  const res = await net.fetch(m.url);
  if (!res.ok || !res.body) throw new Error(`Download failed: HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length')) || m.bytes;
  const hash = createHash('sha256');
  const out = createWriteStream(part);
  let writeError: Error | null = null;
  out.on('error', (e) => (writeError = e));
  let received = 0;
  let lastEmit = 0;
  const reader = res.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      hash.update(value);
      received += value.byteLength;
      if (writeError) throw writeError;
      if (!out.write(value)) {
        await new Promise<void>((r, j) => {
          const fail = (e: Error) => { out.off('drain', ok); j(e); };
          const ok = () => { out.off('error', fail); r(); };
          out.once('drain', ok);
          out.once('error', fail);
        });
      }
      const now = Date.now();
      if (now - lastEmit > 100) {
        lastEmit = now;
        onProgress({ id, received, total });
      }
    }
    await new Promise<void>((resolve, reject) => {
      out.once('error', reject);
      out.end(() => (writeError ? reject(writeError) : resolve()));
    });
  } catch (e) {
    void reader.cancel().catch(() => {});
    out.destroy();
    rmSync(part, { force: true });
    throw e;
  }
  const digest = hash.digest('hex');
  if (digest !== m.sha256) {
    rmSync(part, { force: true });
    throw new Error(`Checksum mismatch for ${m.name}`);
  }
  renameSync(part, dest);
  onProgress({ id, received: total, total });
}

export function deleteModel(dataDir: string, id: ModelId) {
  rmSync(modelPath(dataDir, id), { force: true });
}

export async function readModel(dataDir: string, id: ModelId): Promise<Uint8Array> {
  return new Uint8Array(await readFile(modelPath(dataDir, id)));
}
