import { app } from 'electron';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

const SUBDIRS = ['models', 'cache'];

function bootstrapFile(): string {
  return join(app.getPath('userData'), 'datadir.txt');
}

export function defaultDataDir(): string {
  return join(app.getPath('documents'), 'PicVirac');
}

function decode(buf: Buffer): string {
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.subarray(3).toString('utf8');
  return buf.toString('utf8');
}

export function readDataDir(): string | null {
  const f = bootstrapFile();
  if (!existsSync(f)) return null;
  const dir = decode(readFileSync(f)).replace(/\0/g, '').trim();
  if (!dir) return null;
  try {
    ensure(dir);
    return dir;
  } catch {
    return null;
  }
}

function ensure(dir: string) {
  for (const s of SUBDIRS) mkdirSync(join(dir, s), { recursive: true });
}

export function writeDataDir(dir: string, previous: string | null, moveExisting: boolean): string {
  const target = resolve(dir);
  if (moveExisting && previous) {
    const rel = relative(resolve(previous), target);
    if (SUBDIRS.some((s) => rel === s || rel.startsWith(s + sep))) {
      throw new Error(`The new data folder cannot be inside the current one's "${rel.split(sep)[0]}" folder`);
    }
  }
  ensure(target);
  if (moveExisting && previous && resolve(previous) !== target) {
    for (const s of SUBDIRS) {
      const from = join(previous, s);
      if (existsSync(from)) {
        cpSync(from, join(target, s), { recursive: true, force: true });
        rmSync(from, { recursive: true, force: true });
      }
    }
    const settings = join(previous, 'settings.json');
    if (existsSync(settings)) {
      cpSync(settings, join(target, 'settings.json'), { force: true });
      rmSync(settings, { force: true });
    }
  }
  mkdirSync(app.getPath('userData'), { recursive: true });
  writeFileSync(bootstrapFile(), target, 'utf8');
  return target;
}
