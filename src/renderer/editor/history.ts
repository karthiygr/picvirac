import { useCallback, useState } from 'react';
import type { Doc } from './model';

export interface HistoryEntry {
  doc: Doc;
  label: string;
  time: number;
}

interface State {
  entries: HistoryEntry[];
  index: number;
}

const LIMIT = 100;
const COALESCE_MS = 1200;

export function useHistory() {
  const [state, setState] = useState<State>({ entries: [], index: -1 });

  const reset = useCallback((doc: Doc, label: string) => {
    setState({ entries: [{ doc, label, time: Date.now() }], index: 0 });
  }, []);

  /** Records a new state. With `coalesce`, repeated edits of the same control merge into one step. */
  const commit = useCallback((doc: Doc, label: string, coalesce = false) => {
    setState((s) => {
      const now = Date.now();
      const top = s.entries[s.index];
      if (coalesce && top && top.label === label && now - top.time < COALESCE_MS && s.index > 0) {
        const entries = s.entries.slice(0, s.index);
        entries.push({ doc, label, time: now });
        return { entries, index: entries.length - 1 };
      }
      const entries = s.entries.slice(0, s.index + 1);
      entries.push({ doc, label, time: coalesce ? now : 0 });
      while (entries.length > LIMIT) entries.shift();
      return { entries, index: entries.length - 1 };
    });
  }, []);

  const jump = useCallback((index: number) => {
    setState((s) => ({ ...s, index: Math.max(0, Math.min(s.entries.length - 1, index)) }));
  }, []);

  const undo = useCallback(() => setState((s) => ({ ...s, index: Math.max(0, s.index - 1) })), []);
  const redo = useCallback(() => setState((s) => ({ ...s, index: Math.min(s.entries.length - 1, s.index + 1) })), []);

  return {
    doc: state.entries[state.index]?.doc ?? null,
    entries: state.entries,
    index: state.index,
    canUndo: state.index > 0,
    canRedo: state.index < state.entries.length - 1,
    reset,
    commit,
    jump,
    undo,
    redo,
  };
}
