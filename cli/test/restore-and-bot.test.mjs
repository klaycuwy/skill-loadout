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
} from './helpers.mjs';

// 1.3.5: `--modified restore` puts the library version back over an edited copy, and `discover`
// marks the skills an Orca Bot keeps in its own `skills/` folder.

const MD = (name, body = 'library') => `---\nname: ${name}\ndescription: ${name} skill\n---\n${body}\n`;
const FAIL_WRITES = fileURLToPath(new URL('./support/fail-writes.mjs', import.meta.url));

let root;
let library;
let home;
let ws;

beforeEach(() => {
  root = makeTempRoot('orca-135-');
  library = path.join(root, 'library');
  home = path.join(root, 'home');
  ws = path.join(root, 'work');
  for (const dir of [library, home, ws]) fs.mkdirSync(dir, { recursive: true });
  createLibrarySkill(library, 'alpha', MD('alpha'), { 'GUIDE.md': 'guide\n' });
  createLibrarySkill(library, 'beta', MD('beta'));
});

afterEach(() => cleanupDir(root));

// --workspace first: everything after "--" is a selection, not an option.
const exec = (args, env) => runCliJson(['--workspace', ws, ...args], { library, home, env });
const run = (args, env) => exec(args, env).json;
const failing = (vars) => ({ ...vars, NODE_OPTIONS: nodeOptions(importOption(FAIL_WRITES)) });
const read = (...parts) => fs.readFileSync(path.join(...parts), 'utf8');
const skillMd = (dir, name = 'alpha', base = ws) => path.join(base, dir, name, 'SKILL.md');
const edit = (dir, name = 'alpha', base = ws, body = 'edited') => fs.writeFileSync(skillMd(dir, name, base), MD(name, body));
const content = (dir, name = 'alpha', base = ws) => read(skillMd(dir, name, base));
const trash = () => run(['trash', 'list']).items;
const record = () => JSON.parse(read(ws, '.orca-skills.json')).enabled;
const linksOf = (name = 'alpha') => run(['list']).skills.find((s) => s.name === name).links;
/** Hidden build or retired folders left in a target folder. */
const leftovers = (dir) => fs.readdirSync(path.join(ws, dir)).filter((n) => n.startsWith('.'));

/** An Orca Bot: its bot.json, and `.claude/skills` and `.agents/skills` linking to `<bot>/skills`. */
function botLayout({ json = { id: 'b1', agent: 'claude' }, links = ['.claude', '.agents'] } = {}) {
  const real = path.join(ws, 'skills');
  fs.mkdirSync(real, { recursive: true });
  if (json !== null) fs.writeFileSync(path.join(ws, 'bot.json'), typeof json === 'string' ? json : JSON.stringify(json));
  for (const dir of links) {
    fs.mkdirSync(path.join(ws, dir), { recursive: true });
    linkDir('../skills', path.join(ws, dir, 'skills'));
  }
  return real;
}

