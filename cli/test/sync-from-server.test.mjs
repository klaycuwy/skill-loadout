import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  IS_WINDOWS,
  assertManagedEntry,
  cleanupDir,
  createSkillDir,
  fakeProgram,
  fakeProgramsEnv,
  homeEnv,
  makeTempRoot,
  runCliProc,
} from './helpers.mjs';
import { applySyncedLibrary } from '../../scripts/sync-from-server.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SYNC_FROM_SCRIPT = path.join(REPO_ROOT, 'scripts', 'sync-from-server.mjs');
const SYNC_FROM_PS1 = path.join(REPO_ROOT, 'scripts', 'sync-from-server.ps1');

function makeTarBuffer(sourceDir, items) {
  const res = spawnSync('tar', ['-C', sourceDir, '-czf', '-', ...items]);
  assert.equal(res.status, 0, `tar failed: ${res.stderr?.toString('utf8')}`);
  return res.stdout;
}

describe('scripts/sync-from-server.mjs applySyncedLibrary', () => {
  test('syncs new and updated skills, merges tags, preserves local-only skills and workspaces.json', () => {
    const root = makeTempRoot('orca-skill-sync-test-');
    try {
      const extracted = path.join(root, 'extracted');
      const localLib = path.join(root, 'local-lib');
      fs.mkdirSync(path.join(extracted, 'skills'), { recursive: true });
      fs.mkdirSync(path.join(localLib, 'skills'), { recursive: true });

      // Remote skills: alpha (new), beta (updated)
      createSkillDir(path.join(extracted, 'skills'), 'alpha', '# Alpha v1\n', {
        'extra/a.txt': 'from server',
      });
      createSkillDir(path.join(extracted, 'skills'), 'beta', '# Beta v2\n');
      fs.writeFileSync(
        path.join(extracted, 'meta.json'),
        JSON.stringify(
          {
            version: 1,
            globalCategories: ['01 常用'],
            skills: {
              alpha: { tags: ['01 常用', '开发'] },
              beta: { tags: ['工具'] },
            },
          },
          null,
          2
        ) + '\n',
        'utf8'
      );

      // Existing local library: beta (older v1), local-only (must stay), workspaces.json (must stay)
      createSkillDir(path.join(localLib, 'skills'), 'beta', '# Beta v1\n');
      createSkillDir(path.join(localLib, 'skills'), 'local-only', '# Local Only\n');
      fs.writeFileSync(
        path.join(localLib, 'meta.json'),
        JSON.stringify(
          {
            version: 1,
            globalCategories: ['本机全局'],
            skills: {
              'local-only': { tags: ['本机'] },
              beta: { tags: ['旧标签'] },
            },
          },
          null,
          2
        ) + '\n',
        'utf8'
      );
      const localWorkspacesJson = JSON.stringify({ version: 1, workspaces: ['C:\\Users\\alice\\综合'] }) + '\n';
      fs.writeFileSync(path.join(localLib, 'workspaces.json'), localWorkspacesJson, 'utf8');

      // Dry-run changes nothing
      const dry = applySyncedLibrary({ extractedDir: extracted, localLibrary: localLib, dryRun: true });
      assert.deepEqual(dry.added, ['alpha']);
      assert.deepEqual(dry.updated, ['beta']);
      assert.equal(fs.existsSync(path.join(localLib, 'skills', 'alpha')), false);
      assert.equal(fs.readFileSync(path.join(localLib, 'skills', 'beta', 'SKILL.md'), 'utf8'), '# Beta v1\n');

      // Real sync without --prune or --sync-global
      const res = applySyncedLibrary({ extractedDir: extracted, localLibrary: localLib });
      assert.deepEqual(res.added, ['alpha']);
      assert.deepEqual(res.updated, ['beta']);
      assert.deepEqual(res.unchanged, []);
      assert.deepEqual(res.pruned, []);
      assert.equal(res.metaUpdated, true);
      assert.deepEqual(res.serverGlobalCategories, ['01 常用']);

      assert.equal(fs.readFileSync(path.join(localLib, 'skills', 'alpha', 'extra', 'a.txt'), 'utf8'), 'from server');
      assert.equal(fs.readFileSync(path.join(localLib, 'skills', 'beta', 'SKILL.md'), 'utf8'), '# Beta v2\n');
      assert.equal(fs.existsSync(path.join(localLib, 'skills', 'local-only', 'SKILL.md')), true);
      assert.equal(fs.readFileSync(path.join(localLib, 'workspaces.json'), 'utf8'), localWorkspacesJson);

      const mergedMeta = JSON.parse(fs.readFileSync(path.join(localLib, 'meta.json'), 'utf8'));
      assert.deepEqual(mergedMeta.skills.alpha.tags, ['01 常用', '开发']);
      assert.deepEqual(mergedMeta.skills.beta.tags, ['工具']);
      assert.deepEqual(mergedMeta.skills['local-only'].tags, ['本机']);
      // Local globalCategories preserved by default
      assert.deepEqual(mergedMeta.globalCategories, ['本机全局']);

      // Second sync is idempotent (all unchanged)
      const second = applySyncedLibrary({ extractedDir: extracted, localLibrary: localLib });
      assert.deepEqual(second.added, []);
      assert.deepEqual(second.updated, []);
      assert.deepEqual(second.unchanged, ['alpha', 'beta']);
      assert.equal(second.metaUpdated, false);

      // With prune + syncGlobal
      const pruned = applySyncedLibrary({
        extractedDir: extracted,
        localLibrary: localLib,
        prune: true,
        syncGlobal: true,
      });
      assert.deepEqual(pruned.pruned, ['local-only']);
      assert.equal(fs.existsSync(path.join(localLib, 'skills', 'local-only')), false);
      const finalMeta = JSON.parse(fs.readFileSync(path.join(localLib, 'meta.json'), 'utf8'));
      assert.deepEqual(finalMeta.globalCategories, ['01 常用']);
      assert.equal(finalMeta.skills['local-only'], undefined);
    } finally {
      cleanupDir(root);
    }
  });

  test('a skill turned off globally: each side keeps its own setting unless --sync-global', () => {
    const root = makeTempRoot('orca-skill-off-from-');
    try {
      const source = path.join(root, 'source-lib');
      const target = path.join(root, 'target-lib');
      const write = (lib, skills) => {
        for (const name of Object.keys(skills)) createSkillDir(path.join(lib, 'skills'), name, `# ${name}\n`);
        fs.writeFileSync(path.join(lib, 'meta.json'), JSON.stringify({ version: 1, globalCategories: ['g'], skills }));
      };
      // "off-there": off at the source only; "off-here": off at the target only, and the source has no
      // entry for "no-entry", which is off at the target.
      write(source, { 'off-there': { tags: ['g'], globalOff: true }, 'off-here': { tags: ['g'] }, fresh: { tags: ['g'], globalOff: true } });
      createSkillDir(path.join(source, 'skills'), 'no-entry', '# no-entry\n');
      write(target, { 'off-there': { tags: ['g'] }, 'off-here': { tags: ['old'], globalOff: true }, 'no-entry': { globalOff: true } });
      const offIn = () => {
        const { skills } = JSON.parse(fs.readFileSync(path.join(target, 'meta.json'), 'utf8'));
        return Object.keys(skills).filter((n) => skills[n].globalOff === true).sort();
      };
      const before = fs.readFileSync(path.join(target, 'meta.json'), 'utf8');
      const sync = (opts) => {
        fs.writeFileSync(path.join(target, 'meta.json'), before);
        applySyncedLibrary({ extractedDir: source, localLibrary: target, ...opts });
        return offIn();
      };

      assert.deepEqual(sync({}), ['no-entry', 'off-here']);
      assert.deepEqual(sync({ addOnly: true }), ['no-entry', 'off-here']);
      assert.deepEqual(sync({ syncGlobal: true }), ['fresh', 'off-there']);
      assert.deepEqual(sync({ syncGlobal: true, addOnly: true }), ['fresh', 'off-there']);
    } finally {
      cleanupDir(root);
    }
  });

  test('C-1: --add-only preserves modified local skill & meta, overwrite prints trash path, and .ps1 forwards -AddOnly', () => {
    const root = makeTempRoot('orca-skill-sync-c1-');
    try {
      const fakeBin = path.join(root, 'fake-bin');
      const remoteLib = path.join(root, 'remote-lib');
      const localLib = path.join(root, 'local-lib');
      const homeDir = path.join(root, 'home');
      fs.mkdirSync(fakeBin, { recursive: true });
      fs.mkdirSync(path.join(remoteLib, 'skills'), { recursive: true });
      fs.mkdirSync(path.join(localLib, 'skills'), { recursive: true });
      fs.mkdirSync(homeDir, { recursive: true });

      createSkillDir(path.join(remoteLib, 'skills'), 'existing', '# Server v1\n');
      createSkillDir(path.join(remoteLib, 'skills'), 'brand-new', '# Brand New\n');
      fs.writeFileSync(
        path.join(remoteLib, 'meta.json'),
        JSON.stringify({ version: 1, skills: { existing: { tags: ['远端'] }, 'brand-new': { tags: ['新增'] } } }) + '\n'
      );

      createSkillDir(path.join(localLib, 'skills'), 'existing', '# Local v2\n');
      fs.writeFileSync(
        path.join(localLib, 'meta.json'),
        JSON.stringify({ version: 1, skills: { existing: { tags: ['本机'] } } }) + '\n'
      );

      const archiveFile = path.join(root, 'remote.tar.gz');
      fs.writeFileSync(archiveFile, makeTarBuffer(remoteLib, ['skills', 'meta.json']));
      fakeProgram(fakeBin, 'ssh', `process.stdout.write(require('node:fs').readFileSync(${JSON.stringify(archiveFile)}));`);

      const env = {
        ...process.env,
        ...homeEnv(homeDir),
        ORCA_SKILL_LIBRARY: localLib,
        ...fakeProgramsEnv(fakeBin),
      };

      // 1. --add-only adds brand-new but skips existing (content and tags preserved)
      const addOnlyRes = spawnSync(
        process.execPath,
        [SYNC_FROM_SCRIPT, 'user@fake', '--local-library', localLib, '--add-only'],
        { env, encoding: 'utf8' }
      );
      assert.equal(addOnlyRes.status, 0, addOnlyRes.stderr);
      assert.equal(fs.readFileSync(path.join(localLib, 'skills', 'brand-new', 'SKILL.md'), 'utf8'), '# Brand New\n');
      assert.equal(fs.readFileSync(path.join(localLib, 'skills', 'existing', 'SKILL.md'), 'utf8'), '# Local v2\n');
      const metaAfterAddOnly = JSON.parse(fs.readFileSync(path.join(localLib, 'meta.json'), 'utf8'));
      assert.deepEqual(metaAfterAddOnly.skills.existing.tags, ['本机']);
      assert.deepEqual(metaAfterAddOnly.skills['brand-new'].tags, ['新增']);

      // 2. Without --add-only, overwrite prints explicit recycle bin path
      const overwriteRes = spawnSync(
        process.execPath,
        [SYNC_FROM_SCRIPT, 'user@fake', '--local-library', localLib],
        { env, encoding: 'utf8' }
      );
      assert.equal(overwriteRes.status, 0, overwriteRes.stderr);
      assert.match(overwriteRes.stdout, /旧版本已移入回收站：.*[\\/]\.trash[\\/]existing-/);
      assert.equal(fs.readFileSync(path.join(localLib, 'skills', 'existing', 'SKILL.md'), 'utf8'), '# Server v1\n');

      // 3. sync-from-server.ps1 supports -AddOnly and forwards --add-only
      const ps1 = fs.readFileSync(SYNC_FROM_PS1, 'utf8');
      assert.match(ps1, /\[switch\]\$AddOnly/);
      assert.match(ps1, /if \(\$AddOnly\)\s*\{\s*\$argsList \+= '--add-only'\s*\}/);
    } finally {
      cleanupDir(root);
    }
  });

  test('C-2: rejects dangerous --server / env targets and passes -- before host to ssh', () => {
    const root = makeTempRoot('orca-skill-sync-c2-');
    try {
      const fakeBin = path.join(root, 'fake-bin');
      const remoteLib = path.join(root, 'remote-lib');
      const localLib = path.join(root, 'local-lib');
      const homeDir = path.join(root, 'home');
      const logFile = path.join(root, 'ssh-argv.json');
      fs.mkdirSync(fakeBin, { recursive: true });
      fs.mkdirSync(path.join(remoteLib, 'skills'), { recursive: true });
      fs.mkdirSync(path.join(localLib, 'skills'), { recursive: true });
      fs.mkdirSync(homeDir, { recursive: true });

      createSkillDir(path.join(remoteLib, 'skills'), 'alpha', '# Alpha\n');
      const archiveFile = path.join(root, 'remote.tar.gz');
      fs.writeFileSync(archiveFile, makeTarBuffer(remoteLib, ['skills']));

      fakeProgram(
        fakeBin,
        'ssh',
        `const fs = require('node:fs');\n` +
          `fs.writeFileSync(${JSON.stringify(logFile)}, JSON.stringify(process.argv.slice(2)));\n` +
          `process.stdout.write(fs.readFileSync(${JSON.stringify(archiveFile)}));\n`
      );

      const baseEnv = {
        ...process.env,
        ...homeEnv(homeDir),
        ORCA_SKILL_LIBRARY: localLib,
        ...fakeProgramsEnv(fakeBin),
      };

      for (const bad of ['-oProxyCommand=id', 'user@host extra', 'user@host\nid']) {
        const res = spawnSync(
          process.execPath,
          [SYNC_FROM_SCRIPT, '--server', bad, '--local-library', localLib],
          { env: baseEnv, encoding: 'utf8' }
        );
        assert.notEqual(res.status, 0, `expected failure for bad server: ${JSON.stringify(bad)}`);
        assert.equal(fs.existsSync(logFile), false, 'ssh must not be invoked for invalid server');
      }

      const envBadRes = spawnSync(
        process.execPath,
        [SYNC_FROM_SCRIPT, '--local-library', localLib],
        { env: { ...baseEnv, ORCA_SKILL_SYNC_SERVER: '-oProxyCommand=id' }, encoding: 'utf8' }
      );
      assert.notEqual(envBadRes.status, 0);
      assert.equal(fs.existsSync(logFile), false);

      // Valid server must place '--' immediately before host
      const okRes = spawnSync(
        process.execPath,
        [SYNC_FROM_SCRIPT, 'user@fake', '--local-library', localLib],
        { env: baseEnv, encoding: 'utf8' }
      );
      assert.equal(okRes.status, 0, okRes.stderr);
      const argv = JSON.parse(fs.readFileSync(logFile, 'utf8'));
      const ddIdx = argv.indexOf('--');
      assert.notEqual(ddIdx, -1, `expected '--' in ssh argv: ${JSON.stringify(argv)}`);
      assert.equal(argv[ddIdx + 1], 'user@fake');
    } finally {
      cleanupDir(root);
    }
  });

  test('C-3: --prune cleans workspace symlinks/mirrors & global links via CLI remove, and --sync-global runs global sync', () => {
    const root = makeTempRoot('orca-skill-sync-c3-');
    try {
      const fakeBin = path.join(root, 'fake-bin');
      const remoteLib = path.join(root, 'remote-lib');
      const localLib = path.join(root, 'local-lib');
      const homeDir = path.join(root, 'home');
      const wsSymlink = path.join(root, 'ws-symlink');
      const wsMirror = path.join(root, 'ws-mirror');
      fs.mkdirSync(fakeBin, { recursive: true });
      fs.mkdirSync(path.join(remoteLib, 'skills'), { recursive: true });
      fs.mkdirSync(path.join(localLib, 'skills'), { recursive: true });
      fs.mkdirSync(homeDir, { recursive: true });
      fs.mkdirSync(wsSymlink, { recursive: true });
      fs.mkdirSync(wsMirror, { recursive: true });

      // Local has keep-me, ws-prune (enabled in symlink & mirror workspaces), and global-prune (enabled globally)
      createSkillDir(path.join(localLib, 'skills'), 'keep-me', '# Keep\n');
      createSkillDir(path.join(localLib, 'skills'), 'ws-prune', '# WS Prune\n');
      createSkillDir(path.join(localLib, 'skills'), 'global-prune', '# Global Prune\n');
      fs.writeFileSync(
        path.join(localLib, 'meta.json'),
        JSON.stringify({
          version: 1,
          globalCategories: ['旧全局'],
          skills: { 'global-prune': { tags: ['旧全局'] } },
        }) + '\n'
      );

      // Sync old global skill and enable ws-prune in symlink workspace (.claude=symlink, .agents=mirror) and mirror workspace
      const gs0 = runCliProc(['global', 'sync'], { cwd: wsSymlink, library: localLib, home: homeDir });
      assert.equal(gs0.status, 0, gs0.stderr);
      const en1 = runCliProc(['enable', 'ws-prune'], { cwd: wsSymlink, library: localLib, home: homeDir });
      assert.equal(en1.status, 0, en1.stderr);
      const en2 = runCliProc(['enable', 'ws-prune'], {
        cwd: wsMirror,
        library: localLib,
        home: homeDir,
      });
      assert.equal(en2.status, 0, en2.stderr);

      // Verify links/mirrors and global link exist before prune
      assertManagedEntry(path.join(wsSymlink, '.claude', 'skills', 'ws-prune'));
      assert.equal(fs.existsSync(path.join(wsMirror, '.agents', 'skills', 'ws-prune', 'SKILL.md')), true);
      assert.equal(fs.existsSync(path.join(homeDir, '.claude', 'skills', 'global-prune', 'SKILL.md')), true);

      // Remote has only keep-me with global category '新全局'
      createSkillDir(path.join(remoteLib, 'skills'), 'keep-me', '# Keep\n');
      fs.writeFileSync(
        path.join(remoteLib, 'meta.json'),
        JSON.stringify({
          version: 1,
          globalCategories: ['新全局'],
          skills: { 'keep-me': { tags: ['新全局'] } },
        }) + '\n'
      );

      const archiveFile = path.join(root, 'remote.tar.gz');
      fs.writeFileSync(archiveFile, makeTarBuffer(remoteLib, ['skills', 'meta.json']));
      fakeProgram(fakeBin, 'ssh', `process.stdout.write(require('node:fs').readFileSync(${JSON.stringify(archiveFile)}));`);

      const res = spawnSync(
        process.execPath,
        [SYNC_FROM_SCRIPT, 'user@fake', '--local-library', localLib, '--prune', '--sync-global'],
        {
          env: {
            ...process.env,
            ...homeEnv(homeDir),
            ORCA_SKILL_LIBRARY: localLib,
            ...fakeProgramsEnv(fakeBin),
          },
          encoding: 'utf8',
        }
      );
      assert.equal(res.status, 0, res.stderr);

      // Pruned skills removed from library, symlink workspace, mirror workspace, AND global dir
      assert.equal(fs.existsSync(path.join(localLib, 'skills', 'ws-prune')), false);
      assert.equal(fs.existsSync(path.join(localLib, 'skills', 'global-prune')), false);
      assert.equal(fs.existsSync(path.join(wsSymlink, '.claude', 'skills', 'ws-prune')), false);
      assert.equal(fs.existsSync(path.join(wsMirror, '.agents', 'skills', 'ws-prune')), false);
      assert.equal(fs.existsSync(path.join(homeDir, '.claude', 'skills', 'global-prune')), false);

      // --sync-global actually executed global sync and linked keep-me into global dir
      assert.equal(fs.existsSync(path.join(homeDir, '.claude', 'skills', 'keep-me', 'SKILL.md')), true);
    } finally {
      cleanupDir(root);
    }
  });

  // On Windows `kill('SIGINT')` ends the process at once, no handler runs. Only a real Ctrl+C in a
  // console gets there, and a test cannot press it for one process alone.
  const NO_SIGINT = IS_WINDOWS ? 'Windows cannot send SIGINT to another process' : false;
  test('C-4: SIGINT cleans .sync-tmp-*', { skip: NO_SIGINT }, async () => {
    const root = makeTempRoot('orca-skill-sync-c4-');
    try {
      const fakeBin = path.join(root, 'fake-bin');
      const localLib = path.join(root, 'local-lib');
      const homeDir = path.join(root, 'home');
      const readyFile = path.join(root, 'ssh-ready');
      fs.mkdirSync(fakeBin, { recursive: true });
      fs.mkdirSync(path.join(localLib, 'skills'), { recursive: true });
      fs.mkdirSync(homeDir, { recursive: true });

      fakeProgram(fakeBin, 'ssh', `require('node:fs').writeFileSync(${JSON.stringify(readyFile)}, ''); setTimeout(() => {}, 30_000);`);

      const child = spawn(
        process.execPath,
        [SYNC_FROM_SCRIPT, 'user@fake', '--local-library', localLib],
        {
          env: {
            ...process.env,
            ...homeEnv(homeDir),
            ORCA_SKILL_LIBRARY: localLib,
            ...fakeProgramsEnv(fakeBin),
          },
          stdio: 'pipe',
        }
      );

      // Wait until fake ssh starts
      const deadline = Date.now() + 5000;
      while (!fs.existsSync(readyFile) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 30));
      }
      assert.equal(fs.existsSync(readyFile), true, 'fake ssh did not start in time');

      child.kill('SIGINT');
      await new Promise((resolve) => child.on('close', resolve));

      const leftovers = fs.readdirSync(localLib).filter((n) => n.startsWith('.sync-tmp-'));
      assert.deepEqual(leftovers, [], `expected no .sync-tmp-* leftovers, found: ${JSON.stringify(leftovers)}`);
    } finally {
      cleanupDir(root);
    }
  });

  test('C-4: a copy error cleans skills/.sync-*', (t) => {
    const root = makeTempRoot('orca-skill-sync-c4-copy-');
    try {
      const localLib = path.join(root, 'local-lib');
      fs.mkdirSync(path.join(localLib, 'skills'), { recursive: true });
      const extracted = path.join(root, 'extracted');
      createSkillDir(path.join(extracted, 'skills'), 'broken-copy', '# Broken\n', { 'secret.txt': 'x' });
      // Injected, because an unreadable file cannot be made on Windows (or for root) with chmod.
      const copy = fs.copyFileSync;
      let copied = 0;
      t.mock.method(fs, 'copyFileSync', (src, ...rest) => {
        // The second file, whichever that is: every file system lists a folder in its own order.
        if (copied === 1) throw Object.assign(new Error('injected EACCES'), { code: 'EACCES' });
        copied += 1;
        return copy(src, ...rest);
      });
      assert.throws(() => applySyncedLibrary({ extractedDir: extracted, localLibrary: localLib }), /injected/);
      assert.equal(copied, 1, 'one file was copied, the other was not');
      assert.deepEqual(fs.readdirSync(path.join(localLib, 'skills')), []);
    } finally {
      cleanupDir(root);
    }
  });

  test('C-5: clears local skill tags when source meta removes them (unless --add-only)', () => {
    const root = makeTempRoot('orca-skill-sync-c5-');
    try {
      const extracted = path.join(root, 'extracted');
      const localLib = path.join(root, 'local-lib');
      fs.mkdirSync(path.join(extracted, 'skills'), { recursive: true });
      fs.mkdirSync(path.join(localLib, 'skills'), { recursive: true });

      createSkillDir(path.join(extracted, 'skills'), 'alpha', '# Alpha\n');
      createSkillDir(path.join(localLib, 'skills'), 'alpha', '# Alpha\n');
      fs.writeFileSync(path.join(extracted, 'meta.json'), JSON.stringify({ version: 1, skills: {} }) + '\n');
      fs.writeFileSync(
        path.join(localLib, 'meta.json'),
        JSON.stringify({ version: 1, skills: { alpha: { tags: ['旧分类'] } } }) + '\n'
      );

      // --add-only keeps existing local tags
      applySyncedLibrary({ extractedDir: extracted, localLibrary: localLib, addOnly: true });
      const metaAddOnly = JSON.parse(fs.readFileSync(path.join(localLib, 'meta.json'), 'utf8'));
      assert.deepEqual(metaAddOnly.skills.alpha.tags, ['旧分类']);

      // Normal sync clears local tags when source meta no longer has alpha
      const res = applySyncedLibrary({ extractedDir: extracted, localLibrary: localLib });
      assert.equal(res.metaUpdated, true);
      const metaCleared = JSON.parse(fs.readFileSync(path.join(localLib, 'meta.json'), 'utf8'));
      assert.equal(metaCleared.skills.alpha, undefined);
    } finally {
      cleanupDir(root);
    }
  });

  test('C-7 & C-8: tar uses relative filenames in temp cwd; --identity expands ~\\; ssh stderr forwards live; resync failure warns', () => {
    const root = makeTempRoot('orca-skill-sync-c78-');
    try {
      const fakeBin = path.join(root, 'fake-bin');
      const remoteLib = path.join(root, 'remote-lib');
      const localLib = path.join(root, 'local-lib');
      const homeDir = path.join(root, 'home');
      const wsMirror = path.join(root, 'ws-mirror');
      const tarLog = path.join(root, 'tar-call.json');
      const sshLog = path.join(root, 'ssh-call.json');
      fs.mkdirSync(fakeBin, { recursive: true });
      fs.mkdirSync(path.join(remoteLib, 'skills'), { recursive: true });
      fs.mkdirSync(path.join(localLib, 'skills'), { recursive: true });
      fs.mkdirSync(homeDir, { recursive: true });
      fs.mkdirSync(wsMirror, { recursive: true });

      createSkillDir(path.join(localLib, 'skills'), 'alpha', '# Alpha v1\n');
      // Enable alpha in mirror mode and user-modify the mirror so resync fails with conflict
      const en = runCliProc(['enable', 'alpha'], {
        cwd: wsMirror,
        library: localLib,
        home: homeDir,
        env: { ORCA_SKILL_LINK_MODE: 'mirror' },
      });
      assert.equal(en.status, 0, en.stderr);
      fs.writeFileSync(path.join(wsMirror, '.claude', 'skills', 'alpha', 'USER_EDIT.txt'), 'modified');

      createSkillDir(path.join(remoteLib, 'skills'), 'alpha', '# Alpha v2\n');
      const archiveFile = path.join(root, 'remote.tar.gz');
      fs.writeFileSync(archiveFile, makeTarBuffer(remoteLib, ['skills']));

      // Fake ssh logs argv, writes a banner to stderr, and streams archive on stdout
      fakeProgram(
        fakeBin,
        'ssh',
        `const fs = require('node:fs');\n` +
          `fs.writeFileSync(${JSON.stringify(sshLog)}, JSON.stringify(process.argv.slice(2)));\n` +
          `process.stderr.write('SSH_LIVE_BANNER_TEST\\n');\n` +
          `process.stdout.write(fs.readFileSync(${JSON.stringify(archiveFile)}));\n`
      );

      // Wrapper tar logs cwd + argv and delegates to the real tar
      fakeProgram(
        fakeBin,
        'tar',
        `const fs = require('node:fs');\n` +
          `const { spawnSync } = require('node:child_process');\n` +
          `fs.writeFileSync(${JSON.stringify(tarLog)}, JSON.stringify({ cwd: process.cwd(), argv: process.argv.slice(2) }));\n` +
          `const r = spawnSync('tar', process.argv.slice(2), { stdio: 'inherit' });\n` +
          `process.exit(r.status ?? 1);\n`
      );

      const res = spawnSync(
        process.execPath,
        [SYNC_FROM_SCRIPT, 'user@fake', '--local-library', localLib, '--identity', '~\\.ssh\\id_ed25519'],
        {
          env: {
            ...process.env,
            ...homeEnv(homeDir),
            ORCA_SKILL_LIBRARY: localLib,
            ...fakeProgramsEnv(fakeBin),
          },
          encoding: 'utf8',
        }
      );
      assert.equal(res.status, 0, res.stderr);

      // C-7: tar invoked inside temp dir with relative archive & dest args
      const tarCall = JSON.parse(fs.readFileSync(tarLog, 'utf8'));
      assert.match(path.basename(tarCall.cwd), /^\.sync-tmp-/);
      assert.deepEqual(tarCall.argv, ['-xzf', 'library.tar.gz', '-C', 'extracted']);

      // C-8: --identity expanded ~\ to homeDir
      const sshArgv = JSON.parse(fs.readFileSync(sshLog, 'utf8'));
      const iIdx = sshArgv.indexOf('-i');
      assert.notEqual(iIdx, -1);
      assert.equal(sshArgv[iIdx + 1].startsWith(homeDir), true, `identity not expanded: ${sshArgv[iIdx + 1]}`);
      assert.equal(sshArgv[iIdx + 1].includes('~'), false);

      // C-8: ssh stderr forwarded live even on success
      assert.match(res.stderr, /SSH_LIVE_BANNER_TEST/);

      // C-8: resync failure prints warning with details
      assert.match(res.stderr, /警告.*resync.*失败/);
    } finally {
      cleanupDir(root);
    }
  });
});
