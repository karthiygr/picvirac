import { useEffect, useRef, useState } from 'react';
import type { MatchKind } from '../ai/protocol';
import { api, basename, formatBytes } from '../api';
import { ZoomViewer } from './ZoomViewer';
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
  cleaned?: boolean;
}

const KIND_LABEL: Record<MatchKind, string> = { exact: 'Exact copies', near: 'Near duplicates', similar: 'Similar photos' };
type Zone = 'keep' | 'rest' | 'del';

function Tick({ title }: { title?: string }) {
  return (
    <svg className="tick" viewBox="0 0 24 24" aria-label={title ?? 'Done'}>
      {title && <title>{title}</title>}
      <circle cx="12" cy="12" r="11" />
      <path d="M6.5 12.5l3.5 3.5 7.5-8" />
    </svg>
  );
}

interface Props {
  groups: ReviewGroup[];
  selected: Set<string>;
  toggle: (path: string) => void;
  onAccept: (groupIndex: number) => Promise<void>;
  onOpen: (path: string) => void;
  onInspect: (path: string) => void;
}

export function Review({ groups, selected, toggle, onAccept, onOpen, onInspect }: Props) {
  const [busy, setBusy] = useState(false);
  const [gi, setGi] = useState(0);
  const [cur, setCur] = useState<string | undefined>();
  const [dragOver, setDragOver] = useState<Zone | null>(null);
  const [meta, setMeta] = useState<Record<string, PhotoMeta>>({});
  const [accepted, setAccepted] = useState<Set<string>>(new Set());
  const [propsOpen, setPropsOpen] = useState(true);
  const stripRef = useRef<HTMLDivElement>(null);
  const lastWheel = useRef(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const g = groups[Math.min(gi, groups.length - 1)];
  const isKept = (it: ReviewItem) => !selected.has(it.path) && (it.best || accepted.has(it.path));
  const isUndecided = (it: ReviewItem) => !isKept(it) && !selected.has(it.path);
  const orderOf = (grp: ReviewGroup) => [
    ...grp.items.filter(isKept),
    ...grp.items.filter(isUndecided),
    ...grp.items.filter((i) => selected.has(i.path)),
  ];
  const order = g ? orderOf(g) : [];
  const item = order.find((i) => i.path === cur) ?? order[0];
  const pos = item ? order.indexOf(item) : 0;
  const kept = order.filter(isKept);
  const rest = order.filter(isUndecided);
  const doomed = order.filter((i) => selected.has(i.path));
  const best = g?.items.find((i) => i.best) ?? g?.items[0];

  useEffect(() => {
    if (gi >= groups.length) setGi(Math.max(0, groups.length - 1));
  }, [groups.length, gi]);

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
  }, [item?.path, gi]);
  useEffect(() => {
    listRef.current?.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  }, [gi]);

  const selectGroup = (n: number) => {
    setGi(Math.max(0, Math.min(groups.length - 1, n)));
    setCur(undefined);
  };
  const step = (d: number) => {
    if (!g) return;
    const next = pos + d;
    if (next >= 0 && next < order.length) setCur(order[next].path);
    else if (next >= order.length && gi < groups.length - 1) selectGroup(gi + 1);
    else if (next < 0 && gi > 0) {
      const prev = orderOf(groups[gi - 1]);
      setGi(gi - 1);
      setCur(prev[prev.length - 1].path);
    }
  };
  const keep = (path: string) => {
    if (selected.has(path)) toggle(path);
    setAccepted((s) => new Set(s).add(path));
  };
  const discard = (path: string) => {
    setAccepted((s) => {
      const n = new Set(s);
      n.delete(path);
      return n;
    });
    if (!selected.has(path)) toggle(path);
  };
  const undecide = (path: string) => {
    setAccepted((s) => {
      const n = new Set(s);
      n.delete(path);
      return n;
    });
    if (selected.has(path)) toggle(path);
  };
  const dropZone = (zone: Zone) => ({
    onDragOver: (e: React.DragEvent) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      setDragOver(zone);
    },
    onDragLeave: () => setDragOver(null),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      setDragOver(null);
      const path = e.dataTransfer.getData('text/plain');
      if (!g?.items.some((i) => i.path === path)) return;
      if (zone === 'keep') keep(path);
      else if (zone === 'del') discard(path);
      else undecide(path);
      setCur(path);
    },
  });

  const resolved = (grp: ReviewGroup) => !!grp.cleaned && !grp.items.some((i) => selected.has(i.path));
  const accept = async () => {
    if (!g || busy || resolved(g)) return;
    if (kept.length === 0 && !window.confirm('Nothing is in the Keep box. Move every photo in this group to the Trash?')) return;
    setBusy(true);
    try {
      await onAccept(gi);
    } finally {
      setBusy(false);
    }
    if (kept.length > 0 && gi < groups.length - 1) selectGroup(gi + 1);
  };
  const markDelete = () => {
    if (!item || !g || resolved(g)) return;
    if (selected.has(item.path)) keep(item.path);
    else discard(item.path);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!rootRef.current?.offsetParent) return;
      const t = e.target as HTMLElement;
      if (t.closest('input, select, textarea') && !(t as HTMLInputElement).type?.match(/checkbox/)) return;
      if ((e.key === 'Enter' || e.key === ' ') && t.closest('.dup-row-actions button')) return;
      if (e.key === 'ArrowRight') step(1);
      else if (e.key === 'ArrowLeft') step(-1);
      else if (e.key === 'ArrowDown') selectGroup(gi + 1);
      else if (e.key === 'ArrowUp') selectGroup(gi - 1);
      else if (e.key === 'Delete' || e.key === ' ') markDelete();
      else if (e.key === 'Enter' || e.key.toLowerCase() === 'a') accept();
      else if (e.key.toLowerCase() === 'n') step(1);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });



  if (!g || !item) return null;
  const renderTile = (it: ReviewItem) => (
    <button
      key={it.path}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', it.path);
        e.dataTransfer.effectAllowed = 'move';
      }}
      onDragEnd={() => setDragOver(null)}
      className={`dup-strip-item ${it.path === item.path ? 'active' : ''} ${selected.has(it.path) ? 'marked' : ''} ${isKept(it) ? 'kept' : ''}`}
      onClick={() => setCur(it.path)}
      title={`${basename(it.path)} · drag to the green box to keep or the red box to delete`}
    >
      <img src={api.fileUrl(it.path)} loading="lazy" decoding="async" draggable={false} />
      {it.best && <span className="badge ok best">Best</span>}
      {selected.has(it.path) && <span className="badge del">Delete</span>}
      {resolved(g) && <Tick title="Duplicates removed" />}
      <span className="pct">{Math.round(it.similarity * 100)}%</span>
    </button>
  );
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
    <div ref={rootRef} className={`dup-review ${propsOpen ? '' : 'props-collapsed'}`}>
      <div className="dup-groups" ref={listRef}>
        {groups.map((grp, n) => {
          const b = grp.items.find((i) => i.best) ?? grp.items[0];
          const marked = grp.items.filter((i) => selected.has(i.path)).length;
          return (
            <button key={n} className={`dup-group-item ${n === gi ? 'active' : ''}`} onClick={() => selectGroup(n)}>
              <img src={api.fileUrl(b.path)} loading="lazy" decoding="async" />
              <span className="col grow">
                <span className={`badge ${grp.kind}`}>{KIND_LABEL[grp.kind]}</span>
                <span className="small muted">
                  {grp.items.length === 1 ? 'Duplicates removed' : `${grp.items.length} photos${marked ? ` · ${marked} to delete` : ''}`}
                </span>
              </span>
              {resolved(grp) && <Tick title="Duplicates removed" />}
            </button>
          );
        })}
      </div>

      <div className="dup-stage">
        <div
          className="dup-row"
          onWheel={(e) => {
            const now = performance.now();
            if (now - lastWheel.current < 180 || Math.abs(e.deltaY) + Math.abs(e.deltaX) < 4 || e.ctrlKey) return;
            lastWheel.current = now;
            step(e.deltaY + e.deltaX > 0 ? 1 : -1);
          }}
        >
          <div className="dup-strip" ref={stripRef}>
            <div className={`dup-keep ${dragOver === 'keep' ? 'over' : ''}`} {...dropZone('keep')}>
              <span className="zone-label">Keep</span>
              {kept.map(renderTile)}
              {kept.length === 0 && <span className="zone-empty small">Nothing kept. Drag a photo here</span>}
            </div>
            {rest.length > 0 && (
              <div className={`dup-rest ${dragOver === 'rest' ? 'over' : ''}`} {...dropZone('rest')}>
                <span className="zone-label">Undecided</span>
                {rest.map(renderTile)}
              </div>
            )}
            {(g.items.length > 1 || doomed.length > 0) && (
              <div className={`dup-del ${dragOver === 'del' ? 'over' : ''}`} {...dropZone('del')}>
                <span className="zone-label">Delete{doomed.length ? ` (${doomed.length})` : ''}</span>
                {doomed.map(renderTile)}
                {doomed.length === 0 && <span className="zone-empty small">Drag here to delete</span>}
              </div>
            )}
          </div>
          <div className="dup-row-actions">
            <div className="dup-row-stack">
              <button
                className="accept"
                onClick={accept}
                disabled={busy || resolved(g)}
                title="Move the photos in the red box to Trash and keep the green ones (Enter)"
              >
                {resolved(g) ? 'Done ✓' : busy ? 'Moving…' : doomed.length ? `Accept · trash ${doomed.length}` : 'Accept · keep all'}
              </button>
              <button
                className={selected.has(item.path) ? '' : 'danger'}
                onClick={markDelete}
                disabled={busy || resolved(g) || g.items.length === 1}
                title="Move this photo to the red box, or back to Keep (Space)"
              >
                {selected.has(item.path) ? 'Restore' : 'Delete'}
              </button>
            </div>
            <button
              className="dup-next"
              onClick={() => step(1)}
              disabled={pos >= order.length - 1 && gi >= groups.length - 1}
              title="Next photo (→)"
              aria-label="Next photo"
            >
              <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M9 5l7 7-7 7" />
              </svg>
            </button>
          </div>
        </div>
        <ZoomViewer key={item.path} src={api.fileUrl(item.path)} className={selected.has(item.path) ? 'marked' : ''}>
          {resolved(g) && <Tick title="Duplicates removed" />}
          <div className="dup-viewer-hud small">
            {pos + 1} / {order.length} · scroll/pinch to zoom · drag to pan · ← → or scroll over the tiles for next photo · Space delete · Enter accept
          </div>
        </ZoomViewer>
      </div>

      {!propsOpen ? (
        <aside className="dup-props collapsed">
          <button className="icon" title="Show photo details" onClick={() => setPropsOpen(true)}>‹</button>
          <span className="vertical small muted">Details</span>
        </aside>
      ) : (
      <aside className="dup-props">
        <div className="row small muted props-head">
          <span className="grow">Details</span>
          <button className="icon tiny" title="Hide details" onClick={() => setPropsOpen(false)}>Hide ›</button>
        </div>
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
        <div className="row wrap">
          <button className="grow" onClick={() => onOpen(item.path)}>Edit</button>
          <button className="grow" onClick={() => onInspect(item.path)}>All properties</button>
          <button className="grow" onClick={() => api.reveal(item.path)}>Show in folder</button>
        </div>
      </aside>
      )}
    </div>
  );
}