describe('enable --modified restore', () => {
  it('puts the library version back, keeps the switches, and keeps the edited copy in the trash', () => {
    run(['enable', 'alpha', '--agents', 'claude,codex']);
    run(['enable', 'beta', '--agents', 'codex']);
    createSkillDir(path.join(ws, '.agents/skills'), 'mine', MD('mine', 'not managed'));
    edit('.agents/skills');
    edit('.agents/skills', 'beta');
    const before = record();

    const res = run(['enable', 'alpha', '--modified', 'restore']);
    assert.equal(res.ok, true, JSON.stringify(res.errors));
    assert.equal(res.settled.length, 1);
    assert.equal(res.results[0].ok, true);
    assert.equal(res.results[0].links['.agents/skills'].status, 'linked');
    assert.equal(content('.agents/skills'), MD('alpha'));
    assert.equal(read(ws, '.agents/skills/alpha/GUIDE.md'), 'guide\n');
    assert.deepEqual(record(), before);
    assert.match(content('.agents/skills', 'beta'), /edited/, 'another skill is not touched');
    assert.match(content('.agents/skills', 'mine'), /not managed/);
    assert.deepEqual(leftovers('.agents/skills'), []);

    const [item] = trash();
    assert.equal(item.reason, 'modified-mirror');
    assert.equal(item.id, res.settled[0].trashId);
    const restored = run(['trash', 'restore', item.id, '--replace']);
    assert.equal(restored.ok, true, JSON.stringify(restored.errors));
    assert.match(read(library, 'skills/alpha/SKILL.md'), /edited/);
  });

  it('leaves an edited copy where its agent is off', () => {
    run(['enable', 'alpha', '--agents', 'antigravity']);
    edit('.agent/skills');
    // Turning Codex on moves Antigravity to .agents/skills; the edited copy stays behind.
    run(['enable', 'alpha', '--agents', 'claude,codex']);
    edit('.agents/skills', 'alpha', ws, 'edited in use');

    const res = run(['enable', 'alpha', '--modified', 'restore']);
    assert.equal(res.ok, true, JSON.stringify(res.errors));
    assert.equal(res.settled.length, 1);
    assert.equal(content('.agents/skills'), MD('alpha'));
    assert.match(content('.agent/skills'), /edited/);
    assert.equal(linksOf()['.agent/skills'].userModified, true);
    assert.equal(trash().length, 1);
  });

  it('does nothing for a skill that is off here', () => {
    run(['enable', 'alpha', '--agents', 'codex']);
    edit('.agents/skills');
    run(['disable', 'alpha', '--modified', 'keep']);
    const res = run(['enable', 'alpha', '--modified', 'restore']);
    assert.equal(res.ok, true, JSON.stringify(res.errors));
    assert.deepEqual(res.settled, []);
    assert.match(content('.agents/skills'), /edited/);
  });

  for (const [when, vars] of [
    ['the new copy cannot be built', { FAIL_DEST: '/.orca-skill-managed.json' }],
    ['the edited copy cannot be moved', { FAIL_REMOVE: '/.agents/skills/alpha' }],
  ]) {
    it(`changes nothing when ${when}`, () => {
      run(['enable', 'alpha', '--agents', 'codex']);
      edit('.agents/skills');
      const res = run(['enable', 'alpha', '--modified', 'restore'], failing(vars));
      assert.equal(res.ok, false);
      assert.deepEqual(res.settled, []);
      assert.equal(res.errors[0].name, 'alpha');
      assert.match(content('.agents/skills'), /edited/);
      assert.equal(linksOf()['.agents/skills'].userModified, true);
      assert.deepEqual(leftovers('.agents/skills'), []);
      assert.equal(trash().length, 0);
    });
  }

  it('says so when the copy is in the trash but the new one could not take its place', () => {
    run(['enable', 'alpha', '--agents', 'codex']);
    edit('.agents/skills');
    const res = run(['enable', 'alpha', '--modified', 'restore'], failing({ FAIL_DEST: '/.agents/skills/alpha' }));
    assert.equal(res.ok, false);
    assert.equal(res.settled.length, 1);
    assert.equal(res.results[0].links['.agents/skills'].status, 'missing');
    assert.equal(fs.existsSync(path.join(ws, '.agents/skills/alpha')), false);
    assert.equal(trash().length, 1);
  });

  it('restores the one copy of a Bot folder, and moves away an edited second copy', () => {
    botLayout();
    run(['enable', 'alpha', '--agents', 'claude,antigravity']);
    createSkillDir(path.join(ws, '.agent/skills'), 'alpha', MD('alpha'));
    // A second copy made by 1.3.3, then edited.
    fs.copyFileSync(path.join(ws, 'skills/alpha/.orca-skill-managed.json'), path.join(ws, '.agent/skills/alpha/.orca-skill-managed.json'));
    edit('.agent/skills');
    edit('skills');
    const res = run(['enable', 'alpha', '--modified', 'restore']);
    assert.equal(res.ok, true, JSON.stringify(res.errors));
    assert.equal(res.settled.length, 2);
    assert.equal(content('skills'), MD('alpha'));
    assert.equal(content('.agents/skills'), MD('alpha'));
    assert.equal(fs.existsSync(path.join(ws, '.agent/skills/alpha')), false);
    assert.equal(run(['doctor']).healthy, true);
  });

  it('is refused by the commands that cannot put anything back', () => {
    run(['enable', 'alpha', '--agents', 'codex']);
    edit('.agents/skills');
    for (const args of [
      ['enable', 'alpha', '--agents', 'codex'],
      ['disable', 'alpha'],
      ['remove', 'alpha'],
      ['doctor', '--fix'],
      ['global', 'skill', 'alpha', 'off'],
    ]) {
      const { status, json } = exec([...args, '--modified', 'restore']);
      assert.equal(status, 1, args.join(' '));
      assert.equal(json.errors[0].code, 'USAGE_ERROR', args.join(' '));
    }
    assert.match(content('.agents/skills'), /edited/);
    assert.equal(run(['list']).canRestore, true);
  });
});

