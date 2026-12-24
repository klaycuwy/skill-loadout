import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  makeTempRoot,
  cleanupDir,
  createLibrarySkill,
  runCliProc,
  runCliJson,
  parseFramedOutput,
  runGit,
  assertManagedEntry,
  IS_WINDOWS,
  linkDir,
} from './helpers.mjs';

describe('orca-skill tags & meta.json + list fileCount', () => {
  let root;
  let library;
  let workspace;

  beforeEach(() => {
    root = makeTempRoot('orca-tags-');
    library = path.join(root, 'library');
    workspace = path.join(root, 'workspace');
    fs.mkdirSync(library, { recursive: true });
    fs.mkdirSync(workspace, { recursive: true });
  });

  afterEach(() => {
    cleanupDir(root);
  });

  it('sets, trims, dedupes, overwrites, and clears tags; supports Chinese and --; reflects in list with fileCount', () => {
    const skillDir = createLibrarySkill(
      library,
      'tagged-skill',
      '---\nname: Tagged\ndescription: Tag test\n---\n# Body\n',
      {
        'docs/a.md': 'a\n',
        'docs/sub/b.txt': 'b\n',
      }
    );
    // Add an internal link — fileCount must count ONLY regular files (3), not links or dirs
    linkDir('docs', path.join(skillDir, 'docs-link'));

    // Before meta.json exists: list returns tags: [] and fileCount: 3
    const li0 = runCliJson(['list', '--workspace', workspace], { library });
    assert.equal(li0.status, 0);
    assert.deepEqual(li0.json.skills[0].tags, []);
    assert.equal(li0.json.skills[0].fileCount, 3);

    // Set tags with whitespace, empty strings, case-sensitive duplicates, Chinese, and dash tag after `--`
    const t1 = runCliJson(
      ['tags', 'tagged-skill', '--', '  dev  ', '', '   ', 'Dev', 'dev', '前端开发', '-dash-tag', '前端开发'],
      { library }
    );
    assert.equal(t1.status, 0);
    assert.equal(t1.json.ok, true);
    assert.equal(t1.json.command, 'tags');
    assert.equal(t1.json.name, 'tagged-skill');
    assert.deepEqual(t1.json.tags, ['dev', 'Dev', '前端开发', '-dash-tag']);
    assert.deepEqual(t1.json.errors, []);

    const li1 = runCliJson(['list', '--workspace', workspace], { library });
    assert.deepEqual(li1.json.skills[0].tags, ['dev', 'Dev', '前端开发', '-dash-tag']);
    assert.equal(li1.json.skills[0].fileCount, 3);

    // Overwrite tags
    const t2 = runCliJson(['tags', 'tagged-skill', 'core', 'ops'], { library });
    assert.equal(t2.status, 0);
    assert.deepEqual(t2.json.tags, ['core', 'ops']);

    const li2 = runCliJson(['list', '--workspace', workspace], { library });
    assert.deepEqual(li2.json.skills[0].tags, ['core', 'ops']);

    // Clear tags with empty list
    const t3 = runCliJson(['tags', 'tagged-skill'], { library });
    assert.equal(t3.status, 0);
    assert.deepEqual(t3.json.tags, []);

    const li3 = runCliJson(['list', '--workspace', workspace], { library });
    assert.deepEqual(li3.json.skills[0].tags, []);
  });

  it('rejects invalid tags (too long, comma, newline, control char, >20) without modifying meta.json, and rejects unknown skill', () => {
    createLibrarySkill(library, 's1', '---\nname: s1\n---\n');
    const metaPath = path.join(library, 'meta.json');

    // Seed valid tag first
    const init = runCliJson(['tags', 's1', 'keep-me'], { library });
    assert.equal(init.status, 0);
    const beforeRaw = fs.readFileSync(metaPath, 'utf8');

    // Exactly 32 Unicode code points (Chinese) is valid; 33 is invalid
    const ok32 = runCliJson(['tags', 's1', '中'.repeat(32)], { library });
    assert.equal(ok32.status, 0);
    // Restore keep-me to check untouched on errors
    runCliJson(['tags', 's1', 'keep-me'], { library });

    const invalidCases = [
      ['too-long-ascii', ['a'.repeat(33)]],
      ['too-long-chinese', ['中'.repeat(33)]],
      ['comma', ['foo,bar']],
      ['newline', ['foo\nbar']],
      ['trailing-newline', ['foo\n']],
      ['tab-control', ['foo\tbar']],
      ['too-many-tags', Array.from({ length: 21 }, (_, i) => `t${i}`)],
    ];

    for (const [label, tagArgs] of invalidCases) {
      const res = runCliJson(['tags', 's1', '--', ...tagArgs], { library });
      assert.equal(res.status, 1, `expected exit 1 for ${label}`);
      assert.equal(res.json.ok, false, `expected ok:false for ${label}`);
      assert.equal(res.json.errors[0].code, 'INVALID_TAG', `expected INVALID_TAG for ${label}`);
      assert.equal(fs.readFileSync(metaPath, 'utf8'), beforeRaw, `meta.json must be unchanged for ${label}`);
    }

    // 20 unique tags + duplicates -> allowed
    const ok20 = runCliJson(
      ['tags', 's1', ...Array.from({ length: 20 }, (_, i) => `t${i}`), 't0', 't1'],
      { library }
    );
    assert.equal(ok20.status, 0);
    assert.equal(ok20.json.tags.length, 20);

    // Unknown skill -> SKILL_NOT_FOUND (exit 3)
    const nf = runCliJson(['tags', 'no-such-skill', 'abc'], { library });
    assert.equal(nf.status, 3);
    assert.equal(nf.json.errors[0].code, 'SKILL_NOT_FOUND');

    // Invalid name -> INVALID_NAME (exit 1)
    const badName = runCliJson(['tags', '../bad', 'abc'], { library });
    assert.equal(badName.status, 1);
    assert.equal(badName.json.errors[0].code, 'INVALID_NAME');
  });

  it('preserves unknown top-level and per-skill keys in meta.json across rewrites', () => {
    createLibrarySkill(library, 's1', '---\nname: s1\n---\n');
    createLibrarySkill(library, 's2', '---\nname: s2\n---\n');
    const metaPath = path.join(library, 'meta.json');

    fs.writeFileSync(
      metaPath,
      JSON.stringify(
        {
          version: 1,
          extraTop: { keep: true },
          skills: {
            s1: { tags: ['old'], pinned: true, customNote: 'preserve me' },
            s2: { tags: ['other'] },
          },
        },
        null,
        2
      ) + '\n',
      'utf8'
    );

    const r1 = runCliJson(['tags', 's1', 'new-tag'], { library });
    assert.equal(r1.status, 0);

    const parsed1 = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    assert.deepEqual(parsed1.extraTop, { keep: true });
    assert.deepEqual(parsed1.skills.s1, { tags: ['new-tag'], pinned: true, customNote: 'preserve me' });
    assert.deepEqual(parsed1.skills.s2, { tags: ['other'] });

    // Clearing tags still preserves s1's unknown keys
    const r2 = runCliJson(['tags', 's1'], { library });
    assert.equal(r2.status, 0);
    const parsed2 = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    assert.deepEqual(parsed2.extraTop, { keep: true });
    assert.equal(parsed2.skills.s1.pinned, true);
    assert.equal(parsed2.skills.s1.customNote, 'preserve me');
    assert.deepEqual(parsed2.skills.s1.tags, []);
  });

  it('supports --frame <nonce> for tags', () => {
    createLibrarySkill(library, 'framed-tag', '---\nname: framed-tag\n---\n');
    const nonce = 'tag_frame_01';
    const res = runCliProc(['--frame', nonce, 'tags', 'framed-tag', 'alpha', '中文'], { library });
    assert.equal(res.status, 0);
    assert.equal(res.stderr, '');
    const parsed = parseFramedOutput(res.stdout, nonce);
    assert.equal(parsed.frameExitCode, 0);
    assert.equal(parsed.json.ok, true);
    assert.equal(parsed.json.command, 'tags');
    assert.deepEqual(parsed.json.tags, ['alpha', '中文']);
  });
});

