import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { DownloadProgress, PicviracApi } from '../shared/types';
import { toFileUrl } from '../shared/types';

const api: PicviracApi = {
  getState: () => ipcRenderer.invoke('app:getState'),
  chooseDirectory: (defaultPath) => ipcRenderer.invoke('app:chooseDirectory', defaultPath),
  setDataDir: (dir, moveExisting) => ipcRenderer.invoke('app:setDataDir', dir, moveExisting),
  listModels: () => ipcRenderer.invoke('models:list'),
  downloadModel: (id) => ipcRenderer.invoke('models:download', id),
  deleteModel: (id) => ipcRenderer.invoke('models:delete', id),
  readModel: (id) => ipcRenderer.invoke('models:read', id),
  onModelProgress: (cb) => {
    const listener = (_e: unknown, p: DownloadProgress) => cb(p);
    ipcRenderer.on('models:progress', listener);
    return () => ipcRenderer.removeListener('models:progress', listener);
  },
  openImages: (multi) => ipcRenderer.invoke('fs:openImages', multi),
  scanFolder: (dir, recursive) => ipcRenderer.invoke('fs:scanFolder', dir, recursive),
  sha256: (path) => ipcRenderer.invoke('fs:sha256', path),
  readFile: (path) => ipcRenderer.invoke('fs:readFile', path),
  saveFile: (name, data, filters) => ipcRenderer.invoke('fs:saveFile', name, data, filters),
  trash: (paths) => ipcRenderer.invoke('fs:trash', paths),
  reveal: (path) => ipcRenderer.invoke('fs:reveal', path),
  cacheGet: (name) => ipcRenderer.invoke('cache:get', name),
  cacheSet: (name, json) => ipcRenderer.invoke('cache:set', name, json),
  cacheClear: () => ipcRenderer.invoke('cache:clear'),
  pathForFile: (file) => webUtils.getPathForFile(file),
  fileUrl: toFileUrl,
};

contextBridge.exposeInMainWorld('picvirac', api);
