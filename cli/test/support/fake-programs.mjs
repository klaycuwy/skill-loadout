// Lets a test stand in for programs such as `ssh`, `scp`, `tar` or `git`, on Windows too: there a
// script with a `#!` line in a PATH folder is not a program, so the real one would run instead (or
// nothing at all), and the test would not notice. Preloaded by `fakeProgramsEnv` in helpers.mjs.
//
// A program is replaced when FAKE_PROGRAMS holds `<name>.cjs`; it gets the same arguments, folder
// and stdio. The stand-in itself, and what it starts, sees the real programs.
import fs from 'node:fs';
import path from 'node:path';
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';

const dir = process.env.FAKE_PROGRAMS;
if (dir) {
  for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) {
    const orig = cp[name];
    cp[name] = (file, args, options, ...rest) => {
      const script = path.join(dir, `${file}.cjs`);
      if (!Array.isArray(args) || !fs.existsSync(script)) return orig(file, args, options, ...rest);
      const env = { ...(options?.env ?? process.env), FAKE_PROGRAMS: '' };
      return orig(process.execPath, [script, ...args], { ...options, env }, ...rest);
    };
  }
  syncBuiltinESMExports();
}
