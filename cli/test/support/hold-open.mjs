import { spawn } from 'node:child_process';

/**
 * Hold a file open on Windows the way many programs do: others may read it, but not write, rename
 * or delete it (FileShare.Read). Node itself always shares everything, so PowerShell does it.
 * Resolves once the file is open, with a function that closes it.
 */
export async function holdOpen(file) {
  const script =
    "$f = [IO.File]::Open($env:HOLD_FILE, 'Open', 'Read', 'Read'); [Console]::Out.WriteLine('open'); [void][Console]::In.ReadLine(); $f.Close()";
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, HOLD_FILE: file },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const closed = new Promise((resolve) => child.once('close', resolve));
  await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => reject(new Error(`PowerShell ended early (${code})`)));
    child.stdout.once('data', resolve);
  });
  return async () => {
    child.stdin.end('\n');
    await closed;
  };
}
