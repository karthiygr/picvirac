import { useState } from 'react';
import type { AppState } from '../../shared/types';
import { api, formatBytes } from '../api';
import { useModels } from '../models';

export function Settings({ state, onState }: { state: AppState; onState: (s: AppState) => void }) {
  const { models, progress, error, download, remove } = useModels();
  const [msg, setMsg] = useState<string | null>(null);

  const changeDir = async () => {
    const d = await api.chooseDirectory(state.dataDir ?? undefined);
    if (!d) return;
    const move = window.confirm('Move existing models, cache and settings to the new folder?');
    onState(await api.setDataDir(d, move));
    setMsg(`Data folder changed to ${d}`);
  };

  return (
    <div className="page settings">
      <h2>Settings</h2>
      <section>
        <h3>Data folder</h3>
        <p className="muted">AI models, the scan cache and settings are stored here.</p>
        <div className="row">
          <code className="path">{state.dataDir}</code>
          <button onClick={changeDir}>Change…</button>
          <button onClick={() => state.dataDir && api.reveal(state.dataDir)}>Show in folder</button>
        </div>
      </section>
      <section>
        <h3>AI models</h3>
        <p className="muted">All models run on your computer. Nothing is uploaded.</p>
        <table className="table">
          <tbody>
            {models.map((m) => {
              const p = progress[m.id];
              return (
                <tr key={m.id}>
                  <td>
                    <b>{m.name}</b>
                    <div className="muted small">
                      {m.description} License: {m.license}.
                    </div>
                  </td>
                  <td className="nowrap">{formatBytes(m.bytes)}</td>
                  <td className="nowrap">
                    {p ? (
                      `${Math.round((p.received / p.total) * 100)}%`
                    ) : m.installed ? (
                      <>
                        <span className="badge ok">Installed</span> <button onClick={() => remove(m.id)}>Delete</button>
                      </>
                    ) : (
                      <button className="primary" onClick={() => download(m.id)}>
                        Download
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {error && <div className="error">{error}</div>}
      </section>
      <section>
        <h3>Cache</h3>
        <button
          onClick={async () => {
            await api.cacheClear();
            setMsg('Scan cache cleared');
          }}
        >
          Clear scan cache
        </button>
      </section>
      <section>
        <h3>About</h3>
        <p className="muted">
          PicVirac {state.version} · {state.platform}
        </p>
      </section>
      {msg && <div className="info">{msg}</div>}
    </div>
  );
}
