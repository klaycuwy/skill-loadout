import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  makeTempRoot,
  cleanupDir,
  createLibrarySkill,
  createSkillDir,
  importOption,
  nodeOptions,
  runCliJson,
  linkDir,
  LINK_MODE,
} from './helpers.mjs';

// Fixes of 1.3.4: Orca's Bot folders (`.claude/skills` and `.agents/skills` link to one folder),
// writes that fail, a doctor repair that did nothing, and the version the CLI reports.

const MD = (name) => `---\nname: ${name}\ndescription: ${name} skill\n---\nbody\n`;
const FAIL_WRITES = fileURLToPath(new URL('./support/fail-writes.mjs', import.meta.url));
const REPO = fileURLToPath(new URL('../../', import.meta.url));

describe('1.3.4 fixes', () => {
  let root;
  let library;
  let home;
  let ws;

  // --workspace first: everything after "--" is a selection, not an option.
  const run = (args, env) => runCliJson(['--workspace', ws, ...args], { library, home, env }).json;
  const failing = (endings) => ({ FAIL_DEST: endings, NODE_OPTIONS: nodeOptions(importOption(FAIL_WRITES)) });
  const record = () => {
    const file = path.join(ws, '.orca-skills.json');
    return fs.existsSync(file) ? { ...JSON.parse(fs.readFileSync(file, 'utf8')).enabled } : {};
  };
  const has = (dir, name = 'alpha') => fs.existsSync(path.join(ws, dir, name, 'SKILL.md'));

  /** `<base>/.claude/skills` and `<base>/.agents/skills` both link to `<base>/skills`. */
  function botLayout(base = ws) {
    const real = path.join(base, 'skills');
    fs.mkdirSync(real, { recursive: true });
    for (const dir of ['.claude', '.agents']) {
      fs.mkdirSync(path.join(base, dir), { recursive: true });
      linkDir('../skills', path.join(base, dir, 'skills'));
    }
    return real;
  }

  beforeEach(() => {
    root = makeTempRoot('orca-134-');
    library = path.join(root, 'library');
    home = path.join(root, 'home');
    ws = path.join(root, 'bot');
    for (const dir of [library, home, ws]) fs.mkdirSync(dir, { recursive: true });
    createLibrarySkill(library, 'alpha', MD('alpha'));
  });

  afterEach(() => cleanupDir(root));

  // ---- #1 import ----

  it('#1 a skill in a Bot folder is found for Claude, Codex and Antigravity and imported for all three', () => {
    createSkillDir(botLayout(), 'bot-note', MD('bot-note'));
    const [row] = run(['discover']).skills;
    assert.equal(row.sources.length, 1);
    assert.deepEqual([...row.sources[0].agents].sort(), ['Antigravity', 'Claude', 'Codex']);

    const imported = run(['import-local', '--', JSON.stringify({ name: row.name, revision: row.revision })]);
    assert.equal(imported.ok, true, JSON.stringify(imported.errors));
    assert.deepEqual(record()['bot-note'], ['claude', 'antigravity', 'codex']);
    assert.equal(has('skills', 'bot-note'), true);
    assert.equal(has('.agent/skills', 'bot-note'), false, 'no second copy for Antigravity');
    assert.equal(run(['doctor']).healthy, true);
  });

  it('#1 global folders that are one folder keep every agent too', () => {
    const real = path.join(home, '.agents/skills');
    createSkillDir(real, 'solo', MD('solo'));
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    linkDir(real, path.join(home, '.claude/skills'));
    const [row] = run(['discover']).skills;
    assert.deepEqual([...row.sources[0].agents].sort(), ['Antigravity', 'Claude', 'Codex']);

    const imported = run(['import-local', '--', JSON.stringify({ name: row.name, revision: row.revision })]);
    assert.equal(imported.ok, true, JSON.stringify(imported.errors));
    const skill = run(['list']).skills.find((s) => s.name === 'solo');
    assert.deepEqual(skill.globalTargets.map((t) => t.id).sort(), ['agents', 'claude']);
    assert.deepEqual(fs.readdirSync(real), ['solo'], 'one copy in the shared folder');
    assert.equal(run(['doctor']).healthy, true);
  });

  // ---- #2 no second copy for Antigravity ----

  it('#2 switching Codex off in a Bot does not add a second copy for Antigravity', () => {
    botLayout();
    run(['enable', 'alpha']);
    const off = run(['enable', 'alpha', '--agents', 'claude,antigravity,codebuddy']);
    assert.equal(off.ok, true, JSON.stringify(off.errors));
    assert.equal(has('.agent/skills'), false);
    assert.equal(has('skills'), true);
    assert.deepEqual(record().alpha, ['claude', 'antigravity', 'codebuddy']);
    assert.equal(run(['doctor']).healthy, true);
  });

  /** A second copy as 1.3.3 left it: in `.agent/skills` next to the one in the shared folder. */
  function plantSecondCopy() {
    botLayout();
    run(['enable', 'alpha', '--agents', 'antigravity']);
    const kept = path.join(root, 'kept');
    fs.cpSync(path.join(ws, '.agent/skills/alpha'), kept, { recursive: true });
    run(['enable', 'alpha', '--agents', 'claude,antigravity']);
    fs.mkdirSync(path.join(ws, '.agent/skills'), { recursive: true });
    fs.rmSync(path.join(ws, '.agent/skills/alpha'), { recursive: true, force: true });
    fs.cpSync(kept, path.join(ws, '.agent/skills/alpha'), { recursive: true });
    assert.equal(has('.agent/skills'), true);
  }

  it('#2 a second copy from an older version is listed as stale and resync removes it', () => {
    plantSecondCopy();
    assert.deepEqual(run(['list']).staleMirrors, ['alpha']);
    const synced = run(['resync', '--stale']);
    assert.equal(synced.ok, true, JSON.stringify(synced.errors));
    assert.deepEqual(synced.synced, ['alpha']);
    assert.equal(has('.agent/skills'), false);
    assert.equal(has('skills'), true);
    assert.deepEqual(record().alpha, ['claude', 'antigravity']);
    assert.deepEqual(run(['list']).staleMirrors, []);
  });

  it('#2 a second copy the user edited is left alone and does not block other switches', () => {
    plantSecondCopy();
    const edited = path.join(ws, '.agent/skills/alpha/SKILL.md');
    fs.appendFileSync(edited, 'mine\n');
    assert.deepEqual(run(['list']).staleMirrors, []);
    run(['resync', '--stale']);
    const on = run(['enable', 'alpha', '--agents', 'claude,antigravity,codebuddy']);
    assert.equal(on.ok, true, JSON.stringify(on.errors));
    assert.match(fs.readFileSync(edited, 'utf8'), /mine/);
  });

  it('#2 a resync whose rebuild fails keeps the second copy', () => {
    const real = botLayout();
    run(['enable', '--agents', 'claude,antigravity', '--', 'alpha']);
    fs.cpSync(path.join(real, 'alpha'), path.join(ws, '.agent/skills/alpha'), { recursive: true });
    fs.writeFileSync(path.join(library, 'skills/alpha/SKILL.md'), MD('alpha') + 'newer\n');
    fs.rmSync(path.join(real, 'alpha/SKILL.md'));

    const res = run(['resync', '--stale'], failing(['/skills/alpha']));
    assert.equal(res.ok, false);
    assert.equal(has('.agent/skills'), true, 'the only readable copy stays');
    assert.equal(run(['doctor', '--fix']).ok, true);
    assert.equal(run(['resync', '--stale']).ok, true);
    assert.equal(has('skills'), true);
    assert.equal(has('.agent/skills'), false, 'and goes once the folder that is read has the skill');
  });

  it('#2 an ordinary project still uses .agent/skills for Antigravity next to Claude', () => {
    run(['enable', 'alpha', '--agents', 'claude,antigravity']);
    assert.equal(has('.claude/skills'), true);
    assert.equal(has('.agent/skills'), true);
  });

  // ---- #3 writes that fail ----

  it('#3 a skill that could not be created anywhere is not recorded as on', () => {
    const res = run(['enable', 'alpha', '--agents', 'claude'], failing('/.claude/skills/alpha'));
    assert.equal(res.ok, false);
    assert.equal(res.results[0].enabled, false);
    assert.deepEqual(res.results[0].agents, []);
    assert.deepEqual({ ...res.record.enabled }, {});
    assert.deepEqual(record(), {});
  });

  it('#3 a partly successful enable records only what was created', () => {
    const res = run(['enable', 'alpha', '--agents', 'claude,codebuddy'], failing('/.codebuddy/skills/alpha'));
    assert.equal(res.ok, false);
    assert.deepEqual(res.results[0].agents, ['claude']);
    assert.equal(res.results[0].enabled, true);
    assert.deepEqual(record().alpha, ['claude']);
  });

  it('#3 when the record cannot be written, an enable is undone and reported as not done', () => {
    const res = run(['enable', 'alpha'], failing('/.orca-skills.json'));
    assert.equal(res.ok, false);
    assert.equal(res.results[0].ok, false);
    assert.equal(res.results[0].enabled, false);
    assert.deepEqual({ ...res.record.enabled }, {});
    for (const dir of ['.claude/skills', '.agents/skills', '.codebuddy/skills']) assert.equal(has(dir), false, dir);
  });

  it('#3 when the record cannot be written, a disable is undone and reported as not done', () => {
    run(['enable', 'alpha']);
    const res = run(['disable', 'alpha'], failing('/.orca-skills.json'));
    assert.equal(res.ok, false);
    assert.equal(res.results[0].ok, false);
    assert.equal(res.results[0].enabled, true);
    assert.deepEqual(res.results[0].agents, ['claude', 'antigravity', 'codebuddy', 'codex']);
    assert.deepEqual(res.record.enabled.alpha, ['claude', 'antigravity', 'codebuddy', 'codex']);
    for (const dir of ['.claude/skills', '.agents/skills', '.codebuddy/skills']) assert.equal(has(dir), true, dir);
    assert.equal(run(['doctor']).healthy, true);
  });

  // ---- #12 doctor ----

  it('#12 doctor --fix repairs a broken symlink it calls fixable', { skip: LINK_MODE !== 'symlink' }, () => {
    run(['enable', 'alpha', '--agents', 'codebuddy']);
    const entry = path.join(ws, '.codebuddy/skills/alpha');
    fs.unlinkSync(entry);
    // Reads as the library skill, but the system cannot walk through the folder that is not there.
    fs.symlinkSync(`${fs.realpathSync(library)}/skills/gone/../alpha`, entry, 'dir');
    const [issue] = run(['doctor']).issues;
    assert.equal(issue.type, 'broken_link');
    assert.equal(issue.fixable, true);
    const fixed = run(['doctor', '--fix']);
    assert.equal(fixed.healthy, true, JSON.stringify(fixed.issues));
    assert.equal(has('.codebuddy/skills'), true);
  });

  // ---- version ----

  it('list reports the CLI version, which is the version of the plugin manifest', () => {
    const { version } = JSON.parse(fs.readFileSync(path.join(REPO, 'plugin/orca-plugin.json'), 'utf8'));
    assert.equal(run(['list']).cliVersion, version);
  });

  it('the update command the panel shows is the one in docs/INSTALL.md', () => {
    const read = (file) => fs.readFileSync(path.join(REPO, file), 'utf8');
    const command = /CLI_UPDATE_COMMAND = '([^']+)'/.exec(read('plugin/src/ui/messages.ts'))[1];
    assert.ok(read('docs/INSTALL.md').includes(command), command);
  });

  it('every written version number is the manifest version', () => {
    const read = (file) => fs.readFileSync(path.join(REPO, file), 'utf8');
    const { version } = JSON.parse(read('plugin/orca-plugin.json'));
    for (const [file, pattern] of [
      ['README.md', /badge\/version-([\d.]+)-/g],
      ['README.zh-CN.md', /badge\/version-([\d.]+)-/g],
      ['docs/INSTALL.md', /(?:（v|Smoke check: ok \()([\d.]+)/g],
      ['docs/PLAN.md', /当前版本 v([\d.]+)/g],
    ]) {
      const found = [...read(file).matchAll(pattern)].map((m) => m[1]);
      assert.ok(found.length > 0, `${file}: no version found`);
      for (const v of found) assert.equal(v, version, file);
    }
  });
});
