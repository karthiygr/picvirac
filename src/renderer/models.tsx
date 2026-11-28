import { useCallback, useEffect, useState } from 'react';
import type { DownloadProgress, ModelId, ModelInfo } from '../shared/types';
import { api } from './api';

export async function isInstalled(id: ModelId): Promise<boolean> {
  const models = await api.listModels();
  return !!models.find((m) => m.id === id)?.installed;
}

export async function ensureDownloaded(id: ModelId): Promise<void> {
  if (!(await isInstalled(id))) await api.downloadModel(id);
}

export function useModels() {
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [progress, setProgress] = useState<Partial<Record<ModelId, DownloadProgress>>>({});
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    api.listModels().then(setModels).catch((e) => setError(String(e)));
  }, []);

  useEffect(() => {
    refresh();
    return api.onModelProgress((p) => setProgress((s) => ({ ...s, [p.id]: p })));
  }, [refresh]);

  const download = useCallback(
    async (id: ModelId) => {
      setError(null);
      try {
        await api.downloadModel(id);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setProgress((s) => ({ ...s, [id]: undefined }));
        refresh();
      }
    },
    [refresh],
  );

  const remove = useCallback(
    async (id: ModelId) => {
      await api.deleteModel(id);
      refresh();
    },
    [refresh],
  );

  return { models, progress, error, download, remove, refresh };
}

export function DownloadToast() {
  const [active, setActive] = useState<Partial<Record<ModelId, DownloadProgress>>>({});
  useEffect(
    () =>
      api.onModelProgress((p) =>
        setActive((s) => {
          const next = { ...s, [p.id]: p };
          if (p.received >= p.total) delete next[p.id];
          return next;
        }),
      ),
    [],
  );
  const items = Object.values(active).filter(Boolean) as DownloadProgress[];
  if (!items.length) return null;
  return (
    <div className="toast">
      {items.map((p) => (
        <div key={p.id}>
          Downloading {p.id === 'clip' ? 'similarity model' : 'face model'}… {Math.round((p.received / p.total) * 100)}%
          <div className="bar">
            <span style={{ width: `${(p.received / p.total) * 100}%` }} />
          </div>
        </div>
      ))}
    </div>
  );
}