describe('orca-skill workspace registry (<lib>/workspaces.json)', () => {
  let root;
  let library;

  beforeEach(() => {
    root = makeTempRoot('orca-reg-');
    library = path.join(root, 'library');
    fs.mkdirSync(library, { recursive: true });
    createLibrarySkill(library, 'alpha', '---\nname: alpha\n---\n');
  });

  afterEach(() => {
    cleanupDir(root);
  });

  it('registers workspaces on enable and on list when .orca-skills.json exists, and prunes deleted workspaces', () => {
    const ws1 = path.join(root, 'ws1');
    const ws2 = path.join(root, 'ws2');
    const ws3 = path.join(root, 'ws3-no-record');
    fs.mkdirSync(ws1, { recursive: true });
    fs.mkdirSync(ws2, { recursive: true });
    fs.mkdirSync(ws3, { recursive: true });

    const regPath = path.join(library, 'workspaces.json');

    // list on ws3 (no .orca-skills.json) should NOT register ws3
    runCliJson(['list', '--workspace', ws3], { library });
    assert.equal(fs.existsSync(regPath), false);

    // enable in ws1 registers ws1
    runCliJson(['enable', 'alpha', '--workspace', ws1], { library });
    const reg1 = JSON.parse(fs.readFileSync(regPath, 'utf8'));
    assert.deepEqual(reg1, { version: 1, workspaces: [fs.realpathSync(ws1)] });

    // Pre-existing .orca-skills.json in ws2 gets registered by list
    fs.writeFileSync(path.join(ws2, '.orca-skills.json'), JSON.stringify({ version: 1, enabled: [] }) + '\n');
    runCliJson(['list', '--workspace', ws2], { library });
    const reg2 = JSON.parse(fs.readFileSync(regPath, 'utf8'));
    assert.deepEqual(reg2.workspaces, [fs.realpathSync(ws1), fs.realpathSync(ws2)].sort());

    // Delete ws1 from disk -> next registry read prunes ws1
    fs.rmSync(ws1, { recursive: true, force: true });
    runCliJson(['list', '--workspace', ws2], { library });
    const reg3 = JSON.parse(fs.readFileSync(regPath, 'utf8'));
    assert.deepEqual(reg3.workspaces, [fs.realpathSync(ws2)]);
  });
});

