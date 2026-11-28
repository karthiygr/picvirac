import type { ModelId } from '../../shared/types';
import type { Face } from './yunet';

export interface Analysis {
  width: number;
  height: number;
  phash: [number, number];
  sharpness: number;
  embedding?: Float32Array;
}

export interface GroupInput {
  phash: [number, number];
  sha?: string;
  embedding?: Float32Array;
}

export type MatchKind = 'exact' | 'near' | 'similar';

export interface Group {
  members: number[];
  kind: MatchKind;
}

export interface GroupOptions {
  maxHamming: number;
  minCosine: number;
}

export type WorkerRequest =
  | { type: 'init'; wasmBase: string }
  | { type: 'loadModel'; id: ModelId; bytes: Uint8Array }
  | { type: 'analyze'; url: string; embed: boolean }
  | { type: 'faces'; bitmap: ImageBitmap; threshold: number }
  | { type: 'group'; items: GroupInput[]; options: GroupOptions };

export type WorkerResult = void | Analysis | Face[] | Group[];
