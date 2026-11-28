import { app, BrowserWindow, dialog, ipcMain, net, protocol, shell } from 'electron';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { IMAGE_EXTENSIONS, type AppState, type FileFilter, type ModelId, type ScannedFile } from '../shared/types';
import { defaultDataDir, readDataDir, writeDataDir } from './dataDir';
import { deleteModel, downloadModel, listModels, readModel } from './models';

const RENDERER_DIR = join(__dirname, '../renderer');
const devServer = process.env.VITE_DEV_SERVER_URL;

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  { scheme: 'pvfile', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

let dataDir: string | null = null;
let win: BrowserWindow | null = null;

function requireDataDir(): string {
  if (!dataDir) throw new Error('Data folder has not been chosen yet');
  return dataDir;
}

function state(): AppState {
  return { dataDir, defaultDataDir: defaultDataDir(), platform: process.platform, version: app.getVersion() };
}

function withHeaders(res: Response, extra: Record<string, string>): Response {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(extra)) headers.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

function registerProtocols() {
  protocol.handle('app', async (req) => {
    const url = new URL(req.url);
    const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
    const full = normalize(join(RENDERER_DIR, rel));
    if (!full.startsWith(RENDERER_DIR + sep)) return new Response('Forbidden', { status: 403 });
    const res = await net.fetch(pathToFileURL(full).toString());
    return withHeaders(res, {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cross-Origin-Resource-Policy': 'same-origin',
    });
  });
  protocol.handle('pvfile', async (req) => {
    const url = new URL(req.url);
    const filePath = decodeURIComponent(url.pathname.slice(1));
    const res = await net.fetch(pathToFileURL(filePath).toString());
    return withHeaders(res, { 'Cross-Origin-Resource-Policy': 'cross-origin', 'Access-Control-Allow-Origin': '*' });
  });
}

async function walk(dir: string, recursive: boolean, out: ScannedFile[]) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (recursive) await walk(p, recursive, out);
    } else if (e.isFile() && IMAGE_EXTENSIONS.includes(extname(e.name).slice(1).toLowerCase())) {
      try {
        const s = await stat(p);
        out.push({ path: p, size: s.size, mtimeMs: s.mtimeMs });
      } catch {
        /* unreadable file */
      }
    }
  }
}

function sha256(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(path)
      .on('data', (d) => h.update(d))
      .on('end', () => resolve(h.digest('hex')))
      .on('error', reject);
  });
}

function cacheFile(name: string): string {
  if (!/^[\w.-]+$/.test(name)) throw new Error('Invalid cache name');
  return join(requireDataDir(), 'cache', name + '.json');
}

function registerIpc() {
  ipcMain.handle('app:getState', () => state());
  ipcMain.handle('app:chooseDirectory', async (_e, defaultPath?: string) => {
    const r = await dialog.showOpenDialog(win!, { defaultPath, properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('app:setDataDir', (_e, dir: string, moveExisting: boolean) => {
    dataDir = writeDataDir(dir, dataDir, moveExisting);
    return state();
  });

  ipcMain.handle('models:list', () => listModels(requireDataDir()));
  ipcMain.handle('models:download', (e, id: ModelId) =>
    downloadModel(requireDataDir(), id, (p) => {
      if (!e.sender.isDestroyed()) e.sender.send('models:progress', p);
    }),
  );
  ipcMain.handle('models:delete', (_e, id: ModelId) => deleteModel(requireDataDir(), id));
  ipcMain.handle('models:read', (_e, id: ModelId) => readModel(requireDataDir(), id));

  ipcMain.handle('fs:openImages', async (_e, multi: boolean) => {
    const r = await dialog.showOpenDialog(win!, {
      properties: multi ? ['openFile', 'multiSelections'] : ['openFile'],
      filters: [{ name: 'Images', extensions: IMAGE_EXTENSIONS }],
    });
    return r.canceled ? [] : r.filePaths;
  });
  ipcMain.handle('fs:scanFolder', async (_e, dir: string, recursive: boolean) => {
    const out: ScannedFile[] = [];
    await walk(dir, recursive, out);
    return out;
  });
  ipcMain.handle('fs:sha256', (_e, p: string) => sha256(p));
  ipcMain.handle('fs:readFile', async (_e, p: string) => new Uint8Array(await readFile(p)));
  ipcMain.handle('fs:saveFile', async (_e, name: string, data: Uint8Array, filters: FileFilter[]) => {
    const r = await dialog.showSaveDialog(win!, { defaultPath: name, filters });
    if (r.canceled || !r.filePath) return null;
    await writeFile(r.filePath, data);
    return r.filePath;
  });
  ipcMain.handle('fs:trash', async (_e, paths: string[]) => {
    const results = [];
    for (const p of paths) {
      try {
        await shell.trashItem(p);
        results.push({ path: p, ok: true });
      } catch (err) {
        results.push({ path: p, ok: false, error: String(err) });
      }
    }
    return results;
  });
  ipcMain.handle('fs:reveal', (_e, p: string) => shell.showItemInFolder(p));

  ipcMain.handle('cache:get', async (_e, name: string) => {
    try {
      return await readFile(cacheFile(name), 'utf8');
    } catch {
      return null;
    }
  });
  ipcMain.handle('cache:set', async (_e, name: string, json: string) => {
    await mkdir(join(requireDataDir(), 'cache'), { recursive: true });
    await writeFile(cacheFile(name), json, 'utf8');
  });
  ipcMain.handle('cache:clear', async () => {
    const dir = join(requireDataDir(), 'cache');
    await mkdir(dir, { recursive: true });
    for (const f of await readdir(dir)) if (f.endsWith('.json')) await rm(join(dir, f), { force: true });
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1000,
    minHeight: 640,
    title: 'PicVirac',
    backgroundColor: '#15161a',
    webPreferences: {
      preload: join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  if (devServer) win.loadURL(devServer);
  else win.loadURL('app://bundle/index.html');
}

app.whenReady().then(() => {
  dataDir = readDataDir();
  registerProtocols();
  registerIpc();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