describe('orca-skill remove command', () => {
  let root;
  let library;

  beforeEach(() => {
    root = makeTempRoot('orca-remove-');
    library = path.join(root, 'library');
    fs.mkdirSync(library, { recursive: true });
  });

  afterEach(() => {
    cleanupDir(root);
  });

  it('dry-run changes nothing and lists symlink-only + mirror workspaces; real run disables both, trashes skill, and deletes meta entry', () => {
    const skillDir = createLibrarySkill(library, 'rem-skill', '---\nname: Rem Skill\n---\n# Removable\n');
    createLibrarySkill(library, 'keep-skill', '---\nname: Keep\n---\n');
    runCliJson(['tags', 'rem-skill', 'temp', 'cleanup'], { library });
    runCliJson(['tags', 'keep-skill', 'stay'], { library });

    // Preserve unknown top-level key in meta.json
    const metaPath = path.join(library, 'meta.json');
    const metaObj = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    metaObj.customKey = 'keep-across-remove';
    fs.writeFileSync(metaPath, JSON.stringify(metaObj, null, 2) + '\n');

    // wsSym: symlink-only workspace (e.g. only .claude/skills symlink, no .agents mirror, no record entry)
    const wsSym = path.join(root, 'ws-symlink-only');
    // wsMir: full enabled workspace with .agents/skills mirror + spaces in path + git repo
    const wsMir = path.join(root, 'ws mirror with space');
    // wsIdle: registered workspace where rem-skill is NOT present
    const wsIdle = path.join(root, 'ws-idle');
    fs.mkdirSync(wsSym, { recursive: true });
    fs.mkdirSync(wsMir, { recursive: true });
    fs.mkdirSync(wsIdle, { recursive: true });
    runGit(wsMir, ['init']);

    // Enable in wsMir (registers wsMir + creates symlinks + .agents mirror + git exclude)
    assert.equal(runCliJson(['enable', 'rem-skill', '--workspace', wsMir], { library }).status, 0);
    // Register wsIdle (enable keep-skill only)
    assert.equal(runCliJson(['enable', 'keep-skill', '--workspace', wsIdle], { library }).status, 0);
    // Set up wsSym as registered with only a .claude/skills entry (a symlink to the library, or a mirror on Windows)
    fs.mkdirSync(path.join(wsSym, '.claude/skills'), { recursive: true });
    if (IS_WINDOWS) {
      fs.cpSync(path.join(wsMir, '.claude/skills/rem-skill'), path.join(wsSym, '.claude/skills/rem-skill'), { recursive: true });
    } else {
      linkDir(fs.realpathSync(skillDir), path.join(wsSym, '.claude/skills/rem-skill'));
    }
    fs.writeFileSync(path.join(wsSym, '.orca-skills.json'), JSON.stringify({ version: 1, enabled: [] }) + '\n');
    runCliJson(['list', '--workspace', wsSym], { library });

    // 1. --dry-run (via --frame too to test framing!)
    const nonce = 'rem_dry_01';
    const dryProc = runCliProc(['--frame', nonce, 'remove', 'rem-skill', '--dry-run', '--workspace', wsMir], { library });
    assert.equal(dryProc.status, 0);
    assert.equal(dryProc.stderr, '');
    const dryFramed = parseFramedOutput(dryProc.stdout, nonce);
    const dry = dryFramed.json;
    assert.equal(dry.ok, true);
    assert.equal(dry.command, 'remove');
    assert.equal(dry.name, 'rem-skill');
    assert.equal(dry.dryRun, true);
    assert.equal(dry.trashedTo, null);
    assert.deepEqual(dry.errors, []);

    const byPathDry = Object.fromEntries(dry.workspaces.map((w) => [w.path, w]));
    assert.equal(byPathDry[fs.realpathSync(wsSym)].present, true);
    assert.equal(byPathDry[fs.realpathSync(wsSym)].action, 'would_disable');
    assert.equal(byPathDry[fs.realpathSync(wsMir)].present, true);
    assert.equal(byPathDry[fs.realpathSync(wsMir)].action, 'would_disable');
    assert.equal(byPathDry[fs.realpathSync(wsIdle)].present, false);
    assert.equal(byPathDry[fs.realpathSync(wsIdle)].action, 'not_present');

    // Dry-run must have changed NOTHING
    assert.equal(fs.existsSync(skillDir), true);
    assert.equal(fs.existsSync(path.join(wsMir, '.agents/skills/rem-skill/SKILL.md')), true);
    assertManagedEntry(path.join(wsSym, '.claude/skills/rem-skill'));

    // 2. Real remove
    const rem = runCliJson(['remove', 'rem-skill', '--workspace', wsMir], { library });
    assert.equal(rem.status, 0);
    assert.equal(rem.json.ok, true);
    assert.equal(rem.json.dryRun, false);
    assert.ok(rem.json.trashedTo);
    assert.ok(rem.json.trashedTo.startsWith(path.join(fs.realpathSync(library), '.trash', 'rem-skill-')));
    assert.deepEqual(rem.json.errors, []);

    const byPathRem = Object.fromEntries(rem.json.workspaces.map((w) => [w.path, w]));
    assert.equal(byPathRem[fs.realpathSync(wsSym)].action, 'disabled');
    assert.equal(byPathRem[fs.realpathSync(wsMir)].action, 'disabled');
    assert.equal(byPathRem[fs.realpathSync(wsIdle)].action, 'not_present');

    // Both workspaces cleaned
    assert.throws(() => fs.lstatSync(path.join(wsSym, '.claude/skills/rem-skill')));
    assert.equal(fs.existsSync(path.join(wsMir, '.agents/skills/rem-skill')), false);
    assert.throws(() => fs.lstatSync(path.join(wsMir, '.claude/skills/rem-skill')));
    const mirRec = JSON.parse(fs.readFileSync(path.join(wsMir, '.orca-skills.json'), 'utf8'));
    assert.equal(mirRec.version, 2);
    assert.deepEqual(mirRec.enabled, {});
    // git exclude refreshed in wsMir
    const excludeContent = fs.readFileSync(path.join(wsMir, '.git/info/exclude'), 'utf8');
    assert.equal(excludeContent.includes('rem-skill'), false);

    // Library skill moved to .trash (not deleted), and meta entry removed while preserving other entries & unknown keys
    assert.equal(fs.existsSync(skillDir), false);
    assert.equal(fs.existsSync(path.join(rem.json.trashedTo, 'SKILL.md')), true);
    const metaAfter = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    assert.equal(metaAfter.customKey, 'keep-across-remove');
    assert.equal(Object.prototype.hasOwnProperty.call(metaAfter.skills, 'rem-skill'), false);
    assert.deepEqual(metaAfter.skills['keep-skill'], { tags: ['stay'] });
  });

  // Regression (v1.0.0 review A#7): a blocker in one workspace must be detected before any
  // other workspace is cleaned, so REMOVE_BLOCKED leaves every workspace exactly as it was.
  it('blocks removal with REMOVE_BLOCKED when a workspace has a user-modified mirror, leaving all workspaces and library untouched', () => {
    const skillDir = createLibrarySkill(library, 'guarded', '---\nname: guarded\n---\n');
    runCliJson(['tags', 'guarded', 'important'], { library });

    // Sorted order: ws-a-clean comes before ws-b-dirty, which used to clean ws-a-clean before blocking
    const wsClean = path.join(root, 'ws-a-clean');
    const wsDirty = path.join(root, 'ws-b-dirty');
    fs.mkdirSync(wsClean, { recursive: true });
    fs.mkdirSync(wsDirty, { recursive: true });

    runCliJson(['enable', 'guarded', '--workspace', wsClean], { library });
    runCliJson(['enable', 'guarded', '--workspace', wsDirty], { library });

    // User adds a file to the mirror in wsDirty
    const userFile = path.join(wsDirty, '.agents/skills/guarded/my-notes.txt');
    fs.writeFileSync(userFile, 'precious user edit\n', 'utf8');

    const rem = runCliJson(['remove', 'guarded', '--workspace', wsDirty], { library });
    assert.equal(rem.status, 4);
    assert.equal(rem.json.ok, false);
    assert.equal(rem.json.trashedTo, null);
    assert.equal(rem.json.errors[0].code, 'REMOVE_BLOCKED');

    const byPath = Object.fromEntries(rem.json.workspaces.map((w) => [w.path, w]));
    assert.equal(byPath[fs.realpathSync(wsClean)].action, 'would_disable');
    assert.equal(byPath[fs.realpathSync(wsDirty)].action, 'error');
    assert.ok(byPath[fs.realpathSync(wsDirty)].errors.length > 0);

    // wsClean stayed untouched, wsDirty mirror untouched, library skill & meta.json untouched
    assert.equal(fs.existsSync(path.join(wsClean, '.agents/skills/guarded/SKILL.md')), true);
    assertManagedEntry(path.join(wsClean, '.claude/skills/guarded'));
    const cleanRec = JSON.parse(fs.readFileSync(path.join(wsClean, '.orca-skills.json'), 'utf8'));
    assert.deepEqual(cleanRec.enabled.guarded, ['claude', 'antigravity', 'codebuddy', 'codex']);
    assert.equal(fs.readFileSync(userFile, 'utf8'), 'precious user edit\n');
    assert.equal(fs.existsSync(path.join(skillDir, 'SKILL.md')), true);
    const meta = JSON.parse(fs.readFileSync(path.join(library, 'meta.json'), 'utf8'));
    assert.deepEqual(meta.skills.guarded.tags, ['important']);
  });

  // Regression (v1.0.0 review A#8): remove used to ignore an unreadable meta.json and run
  // global sync with empty metadata, detaching every global skill.
  it('remove fails before touching anything when meta.json is unreadable', () => {
    createLibrarySkill(library, 'g-skill', '---\nname: g-skill\n---\n');
    createLibrarySkill(library, 'other', '---\nname: other\n---\n');
    const home = path.join(root, 'home');
    const ws = path.join(root, 'ws');
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(ws, { recursive: true });

    assert.equal(runCliJson(['tags', 'g-skill', 'cat'], { library, home }).status, 0);
    assert.equal(runCliJson(['global', 'set', 'cat', 'on'], { library, home }).status, 0);
    assert.equal(runCliJson(['enable', 'other', '--workspace', ws], { library, home }).status, 0);
    assertManagedEntry(path.join(home, '.claude/skills/g-skill'));

    const metaPath = path.join(library, 'meta.json');
    fs.writeFileSync(metaPath, '{ broken', 'utf8');

    const rem = runCliJson(['remove', 'other', '--workspace', ws], { library, home });
    assert.equal(rem.status, 4);
    assert.equal(rem.json.ok, false);
    assert.equal(rem.json.trashedTo, null);
    assert.equal(rem.json.errors[0].code, 'INVALID_META');

    // Global links, workspace links, library skill, and meta.json all stay untouched
    assertManagedEntry(path.join(home, '.claude/skills/g-skill'));
    assert.equal(fs.existsSync(path.join(home, '.agents/skills/g-skill/SKILL.md')), true);
    assert.equal(fs.existsSync(path.join(library, 'skills/other/SKILL.md')), true);
    assert.equal(fs.existsSync(path.join(ws, '.agents/skills/other/SKILL.md')), true);
    assert.equal(fs.existsSync(path.join(ws, '.claude/skills/other')), true);
    assert.equal(fs.existsSync(path.join(library, '.trash')), false);
    assert.equal(fs.readFileSync(metaPath, 'utf8'), '{ broken');
  });

  it('does NOT block on a user real same-name folder (without our marker) and leaves it untouched', () => {
    const skillDir = createLibrarySkill(library, 'clash-rem', '---\nname: clash-rem\n---\n');
    const ws = path.join(root, 'ws-clash');
    fs.mkdirSync(ws, { recursive: true });

    // User has their own real folder in .claude/skills/clash-rem
    const userRealDir = path.join(ws, '.claude/skills/clash-rem');
    fs.mkdirSync(userRealDir, { recursive: true });
    fs.writeFileSync(path.join(userRealDir, 'USER.md'), 'keep forever\n', 'utf8');

    // Enable creates .agents mirror + .codebuddy symlink while leaving .claude conflict untouched
    const en = runCliJson(['enable', 'clash-rem', '--workspace', ws], { library });
    assert.equal(en.status, 2);

    // Remove succeeds without blocking, cleans our links/mirror, trashes library skill, leaves userRealDir untouched
    const rem = runCliJson(['remove', 'clash-rem', '--workspace', ws], { library });
    assert.equal(rem.status, 0);
    assert.equal(rem.json.ok, true);
    assert.ok(rem.json.trashedTo);
    assert.equal(fs.existsSync(skillDir), false);
    assert.equal(fs.existsSync(path.join(ws, '.agents/skills/clash-rem')), false);
    assert.throws(() => fs.lstatSync(path.join(ws, '.codebuddy/skills/clash-rem')));
    assert.equal(fs.readFileSync(path.join(userRealDir, 'USER.md'), 'utf8'), 'keep forever\n');
  });

  it('returns SKILL_NOT_FOUND (3) for missing skill and INVALID_NAME (1) for invalid name', () => {
    const ws = path.join(root, 'ws-err');
    fs.mkdirSync(ws, { recursive: true });

    const nf = runCliJson(['remove', 'does-not-exist', '--workspace', ws], { library });
    assert.equal(nf.status, 3);
    assert.equal(nf.json.errors[0].code, 'SKILL_NOT_FOUND');

    const bad = runCliJson(['remove', '../evil', '--workspace', ws], { library });
    assert.equal(bad.status, 1);
    assert.equal(bad.json.errors[0].code, 'INVALID_NAME');
  });
});

