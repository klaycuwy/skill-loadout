import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  cleanupDir,
  createLibrarySkill,
  createSkillDir,
  makeTempRoot,
  parseFramedOutput,
  runCliJson,
  runCliProc,
} from './helpers.mjs';

describe('orca-skill trash command (recycle bin)', () => {
  test('remove puts skill + tags into .trash, list reports trashCount, and trash restore brings back skill, tags, and global sync', () => {
    const root = makeTempRoot('orca-skill-trash-');
    try {
      const lib = path.join(root, 'lib');
      const ws = path.join(root, 'ws');
      const home = path.join(root, 'home');
      fs.mkdirSync(ws, { recursive: true });
      fs.mkdirSync(home, { recursive: true });

      createLibrarySkill(
        lib,
        'alpha',
        '---\nname: Alpha Skill\ndescription: Helps test the recycle bin\n---\n# Alpha\n',
        { 'ref/notes.txt': 'hello' }
      );

      // Assign a global category to alpha
      let res = runCliJson(['tags', 'alpha', '--', '00 通用辅助'], { library: lib, home, cwd: ws });
      assert.equal(res.status, 0);
      res = runCliJson(['global', 'set', '--', '00 通用辅助', 'on'], { library: lib, home, cwd: ws });
      assert.equal(res.status, 0);
      assert.equal(fs.existsSync(path.join(home, '.claude', 'skills', 'alpha')), true);

      // Initially trashCount is 0
      res = runCliJson(['list', '--workspace', ws], { library: lib, home });
      assert.equal(res.status, 0);
      assert.equal(res.json.trashCount, 0);

      // Remove alpha -> lands in .trash
      res = runCliJson(['remove', 'alpha', '--workspace', ws], { library: lib, home });
      assert.equal(res.status, 0);
      assert.equal(res.json.ok, true);
      assert.equal(fs.existsSync(path.join(lib, 'skills', 'alpha')), false);
      assert.equal(fs.existsSync(path.join(home, '.claude', 'skills', 'alpha')), false);

      // list reports trashCount === 1
      res = runCliJson(['list', '--workspace', ws], { library: lib, home });
      assert.equal(res.status, 0);
      assert.equal(res.json.trashCount, 1);

      // trash list shows alpha with preserved tags and metadata
      res = runCliJson(['trash', 'list'], { library: lib, home, cwd: ws });
      assert.equal(res.status, 0);
      assert.equal(res.json.ok, true);
      assert.equal(res.json.items.length, 1);
      const item = res.json.items[0];
      assert.equal(item.name, 'alpha');
      assert.equal(item.displayName, 'Alpha Skill');
      assert.equal(item.description, 'Helps test the recycle bin');
      assert.equal(item.reason, 'remove');
      assert.deepEqual(item.tags, ['00 通用辅助']);
      assert.equal(item.fileCount, 2);
      assert.equal(item.existsInLibrary, false);

      // Restore alpha from trash -> skill, tags, and global links come back!
      res = runCliJson(['trash', 'restore', '--', item.id], { library: lib, home, cwd: ws });
      assert.equal(res.status, 0);
      assert.equal(res.json.ok, true);
      assert.equal(res.json.name, 'alpha');
      assert.equal(res.json.replaced, false);
      assert.deepEqual(res.json.tags, ['00 通用辅助']);
      assert.equal(fs.existsSync(path.join(lib, 'skills', 'alpha', 'SKILL.md')), true);
      assert.equal(fs.readFileSync(path.join(lib, 'skills', 'alpha', 'ref', 'notes.txt'), 'utf8'), 'hello');
      assert.equal(fs.existsSync(path.join(home, '.claude', 'skills', 'alpha')), true);

      // Trash is now empty again
      res = runCliJson(['trash', 'list'], { library: lib, home, cwd: ws });
      assert.equal(res.status, 0);
      assert.equal(res.json.items.length, 0);
    } finally {
      cleanupDir(root);
    }
  });

  test('trash restore refuses conflict without --replace and swaps existing copy into trash with --replace', () => {
    const root = makeTempRoot('orca-skill-trash-replace-');
    try {
      const lib = path.join(root, 'lib');
      const ws = path.join(root, 'ws');
      const home = path.join(root, 'home');
      fs.mkdirSync(ws, { recursive: true });
      fs.mkdirSync(home, { recursive: true });

      createLibrarySkill(lib, 'beta', '# Beta v1\n');
      runCliJson(['enable', 'beta', '--workspace', ws], { library: lib, home });

      // Import v2 with --replace -> v1 goes to .trash with reason 'replace'
      const v2Src = createSkillDir(path.join(root, 'src'), 'beta', '# Beta v2\n');
      let res = runCliJson(['import', v2Src, '--replace'], { library: lib, home, cwd: ws });
      assert.equal(res.status, 0);

      res = runCliJson(['trash'], { library: lib, home, cwd: ws });
      assert.equal(res.status, 0);
      assert.equal(res.json.items.length, 1);
      const v1Item = res.json.items[0];
      assert.equal(v1Item.name, 'beta');
      assert.equal(v1Item.reason, 'replace');
      assert.equal(v1Item.existsInLibrary, true);

      // Restore without --replace -> SKILL_EXISTS
      res = runCliJson(['trash', 'restore', '--', v1Item.id], { library: lib, home, cwd: ws });
      assert.equal(res.status, 4);
      assert.equal(res.json.ok, false);
      assert.equal(res.json.errors[0].code, 'SKILL_EXISTS');
      assert.equal(fs.readFileSync(path.join(lib, 'skills', 'beta', 'SKILL.md'), 'utf8'), '# Beta v2\n');

      // Restore with --replace -> v1 restored, v2 moved to .trash, mirror resynced!
      res = runCliJson(['trash', 'restore', '--replace', '--', v1Item.id], { library: lib, home, cwd: ws });
      assert.equal(res.status, 0);
      assert.equal(res.json.ok, true);
      assert.equal(res.json.replaced, true);
      assert.ok(res.json.trashedPath);
      assert.equal(fs.readFileSync(path.join(lib, 'skills', 'beta', 'SKILL.md'), 'utf8'), '# Beta v1\n');
      assert.equal(fs.readFileSync(path.join(ws, '.agents', 'skills', 'beta', 'SKILL.md'), 'utf8'), '# Beta v1\n');

      // Now v2 should be in trash!
      res = runCliJson(['trash', 'list'], { library: lib, home, cwd: ws });
      assert.equal(res.status, 0);
      assert.equal(res.json.items.length, 1);
      assert.equal(res.json.items[0].name, 'beta');
      assert.equal(res.json.items[0].reason, 'replace');
    } finally {
      cleanupDir(root);
    }
  });

  test('supports legacy .trash folders without sidecar metadata, trash delete, trash empty, and validation', () => {
    const root = makeTempRoot('orca-skill-trash-ops-');
    try {
      const lib = path.join(root, 'lib');
      const ws = path.join(root, 'ws');
      const home = path.join(root, 'home');
      fs.mkdirSync(ws, { recursive: true });
      fs.mkdirSync(home, { recursive: true });

      // Simulate a legacy .trash entry without .meta sidecar
      createSkillDir(path.join(lib, '.trash'), 'legacy-skill-20261214T221723', '# Legacy\n');
      createLibrarySkill(lib, 'gamma', '# Gamma\n');
      createLibrarySkill(lib, 'delta', '# Delta\n');
      runCliJson(['remove', 'gamma', '--workspace', ws], { library: lib, home });
      runCliJson(['remove', 'delta', '--workspace', ws], { library: lib, home });

      let res = runCliJson(['trash', 'list'], { library: lib, home, cwd: ws });
      assert.equal(res.status, 0);
      assert.equal(res.json.items.length, 3);
      const legacy = res.json.items.find((i) => i.id === 'legacy-skill-20261214T221723');
      assert.ok(legacy);
      assert.equal(legacy.name, 'legacy-skill');
      assert.equal(legacy.trashedAt, '2026-12-14T22:17:23.000Z');

      // Delete one item permanently
      res = runCliJson(['trash', 'delete', '--', legacy.id], { library: lib, home, cwd: ws });
      assert.equal(res.status, 0);
      assert.equal(res.json.ok, true);
      assert.equal(fs.existsSync(path.join(lib, '.trash', legacy.id)), false);

      // Deleting missing item returns NOT_FOUND (3)
      res = runCliJson(['trash', 'delete', '--', legacy.id], { library: lib, home, cwd: ws });
      assert.equal(res.status, 3);
      assert.equal(res.json.errors[0].code, 'TRASH_NOT_FOUND');

      // Path traversal id is rejected with USAGE (1)
      res = runCliJson(['trash', 'delete', '--', '../skills'], { library: lib, home, cwd: ws });
      assert.equal(res.status, 1);
      assert.equal(res.json.errors[0].code, 'INVALID_NAME');

      // Framed output works for trash list
      const framed = runCliProc(['trash', 'list', '--frame', 'nonce-trash-1'], { library: lib, home, cwd: ws });
      assert.equal(framed.status, 0);
      const decoded = parseFramedOutput(framed.stdout, 'nonce-trash-1');
      assert.equal(decoded.frameExitCode, 0);
      assert.equal(decoded.json.items.length, 2);

      // Empty trash permanently deletes remaining 2 entries
      res = runCliJson(['trash', 'empty'], { library: lib, home, cwd: ws });
      assert.equal(res.status, 0);
      assert.equal(res.json.ok, true);
      assert.equal(res.json.deletedCount, 2);

      res = runCliJson(['trash', 'list'], { library: lib, home, cwd: ws });
      assert.equal(res.status, 0);
      assert.equal(res.json.items.length, 0);

      // Emptying already empty trash is idempotent
      res = runCliJson(['trash', 'empty'], { library: lib, home, cwd: ws });
      assert.equal(res.status, 0);
      assert.equal(res.json.deletedCount, 0);
    } finally {
      cleanupDir(root);
    }
  });

  // Regression (v1.0.0 review A#8): restore used to move the entry back and delete its sidecar
  // before reading meta.json, so a broken meta.json silently lost tags and left it restored.
  test('trash restore fails before moving the entry or deleting its sidecar when meta.json is unreadable', () => {
    const root = makeTempRoot('orca-skill-trash-badmeta-');
    try {
      const lib = path.join(root, 'lib');
      const ws = path.join(root, 'ws');
      const home = path.join(root, 'home');
      fs.mkdirSync(ws, { recursive: true });
      fs.mkdirSync(home, { recursive: true });

      createLibrarySkill(lib, 'delta', '---\nname: delta\n---\n# Delta\n');
      runCliJson(['tags', 'delta', '--', 'keepme'], { library: lib, home, cwd: ws });
      let res = runCliJson(['remove', 'delta', '--workspace', ws], { library: lib, home });
      assert.equal(res.status, 0);
      const trashId = path.basename(res.json.trashedTo);
      const sidecarPath = path.join(lib, '.trash', '.meta', `${trashId}.json`);
      assert.equal(fs.existsSync(sidecarPath), true);

      const metaPath = path.join(lib, 'meta.json');
      const broken = '{ not json';
      fs.writeFileSync(metaPath, broken, 'utf8');

      res = runCliJson(['trash', 'restore', '--', trashId], { library: lib, home, cwd: ws });
      assert.equal(res.status, 4);
      assert.equal(res.json.ok, false);
      assert.equal(res.json.replaced, false);
      assert.equal(res.json.errors[0].code, 'INVALID_META');

      // Nothing moved: sidecar and trash entry stay, library skill not restored, meta untouched
      assert.equal(fs.existsSync(sidecarPath), true);
      assert.equal(fs.existsSync(path.join(lib, '.trash', trashId, 'SKILL.md')), true);
      assert.equal(fs.existsSync(path.join(lib, 'skills', 'delta')), false);
      assert.equal(fs.readFileSync(metaPath, 'utf8'), broken);

      // Restore works again once meta.json is repaired
      fs.writeFileSync(metaPath, JSON.stringify({ version: 1, skills: {} }) + '\n', 'utf8');
      res = runCliJson(['trash', 'restore', '--', trashId], { library: lib, home, cwd: ws });
      assert.equal(res.status, 0);
      assert.equal(fs.existsSync(path.join(lib, 'skills', 'delta', 'SKILL.md')), true);
    } finally {
      cleanupDir(root);
    }
  });

  test('handles near-NAME_MAX skill names, legacy --replace metadata clearing, and resync mirror rebuild', () => {
    const root = makeTempRoot('orca-skill-trash-edge-');
    try {
      const lib = path.join(root, 'lib');
      const ws = path.join(root, 'ws');
      const home = path.join(root, 'home');
      fs.mkdirSync(ws, { recursive: true });
      fs.mkdirSync(home, { recursive: true });

      // 1. Very long skill name (245 chars) -> trash id stays within NAME_MAX and restores original name
      const longName = `long-${'a'.repeat(240)}`;
      createLibrarySkill(lib, longName, '# Long Skill\n');
      let res = runCliJson(['remove', longName, '--workspace', ws], { library: lib, home });
      assert.equal(res.status, 0);
      const trashId = path.basename(res.json.trashedTo);
      assert.ok(trashId.length + 5 <= 255, `Expected trash id + .json <= 255, got ${trashId.length + 5}`);

      res = runCliJson(['trash', 'list'], { library: lib, home, cwd: ws });
      assert.equal(res.status, 0);
      assert.equal(res.json.items[0].name, longName);

      res = runCliJson(['trash', 'restore', '--', trashId], { library: lib, home, cwd: ws });
      assert.equal(res.status, 0);
      assert.equal(res.json.name, longName);
      assert.equal(fs.existsSync(path.join(lib, 'skills', longName, 'SKILL.md')), true);

      // 2. Legacy trash entry (no sidecar) with --replace does NOT inherit replaced skill's tags
      createLibrarySkill(lib, 'legacy-rep', '# Current v2\n');
      runCliJson(['tags', 'legacy-rep', '--', '新标签'], { library: lib, home, cwd: ws });
      createSkillDir(path.join(lib, '.trash'), 'legacy-rep-20261214T100000Z', '# Old v1\n');
      res = runCliJson(['trash', 'restore', '--replace', '--', 'legacy-rep-20261214T100000Z'], {
        library: lib,
        home,
        cwd: ws,
      });
      assert.equal(res.status, 0);
      assert.deepEqual(res.json.tags, []);
      const metaAfter = JSON.parse(fs.readFileSync(path.join(lib, 'meta.json'), 'utf8'));
      assert.equal(metaAfter.skills['legacy-rep'], undefined);

      // 3. resync rebuilds mirror copies after external library update
      createLibrarySkill(lib, 'mirror-sync', '# Mirror v1\n');
      res = runCliJson(['enable', 'mirror-sync', '--workspace', ws], { library: lib, home });
      assert.equal(res.status, 0);
      // Simulate external sync replacing library directory atomically (new inode)
      const tmpNew = path.join(lib, 'skills', '.mirror-sync-new');
      fs.mkdirSync(tmpNew, { recursive: true });
      fs.writeFileSync(path.join(tmpNew, 'SKILL.md'), '# Mirror v2\n', 'utf8');
      fs.rmSync(path.join(lib, 'skills', 'mirror-sync'), { recursive: true, force: true });
      fs.renameSync(tmpNew, path.join(lib, 'skills', 'mirror-sync'));
      assert.equal(fs.readFileSync(path.join(ws, '.agents', 'skills', 'mirror-sync', 'SKILL.md'), 'utf8'), '# Mirror v1\n');

      res = runCliJson(['resync', '--', 'mirror-sync'], { library: lib, home, cwd: ws });
      assert.equal(res.status, 0);
      assert.deepEqual(res.json.synced, ['mirror-sync']);
      assert.equal(fs.readFileSync(path.join(ws, '.agents', 'skills', 'mirror-sync', 'SKILL.md'), 'utf8'), '# Mirror v2\n');
    } finally {
      cleanupDir(root);
    }
  });
});
