/// <reference lib="webworker" />
import * as ort from 'onnxruntime-web/wasm';
import type { ModelId } from '../../shared/types';
import { clipEmbedding, cosine } from './clip';
import { hamming, perceptualHash, sharpness } from './imageHash';
import type { Analysis, Group, GroupInput, GroupOptions, MatchKind, WorkerRequest } from './protocol';
import { detectFaces } from './yunet';

const sessions = new Map<ModelId, ort.InferenceSession>();

function session(id: ModelId): ort.InferenceSession {
  const s = sessions.get(id);
  if (!s) throw new Error(`Model ${id} is not loaded`);
  return s;
}

async function analyze(url: string, embed: boolean): Promise<Analysis> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Cannot read ${url}`);
  const bitmap = await createImageBitmap(await res.blob());
  try {
    const s = Math.min(1, 512 / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(3, Math.round(bitmap.width * s));
    const h = Math.max(3, Math.round(bitmap.height * s));
    const result: Analysis = {
      width: bitmap.width,
      height: bitmap.height,
      phash: perceptualHash(bitmap),
      sharpness: sharpness(bitmap, w, h),
    };
    if (embed) result.embedding = await clipEmbedding(ort, session('clip'), bitmap);
    return result;
  } finally {
    bitmap.close();
  }
}

const RANK: Record<MatchKind, number> = { exact: 0, near: 1, similar: 2 };

function group(items: GroupInput[], opts: GroupOptions): Group[] {
  const n = items.length;
  const parent = Int32Array.from({ length: n }, (_, i) => i);
  const kind = new Array<MatchKind | null>(n).fill(null);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const union = (a: number, b: number, k: MatchKind) => {
    const ra = find(a);
    const rb = find(b);
    // A group is only as strong as its weakest link.
    let weakest = k;
    for (const c of [kind[ra], kind[rb]]) if (c && RANK[c] > RANK[weakest]) weakest = c;
    if (ra !== rb) parent[rb] = ra;
    kind[ra] = weakest;
  };
  const linked = new Uint8Array(n);
  const bySha = new Map<string, number>();
  items.forEach((it, i) => {
    if (!it.sha) return;
    const j = bySha.get(it.sha);
    if (j === undefined) bySha.set(it.sha, i);
    else {
      union(j, i, 'exact');
      linked[i] = linked[j] = 1;
    }
  });
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = items[i];
      const b = items[j];
      if (a.sha && a.sha === b.sha) continue;
      if (hamming(a.phash, b.phash) <= opts.maxHamming) {
        union(i, j, 'near');
        linked[i] = linked[j] = 1;
      } else if (a.embedding && b.embedding && cosine(a.embedding, b.embedding) >= opts.minCosine) {
        union(i, j, 'similar');
        linked[i] = linked[j] = 1;
      }
    }
  }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    if (!linked[i]) continue;
    const r = find(i);
    groups.set(r, [...(groups.get(r) ?? []), i]);
  }
  return [...groups.entries()]
    .filter(([, m]) => m.length > 1)
    .map(([r, members]) => ({ members, kind: kind[find(r)] ?? 'similar' }));
}

self.onmessage = async (e: MessageEvent<{ id: number; req: WorkerRequest }>) => {
  const { id, req } = e.data;
  try {
    let result: unknown;
    switch (req.type) {
      case 'init':
        ort.env.wasm.wasmPaths = req.wasmBase;
        ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
        break;
      case 'loadModel':
        if (!sessions.has(req.id)) {
          sessions.set(req.id, await ort.InferenceSession.create(req.bytes, { executionProviders: ['wasm'] }));
        }
        break;
      case 'analyze':
        result = await analyze(req.url, req.embed);
        break;
      case 'faces':
        result = await detectFaces(ort, session('yunet'), req.bitmap, req.threshold);
        req.bitmap.close();
        break;
      case 'group':
        result = group(req.items, req.options);
        break;
    }
    self.postMessage({ id, ok: true, result });
  } catch (err) {
    self.postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
