import { useRef, useState } from 'react';
import type { CurvePoint } from './model';
import { curveTable } from './render';

const S = 220;

export function Curves({ points, onChange }: { points: CurvePoint[]; onChange: (p: CurvePoint[]) => void }) {
  const ref = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const table = curveTable(points);
  const path = Array.from(table, (v, i) => `${i === 0 ? 'M' : 'L'}${(i / 255) * S},${S - v * S}`).join(' ');

  const pos = (e: React.PointerEvent): CurvePoint => {
    const r = ref.current!.getBoundingClientRect();
    return [
      Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
      Math.min(1, Math.max(0, 1 - (e.clientY - r.top) / r.height)),
    ];
  };

  const onDown = (e: React.PointerEvent) => {
    const [x, y] = pos(e);
    let idx = points.findIndex((p) => Math.abs(p[0] - x) < 0.04 && Math.abs(p[1] - y) < 0.06);
    let next = points;
    if (idx < 0) {
      next = [...points, [x, y] as CurvePoint].sort((a, b) => a[0] - b[0]);
      idx = next.findIndex((p) => p[0] === x && p[1] === y);
      onChange(next);
    }
    setDrag(idx);
    (e.target as Element).setPointerCapture(e.pointerId);
  };

  const onMove = (e: React.PointerEvent) => {
    if (drag === null) return;
    let [x, y] = pos(e);
    const isEnd = drag === 0 || drag === points.length - 1;
    if (isEnd) x = points[drag][0];
    else x = Math.min(points[drag + 1][0] - 0.01, Math.max(points[drag - 1][0] + 0.01, x));
    onChange(points.map((p, i) => (i === drag ? [x, y] : p)));
  };

  const onDouble = (e: React.MouseEvent) => {
    const r = ref.current!.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    const idx = points.findIndex((p, i) => i > 0 && i < points.length - 1 && Math.abs(p[0] - x) < 0.04);
    if (idx > 0) onChange(points.filter((_, i) => i !== idx));
  };

  return (
    <svg
      ref={ref}
      className="curves"
      viewBox={`0 0 ${S} ${S}`}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={() => setDrag(null)}
      onDoubleClick={onDouble}
    >
      {[1, 2, 3].map((i) => (
        <g key={i} stroke="#ffffff14">
          <line x1={(i * S) / 4} y1={0} x2={(i * S) / 4} y2={S} />
          <line x1={0} y1={(i * S) / 4} x2={S} y2={(i * S) / 4} />
        </g>
      ))}
      <line x1={0} y1={S} x2={S} y2={0} stroke="#ffffff22" strokeDasharray="4 4" />
      <path d={path} fill="none" stroke="#a5b4fc" strokeWidth={2} />
      {points.map(([x, y], i) => (
        <circle key={i} cx={x * S} cy={S - y * S} r={5} fill={drag === i ? '#fff' : '#6366f1'} stroke="#fff" strokeWidth={1.5} />
      ))}
    </svg>
  );
}
