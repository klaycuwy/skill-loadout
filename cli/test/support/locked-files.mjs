// Stands in for a program that holds files open on Windows. There an open file cannot be deleted
// and no folder above it can be renamed. Loaded into the CLI with `--import`; everything else about
// Windows comes from emulate-windows.mjs. LOCK_TEST is JSON:
//   held:       absolute paths of files that are open
//   undeletable: file names that cannot be deleted, although their folders can be renamed (a virus
//                scanner that opens a file just after the rename)
//   otherDrive: true when `.trash` is on another drive
import fs from 'node:fs';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';

if (process.platform !== 'win32') await import('./emulate-windows.mjs');
const { held = [], undeletable = [], otherDrive = false } = JSON.parse(process.env.LOCK_TEST);
const fail = (code, call, p) => {
  throw Object.assign(new Error(`${code}: injected, ${call} '${p}'`), { code, syscall: call, path: p });
};
const inside = (dir, file) => file.startsWith(dir + path.sep);
const inTrash = (p) => p.includes(`${path.sep}.trash${path.sep}`);

const rename = fs.renameSync;
fs.renameSync = (from, to) => {
  if (held.includes(from)) fail('EBUSY', 'rename', from);
  if (otherDrive && inTrash(from) !== inTrash(to)) fail('EXDEV', 'rename', from);
  if (held.some((f) => inside(from, f))) fail('EPERM', 'rename', from);
  return rename(from, to);
};
const unlink = fs.unlinkSync;
fs.unlinkSync = (p) => {
  if (held.includes(p) || undeletable.includes(path.basename(p))) fail('EBUSY', 'unlink', p);
  return unlink(p);
};
const rm = fs.rmSync;
fs.rmSync = (p, options) => {
  if (held.some((f) => f === p || inside(p, f))) fail('EBUSY', 'rm', p);
  return rm(p, options);
};
syncBuiltinESMExports();
