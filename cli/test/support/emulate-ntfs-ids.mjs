// Gives files the ids NTFS gives them: 64 bits, the high 16 of which are a reuse counter. From
// counter 32 on, a JavaScript number cannot hold them exactly, so `lstat().ino` is the same for
// different files, while `lstat({ bigint: true }).ino` still tells them apart. Which counter a file
// gets on a real disk is chance; here it is always a large one.
//
// Load with NODE_OPTIONS=--import=<this file>. Variables:
//   EMULATED_IDS=same   every file reports the same id, also as BigInt (worst case, no real disk)
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const BASE = 32768n << 48n; // counter 0x8000: numbers up here are 2048 apart
const same = process.env.EMULATED_IDS === 'same';
const ids = new Map(); // real "dev:ino" -> emulated id, counted from BASE so that all of them round to it
function idOf(real) {
  const key = `${real.dev}:${real.ino}`;
  if (!ids.has(key)) ids.set(key, BASE + (same ? 1n : BigInt(ids.size + 1)));
  return ids.get(key);
}
for (const name of ['statSync', 'lstatSync']) {
  const orig = fs[name];
  fs[name] = (p, options) => {
    const st = orig(p, options);
    const exact = st && (options?.bigint ? st : orig(p, { ...options, bigint: true }));
    if (exact) {
      const id = idOf(exact);
      st.ino = options?.bigint ? id : Number(id);
    }
    return st;
  };
}
syncBuiltinESMExports();