describe('global resolve --modified restore', () => {
  beforeEach(() => {
    run(['tags', 'alpha', 'all']);
    run(['global', 'set', 'all', 'on']);
  });

  it('restores the edited global copy and nothing else', () => {
    edit('.agents/skills', 'alpha', home);
    createSkillDir(path.join(home, '.codebuddy/skills'), 'mine', MD('mine', 'not managed'));
    // Our marker, but a folder the skill is not global in: not one of the copies in use.
    const stray = path.join(home, '.codex/skills/alpha');
    fs.cpSync(path.join(home, '.agents/skills/alpha'), stray, { recursive: true });

    const res = run(['global', 'resolve', 'alpha', '--modified', 'restore']);
    assert.equal(res.ok, true, JSON.stringify(res.errors));
    assert.equal(res.settled.length, 1);
    assert.equal(content('.agents/skills', 'alpha', home), MD('alpha'));
    assert.match(content('.codex/skills', 'alpha', home), /edited/);
    assert.match(content('.codebuddy/skills', 'mine', home), /not managed/);
    assert.equal(trash().length, 1);
    assert.equal(run(['list']).skills.find((s) => s.name === 'alpha').globalLinks['~/.agents/skills'].status, 'linked');
  });

  it('changes nothing when the new copy cannot be built', () => {
    edit('.agents/skills', 'alpha', home);
    const res = run(['global', 'resolve', 'alpha', '--modified', 'restore'], failing({ FAIL_DEST: '/.orca-skill-managed.json' }));
    assert.equal(res.ok, false);
    assert.deepEqual(res.settled, []);
    assert.match(content('.agents/skills', 'alpha', home), /edited/);
    assert.equal(trash().length, 0);
  });
});

