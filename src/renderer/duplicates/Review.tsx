import { useEffect, useRef, useState } from 'react';
import type { MatchKind } from '../ai/protocol';
import { api, basename, formatBytes } from '../api';
import { DATE_SOURCE_LABEL, cameraLabel, formatMetaDate, isHashLikeName, photoTitle, readPhotoMeta, shortName, type PhotoMeta } from './photoMeta';

export interface ReviewItem {
  path: string;
  size: number;
  mtimeMs: number;
  width: number;
  height: number;
  similarity: number;
  best: boolean;
}

export interface ReviewGroup {
  kind: MatchKind;
  items: ReviewItem[];
}

const KIND_LABEL: Record<MatchKind, string> = { exact: 'Exact copies', near: 'Near duplicates', similar: 'Similar photos' };
const WHEEL_STEP_MS = 180;

interface Props {
  groups: ReviewGroup[];
  selected: Set<string>;
  toggle: (path: string) => void;
  onOpen: (path: string) => void;
  onInspect: (path: string) => void;
}

export function Review({ groups, selected, toggle, onOpen, onInspect }: Props) {
  const [gi, setGi] = useState(0);
  const [ii, setIi] = useState(0);
  const [meta, setMeta] = useState<Record<string, PhotoMeta>>({});
  const lastWheel = useRef(0);
  const stripRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const g = groups[Math.min(gi, groups.length - 1)];
  const item = g?.items[Math.min(ii, g.items.length - 1)];
  const best = g?.items.find((i) => i.best) ?? g?.items[0];

  useEffect(() => {
    if (gi >= groups.length) setGi(Math.max(0, groups.length - 1));
  }, [groups.length, gi]);
  useEffect(() => {
    if (g && ii >= g.items.length) setIi(Math.max(0, g.items.length - 1));
  }, [g, ii]);

  useEffect(() => {
    if (!g) return;
    let alive = true;
    for (const it of g.items) {
      if (meta[it.path]) continue;
      readPhotoMeta(it.path, it.mtimeMs).then((m) => alive && setMeta((prev) => ({ ...prev, [it.path]: m })));
    }
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [g]);

  useEffect(() => {
    stripRef.current?.querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [ii, gi]);
  useEffect(() => {
    listRef.current?.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  }, [gi]);

  const selectGroup = (n: number) => {
    setGi(Math.max(0, Math.min(groups.length - 1, n)));
    setIi(0);
  };
  const step = (d: number) => {
    if (!g) return;
    const next = ii + d;
    if (next >= 0 && next < g.items.length) setIi(next);
    else if (next >= g.items.length && gi < groups.length - 1) selectGroup(gi + 1);
    else if (next < 0 && gi > 0) {
      setGi(gi - 1);
      setIi(groups[gi - 1].items.length - 1);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input, select, textarea') && !(t as HTMLInputElement).type?.match(/checkbox/)) return;
      if (e.key === 'ArrowRight') step(1);
      else if (e.key === 'ArrowLeft') step(-1);
      else if (e.key === 'ArrowDown') selectGroup(gi + 1);
      else if (e.key === 'ArrowUp') selectGroup(gi - 1);
      else if ((e.key === 'Delete' || e.key === ' ') && item) toggle(item.path);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const onWheel = (e: React.WheelEvent) => {
    const now = performance.now();
    if (now - lastWheel.current < WHEEL_STEP_MS || Math.abs(e.deltaY) + Math.abs(e.deltaX) < 4) return;
    lastWheel.current = now;
    step(e.deltaY + e.deltaX > 0 ? 1 : -1);
  };

  if (!g || !item) return null;
  const m = meta[item.path];
  const bm = best && meta[best.path];
  const name = basename(item.path);
  const cam = m ? cameraLabel(name, m) : undefined;
  const differs = (a?: string, b?: string) => !item.best && a !== undefined && b !== undefined && a !== b;
  const res = `${item.width} × ${item.height}`;
  const bestRes = best && `${best.width} × ${best.height}`;
  const camBest = bm && best ? cameraLabel(basename(best.path), bm).text : undefined;
  const dateText = m && formatMetaDate(m);
  const dateBest = bm && formatMetaDate(bm);

  return (
    <div className="dup-review">
      <div className="dup-groups" ref={listRef}>
        {groups.map((grp, n) => {
          const b = grp.items.find((i) => i.best) ?? grp.items[0];
          const marked = grp.items.filter((i) => selected.has(i.path)).length;
          return (
            <button key={n} className={`dup-group-item ${n === gi ? 'active' : ''}`} onClick={() => selectGroup(n)}>
              <img src={api.fileUrl(b.path)} loading="lazy" decoding="async" />
              <span className="col">
                <span className={`badge ${grp.kind}`}>{KIND_LABEL[grp.kind]}</span>
                <span className="small muted">{grp.items.length} photos{marked ? ` · ${marked} to delete` : ''}</span>
              </span>
            </button>
          );
        })}
      </div>

      <div className="dup-stage">
        <div className="dup-strip" ref={stripRef}>
          {g.items.map((it, n) => (
            <button
              key={it.path}
              className={`dup-strip-item ${n === ii ? 'active' : ''} ${selected.has(it.path) ? 'marked' : ''}`}
              onClick={() => setIi(n)}
              title={basename(it.path)}
            >
              <img src={api.fileUrl(it.path)} loading="lazy" decoding="async" />
              {it.best && <span className="badge ok best">Best</span>}
              {selected.has(it.path) && <span className="badge del">Delete</span>}
              <span className="pct">{Math.round(it.similarity * 100)}%</span>
            </button>
          ))}
        </div>
        <div className={`dup-viewer ${selected.has(item.path) ? 'marked' : ''}`} onWheel={onWheel}>
          <img key={item.path} src={api.fileUrl(item.path)} decoding="async" />
          <div className="dup-viewer-hud small">
            {ii + 1} / {g.items.length} · scroll or ← → for next photo · ↑ ↓ for next group
          </div>
        </div>
      </div>

      <aside className="dup-props">
        <div className="dup-props-title" title={item.path}>
          {photoTitle(name, m)}
          {item.best && <span className="badge ok">Best</span>}
        </div>
        <table className="props">
          <tbody>
            <tr>
              <th>File name</th>
              <td>
                <span title={name}>{isHashLikeName(name) || name.length > 30 ? shortName(name) : name}</span>
                <button className="icon tiny" title="Copy file name" onClick={() => navigator.clipboard.writeText(name)}>Copy</button>
                {isHashLikeName(name) && <div className="small muted">Random/hash file name, title uses the date taken</div>}
              </td>
            </tr>
            <tr className={differs(res, bestRes) ? 'diff' : ''}>
              <th>Resolution</th>
              <td>{res} <span className="muted">({((item.width * item.height) / 1e6).toFixed(1)} MP)</span></td>
            </tr>
            <tr className={differs(formatBytes(item.size), best && formatBytes(best.size)) ? 'diff' : ''}>
              <th>File size</th>
              <td>{formatBytes(item.size)}</td>
            </tr>
            <tr className={differs(cam?.text, camBest) ? 'diff' : ''}>
              <th>Camera</th>
              <td className={cam && !cam.known ? 'muted' : ''}>{cam ? cam.text : '…'}{m?.lens && <div className="small muted">{m.lens}</div>}</td>
            </tr>
            <tr className={differs(dateText, dateBest) ? 'diff' : ''}>
              <th>Date taken</th>
              <td>
                {m ? dateText : '…'}
                {m && <div className={`small ${m.dateSource === 'file' ? 'warn' : 'muted'}`}>{DATE_SOURCE_LABEL[m.dateSource]}</div>}
              </td>
            </tr>
            <tr>
              <th>Match</th>
              <td>{item.best ? 'Best copy in group' : `${Math.round(item.similarity * 100)}% similar to Best`}</td>
            </tr>
            <tr>
              <th>Folder</th>
              <td className="small muted path-cell" title={item.path}>{item.path.slice(0, item.path.length - name.length)}</td>
            </tr>
          </tbody>
        </table>
        <p className="small muted">Highlighted rows differ from the Best photo.</p>
        <div className="col gap">
          <button className={selected.has(item.path) ? 'danger' : ''} onClick={() => toggle(item.path)}>
            {selected.has(item.path) ? 'Marked for delete (click to keep)' : 'Mark for delete'}
          </button>
          <div className="row wrap">
            <button className="grow" onClick={() => onOpen(item.path)}>Edit</button>
            <button className="grow" onClick={() => onInspect(item.path)}>All properties</button>
            <button className="grow" onClick={() => api.reveal(item.path)}>Show in folder</button>
          </div>
        </div>
      </aside>
    </div>
  );
}
