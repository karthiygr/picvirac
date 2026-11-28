import { useMemo, useRef, useState } from 'react';
import type { ScannedFile } from '../../shared/types';
import { AnalysisPool, ai } from '../ai/client';
import { cosine } from '../ai/clip';
import { hamming } from '../ai/imageHash';
import type { MatchKind } from '../ai/protocol';
import { api, formatBytes } from '../api';
import { ensureDownloaded } from '../models';
import { Review } from './Review';

interface CacheEntry {
  size: number;
  mtimeMs: number;
  sha?: string;
  phash?: [number, number];
  width?: number;
  height?: number;
  sharpness?: number;
  emb?: string;
}

interface Item extends ScannedFile {
  sha?: string;
  phash: [number, number];
  width: number;
  height: number;
  sharpness: number;
  embedding?: Float32Array;
}

interface ResultGroup {
  kind: MatchKind;
  items: (Item & { similarity: number; best: boolean })[];
  /** Set once some of the group's duplicates were moved to Trash. */
  cleaned?: boolean;
}

const CACHE = 'analysis-v1';
/** Bulk "Move selected to Trash" button; hidden in favour of per-group Accept. */
const SHOW_BULK_TRASH = false;
const SENSITIVITY = {
  strict: { maxHamming: 4, minCosine: 0.96, label: 'Strict' },
  balanced: { maxHamming: 8, minCosine: 0.93, label: 'Balanced' },
  loose: { maxHamming: 12, minCosine: 0.89, label: 'Loose' },
};
type Sensitivity = keyof typeof SENSITIVITY;

function encodeEmb(e: Float32Array): string {
  const b = new Uint8Array(e.buffer, e.byteOffset, e.byteLength);
  let s = '';
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s);
}
function decodeEmb(s: string): Float32Array {
  const bin = atob(s);
  const b = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
  return new Float32Array(b.buffer);
}

function quality(i: Item): number {
  return Math.log(i.width * i.height + 1) + 0.35 * Math.log(1 + i.sharpness) + 1e-9 * i.size;
}

class Cancelled extends Error {}

