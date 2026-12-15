import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { cleanupDir, createSkillDir, makeTempRoot } from './helpers.mjs';
import { applySyncedLibrary } from '../../scripts/sync-from-server.mjs';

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
      const localWorkspacesJson = JSON.stringify({ version: 1, workspaces: ['C:\\Users\\lenovo\\综合'] }) + '\n';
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
});
