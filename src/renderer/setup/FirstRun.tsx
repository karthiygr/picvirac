import { useState } from 'react';
import type { AppState, ModelId } from '../../shared/types';
import { api } from '../api';
import { DownloadToast } from '../models';

export function FirstRun({ state, onDone }: { state: AppState; onDone: (s: AppState) => void }) {
  const [dir, setDir] = useState(state.defaultDataDir);
  const [faces, setFaces] = useState(true);
  const [clip, setClip] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const browse = async () => {
    const d = await api.chooseDirectory(dir);
    if (d) setDir(d);
  };

  const finish = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await api.setDataDir(dir, false);
      const wanted: ModelId[] = [...(faces ? ['yunet' as const] : []), ...(clip ? ['clip' as const] : [])];
      for (const id of wanted) await api.downloadModel(id);
      onDone(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <div className="firstrun">
      <div className="card">
        <h1>Welcome to PicVirac</h1>
        <p className="muted">
          Choose a folder where PicVirac will keep its dependent files: on-device AI models, the photo scan cache and
          settings. Your photos are never moved or uploaded.
        </p>
        <label className="field">
          <span>Data folder</span>
          <div className="row">
            <input value={dir} onChange={(e) => setDir(e.target.value)} />
            <button onClick={browse}>Browse…</button>
          </div>
        </label>
        <div className="field">
          <span>Download AI models now (optional, can be done later)</span>
          <label className="check">
            <input type="checkbox" checked={faces} onChange={(e) => setFaces(e.target.checked)} /> Face detection — YuNet
            (0.2 MB)
          </label>
          <label className="check">
            <input type="checkbox" checked={clip} onChange={(e) => setClip(e.target.checked)} /> Similar-photo finder —
            CLIP (89 MB)
          </label>
        </div>
        {error && <div className="error">{error}</div>}
        <button className="primary" disabled={busy || !dir} onClick={finish}>
          {busy ? 'Setting up…' : 'Continue'}
        </button>
      </div>
      <DownloadToast />
    </div>
  );
}