describe("discover marks a Bot's own skills", () => {
  const rows = () => Object.fromEntries(run(['discover']).skills.map((r) => [r.name, r]));
  const own = (row) => row.sources.map((s) => s.botOwn === true);
  const select = (row, extra = {}) => JSON.stringify({ name: row.name, revision: row.revision, ...extra });

  it('a skill stored in <bot>/skills, also after the Bot edits it', () => {
    createSkillDir(botLayout(), 'note', MD('note'));
    assert.deepEqual(own(rows().note), [true]);
    edit('skills', 'note');
    assert.deepEqual(own(rows().note), [true]);
  });

  for (const [what, layout] of [
    ['has no bot.json', { json: null }],
    ['has a bot.json of something else', { json: { token: 'x' } }],
    ['has a broken bot.json', { json: '{' }],
    ['links only one of the two folders', { links: ['.claude'] }],
  ]) {
    it(`not in a project that ${what}`, () => {
      createSkillDir(botLayout(layout), 'note', MD('note'));
      assert.deepEqual(own(rows().note), [false]);
    });
  }

  it('not what a link in <bot>/skills leads to, nor what a global folder reaches', () => {
    const real = botLayout();
    const outside = createSkillDir(path.join(root, 'elsewhere'), 'linked', MD('linked'));
    linkDir(outside, path.join(real, 'linked'));
    createSkillDir(real, 'shared', MD('shared'));
    fs.mkdirSync(path.join(home, '.claude/skills'), { recursive: true });
    linkDir(path.join(real, 'shared'), path.join(home, '.claude/skills/shared'));
    createSkillDir(path.join(home, '.agents/skills'), 'global-only', MD('global-only'));
    const found = rows();
    for (const name of ['linked', 'shared', 'global-only']) assert.deepEqual(own(found[name]), [false], name);
  });

  it('ignoring a name that another folder has too leaves the Bot copy alone', () => {
    createSkillDir(botLayout(), 'note', MD('note'));
    createSkillDir(path.join(home, '.agents/skills'), 'note', MD('note', 'global'));
    createSkillDir(path.join(ws, 'skills'), 'solo', MD('solo'));
    const { note, solo } = rows();
    assert.deepEqual(note.sources.map((s) => [s.scope, s.botOwn === true]).sort(), [['global', false], ['workspace', true]]);

    assert.equal(run(['ignore-local', '--', select(note)]).ok, true);
    const after = rows().note;
    assert.equal(after.ignored, false);
    assert.deepEqual(after.sources.map((s) => [s.scope, s.ignored]).sort(), [['global', true], ['workspace', false]]);
    assert.equal(run(['ignore-local', '--', select(after, { undo: true })]).ok, true);
    assert.equal(rows().note.sources.some((s) => s.ignored), false);
    // Asked for by name, a Bot's own skill can still be ignored.
    assert.equal(run(['ignore-local', '--', select(solo)]).ok, true);
    assert.equal(rows().solo.ignored, true);
  });

  it('can be imported, and then counts as a managed copy that the Bot may edit', () => {
    createSkillDir(botLayout(), 'note', MD('note'));
    const imported = run(['import-local', '--', select(rows().note)]);
    assert.equal(imported.ok, true, JSON.stringify(imported.errors));
    edit('skills', 'note');
    assert.equal(rows().note, undefined, 'no longer offered');
    assert.equal(linksOf('note')['.claude/skills'].userModified, true);
    assert.equal(run(['enable', 'note', '--modified', 'restore']).ok, true);
    assert.equal(content('skills', 'note'), MD('note'));
  });
});

// What the panel sends when one click in a Bot switches the shared agents on together.
describe('turning the shared agents on over an Antigravity-only copy in a Bot', () => {
  const GROUP = 'claude,codex,antigravity';
  const second = () => fs.existsSync(skillMd('.agent/skills'));

  beforeEach(() => {
    botLayout();
    run(['enable', 'alpha', '--agents', 'antigravity']);
    assert.ok(second() && !fs.existsSync(skillMd('skills')), 'only Antigravity reads it');
  });

  it('installs into the shared folder and removes the unedited second copy', () => {
    assert.equal(run(['enable', 'alpha', '--agents', GROUP]).ok, true);
    assert.equal(content('skills'), MD('alpha'));
    assert.ok(!second());
  });

  it('leaves an edited second copy for the user to decide, then moves it to the trash', () => {
    edit('.agent/skills');
    const res = run(['enable', 'alpha', '--agents', GROUP]);
    assert.deepEqual(res.errors.map((e) => e.code), ['MIRROR_MODIFIED']);
    assert.deepEqual(res.results[0].agents, ['claude', 'antigravity', 'codex']);
    assert.equal(content('.agent/skills'), MD('alpha', 'edited'));
    assert.equal(content('skills'), MD('alpha'));

    assert.equal(run(['enable', 'alpha', '--agents', GROUP, '--modified', 'trash']).ok, true);
    assert.ok(!second());
    assert.equal(trash().length, 1);
    assert.equal(content('skills'), MD('alpha'));
  });
});