export function Duplicates({ onOpen, onInspect }: { onOpen: (p: string) => void; onInspect: (p: string) => void }) {
  const [folder, setFolder] = useState<string | null>(null);
  const [recursive, setRecursive] = useState(true);
  const [useAi, setUseAi] = useState(true);
  const [sensitivity, setSensitivity] = useState<Sensitivity>('balanced');
  const [progress, setProgress] = useState<{ phase: string; done: number; total: number } | null>(null);
  const [groups, setGroups] = useState<ResultGroup[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [scanned, setScanned] = useState(0);
  const cancel = useRef(false);

  const pick = async () => {
    const d = await api.chooseDirectory(folder ?? undefined);
    if (d) setFolder(d);
  };

  const scan = async () => {
    if (!folder) return;
    cancel.current = false;
    setError(null);
    setGroups(null);
    let pool: AnalysisPool | null = null;
    try {
      setProgress({ phase: 'Listing photos', done: 0, total: 0 });
      const files = await api.scanFolder(folder, recursive);
      setScanned(files.length);
      const cache: Record<string, CacheEntry> = JSON.parse((await api.cacheGet(CACHE)) ?? '{}');
      const fresh = (f: ScannedFile) => {
        const c = cache[f.path];
        return c && c.size === f.size && c.mtimeMs === f.mtimeMs ? c : undefined;
      };
      for (const f of files) if (!fresh(f)) cache[f.path] = { size: f.size, mtimeMs: f.mtimeMs };

      const bySize = new Map<number, ScannedFile[]>();
      for (const f of files) bySize.set(f.size, [...(bySize.get(f.size) ?? []), f]);
      const needSha = [...bySize.values()].filter((g) => g.length > 1).flat().filter((f) => !cache[f.path].sha);
      setProgress({ phase: 'Checking exact copies', done: 0, total: needSha.length });
      let done = 0;
      for (const f of needSha) {
        if (cancel.current) throw new Cancelled();
        cache[f.path].sha = await api.sha256(f.path);
        setProgress({ phase: 'Checking exact copies', done: ++done, total: needSha.length });
      }

      if (useAi) {
        setProgress({ phase: 'Preparing AI model', done: 0, total: 0 });
        await ensureDownloaded('clip');
      }
      const needAnalysis = files.filter((f) => {
        const c = cache[f.path];
        return !c.phash || (useAi && !c.emb);
      });
      pool = new AnalysisPool(Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency || 2) / 2))));
      if (useAi && needAnalysis.length) await pool.ensureModel('clip');
      done = 0;
      const phase = useAi ? 'Analyzing photos with AI' : 'Analyzing photos';
      setProgress({ phase, done: 0, total: needAnalysis.length });
      let sinceSave = 0;
      await pool.map(
        needAnalysis,
        async (w, f) => {
          if (cancel.current) throw new Cancelled();
          try {
            const r = await w.analyze(api.fileUrl(f.path), useAi);
            Object.assign(cache[f.path], {
              phash: r.phash, width: r.width, height: r.height, sharpness: r.sharpness,
              ...(r.embedding ? { emb: encodeEmb(r.embedding) } : {}),
            });
          } catch {
            /* unreadable or unsupported image: skip */
          }
          if (++sinceSave >= 200) {
            sinceSave = 0;
            await api.cacheSet(CACHE, JSON.stringify(cache));
          }
        },
        () => setProgress({ phase, done: ++done, total: needAnalysis.length }),
      );
      await api.cacheSet(CACHE, JSON.stringify(cache));

      const items: Item[] = files
        .filter((f) => cache[f.path].phash)
        .map((f) => {
          const c = cache[f.path];
          return {
            ...f, sha: c.sha, phash: c.phash!, width: c.width!, height: c.height!, sharpness: c.sharpness ?? 0,
            embedding: useAi && c.emb ? decodeEmb(c.emb) : undefined,
          };
        });
      setProgress({ phase: 'Comparing photos', done: 0, total: 0 });
      const s = SENSITIVITY[sensitivity];
      const raw = await ai().group(
        items.map((i) => ({ phash: i.phash, sha: i.sha, embedding: i.embedding })),
        { maxHamming: s.maxHamming, minCosine: s.minCosine },
      );
      const result: ResultGroup[] = raw.map((g) => {
        const members = g.members.map((m) => items[m]);
        const best = members.reduce((a, b) => (quality(b) > quality(a) ? b : a));
        return {
          kind: g.kind,
          items: members
            .map((m) => ({
              ...m,
              best: m === best,
              similarity:
                m === best || (m.sha && m.sha === best.sha)
                  ? 1
                  : m.embedding && best.embedding
                    ? Math.max(cosine(m.embedding, best.embedding), 1 - hamming(m.phash, best.phash) / 64)
                    : 1 - hamming(m.phash, best.phash) / 64,
            }))
            .sort((a, b) => Number(b.best) - Number(a.best) || b.similarity - a.similarity),
        };
      });
      const order: Record<MatchKind, number> = { exact: 0, near: 1, similar: 2 };
      result.sort((a, b) => order[a.kind] - order[b.kind] || b.items.length - a.items.length);
      setGroups(result);
      setSelected(new Set(result.filter((g) => g.kind !== 'similar').flatMap((g) => g.items.filter((i) => !i.best).map((i) => i.path))));
    } catch (e) {
      if (!(e instanceof Cancelled)) setError(e instanceof Error ? e.message : String(e));
    } finally {
      pool?.dispose();
      setProgress(null);
    }
  };

  const toggle = (p: string) => {
    const next = new Set(selected);
    if (next.has(p)) next.delete(p);
    else next.add(p);
    setSelected(next);
  };

  const selectedBytes = useMemo(() => {
    let n = 0;
    for (const g of groups ?? []) for (const i of g.items) if (selected.has(i.path)) n += i.size;
    return n;
  }, [groups, selected]);

  const trash = async () => {
    if (!selected.size || !window.confirm(`Move ${selected.size} photo(s) to the Trash?`)) return;
    await trashPaths([...selected]);
  };

  /** Trashes the group's photos marked for delete and keeps the rest. */
  const acceptGroup = async (n: number) => {
    const g = groups?.[n];
    if (g) await trashPaths(g.items.filter((i) => selected.has(i.path)).map((i) => i.path), n);
  };

  const trashPaths = async (paths: string[], cleanIdx?: number) => {
    const res = paths.length ? await api.trash(paths) : [];
    const removed = new Set(res.filter((r) => r.ok).map((r) => r.path));
    const failed = res.filter((r) => !r.ok);
    setGroups((gs) =>
      (gs ?? [])
        .map((g, n) => {
          const items = g.items.filter((i) => !removed.has(i.path));
          if (items.length === g.items.length) return n === cleanIdx ? { ...g, cleaned: true } : g;
          if (items.length === 1) return { ...g, cleaned: true, items: [{ ...items[0], best: true, similarity: 1 }] };
          if (items.length && !items.some((i) => i.best)) items[0] = { ...items[0], best: true };
          return { ...g, cleaned: true, items };
        })
        .filter((g) => g.items.length > 0),
    );
    setSelected((sel) => new Set([...sel].filter((p) => !removed.has(p))));
    if (failed.length) setError(`${failed.length} file(s) could not be moved to Trash`);
  };

  const dupCount = groups?.reduce((n, g) => n + g.items.length - 1, 0) ?? 0;

  return (
    <div className={`page duplicates ${groups?.length ? 'reviewing' : ''}`}>
      <div className="dup-controls">
        <button onClick={pick}>{folder ? 'Change folder…' : 'Choose folder…'}</button>
        <code className="path">{folder ?? 'No folder selected'}</code>
        <label className="check"><input type="checkbox" checked={recursive} onChange={(e) => setRecursive(e.target.checked)} /> Include subfolders</label>
        <label className="check" title="Uses the CLIP model to also find burst shots, crops and edited versions">
          <input type="checkbox" checked={useAi} onChange={(e) => setUseAi(e.target.checked)} /> AI similarity (CLIP)
        </label>
        <select value={sensitivity} onChange={(e) => setSensitivity(e.target.value as Sensitivity)}>
          {Object.entries(SENSITIVITY).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
        {progress ? (
          <button onClick={() => (cancel.current = true)}>Cancel</button>
        ) : (
          <button className="primary" disabled={!folder} onClick={scan}>Scan</button>
        )}
      </div>

      {progress && (
        <div className="progress">
          <div>{progress.phase}{progress.total ? ` — ${progress.done} / ${progress.total}` : '…'}</div>
          <div className="bar"><span style={{ width: progress.total ? `${(progress.done / progress.total) * 100}%` : '100%' }} className={progress.total ? '' : 'indeterminate'} /></div>
        </div>
      )}
      {error && <div className="error">{error}</div>}

      {groups && (
        <>
          <div className="dup-summary">
            <span>{scanned} photos scanned · {groups.length} groups · {dupCount} possible duplicates</span>
            <span className="grow" />
            <span>{selected.size} selected ({formatBytes(selectedBytes)})</span>
            {SHOW_BULK_TRASH && (
              <button className="danger" disabled={!selected.size} onClick={trash}>Move selected to Trash</button>
            )}
          </div>
          {!groups.length && <div className="info">No duplicates found.</div>}
          {groups.length > 0 && <Review groups={groups} selected={selected} toggle={toggle} onAccept={acceptGroup} onOpen={onOpen} onInspect={onInspect} />}
        </>
      )}
      {!groups && !progress && (
        <div className="info">
          Choose a folder to find exact copies (file hash), near duplicates (perceptual hash: resized, re-compressed or
          lightly edited copies) and, with AI similarity on, visually similar photos such as burst shots and crops.
        </div>
      )}
    </div>
  );
}