// Regression (2026-12-24): a full `global sync` after remove/tags/restore used to report a
// LINK_CONFLICT of an *unrelated* skill (one that rewrote its own ~/.agents/skills mirror) as
// this command's failure. `remove` then answered ok:false/exit 2 although the skill was already
// in .trash/, and the panel kept the deleted card and showed SKILL_NOT_FOUND on the next click.
describe('unrelated global conflicts do not fail remove / tags / trash restore', () => {
  let root;
  let library;
  let home;
  let ws;
  const conflictFile = () => path.join(home, '.agents/skills/beta/SKILL.md');

  beforeEach(() => {
    root = makeTempRoot('orca-unrelated-');
    library = path.join(root, 'library');
    home = path.join(root, 'home');
    ws = path.join(root, 'ws');
    for (const d of [library, home, ws]) fs.mkdirSync(d, { recursive: true });
    for (const s of ['alpha', 'beta']) {
      createLibrarySkill(library, s, `---\nname: ${s}\ndescription: test\n---\nx\n`);
      assert.equal(runCliJson(['tags', s, 'g'], { library, home }).status, 0);
    }
    assert.equal(runCliJson(['global', 'set', 'g', 'on'], { library, home }).status, 0);
    // Simulate beta updating itself: its global mirror file is replaced (new inode, new content).
    fs.rmSync(conflictFile());
    fs.writeFileSync(conflictFile(), '---\nname: beta\ndescription: self-updated\n---\ny\n', 'utf8');
  });

  afterEach(() => {
    cleanupDir(root);
  });

  it('remove succeeds and keeps the unrelated conflict listed but untouched', () => {
    const rem = runCliJson(['remove', 'alpha', '--workspace', ws], { library, home });
    assert.equal(rem.status, 0);
    assert.equal(rem.json.ok, true);
    assert.ok(rem.json.trashedTo);
    assert.deepEqual(rem.json.errors, []);
    assert.deepEqual(rem.json.globalSync.conflicts.map((c) => c.name), ['beta']);
    assert.equal(fs.existsSync(path.join(library, 'skills/alpha')), false);
    assert.match(fs.readFileSync(conflictFile(), 'utf8'), /self-updated/);
  });

  it('removing the conflicted skill itself is still REMOVE_BLOCKED and changes nothing', () => {
    const rem = runCliJson(['remove', 'beta', '--workspace', ws], { library, home });
    assert.equal(rem.status, 4);
    assert.equal(rem.json.trashedTo, null);
    assert.equal(rem.json.errors[0].code, 'REMOVE_BLOCKED');
    assert.equal(fs.existsSync(path.join(library, 'skills/beta/SKILL.md')), true);
    assert.match(fs.readFileSync(conflictFile(), 'utf8'), /self-updated/);
  });

  it('tags on another skill succeed', () => {
    const res = runCliJson(['tags', 'alpha', 'g', 'extra'], { library, home });
    assert.equal(res.status, 0);
    assert.equal(res.json.ok, true);
    assert.deepEqual(res.json.tags, ['g', 'extra']);
    assert.deepEqual(res.json.globalSync.conflicts.map((c) => c.name), ['beta']);
  });

  it('trash restore of another global skill succeeds', () => {
    const rem = runCliJson(['remove', 'alpha', '--workspace', ws], { library, home });
    const id = path.basename(rem.json.trashedTo);
    const res = runCliJson(['trash', 'restore', id], { library, home });
    assert.equal(res.status, 0);
    assert.equal(res.json.ok, true);
    assert.deepEqual(res.json.errors, []);
    assert.equal(fs.existsSync(path.join(home, '.agents/skills/alpha/SKILL.md')), true);
  });
});
