import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { cleanupDir, createSkillDir, makeTempRoot } from './helpers.mjs';
import { buildRemoteMergeScript, stageLocalLibrary } from '../../scripts/sync-to-server.mjs';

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
});
