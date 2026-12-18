import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  makeTempRoot,
  cleanupDir,
  createLibrarySkill,
  runCliJson,
} from './helpers.mjs';

function atomicReplaceFile(filePath, content) {
  const tmp = `${filePath}.tmp-${process.pid}-${Math.random().toString(16).slice(2)}`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, filePath);
}

describe('mirror freshness, stale detection, and cross-workspace resync', () => {
  let root;
  let home;
  let library;
  let wsA;
  let wsB;

  beforeEach(() => {
    root = makeTempRoot('orca-mirror-sync-');
    home = path.join(root, 'home');
    library = path.join(root, 'lib');
    wsA = path.join(root, 'wsA');
    wsB = path.join(root, 'wsB');
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(library, { recursive: true });
    fs.mkdirSync(wsA, { recursive: true });
    fs.mkdirSync(wsB, { recursive: true });
  });

  afterEach(() => {
    cleanupDir(root);
  });

  it('keeps symlinks and mirrors up to date across two workspaces for all 5 update modes', () => {
    const srcRoot = path.join(root, 'src');
    const srcSkill = path.join(srcRoot, 'demo');
    fs.mkdirSync(srcSkill, { recursive: true });
    fs.writeFileSync(path.join(srcSkill, 'SKILL.md'), '---\nname: demo\ndescription: d\n---\nv1\n', 'utf8');

    assert.equal(runCliJson(['import', srcSkill, '--workspace', wsA], { library, home }).status, 0);
    assert.equal(runCliJson(['enable', 'demo', '--agents', 'claude,codex', '--workspace', wsA], { library, home }).status, 0);
    assert.equal(runCliJson(['enable', 'demo', '--agents', 'claude,codex', '--workspace', wsB], { library, home }).status, 0);

    const assertBoth = (expectedContent, extraExpected = null) => {
      for (const ws of [wsA, wsB]) {
        for (const dir of ['.claude/skills', '.agents/skills']) {
          const md = path.join(ws, dir, 'demo', 'SKILL.md');
          assert.equal(fs.readFileSync(md, 'utf8'), expectedContent, `${ws} ${dir} SKILL.md`);
          if (extraExpected !== null) {
            assert.equal(
              fs.readFileSync(path.join(ws, dir, 'demo', 'extra.md'), 'utf8'),
              extraExpected,
              `${ws} ${dir} extra.md`
            );
          }
        }
      }
    };

    const libMd = path.join(library, 'skills', 'demo', 'SKILL.md');

    // 1. import --replace
    const v2 = '---\nname: demo\ndescription: d\n---\nv2-import\n';
    fs.writeFileSync(path.join(srcSkill, 'SKILL.md'), v2, 'utf8');
    assert.equal(runCliJson(['import', srcSkill, '--replace', '--workspace', wsA], { library, home }).status, 0);
    assertBoth(v2);

    // 2. external sync + resync (same mechanism as sync-from-server)
    const v2b = '---\nname: demo\ndescription: d\n---\nv2b-sync\n';
    atomicReplaceFile(libMd, v2b);
    assert.equal(runCliJson(['resync', 'demo', '--workspace', wsA], { library, home }).status, 0);
    assertBoth(v2b);

    // 3. in-place library edit (same inode) -> immediately visible + list refreshes marker sha
    const v3 = '---\nname: demo\ndescription: d\n---\nv3-inplace\n';
    fs.writeFileSync(libMd, v3, 'utf8');
    const liInplace = runCliJson(['list', '--workspace', wsA], { library, home });
    assert.equal(liInplace.status, 0);
    assert.deepEqual(liInplace.json.staleMirrors, []);
    assertBoth(v3);

    // 4. write-temp + rename replace (including through .claude/skills symlink) -> list detects stale -> resync --stale updates both
    const v4 = '---\nname: demo\ndescription: d\n---\nv4-rename\n';
    const claudeMd = path.join(wsA, '.claude/skills', 'demo', 'SKILL.md');
    atomicReplaceFile(claudeMd, v4);
    const liRename = runCliJson(['list', '--workspace', wsA], { library, home });
    assert.equal(liRename.status, 0);
    assert.deepEqual(liRename.json.staleMirrors, ['demo']);

    const rsRename = runCliJson(['resync', '--stale', '--workspace', wsA], { library, home });
    assert.equal(rsRename.status, 0);
    assert.deepEqual(rsRename.json.synced, ['demo']);
    assertBoth(v4);

    // 5. adding a new file in the library skill -> list detects stale -> resync --stale adds it to both workspaces
    fs.writeFileSync(path.join(library, 'skills', 'demo', 'extra.md'), 'extra-content\n', 'utf8');
    const liAdd = runCliJson(['list', '--workspace', wsA], { library, home });
    assert.equal(liAdd.status, 0);
    assert.deepEqual(liAdd.json.staleMirrors, ['demo']);

    const rsAdd = runCliJson(['resync', '--stale', '--workspace', wsA], { library, home });
    assert.equal(rsAdd.status, 0);
    assert.deepEqual(rsAdd.json.synced, ['demo']);
    assertBoth(v4, 'extra-content\n');

    const liFinal = runCliJson(['list', '--workspace', wsA], { library, home });
    assert.deepEqual(liFinal.json.staleMirrors, []);
  });

  it('handles the cascade (in-place edit -> rename replace -> added file) without LINK_CONFLICT in resync --stale and doctor --fix', () => {
    const runCascade = (repairCmd) => {
      const subRoot = makeTempRoot('orca-cascade-');
      const subHome = path.join(subRoot, 'home');
      const subLib = path.join(subRoot, 'lib');
      const a = path.join(subRoot, 'wsA');
      const b = path.join(subRoot, 'wsB');
      const src = path.join(subRoot, 'src', 'demo');
      fs.mkdirSync(subHome, { recursive: true });
      fs.mkdirSync(subLib, { recursive: true });
      fs.mkdirSync(a, { recursive: true });
      fs.mkdirSync(b, { recursive: true });
      fs.mkdirSync(src, { recursive: true });
      fs.writeFileSync(path.join(src, 'SKILL.md'), '---\nname: demo\ndescription: d\n---\nv1\n', 'utf8');

      try {
        assert.equal(runCliJson(['import', src, '--workspace', a], { library: subLib, home: subHome }).status, 0);
        assert.equal(runCliJson(['enable', 'demo', '--agents', 'claude,codex', '--workspace', a], { library: subLib, home: subHome }).status, 0);
        assert.equal(runCliJson(['enable', 'demo', '--agents', 'claude,codex', '--workspace', b], { library: subLib, home: subHome }).status, 0);

        const libSkill = path.join(subLib, 'skills', 'demo');
        const libMd = path.join(libSkill, 'SKILL.md');
        // Step 1: in-place edit (v3, same length as v1, marker hash goes stale)
        fs.writeFileSync(libMd, '---\nname: demo\ndescription: d\n---\nv3\n', 'utf8');
        // Step 2: rename replace (v4, breaks hardlink; wsA and wsB still share v3 inode with nlink=2)
        const v4 = '---\nname: demo\ndescription: d\n---\nv4\n';
        atomicReplaceFile(libMd, v4);
        // Step 3: add new file in library
        fs.writeFileSync(path.join(libSkill, 'extra.md'), 'extra\n', 'utf8');

        const liBefore = runCliJson(['list', '--workspace', b], { library: subLib, home: subHome });
        assert.equal(liBefore.status, 0);
        assert.deepEqual(liBefore.json.staleMirrors, ['demo']);

        const repair = runCliJson(repairCmd(b), { library: subLib, home: subHome });
        assert.equal(repair.status, 0, JSON.stringify(repair.json));
        assert.equal(repair.json.ok, true);
        assert.deepEqual(repair.json.errors, []);

        for (const ws of [a, b]) {
          assert.equal(fs.readFileSync(path.join(ws, '.agents/skills/demo/SKILL.md'), 'utf8'), v4);
          assert.equal(fs.readFileSync(path.join(ws, '.agents/skills/demo/extra.md'), 'utf8'), 'extra\n');
          assert.equal(fs.readFileSync(path.join(ws, '.claude/skills/demo/SKILL.md'), 'utf8'), v4);
          assert.equal(fs.readFileSync(path.join(ws, '.claude/skills/demo/extra.md'), 'utf8'), 'extra\n');
        }

        const liAfterA = runCliJson(['list', '--workspace', a], { library: subLib, home: subHome });
        assert.deepEqual(liAfterA.json.staleMirrors, []);
        assert.equal(liAfterA.json.skills[0].links['.agents/skills'].status, 'linked');
      } finally {
        cleanupDir(subRoot);
      }
    };

    runCascade((ws) => ['resync', '--stale', '--workspace', ws]);
    runCascade((ws) => ['doctor', '--fix', '--workspace', ws]);
  });

  it('refreshes marker sha on list/doctor after an in-place edit so a later rename-replace in a single workspace is not misjudged', () => {
    const libDir = createLibrarySkill(library, 'solo', '---\nname: solo\ndescription: d\n---\nv1\n');
    assert.equal(runCliJson(['enable', 'solo', '--agents', 'codex', '--workspace', wsA], { library, home }).status, 0);

    // In-place edit in single workspace (same byte length as v1!)
    fs.writeFileSync(path.join(libDir, 'SKILL.md'), '---\nname: solo\ndescription: d\n---\nv3\n', 'utf8');

    // list observes the hardlinked in-place edit and refreshes marker sha256
    const li1 = runCliJson(['list', '--workspace', wsA], { library, home });
    assert.equal(li1.status, 0);
    assert.deepEqual(li1.json.staleMirrors, []);

    // Later rename-replace drops mirror inode nlink to 1, yet marker matches v3 bytes -> stale, NOT userModified
    const v4 = '---\nname: solo\ndescription: d\n---\nv4\n';
    atomicReplaceFile(path.join(libDir, 'SKILL.md'), v4);

    const li2 = runCliJson(['list', '--workspace', wsA], { library, home });
    assert.equal(li2.status, 0);
    assert.deepEqual(li2.json.staleMirrors, ['solo']);
    assert.equal(li2.json.skills[0].links['.agents/skills'].status, 'broken');

    const rs = runCliJson(['resync', '--stale', '--workspace', wsA], { library, home });
    assert.equal(rs.status, 0);
    assert.equal(fs.readFileSync(path.join(wsA, '.agents/skills/solo/SKILL.md'), 'utf8'), v4);
  });

  it('protects a user-modified mirror while still resyncing stale mirrors in other workspaces', () => {
    const libDir = createLibrarySkill(library, 'guard', '---\nname: guard\ndescription: d\n---\nv1\n');
    assert.equal(runCliJson(['enable', 'guard', '--agents', 'codex', '--workspace', wsA], { library, home }).status, 0);
    assert.equal(runCliJson(['enable', 'guard', '--agents', 'codex', '--workspace', wsB], { library, home }).status, 0);

    // User genuinely edits wsA's mirror by replacing the file (breaks hardlink -> nlink == 1, custom content)
    const userContent = '---\nname: guard\n---\nmy local edits\n';
    atomicReplaceFile(path.join(wsA, '.agents/skills/guard/SKILL.md'), userContent);

    // Library updates to v2 via rename-replace
    const v2 = '---\nname: guard\ndescription: d\n---\nv2\n';
    atomicReplaceFile(path.join(libDir, 'SKILL.md'), v2);

    // list from wsA detects guard is stale (in wsB) and reports conflict on wsA
    const li1 = runCliJson(['list', '--workspace', wsA], { library, home });
    assert.deepEqual(li1.json.staleMirrors, ['guard']);
    assert.equal(li1.json.skills[0].links['.agents/skills'].status, 'conflict');
    assert.equal(li1.json.skills[0].links['.agents/skills'].detail, 'mirror modified by user');

    // resync --stale refreshes wsB, protects wsA, and reports LINK_CONFLICT for wsA
    const rs = runCliJson(['resync', '--stale', '--workspace', wsA], { library, home });
    assert.equal(rs.status, 2);
    assert.deepEqual(rs.json.synced, ['guard']);
    assert.ok(rs.json.errors.some((e) => e.code === 'LINK_CONFLICT'));
    assert.equal(fs.readFileSync(path.join(wsB, '.agents/skills/guard/SKILL.md'), 'utf8'), v2);
    assert.equal(fs.readFileSync(path.join(wsA, '.agents/skills/guard/SKILL.md'), 'utf8'), userContent);

    // After wsB is refreshed, wsA is only user-modified (not stale), so staleMirrors is empty (no loop!)
    const li2 = runCliJson(['list', '--workspace', wsA], { library, home });
    assert.deepEqual(li2.json.staleMirrors, []);
    assert.equal(li2.json.skills[0].links['.agents/skills'].status, 'conflict');
    assert.equal(li2.json.skills[0].links['.agents/skills'].detail, 'mirror modified by user');
  });

  it('works under ORCA_SKILL_LINK_MODE=mirror (Windows simulation: all 4 agents mirrored)', () => {
    const env = { ORCA_SKILL_LINK_MODE: 'mirror' };
    const libDir = createLibrarySkill(library, 'win-demo', '---\nname: win-demo\ndescription: d\n---\nv1\n');
    assert.equal(runCliJson(['enable', 'win-demo', '--workspace', wsA], { library, home, env }).status, 0);
    assert.equal(runCliJson(['enable', 'win-demo', '--workspace', wsB], { library, home, env }).status, 0);

    // Cascade: in-place v3 -> rename replace v4 -> added extra.md
    fs.writeFileSync(path.join(libDir, 'SKILL.md'), '---\nname: win-demo\ndescription: d\n---\nv3\n', 'utf8');
    const v4 = '---\nname: win-demo\ndescription: d\n---\nv4\n';
    atomicReplaceFile(path.join(libDir, 'SKILL.md'), v4);
    fs.writeFileSync(path.join(libDir, 'extra.md'), 'win-extra\n', 'utf8');

    const li1 = runCliJson(['list', '--workspace', wsA], { library, home, env });
    assert.deepEqual(li1.json.staleMirrors, ['win-demo']);

    const rs = runCliJson(['resync', '--stale', '--workspace', wsA], { library, home, env });
    assert.equal(rs.status, 0, JSON.stringify(rs.json));
    assert.deepEqual(rs.json.synced, ['win-demo']);
    assert.deepEqual(rs.json.errors, []);

    for (const ws of [wsA, wsB]) {
      for (const dir of ['.claude/skills', '.agents/skills', '.codebuddy/skills']) {
        assert.equal(fs.lstatSync(path.join(ws, dir, 'win-demo')).isSymbolicLink(), false);
        assert.equal(fs.readFileSync(path.join(ws, dir, 'win-demo', 'SKILL.md'), 'utf8'), v4);
        assert.equal(fs.readFileSync(path.join(ws, dir, 'win-demo', 'extra.md'), 'utf8'), 'win-extra\n');
      }
    }

    // Genuine user edit on one Windows mirror stays protected
    const userEdit = '---\nname: win-demo\n---\nuser win edit\n';
    atomicReplaceFile(path.join(wsA, '.claude/skills/win-demo/SKILL.md'), userEdit);
    const v5 = '---\nname: win-demo\ndescription: d\n---\nv5\n';
    atomicReplaceFile(path.join(libDir, 'SKILL.md'), v5);

    const rs2 = runCliJson(['resync', '--stale', '--workspace', wsA], { library, home, env });
    assert.equal(rs2.status, 2);
    assert.equal(fs.readFileSync(path.join(wsA, '.claude/skills/win-demo/SKILL.md'), 'utf8'), userEdit);
    assert.equal(fs.readFileSync(path.join(wsA, '.agents/skills/win-demo/SKILL.md'), 'utf8'), v5);
    assert.equal(fs.readFileSync(path.join(wsB, '.claude/skills/win-demo/SKILL.md'), 'utf8'), v5);

    // Global category skill under all-mirror mode: direct cascade across all 3 global mirrors
    const gLib = createLibrarySkill(library, 'win-global', '---\nname: win-global\ndescription: d\n---\nv1\n');
    assert.equal(runCliJson(['tags', 'win-global', 'core'], { library, home, env }).status, 0);
    assert.equal(runCliJson(['global', 'set', 'core', 'on'], { library, home, env }).status, 0);
    fs.writeFileSync(path.join(gLib, 'SKILL.md'), '---\nname: win-global\ndescription: d\n---\nv3\n', 'utf8');
    const gv4 = '---\nname: win-global\ndescription: d\n---\nv4\n';
    atomicReplaceFile(path.join(gLib, 'SKILL.md'), gv4);
    fs.writeFileSync(path.join(gLib, 'extra.md'), 'g-extra\n', 'utf8');

    const gRs = runCliJson(['resync', '--stale', '--workspace', wsA], { library, home, env });
    assert.equal(gRs.status, 0, JSON.stringify(gRs.json));
    for (const rel of ['.claude/skills', '.codebuddy/skills', '.agents/skills']) {
      assert.equal(fs.readFileSync(path.join(home, rel, 'win-global', 'SKILL.md'), 'utf8'), gv4);
      assert.equal(fs.readFileSync(path.join(home, rel, 'win-global', 'extra.md'), 'utf8'), 'g-extra\n');
    }
  });

  it('refreshes stale mirrors in global categories and explicit imported globalTargets', () => {
    // 1. Global category skill
    const catLib = createLibrarySkill(library, 'cat-skill', '---\nname: cat-skill\ndescription: d\n---\nv1\n');
    assert.equal(runCliJson(['tags', 'cat-skill', 'core'], { library, home }).status, 0);
    assert.equal(runCliJson(['global', 'set', 'core', 'on'], { library, home }).status, 0);

    // 2. Imported local global skill (creates explicit globalTargets: ['codex'] at ~/.codex/skills)
    const codexLocalDir = path.join(home, '.codex', 'skills', 'imp-skill');
    fs.mkdirSync(codexLocalDir, { recursive: true });
    fs.writeFileSync(path.join(codexLocalDir, 'SKILL.md'), '---\nname: imp-skill\ndescription: d\n---\nv1\n', 'utf8');
    const disc = runCliJson(['discover', '--workspace', wsA], { library, home });
    assert.equal(disc.status, 0);
    const row = disc.json.skills.find((s) => s.name === 'imp-skill');
    assert.ok(row, 'imp-skill should be discovered');
    const choice = JSON.stringify({ name: 'imp-skill', revision: row.revision, main: 0 });
    assert.equal(runCliJson(['import-local', '--workspace', wsA, '--', choice], { library, home }).status, 0);

    // 6a. Rename-replace + added file on both global skills -> staleMirrors detects both -> resync --stale refreshes both
    const impLib = path.join(library, 'skills', 'imp-skill');
    for (const [dir, tag] of [[catLib, 'cat'], [impLib, 'imp']]) {
      atomicReplaceFile(path.join(dir, 'SKILL.md'), `---\nname: ${tag}\ndescription: d\n---\nv2\n`);
      fs.writeFileSync(path.join(dir, 'extra.md'), `${tag}-extra\n`, 'utf8');
    }

    const li1 = runCliJson(['list', '--workspace', wsA], { library, home });
    assert.equal(li1.status, 0);
    assert.deepEqual(li1.json.staleMirrors, ['cat-skill', 'imp-skill']);

    const rs = runCliJson(['resync', '--stale', '--workspace', wsA], { library, home });
    assert.equal(rs.status, 0, JSON.stringify(rs.json));
    assert.deepEqual(rs.json.synced, ['cat-skill', 'imp-skill']);

    assert.equal(
      fs.readFileSync(path.join(home, '.agents/skills/cat-skill/SKILL.md'), 'utf8'),
      '---\nname: cat\ndescription: d\n---\nv2\n'
    );
    assert.equal(fs.readFileSync(path.join(home, '.agents/skills/cat-skill/extra.md'), 'utf8'), 'cat-extra\n');
    assert.equal(
      fs.readFileSync(path.join(home, '.codex/skills/imp-skill/SKILL.md'), 'utf8'),
      '---\nname: imp\ndescription: d\n---\nv2\n'
    );
    assert.equal(fs.readFileSync(path.join(home, '.codex/skills/imp-skill/extra.md'), 'utf8'), 'imp-extra\n');

    // 6b. In-place edit (v3) -> list refreshes global mirror marker sha -> later rename-replace (v4) -> doctor --fix refreshes both
    for (const [dir, tag] of [[catLib, 'cat'], [impLib, 'imp']]) {
      fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${tag}\ndescription: d\n---\nv3\n`, 'utf8');
    }
    const liMid = runCliJson(['list', '--workspace', wsA], { library, home });
    assert.deepEqual(liMid.json.staleMirrors, []);

    for (const [dir, tag] of [[catLib, 'cat'], [impLib, 'imp']]) {
      atomicReplaceFile(path.join(dir, 'SKILL.md'), `---\nname: ${tag}\ndescription: d\n---\nv4\n`);
    }
    const li2 = runCliJson(['list', '--workspace', wsA], { library, home });
    assert.deepEqual(li2.json.staleMirrors, ['cat-skill', 'imp-skill']);

    const docFix = runCliJson(['doctor', '--fix', '--workspace', wsA], { library, home });
    assert.equal(docFix.status, 0, JSON.stringify(docFix.json));
    assert.equal(
      fs.readFileSync(path.join(home, '.agents/skills/cat-skill/SKILL.md'), 'utf8'),
      '---\nname: cat\ndescription: d\n---\nv4\n'
    );
    assert.equal(
      fs.readFileSync(path.join(home, '.codex/skills/imp-skill/SKILL.md'), 'utf8'),
      '---\nname: imp\ndescription: d\n---\nv4\n'
    );

    const liFinal = runCliJson(['list', '--workspace', wsA], { library, home });
    assert.deepEqual(liFinal.json.staleMirrors, []);
  });
});
