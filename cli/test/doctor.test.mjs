import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  makeTempRoot,
  cleanupDir,
  createLibrarySkill,
  runCliJson,
  assertManagedEntry,
  IS_WINDOWS,
  deleteEntry,
  linkDir,
  readLinkDir,
} from './helpers.mjs';

describe('orca-skill doctor command', () => {
  let root;
  let library;
  let workspace;

  beforeEach(() => {
    root = makeTempRoot('orca-doctor-');
    library = path.join(root, 'library');
    workspace = path.join(root, 'workspace');
    fs.mkdirSync(library, { recursive: true });
    fs.mkdirSync(workspace, { recursive: true });
  });

  afterEach(() => {
    cleanupDir(root);
  });

  it('reports healthy when workspace matches record', () => {
    createLibrarySkill(library, 'ok-skill', '---\nname: ok-skill\n---\n');
    const en = runCliJson(['enable', 'ok-skill', '--workspace', workspace], { library });
    assert.equal(en.status, 0);

    const doc = runCliJson(['doctor', '--workspace', workspace], { library });
    assert.equal(doc.status, 0);
    assert.equal(doc.json.ok, true);
    assert.equal(doc.json.healthy, true);
    assert.deepEqual(doc.json.issues, []);
    assert.deepEqual(doc.json.errors, []);
  });

  it('detects and fixes missing links, unrecorded library links, and broken unrecorded links, while NEVER touching conflicts', () => {
    const aDir = createLibrarySkill(library, 'skill-a', '---\nname: skill-a\n---\n');
    const bDir = createLibrarySkill(library, 'skill-b', '---\nname: skill-b\n---\n');
    const foreignTarget = path.join(root, 'foreign-dir');
    fs.mkdirSync(foreignTarget, { recursive: true });

    // Enable skill-a
    const en = runCliJson(['enable', 'skill-a', '--workspace', workspace], { library });
    assert.equal(en.status, 0);

    // 1. Delete one of skill-a's links -> missing_link
    deleteEntry(path.join(workspace, '.claude/skills/skill-a'));

    // 2. Replace another of skill-a's links (mirror dir) with an unmanaged real directory -> conflict
    fs.rmSync(path.join(workspace, '.agents/skills/skill-a'), { recursive: true, force: true });
    const realConflictDir = path.join(workspace, '.agents/skills/skill-a');
    fs.mkdirSync(realConflictDir, { recursive: true });
    fs.writeFileSync(path.join(realConflictDir, 'keep.txt'), 'do not touch\n');

    // 3. Replace codebuddy link with a foreign symlink -> conflict
    deleteEntry(path.join(workspace, '.codebuddy/skills/skill-a'));
    const foreignLink = path.join(workspace, '.codebuddy/skills/skill-a');
    linkDir(foreignTarget, foreignLink);

    // 4. Add an unrecorded live library entry for skill-b (a mirror on Windows) -> unrecorded_link
    const unrecordedLink = path.join(workspace, '.claude/skills/skill-b');
    if (IS_WINDOWS) {
      const other = path.join(root, 'other-workspace');
      fs.mkdirSync(other);
      assert.equal(runCliJson(['enable', 'skill-b', '--workspace', other], { library }).status, 0);
      fs.renameSync(path.join(other, '.claude/skills/skill-b'), unrecordedLink);
    } else {
      linkDir(fs.realpathSync(bDir), unrecordedLink);
    }

    // 5. Add a broken unrecorded library symlink -> broken_link
    const brokenUnrecorded = path.join(workspace, '.agents/skills/deleted-skill');
    linkDir(path.join(fs.realpathSync(library), 'skills', 'deleted-skill'), brokenUnrecorded);

    // 6. Add a local non-library skill directory that is NOT in record -> must be ignored (not an issue)
    const localSkill = path.join(workspace, '.claude/skills/my-project-skill');
    fs.mkdirSync(localSkill, { recursive: true });
    fs.writeFileSync(path.join(localSkill, 'SKILL.md'), '# Project local\n');

    // Doctor check (no --fix)
    const check = runCliJson(['doctor', '--workspace', workspace], { library });
    assert.equal(check.status, 2);
    assert.equal(check.json.ok, false);
    assert.equal(check.json.healthy, false);
    const issueTypes = check.json.issues.map((i) => i.type).sort();
    assert.deepEqual(issueTypes, ['broken_link', 'conflict', 'conflict', 'missing_link', 'unrecorded_link']);

    // Doctor --fix
    const fix = runCliJson(['doctor', '--fix', '--workspace', workspace], { library });
    assert.equal(fix.status, 2); // conflicts still remain
    assert.equal(fix.json.ok, false);
    assert.equal(fix.json.fixed.length, 3);

    // Missing link recreated
    assertManagedEntry(path.join(workspace, '.claude/skills/skill-a'), fs.realpathSync(aDir));

    // Unrecorded & broken library links removed
    assert.throws(() => fs.lstatSync(unrecordedLink));
    assert.throws(() => fs.lstatSync(brokenUnrecorded));

    // Real dir conflict and foreign symlink conflict MUST be completely untouched
    assert.equal(fs.readFileSync(path.join(realConflictDir, 'keep.txt'), 'utf8'), 'do not touch\n');
    assert.equal(fs.lstatSync(foreignLink).isSymbolicLink(), true);
    assert.equal(readLinkDir(foreignLink), foreignTarget);

    // Project-local skill untouched
    assert.equal(fs.existsSync(path.join(localSkill, 'SKILL.md')), true);

    // Only the two conflicts remain
    assert.equal(fix.json.issues.length, 2);
    assert.ok(fix.json.issues.every((i) => i.type === 'conflict'));
  });

  it('reports record entries missing from library', () => {
    const gDir = createLibrarySkill(library, 'vanished', '---\nname: vanished\n---\n');
    runCliJson(['enable', 'vanished', '--workspace', workspace], { library });
    fs.rmSync(gDir, { recursive: true, force: true });

    const doc = runCliJson(['doctor', '--workspace', workspace], { library });
    assert.equal(doc.status, 2);
    assert.ok(doc.json.issues.some((i) => i.type === 'missing_from_library' && i.name === 'vanished'));
    assert.ok(doc.json.issues.some((i) => i.type === 'broken_link' && i.name === 'vanished'));
  });
});
