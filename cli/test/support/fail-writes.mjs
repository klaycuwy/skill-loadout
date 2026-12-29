// Makes chosen writes fail, on every system (chmod does not stop writes on Windows or for root).
// Load with `--import`; FAIL_DEST is a "|" separated list of path endings ("/" as separator).
// A rename or symlink whose destination ends like that throws EACCES.
// FAIL_REMOVE does the same for removing: an unlink, or a rename away, of a path ending like that.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const endings = (process.env.FAIL_DEST ?? '').split('|').filter(Boolean);

for (const name of ['renameSync', 'symlinkSync']) {
  const original = fs[name];
  fs[name] = (from, to, ...rest) => {
    const dest = String(to).replaceAll('\\', '/');
    if (endings.some((ending) => dest.endsWith(ending))) {
      throw Object.assign(new Error(`EACCES: permission denied, ${name} '${to}'`), { code: 'EACCES' });
    }
    return original(from, to, ...rest);
  };
}
const removeEndings = (process.env.FAIL_REMOVE ?? '').split('|').filter(Boolean);
for (const name of ['unlinkSync', 'rmSync', 'renameSync']) {
  const original = fs[name];
  fs[name] = (target, ...rest) => {
    const source = String(target).replaceAll('\\', '/');
    if (removeEndings.some((ending) => source.endsWith(ending))) {
      throw Object.assign(new Error(`EACCES: permission denied, ${name} '${target}'`), { code: 'EACCES' });
    }
    return original(target, ...rest);
  };
}
syncBuiltinESMExports();
