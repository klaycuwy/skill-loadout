// Makes Node on Linux/macOS behave like Node on a default Windows 11 machine, as far as the CLI and
// its tests can tell. Load it into every process with:
//
//   node cli/test/support/run-as-windows.mjs [cli/test/core.test.mjs ...]
//
// It finds tests that only work on POSIX. It is no replacement for a run on Windows: paths, file
// locking and timing are still those of the host.
import fs from 'node:fs';
import cp from 'node:child_process';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import './emulate-ntfs-ids.mjs';

Object.defineProperty(process, 'platform', { value: 'win32' });
process.env.PATHEXT ??= '.com;.exe;.bat;.cmd'; // lower case, for hosts whose file names are case-sensitive

const denied = (call, p) => Object.assign(new Error(`EPERM: operation not permitted, ${call} '${p}'`), { code: 'EPERM', syscall: call });

// No Developer Mode, not an administrator: junctions work, symlinks do not.
const symlinkSync = fs.symlinkSync;
fs.symlinkSync = (target, p, type) => {
  if (type !== 'junction') throw denied('symlink', p);
  return symlinkSync(path.resolve(path.dirname(p), target), p); // junction targets are absolute
};

// The only permission Windows keeps is "read-only", and it never stops reading.
const chmodSync = fs.chmodSync;
fs.chmodSync = (p, mode) => chmodSync(p, mode & 0o200 ? 0o644 : 0o444);
for (const name of ['statSync', 'lstatSync']) {
  const orig = fs[name];
  fs[name] = (p, o) => {
    const st = orig(p, o);
    if (st?.isFile() && typeof st.mode === 'number') st.mode = (st.mode & ~0o777) | (st.mode & 0o200 ? 0o666 : 0o444);
    return st;
  };
}

// CreateProcess starts programs, not scripts with a `#!` line, and Git for Windows does not put
// bash on PATH (with the installer's default choice). PATH is separated by ";".
const shebang = (file) => {
  try {
    return fs.readFileSync(file).subarray(0, 2).toString() === '#!';
  } catch {
    return false;
  }
};
const missing = (file) => Object.assign(new Error(`spawn ${file} ENOENT`), { code: 'ENOENT', syscall: `spawn ${file}`, path: file });
function resolveProgram(file, options) {
  if (/[\\/]/.test(file)) return shebang(file) ? null : file;
  if (['bash', 'sh', 'bash.exe', 'sh.exe'].includes(file)) return null;
  const PATH = (options?.env ?? process.env).PATH ?? '';
  for (const dir of PATH.split(/[;:]/)) {
    const full = path.join(dir, file);
    if (fs.existsSync(full)) {
      if (!shebang(full)) return full;
      // Not a program: Windows would not even see it.
    }
  }
  return null;
}
// Git for Windows is installed with core.autocrlf=true unless the user picks something else.
const withGitDefaults = (options) => {
  return { ...options, env: { ...(options?.env ?? process.env), GIT_CONFIG_SYSTEM: path.join(import.meta.dirname, 'windows.gitconfig') } };
};
for (const name of ['spawnSync', 'execFileSync', 'spawn', 'execFile']) {
  const orig = cp[name];
  cp[name] = (file, args, options, ...rest) => {
    if (!Array.isArray(args)) return orig(file, args, options, ...rest);
    const program = resolveProgram(String(file), options);
    // A name that cannot exist makes the real call fail with ENOENT in the way each function does.
    return orig(program ?? `/missing-on-windows/${file}`, args, withGitDefaults(options), ...rest);
  };
}
// Signals do not exist: every one of them ends the process on the spot.
const kill = cp.ChildProcess.prototype.kill;
cp.ChildProcess.prototype.kill = function (signal) {
  return kill.call(this, signal === 0 ? 0 : 'SIGKILL');
};
syncBuiltinESMExports();
