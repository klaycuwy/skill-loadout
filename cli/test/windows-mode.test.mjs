import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  cleanupDir,
  createLibrarySkill,
  makeTempRoot,
  runCliJson,
  runGit,
} from './helpers.mjs';
import {
  isPathInside,
  normalizePathForCompare,
  pathsEqual,
} from '../orca-skill.mjs';

describe('Windows path normalization and all-mirror mode', () => {
  test('normalizePathForCompare, pathsEqual, and isPathInside handle Windows casing and roots', () => {
    assert.equal(
      normalizePathForCompare('C:\\Users\\Lenovo\\Proj\\', 'win32'),
      'c:\\users\\lenovo\\proj'
    );
    assert.equal(normalizePathForCompare('C:\\', 'win32'), 'c:\\');
    assert.equal(
      pathsEqual('C:\\Users\\Lenovo\\Skill', 'c:\\users\\lenovo\\skill\\', 'win32'),
      true
    );
    assert.equal(
      pathsEqual('/Home/User/Skill', '/home/user/skill', 'linux'),
      false
    );
    assert.equal(
      isPathInside('C:\\Users\\lenovo\\.orca-skill-library\\skills', 'c:\\users\\lenovo\\.orca-skill-library\\skills\\alpha', 'win32'),
      true
    );
    assert.equal(
      isPathInside('C:\\Users\\lenovo\\.orca-skill-library\\skills', 'C:\\Users\\lenovo\\.orca-skill-library\\skills-other\\alpha', 'win32'),
      false
    );
    assert.equal(
      isPathInside('C:\\', 'c:\\Work\\repo', 'win32'),
      true
    );
  });

  test('ORCA_SKILL_LINK_MODE=mirror uses real mirror directories for all project and global targets (no symlinks)', () => {
    const root = makeTempRoot('orca-skill-winmode-');
    try {
      const library = path.join(root, 'lib');
      const home = path.join(root, 'home');
      const workspace = path.join(root, 'workspace with spaces');
      fs.mkdirSync(workspace, { recursive: true });
      fs.mkdirSync(home, { recursive: true });

      runGit(workspace, ['init']);
      createLibrarySkill(library, 'alpha', '---\nname: Alpha\ndescription: Alpha skill\n---\n# Alpha\n', {
        'notes/readme.txt': 'hello windows\n',
      });
      createLibrarySkill(library, 'beta', '---\nname: Beta\ndescription: Beta skill\n---\n# Beta\n');

      // Pre-existing unmanaged skill in ~/.claude/skills must stay untouched
      const foreignGlobal = path.join(home, '.claude', 'skills', 'orca-cli');
      fs.mkdirSync(foreignGlobal, { recursive: true });
      fs.writeFileSync(path.join(foreignGlobal, 'SKILL.md'), '# built-in\n', 'utf8');

      const winEnv = { ORCA_SKILL_LINK_MODE: 'mirror' };

      // 1. Enable alpha across all agents -> every target dir is a real mirror dir, not a symlink
      const en = runCliJson(['--workspace', workspace, 'enable', 'alpha'], { library, home, env: winEnv });
      assert.equal(en.status, 0);
      assert.equal(en.json.ok, true);
      for (const t of en.json.targets) {
        assert.equal(t.mode, 'mirror', `target ${t.dir} should be mirror`);
      }

      for (const dir of ['.claude/skills', '.agents/skills', '.codebuddy/skills']) {
        const entry = path.join(workspace, dir, 'alpha');
        const st = fs.lstatSync(entry);
        assert.equal(st.isDirectory(), true, `${dir}/alpha should be a directory`);
        assert.equal(st.isSymbolicLink(), false, `${dir}/alpha must not be a symlink`);
        assert.equal(fs.existsSync(path.join(entry, '.orca-skill-managed.json')), true);
        assert.equal(fs.readFileSync(path.join(entry, 'notes', 'readme.txt'), 'utf8'), 'hello windows\n');
      }

      // Git info/exclude contains all 3 managed mirror entries
      const excludeText = fs.readFileSync(path.join(workspace, '.git', 'info', 'exclude'), 'utf8');
      assert.ok(excludeText.includes('/.claude/skills/alpha'));
      assert.ok(excludeText.includes('/.agents/skills/alpha'));
      assert.ok(excludeText.includes('/.codebuddy/skills/alpha'));

      // 2. List & doctor report healthy
      const ls = runCliJson(['--workspace', workspace, 'list'], { library, home, env: winEnv });
      assert.equal(ls.status, 0);
      const alphaItem = ls.json.skills.find((s) => s.name === 'alpha');
      assert.equal(alphaItem.enabled, true);
      assert.equal(alphaItem.links['.claude/skills'].status, 'linked');
      assert.equal(alphaItem.links['.claude/skills'].mode, 'mirror');
      assert.equal(alphaItem.links['.codebuddy/skills'].status, 'linked');
      assert.equal(alphaItem.links['.codebuddy/skills'].mode, 'mirror');

      const doc = runCliJson(['--workspace', workspace, 'doctor'], { library, home, env: winEnv });
      assert.equal(doc.status, 0);
      assert.equal(doc.json.healthy, true);

      // 3. Global category sync creates mirror dirs in all 3 global folders and preserves foreign entries
      const tagRes = runCliJson(['--workspace', workspace, 'tags', 'beta', '常用'], { library, home, env: winEnv });
      assert.equal(tagRes.status, 0);
      const globOn = runCliJson(['--workspace', workspace, 'global', 'set', '常用', 'on'], { library, home, env: winEnv });
      assert.equal(globOn.status, 0);
      assert.equal(globOn.json.ok, true);

      for (const rel of ['.claude/skills', '.codebuddy/skills', '.agents/skills']) {
        const gEntry = path.join(home, rel, 'beta');
        const st = fs.lstatSync(gEntry);
        assert.equal(st.isDirectory(), true);
        assert.equal(st.isSymbolicLink(), false);
        assert.equal(fs.existsSync(path.join(gEntry, '.orca-skill-managed.json')), true);
      }
      assert.equal(fs.existsSync(path.join(foreignGlobal, 'SKILL.md')), true);

      // 4. Disable alpha removes all 3 mirror dirs cleanly
      const dis = runCliJson(['--workspace', workspace, 'disable', 'alpha'], { library, home, env: winEnv });
      assert.equal(dis.status, 0);
      assert.equal(dis.json.ok, true);
      for (const dir of ['.claude/skills', '.agents/skills', '.codebuddy/skills']) {
        assert.equal(fs.existsSync(path.join(workspace, dir, 'alpha')), false);
      }

      // 5. Turn off global category removes global mirrors and keeps foreign global dir
      const globOff = runCliJson(['--workspace', workspace, 'global', 'set', '常用', 'off'], { library, home, env: winEnv });
      assert.equal(globOff.status, 0);
      for (const rel of ['.claude/skills', '.codebuddy/skills', '.agents/skills']) {
        assert.equal(fs.existsSync(path.join(home, rel, 'beta')), false);
      }
      assert.equal(fs.existsSync(path.join(foreignGlobal, 'SKILL.md')), true);
    } finally {
      cleanupDir(root);
    }
  });

  test('ORCA_SKILL_LINK_MODE=mirror works with cross-drive EXDEV copy fallback across all targets', () => {
    const root = makeTempRoot('orca-skill-winmode-exdev-');
    try {
      const library = path.join(root, 'lib');
      const home = path.join(root, 'home');
      const workspace = path.join(root, 'ws');
      fs.mkdirSync(workspace, { recursive: true });
      fs.mkdirSync(home, { recursive: true });

      createLibrarySkill(library, 'gamma', '---\nname: Gamma\ndescription: Cross drive test\n---\n# Gamma\n');

      const env = { ORCA_SKILL_LINK_MODE: 'mirror', ORCA_SKILL_TEST_FORCE_EXDEV: '1' };
      const en = runCliJson(['--workspace', workspace, 'enable', 'gamma'], { library, home, env });
      assert.equal(en.status, 0);
      assert.equal(en.json.ok, true);

      const res = en.json.results[0];
      assert.equal(res.links['.claude/skills'].status, 'linked');
      assert.equal(res.links['.claude/skills'].mode, 'mirror');
      assert.equal(res.links['.claude/skills'].hardlinked, false);
      assert.equal(res.links['.codebuddy/skills'].hardlinked, false);

      // Editing library file marks copied mirror as out-of-date; doctor --fix refreshes it
      fs.writeFileSync(path.join(library, 'skills', 'gamma', 'SKILL.md'), '---\nname: Gamma\ndescription: Updated\n---\n# Updated\n', 'utf8');
      const ls = runCliJson(['--workspace', workspace, 'list'], { library, home, env });
      assert.equal(ls.json.skills[0].links['.claude/skills'].status, 'broken');

      const fix = runCliJson(['--workspace', workspace, 'doctor', '--fix'], { library, home, env });
      assert.equal(fix.status, 0);
      assert.equal(fix.json.healthy, true);
      assert.ok(fs.readFileSync(path.join(workspace, '.claude/skills/gamma/SKILL.md'), 'utf8').includes('# Updated'));
    } finally {
      cleanupDir(root);
    }
  });
});
