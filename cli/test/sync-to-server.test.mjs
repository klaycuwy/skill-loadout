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
import { buildRemoteMergeScript, stageLocalLibrary } from '../../scripts/sync-to-server.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SYNC_TO_SCRIPT = path.join(REPO_ROOT, 'scripts', 'sync-to-server.mjs');
const CLI_SCRIPT = path.join(REPO_ROOT, 'cli', 'orca-skill.mjs');
const INSTALL_LOCAL_PS1 = path.join(REPO_ROOT, 'scripts', 'install-local.ps1');

function runRemoteMergeLocally(archivePath, targetLib, opts) {
  const res = spawnSync(
    process.execPath,
    ['-e', buildRemoteMergeScript(), archivePath, targetLib, JSON.stringify({ cleanupArchive: false, ...opts })],
    { encoding: 'utf8' }
  );
  if (res.status !== 0) {
    throw new Error(`Remote merge script failed (exit ${res.status}):\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  }
  return JSON.parse(res.stdout);
}

describe('scripts/sync-to-server.mjs staging & remote merge', () => {
  test('pushes new/updated skills, ignores CRLF and __pycache__, supports addOnly, and moves pruned skills to .trash', () => {
    const root = makeTempRoot('orca-skill-push-test-');
    try {
      const localLib = path.join(root, 'local-lib');
      const serverLib = path.join(root, 'server-lib');
      const stageDir = path.join(root, 'stage');
      const archivePath = path.join(root, 'library.tar.gz');

      fs.mkdirSync(path.join(localLib, 'skills'), { recursive: true });
      fs.mkdirSync(path.join(serverLib, 'skills'), { recursive: true });
      fs.mkdirSync(path.join(serverLib, 'bin'), { recursive: true });

      // Local skills:
      // - new-win: brand new on Windows
      // - same-crlf: CRLF + __pycache__ only -> must be treated as unchanged!
      // - updated-skill: genuine content change
      createSkillDir(path.join(localLib, 'skills'), 'new-win', '# New Win\n', {
        'scripts/__pycache__/x.pyc': 'junk',
        'notes.txt': 'ok',
      });
      createSkillDir(path.join(localLib, 'skills'), 'same-crlf', '# Same\r\nLine 2\r\n', {
        'scripts/run.py': 'print(1)\r\n',
        'scripts/__pycache__/cached.pyc': 'junk',
      });
      createSkillDir(path.join(localLib, 'skills'), 'updated-skill', '# Updated v2\n');
      // Invalid folder name (contains space) must be skipped
      createSkillDir(path.join(localLib, 'skills'), 'invalid name', '# Invalid\n');
      // Non-UTF-8 Latin-1 difference must NOT collide in lossless Buffer hash
      createSkillDir(path.join(localLib, 'skills'), 'latin1-skill', '# Latin1\n');
      fs.writeFileSync(path.join(localLib, 'skills', 'latin1-skill', 'data.txt'), Buffer.from([0x61, 0xe9, 0x0d, 0x0a]));
      fs.writeFileSync(
        path.join(localLib, 'meta.json'),
        JSON.stringify(
          {
            version: 1,
            globalCategories: ['05 图解与架构'],
            skills: {
              'new-win': { tags: ['05 图解与架构'] },
              'updated-skill': { tags: ['新分类'] },
            },
          },
          null,
          2
        ) + '\n',
        'utf8'
      );

      // Server skills:
      // - same-crlf: LF version (must stay untouched as unchanged)
      // - updated-skill: v1
      // - server-only: must stay unless --prune, and when pruned moves into .trash/
      createSkillDir(path.join(serverLib, 'skills'), 'same-crlf', '# Same\nLine 2\n', {
        'scripts/run.py': 'print(1)\n',
      });
      createSkillDir(path.join(serverLib, 'skills'), 'updated-skill', '# Updated v1\n');
      createSkillDir(path.join(serverLib, 'skills'), 'latin1-skill', '# Latin1\n');
      fs.writeFileSync(path.join(serverLib, 'skills', 'latin1-skill', 'data.txt'), Buffer.from([0x61, 0xe8, 0x0a]));
      createSkillDir(path.join(serverLib, 'skills'), 'server-only', '# Server Only\n');
      fs.writeFileSync(
        path.join(serverLib, 'meta.json'),
        JSON.stringify(
          {
            version: 1,
            globalCategories: ['00 通用辅助'],
            skills: {
              'server-only': { tags: ['00 通用辅助'] },
              'updated-skill': { tags: ['旧分类'] },
            },
          },
          null,
          2
        ) + '\n',
        'utf8'
      );
      const serverWorkspaces = JSON.stringify({ version: 1, workspaces: ['/srv/ws'] }) + '\n';
      fs.writeFileSync(path.join(serverLib, 'workspaces.json'), serverWorkspaces, 'utf8');
      fs.writeFileSync(path.join(serverLib, 'bin', 'keep.txt'), 'bin-ok', 'utf8');

      const staged = stageLocalLibrary(localLib, stageDir);
      assert.deepEqual(staged.skillNames, ['latin1-skill', 'new-win', 'same-crlf', 'updated-skill']);
      assert.equal(staged.hasMeta, true);
      assert.equal(fs.existsSync(path.join(stageDir, 'skills', 'new-win', 'scripts', '__pycache__')), false);
      assert.equal(fs.existsSync(path.join(stageDir, 'skills', 'invalid name')), false);

      const tarRes = spawnSync('tar', ['-C', stageDir, '-czf', archivePath, 'skills', 'meta.json'], { encoding: 'utf8' });
      assert.equal(tarRes.status, 0);

      // 1. Dry-run changes nothing
      const dry = runRemoteMergeLocally(archivePath, serverLib, { dryRun: true });
      assert.deepEqual(dry.added, ['new-win']);
      assert.deepEqual(dry.updated, ['latin1-skill', 'updated-skill']);
      assert.deepEqual(dry.unchanged, ['same-crlf']);
      assert.equal(fs.existsSync(path.join(serverLib, 'skills', 'new-win')), false);

      // 2. Add-only adds new-win, skips updated-skill and latin1-skill
      const addOnly = runRemoteMergeLocally(archivePath, serverLib, { addOnly: true });
      assert.deepEqual(addOnly.added, ['new-win']);
      assert.deepEqual(addOnly.skipped, ['latin1-skill', 'updated-skill']);
      assert.deepEqual(addOnly.unchanged, ['same-crlf']);
      assert.equal(fs.existsSync(path.join(serverLib, 'skills', 'new-win', 'SKILL.md')), true);
      assert.equal(fs.readFileSync(path.join(serverLib, 'skills', 'updated-skill', 'SKILL.md'), 'utf8'), '# Updated v1\n');

      // 3. Full merge updates updated-skill & latin1-skill, backs up replaced v1 to .trash/, keeps same-crlf as LF
      const full = runRemoteMergeLocally(archivePath, serverLib, {});
      assert.deepEqual(full.added, []);
      assert.deepEqual(full.updated, ['latin1-skill', 'updated-skill']);
      assert.deepEqual(full.unchanged, ['new-win', 'same-crlf']);
      assert.equal(fs.readFileSync(path.join(serverLib, 'skills', 'same-crlf', 'SKILL.md'), 'utf8'), '# Same\nLine 2\n');
      assert.equal(fs.readFileSync(path.join(serverLib, 'skills', 'updated-skill', 'SKILL.md'), 'utf8'), '# Updated v2\n');
      assert.equal(fs.existsSync(path.join(serverLib, 'skills', 'server-only', 'SKILL.md')), true);
      assert.equal(fs.readFileSync(path.join(serverLib, 'workspaces.json'), 'utf8'), serverWorkspaces);
      assert.equal(fs.readFileSync(path.join(serverLib, 'bin', 'keep.txt'), 'utf8'), 'bin-ok');

      const replacedTrash = fs.readdirSync(path.join(serverLib, '.trash')).filter((n) => n.startsWith('updated-skill-'));
      assert.equal(replacedTrash.length, 1);
      const replacedSidecar = JSON.parse(
        fs.readFileSync(path.join(serverLib, '.trash', '.meta', `${replacedTrash[0]}.json`), 'utf8')
      );
      assert.equal(replacedSidecar.reason, 'replace');
      assert.deepEqual(replacedSidecar.meta.tags, ['旧分类']);

      // 4. Prune + syncGlobal moves server-only to .trash/ (with sidecar metadata!) and updates globalCategories
      const pruned = runRemoteMergeLocally(archivePath, serverLib, { prune: true, syncGlobal: true });
      assert.deepEqual(pruned.pruned, ['server-only']);
      assert.equal(fs.existsSync(path.join(serverLib, 'skills', 'server-only')), false);
      const trashEntries = fs.readdirSync(path.join(serverLib, '.trash')).filter((n) => n.startsWith('server-only-'));
      assert.equal(trashEntries.length, 1);
      const sidecar = JSON.parse(
        fs.readFileSync(path.join(serverLib, '.trash', '.meta', `${trashEntries[0]}.json`), 'utf8')
      );
      assert.equal(sidecar.name, 'server-only');
      assert.deepEqual(sidecar.meta.tags, ['00 通用辅助']);

      const finalMeta = JSON.parse(fs.readFileSync(path.join(serverLib, 'meta.json'), 'utf8'));
      assert.deepEqual(finalMeta.globalCategories, ['05 图解与架构']);
      assert.equal(finalMeta.skills['server-only'], undefined);

      // 5. Empty source refuses --prune to prevent accidental full wipe
      const emptyStage = path.join(root, 'empty-stage');
      fs.mkdirSync(path.join(emptyStage, 'skills'), { recursive: true });
      const emptyArchive = path.join(root, 'empty.tar.gz');
      spawnSync('tar', ['-C', emptyStage, '-czf', emptyArchive, 'skills'], { encoding: 'utf8' });
      assert.throws(() => runRemoteMergeLocally(emptyArchive, serverLib, { prune: true }), /Refusing --prune/);
    } finally {
      cleanupDir(root);
    }
  });

  test('a skill turned off globally: each side keeps its own setting unless --sync-global', () => {
    const root = makeTempRoot('orca-skill-off-to-');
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
        const stage = path.join(root, `stage-${Object.keys(opts).join('-')}`);
        const archive = `${stage}.tar.gz`;
        stageLocalLibrary(source, stage);
        assert.equal(spawnSync('tar', ['-C', path.basename(stage), '-czf', path.basename(archive), '.'], { cwd: root }).status, 0);
        runRemoteMergeLocally(archive, target, opts);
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

  test('C-1, C-2, C-7, C-8: overwrite prints trash path; rejects bad server & uses --; tar/scp use relative cwd; --identity expands ~\\; ssh stderr forwards live; resync failure warns', () => {
    const root = makeTempRoot('orca-skill-push-e2e-');
    try {
      const fakeBin = path.join(root, 'fake-bin');
      const localLib = path.join(root, 'local-lib');
      const serverHome = path.join(root, 'server-home');
      const serverLib = path.join(serverHome, '.orca-skill-library');
      const localHome = path.join(root, 'local-home');
      const serverWs = path.join(root, 'server-ws');
      const tarLog = path.join(root, 'tar-call.json');
      const scpLog = path.join(root, 'scp-call.json');
      const sshLog = path.join(root, 'ssh-call.json');

      fs.mkdirSync(fakeBin, { recursive: true });
      fs.mkdirSync(path.join(localLib, 'skills'), { recursive: true });
      fs.mkdirSync(path.join(serverLib, 'skills'), { recursive: true });
      fs.mkdirSync(path.join(serverLib, 'bin'), { recursive: true });
      fs.mkdirSync(localHome, { recursive: true });
      fs.mkdirSync(serverWs, { recursive: true });

      // Install server CLI so remote resync runs and reports mirror conflict
      fs.copyFileSync(CLI_SCRIPT, path.join(serverLib, 'bin', 'orca-skill'));
      fs.chmodSync(path.join(serverLib, 'bin', 'orca-skill'), 0o755);

      createSkillDir(path.join(serverLib, 'skills'), 'alpha', '# Server v1\n');
      const en = runCliProc(['enable', 'alpha'], {
        cwd: serverWs,
        library: serverLib,
        home: serverHome,
        env: { ORCA_SKILL_LINK_MODE: 'mirror' },
      });
      assert.equal(en.status, 0, en.stderr);
      fs.writeFileSync(path.join(serverWs, '.claude', 'skills', 'alpha', 'USER_EDIT.txt'), 'conflict');

      createSkillDir(path.join(localLib, 'skills'), 'alpha', '# Local v2\n');

      // Fake scp logs cwd + argv and copies relative archive into serverHome
      fakeProgram(
        fakeBin,
        'scp',
        `const fs = require('node:fs');\n` +
          `const path = require('node:path');\n` +
          `const argv = process.argv.slice(2);\n` +
          `fs.writeFileSync(${JSON.stringify(scpLog)}, JSON.stringify({ cwd: process.cwd(), argv }));\n` +
          `const dd = argv.indexOf('--');\n` +
          `const pos = dd !== -1 ? argv.slice(dd + 1) : argv.slice(-2);\n` +
          `const src = path.resolve(process.cwd(), pos[0]);\n` +
          `const remoteName = pos[1].split(':').slice(1).join(':');\n` +
          `fs.copyFileSync(src, path.join(${JSON.stringify(serverHome)}, remoteName));\n`
      );

      // Fake ssh logs argv, emits live banner on stderr, and executes the remote command with
      // HOME=serverHome. The server is always Linux; where there is no bash (Windows), the node call
      // is taken out of the command and run without a shell.
      fakeProgram(
        fakeBin,
        'ssh',
        `const fs = require('node:fs');\n` +
          `const { spawnSync } = require('node:child_process');\n` +
          `const argv = process.argv.slice(2);\n` +
          `fs.writeFileSync(${JSON.stringify(sshLog)}, JSON.stringify(argv));\n` +
          `process.stderr.write('PUSH_SSH_LIVE_STDERR\\n');\n` +
          `const cmd = argv[argv.length - 1];\n` +
          `const options = { env: { ...process.env, ...${JSON.stringify(homeEnv(serverHome))} }, stdio: 'inherit' };\n` +
          (IS_WINDOWS
            ? `const [, script, archive, lib, opts] = cmd.match(/Buffer\\.from\\('([^']+)','base64'\\).*?"\\$HOME"\\/'([^']+)' '([^']+)' '([^']+)'$/);\n` +
              `const code = Buffer.from(script, 'base64').toString();\n` +
              `const r = spawnSync(process.execPath, ['-e', code, require('node:path').join(${JSON.stringify(serverHome)}, archive), lib, opts], options);\n`
            : `const r = spawnSync('bash', ['-c', cmd], options);\n`) +
          `process.exit(r.status ?? 1);\n`
      );

      // Wrapper tar logs first local tar call (createArchive) and delegates to real tar
      fakeProgram(
        fakeBin,
        'tar',
        `const fs = require('node:fs');\n` +
          `const { spawnSync } = require('node:child_process');\n` +
          `if (!fs.existsSync(${JSON.stringify(tarLog)})) {\n` +
          `  fs.writeFileSync(${JSON.stringify(tarLog)}, JSON.stringify({ cwd: process.cwd(), argv: process.argv.slice(2) }));\n` +
          `}\n` +
          `const r = spawnSync('tar', process.argv.slice(2), { stdio: 'inherit' });\n` +
          `process.exit(r.status ?? 1);\n`
      );

      const baseEnv = {
        ...process.env,
        ...homeEnv(localHome),
        ORCA_SKILL_LIBRARY: localLib,
        ...fakeProgramsEnv(fakeBin),
      };

      // C-2: reject dangerous server names via CLI arg and env
      for (const bad of ['-oProxyCommand=id', 'user@host extra', 'user@host\nid']) {
        const badRes = spawnSync(
          process.execPath,
          [SYNC_TO_SCRIPT, '--server', bad, '--local-library', localLib],
          { env: baseEnv, encoding: 'utf8' }
        );
        assert.notEqual(badRes.status, 0);
        assert.equal(fs.existsSync(scpLog), false);
      }
      const envBad = spawnSync(
        process.execPath,
        [SYNC_TO_SCRIPT, '--local-library', localLib],
        { env: { ...baseEnv, ORCA_SKILL_SYNC_SERVER: '-oProxyCommand=id' }, encoding: 'utf8' }
      );
      assert.notEqual(envBad.status, 0);
      assert.equal(fs.existsSync(scpLog), false);

      // Run valid push with --identity ~\.ssh\id_ed25519
      const okRes = spawnSync(
        process.execPath,
        [SYNC_TO_SCRIPT, 'user@fake', '--local-library', localLib, '--identity', '~\\.ssh\\id_ed25519'],
        { env: baseEnv, encoding: 'utf8' }
      );
      assert.equal(okRes.status, 0, okRes.stderr);

      // C-1: stdout prints explicit server trash path
      assert.match(okRes.stdout, /旧版本已移入回收站：.*[\\/]\.trash[\\/]alpha-/);

      // C-2: '--' before target in both scp and ssh
      const scpCall = JSON.parse(fs.readFileSync(scpLog, 'utf8'));
      const scpDd = scpCall.argv.indexOf('--');
      assert.notEqual(scpDd, -1, `expected '--' in scp argv: ${JSON.stringify(scpCall.argv)}`);
      assert.equal(scpCall.argv[scpDd + 1], 'library.tar.gz');

      const sshArgv = JSON.parse(fs.readFileSync(sshLog, 'utf8'));
      const sshDd = sshArgv.indexOf('--');
      assert.notEqual(sshDd, -1, `expected '--' in ssh argv: ${JSON.stringify(sshArgv)}`);
      assert.equal(sshArgv[sshDd + 1], 'user@fake');

      // C-7: tar and scp both run inside temp dir with relative archive filename
      const tarCall = JSON.parse(fs.readFileSync(tarLog, 'utf8'));
      assert.match(path.basename(tarCall.cwd), /^orca-skill-push-/);
      assert.deepEqual(tarCall.argv.slice(0, 4), ['-C', 'stage', '-czf', 'library.tar.gz']);
      assert.equal(scpCall.cwd, tarCall.cwd);

      // C-8: --identity expanded ~\ to localHome for both scp and ssh
      const scpI = scpCall.argv.indexOf('-i');
      const sshI = sshArgv.indexOf('-i');
      assert.equal(scpCall.argv[scpI + 1].startsWith(localHome), true);
      assert.equal(scpCall.argv[scpI + 1].includes('~'), false);
      assert.equal(sshArgv[sshI + 1].startsWith(localHome), true);
      assert.equal(sshArgv[sshI + 1].includes('~'), false);

      // C-8: live ssh stderr forwarded & remote resync failure warned
      assert.match(okRes.stderr, /PUSH_SSH_LIVE_STDERR/);
      assert.match(okRes.stderr, /警告.*resync.*失败/);
    } finally {
      cleanupDir(root);
    }
  });

  test('C-3: remote --prune invokes server bin/orca-skill remove and cleans workspace + global links', () => {
    const root = makeTempRoot('orca-skill-push-c3-');
    try {
      const localLib = path.join(root, 'local-lib');
      const serverHome = path.join(root, 'server-home');
      const serverLib = path.join(serverHome, '.orca-skill-library');
      const serverWs = path.join(root, 'server-ws');
      const stageDir = path.join(root, 'stage');
      const archivePath = path.join(root, 'library.tar.gz');

      fs.mkdirSync(path.join(localLib, 'skills'), { recursive: true });
      fs.mkdirSync(path.join(serverLib, 'skills'), { recursive: true });
      fs.mkdirSync(path.join(serverLib, 'bin'), { recursive: true });
      fs.mkdirSync(serverHome, { recursive: true });
      fs.mkdirSync(serverWs, { recursive: true });

      fs.copyFileSync(CLI_SCRIPT, path.join(serverLib, 'bin', 'orca-skill'));
      fs.chmodSync(path.join(serverLib, 'bin', 'orca-skill'), 0o755);

      createSkillDir(path.join(serverLib, 'skills'), 'keep-me', '# Keep\n');
      createSkillDir(path.join(serverLib, 'skills'), 'server-prune', '# Prune\n');
      fs.writeFileSync(
        path.join(serverLib, 'meta.json'),
        JSON.stringify({
          version: 1,
          globalCategories: ['全局分类'],
          skills: { 'server-prune': { tags: ['全局分类'] } },
        }) + '\n'
      );

      // Enable server-prune in workspace (mirror mode) and global dir
      const gs = runCliProc(['global', 'sync'], { cwd: serverWs, library: serverLib, home: serverHome });
      assert.equal(gs.status, 0, gs.stderr);
      assert.equal(fs.existsSync(path.join(serverHome, '.claude', 'skills', 'server-prune', 'SKILL.md')), true);

      // Also enable a non-global skill to be pruned in a workspace (symlink in .claude + mirror in .agents)
      createSkillDir(path.join(serverLib, 'skills'), 'ws-prune', '# WS Prune\n');
      const en = runCliProc(['enable', 'ws-prune'], {
        cwd: serverWs,
        library: serverLib,
        home: serverHome,
      });
      assert.equal(en.status, 0, en.stderr);
      assertManagedEntry(path.join(serverWs, '.claude', 'skills', 'ws-prune'));
      assert.equal(fs.existsSync(path.join(serverWs, '.agents', 'skills', 'ws-prune', 'SKILL.md')), true);

      // Push localLib containing only keep-me with --prune
      createSkillDir(path.join(localLib, 'skills'), 'keep-me', '# Keep\n');
      stageLocalLibrary(localLib, stageDir);
      const tarRes = spawnSync('tar', ['-C', stageDir, '-czf', archivePath, 'skills'], { encoding: 'utf8' });
      assert.equal(tarRes.status, 0);

      const res = spawnSync(
        process.execPath,
        ['-e', buildRemoteMergeScript(), archivePath, serverLib, JSON.stringify({ cleanupArchive: false, prune: true })],
        {
          env: { ...process.env, ...homeEnv(serverHome) },
          encoding: 'utf8',
        }
      );
      assert.equal(res.status, 0, res.stderr);
      const summary = JSON.parse(res.stdout);
      assert.deepEqual(summary.pruned, ['server-prune', 'ws-prune']);
      assert.equal(fs.existsSync(path.join(serverHome, '.claude', 'skills', 'server-prune')), false);
      assert.equal(fs.existsSync(path.join(serverWs, '.claude', 'skills', 'ws-prune')), false);
      assert.equal(fs.existsSync(path.join(serverWs, '.agents', 'skills', 'ws-prune')), false);
    } finally {
      cleanupDir(root);
    }
  });

  test('C-4: remote cleanup on merge failure omits BatchMode=yes, uses --, and prints manual delete path on failure; SIGINT cleans local temp', async (t) => {
    const root = makeTempRoot('orca-skill-push-c4-');
    try {
      const fakeBin = path.join(root, 'fake-bin');
      const localLib = path.join(root, 'local-lib');
      const localHome = path.join(root, 'local-home');
      const tmpBase = path.join(root, 'tmp-base');
      const sshCallsLog = path.join(root, 'ssh-calls.jsonl');
      fs.mkdirSync(fakeBin, { recursive: true });
      fs.mkdirSync(path.join(localLib, 'skills'), { recursive: true });
      fs.mkdirSync(localHome, { recursive: true });
      fs.mkdirSync(tmpBase, { recursive: true });

      createSkillDir(path.join(localLib, 'skills'), 'alpha', '# Alpha\n');

      // Fake scp succeeds
      fakeProgram(fakeBin, 'scp', '');
      // Fake ssh logs every invocation and exits 1 (simulating both merge failure AND cleanup failure)
      fakeProgram(
        fakeBin,
        'ssh',
        `const fs = require('node:fs');\n` +
          `fs.appendFileSync(${JSON.stringify(sshCallsLog)}, JSON.stringify(process.argv.slice(2)) + '\\n');\n` +
          `process.exit(1);\n`
      );

      const env = {
        ...process.env,
        ...homeEnv(localHome),
        ORCA_SKILL_LIBRARY: localLib,
        TMPDIR: tmpBase,
        TEMP: tmpBase,
        TMP: tmpBase,
        ...fakeProgramsEnv(fakeBin),
      };

      const failRes = spawnSync(
        process.execPath,
        [SYNC_TO_SCRIPT, 'user@fake', '--local-library', localLib],
        { env, encoding: 'utf8' }
      );
      assert.notEqual(failRes.status, 0);

      const calls = fs.readFileSync(sshCallsLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      assert.equal(calls.length, 2, `expected merge + cleanup ssh calls, got ${calls.length}`);
      const cleanupArgv = calls[1];
      assert.equal(cleanupArgv.includes('BatchMode=yes'), false, `cleanup must not force BatchMode=yes: ${JSON.stringify(cleanupArgv)}`);
      assert.equal(cleanupArgv.includes('--'), true, `cleanup must include '--': ${JSON.stringify(cleanupArgv)}`);
      assert.match(failRes.stderr, /手动删除.*user@fake:~\/\.orca-skill-push-.*\.tar\.gz/);

      const leftBehind = () => fs.readdirSync(tmpBase).filter((n) => n.startsWith('orca-skill-push-'));
      assert.deepEqual(leftBehind(), [], 'a failed push cleans its local temp dir');

      // SIGINT during scp cleans up local orca-skill-push-* temp dir. On Windows `kill('SIGINT')`
      // ends the process at once and no handler runs; only a real Ctrl+C gets there.
      if (IS_WINDOWS) {
        t.diagnostic('SIGINT part not run: Windows cannot send SIGINT to another process');
        return;
      }
      const readyFile = path.join(root, 'scp-ready');
      fakeProgram(fakeBin, 'scp', `require('node:fs').writeFileSync(${JSON.stringify(readyFile)}, ''); setTimeout(() => {}, 30_000);`);
      const child = spawn(
        process.execPath,
        [SYNC_TO_SCRIPT, 'user@fake', '--local-library', localLib],
        { env, stdio: 'pipe' }
      );
      const deadline = Date.now() + 5000;
      while (!fs.existsSync(readyFile) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 30));
      }
      assert.equal(fs.existsSync(readyFile), true, 'fake scp did not start in time');
      child.kill('SIGINT');
      await new Promise((resolve) => child.on('close', resolve));

      const leftovers = leftBehind();
      assert.deepEqual(leftovers, [], `expected no orca-skill-push-* leftovers, found: ${JSON.stringify(leftovers)}`);
    } finally {
      cleanupDir(root);
    }
  });

  test('C-5: remote merge clears server skill tags when source meta removes them (unless --add-only)', () => {
    const root = makeTempRoot('orca-skill-push-c5-');
    try {
      const localLib = path.join(root, 'local-lib');
      const serverLib = path.join(root, 'server-lib');
      const stageDir = path.join(root, 'stage');
      const archivePath = path.join(root, 'library.tar.gz');
      fs.mkdirSync(path.join(localLib, 'skills'), { recursive: true });
      fs.mkdirSync(path.join(serverLib, 'skills'), { recursive: true });

      createSkillDir(path.join(localLib, 'skills'), 'alpha', '# Alpha\n');
      createSkillDir(path.join(serverLib, 'skills'), 'alpha', '# Alpha\n');
      fs.writeFileSync(path.join(localLib, 'meta.json'), JSON.stringify({ version: 1, skills: {} }) + '\n');
      fs.writeFileSync(
        path.join(serverLib, 'meta.json'),
        JSON.stringify({ version: 1, skills: { alpha: { tags: ['旧分类'] } } }) + '\n'
      );

      stageLocalLibrary(localLib, stageDir);
      const tarRes = spawnSync('tar', ['-C', stageDir, '-czf', archivePath, 'skills', 'meta.json'], { encoding: 'utf8' });
      assert.equal(tarRes.status, 0);

      // --add-only preserves server tags
      runRemoteMergeLocally(archivePath, serverLib, { addOnly: true });
      const metaAddOnly = JSON.parse(fs.readFileSync(path.join(serverLib, 'meta.json'), 'utf8'));
      assert.deepEqual(metaAddOnly.skills.alpha.tags, ['旧分类']);

      // Normal push clears server tags
      const res = runRemoteMergeLocally(archivePath, serverLib, {});
      assert.equal(res.metaUpdated, true);
      const metaCleared = JSON.parse(fs.readFileSync(path.join(serverLib, 'meta.json'), 'utf8'));
      assert.equal(metaCleared.skills.alpha, undefined);
    } finally {
      cleanupDir(root);
    }
  });

  test('C-6: install-local.ps1 resolves -Library to absolute path before WriteAllText and always uses Resolve-Path -LiteralPath', () => {
    const content = fs.readFileSync(INSTALL_LOCAL_PS1, 'utf8');
    // Every Resolve-Path invocation must use -LiteralPath
    const bareResolveMatches = content.match(/Resolve-Path(?!\s+-LiteralPath\b)/g);
    assert.equal(bareResolveMatches, null, `found Resolve-Path without -LiteralPath: ${JSON.stringify(bareResolveMatches)}`);

    // $libRoot must be resolved via Resolve-Path -LiteralPath before File.WriteAllText
    const resolveLibIdx = content.indexOf('$libRoot = (Resolve-Path -LiteralPath $libRoot).Path');
    const writeAllTextIdx = content.indexOf('WriteAllText($targetCmd');
    assert.notEqual(resolveLibIdx, -1, 'expected $libRoot = (Resolve-Path -LiteralPath $libRoot).Path');
    assert.notEqual(writeAllTextIdx, -1);
    assert.equal(resolveLibIdx < writeAllTextIdx, true, '$libRoot must be resolved before WriteAllText');
  });
});
