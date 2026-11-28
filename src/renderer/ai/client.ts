import type { ModelId } from '../../shared/types';
import { api } from '../api';
import type { Analysis, Group, GroupInput, GroupOptions, WorkerRequest } from './protocol';
import type { Face } from './yunet';

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };

class AiWorker {
  private worker: Worker;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private loaded = new Map<ModelId, Promise<void>>();
  private ready: Promise<unknown>;

  constructor() {
    this.worker = new Worker(new URL('./ai.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e: MessageEvent<{ id: number; ok: boolean; result?: unknown; error?: string }>) => {
      const p = this.pending.get(e.data.id);
      if (!p) return;
      this.pending.delete(e.data.id);
      if (e.data.ok) p.resolve(e.data.result);
      else p.reject(new Error(e.data.error));
    };
    this.ready = this.call({ type: 'init', wasmBase: new URL('./ort/', document.baseURI).href });
  }

  private call<T>(req: WorkerRequest, transfer: Transferable[] = []): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.worker.postMessage({ id, req }, transfer);
    });
  }

  /** Loads a model that is already downloaded into the data folder. */
  ensureModel(id: ModelId): Promise<void> {
    let p = this.loaded.get(id);
    if (!p) {
      p = this.ready
        .then(() => api.readModel(id))
        .then((bytes) => this.call<void>({ type: 'loadModel', id, bytes }, [bytes.buffer]));
      p.catch(() => this.loaded.delete(id));
      this.loaded.set(id, p);
    }
    return p;
  }

  async analyze(url: string, embed: boolean): Promise<Analysis> {
    await this.ready;
    return this.call({ type: 'analyze', url, embed });
  }

  async faces(bitmap: ImageBitmap, threshold: number): Promise<Face[]> {
    await this.ensureModel('yunet');
    return this.call({ type: 'faces', bitmap, threshold }, [bitmap]);
  }

  terminate() {
    this.worker.terminate();
  }

  group(items: GroupInput[], options: GroupOptions): Promise<Group[]> {
    return this.call({ type: 'group', items, options });
  }
}

let instance: AiWorker | null = null;
export function ai(): AiWorker {
  return (instance ??= new AiWorker());
}

/** A small pool of workers so folder scans use several CPU cores. */
export class AnalysisPool {
  private workers: AiWorker[];
  constructor(size: number) {
    this.workers = Array.from({ length: size }, () => new AiWorker());
  }
  async ensureModel(id: ModelId) {
    await Promise.all(this.workers.map((w) => w.ensureModel(id)));
  }
  async map<T, R>(items: T[], fn: (w: AiWorker, item: T, index: number) => Promise<R>, onDone: () => void): Promise<R[]> {
    const results = new Array<R>(items.length);
    let next = 0;
    await Promise.all(
      this.workers.map(async (w) => {
        while (next < items.length) {
          const i = next++;
          results[i] = await fn(w, items[i], i);
          onDone();
        }
      }),
    );
    return results;
  }
  dispose() {
    for (const w of this.workers) w.terminate();
  }
}

export type { AiWorker };
