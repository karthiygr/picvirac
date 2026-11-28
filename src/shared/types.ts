export type ModelId = 'yunet' | 'clip';

export interface ModelInfo {
  id: ModelId;
  name: string;
  description: string;
  license: string;
  bytes: number;
  installed: boolean;
}

export interface AppState {
  dataDir: string | null;
  defaultDataDir: string;
  platform: NodeJS.Platform;
  version: string;
}

export interface ScannedFile {
  path: string;
  size: number;
  mtimeMs: number;
}

export interface DownloadProgress {
  id: ModelId;
  received: number;
  total: number;
}

export interface FileFilter {
  name: string;
  extensions: string[];
}

export interface PicviracApi {
  getState(): Promise<AppState>;
  chooseDirectory(defaultPath?: string): Promise<string | null>;
  setDataDir(dir: string, moveExisting: boolean): Promise<AppState>;
  listModels(): Promise<ModelInfo[]>;
  downloadModel(id: ModelId): Promise<void>;
  deleteModel(id: ModelId): Promise<void>;
  readModel(id: ModelId): Promise<Uint8Array>;
  onModelProgress(cb: (p: DownloadProgress) => void): () => void;
  openImages(multi: boolean): Promise<string[]>;
  scanFolder(dir: string, recursive: boolean): Promise<ScannedFile[]>;
  sha256(path: string): Promise<string>;
  readFile(path: string): Promise<Uint8Array>;
  saveFile(defaultName: string, data: Uint8Array, filters: FileFilter[]): Promise<string | null>;
  trash(paths: string[]): Promise<{ path: string; ok: boolean; error?: string }[]>;
  reveal(path: string): Promise<void>;
  cacheGet(name: string): Promise<string | null>;
  cacheSet(name: string, json: string): Promise<void>;
  cacheClear(): Promise<void>;
  pathForFile(file: File): string;
  fileUrl(path: string): string;
}

export const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif'];

export function toFileUrl(path: string): string {
  return 'pvfile://local/' + encodeURIComponent(path);
}
