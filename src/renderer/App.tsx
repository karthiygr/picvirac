import { useEffect, useState } from 'react';
import type { AppState } from '../shared/types';
import { api } from './api';
import { Duplicates } from './duplicates/Duplicates';
import { Editor } from './editor/Editor';
import { Inspector } from './metadata/Inspector';
import { DownloadToast } from './models';
import { Settings } from './settings/Settings';
import { FirstRun } from './setup/FirstRun';

type View = 'editor' | 'duplicates' | 'inspector' | 'settings';

export interface OpenRequest {
  path: string;
  nonce: number;
}

export default function App() {
  const [state, setState] = useState<AppState | null>(null);
  const [view, setView] = useState<View>('editor');
  const [editorOpen, setEditorOpen] = useState<OpenRequest | null>(null);
  const [inspectOpen, setInspectOpen] = useState<OpenRequest | null>(null);

  useEffect(() => {
    api.getState().then(setState);
  }, []);

  if (!state) return null;
  if (!state.dataDir) return <FirstRun state={state} onDone={setState} />;

  const openInEditor = (path: string) => {
    setEditorOpen({ path, nonce: Date.now() });
    setView('editor');
  };
  const inspect = (path: string) => {
    setInspectOpen({ path, nonce: Date.now() });
    setView('inspector');
  };

  const tabs: [View, string][] = [
    ['editor', 'Editor'],
    ['duplicates', 'Duplicates'],
    ['inspector', 'Inspector'],
    ['settings', 'Settings'],
  ];

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">PicVirac</div>
        <nav>
          {tabs.map(([id, label]) => (
            <button key={id} className={view === id ? 'tab active' : 'tab'} onClick={() => setView(id)}>
              {label}
            </button>
          ))}
        </nav>
      </header>
      <main>
        <div className="view" hidden={view !== 'editor'}>
          <Editor open={editorOpen} onInspect={inspect} />
        </div>
        <div className="view" hidden={view !== 'duplicates'}>
          <Duplicates onOpen={openInEditor} onInspect={inspect} />
        </div>
        <div className="view" hidden={view !== 'inspector'}>
          <Inspector open={inspectOpen} onOpen={openInEditor} />
        </div>
        {view === 'settings' && (
          <div className="view">
            <Settings state={state} onState={setState} />
          </div>
        )}
      </main>
      <DownloadToast />
    </div>
  );
}
