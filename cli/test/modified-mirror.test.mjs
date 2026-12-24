// 第 2 条：用户改过的镜像要有明确去处（回收站 / 项目私有），默认什么都不丢。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeTempRoot, cleanupDir, createLibrarySkill, runCliJson, runGit } from './helpers.mjs';

const EDIT = '---\nname: a\n---\nmine\n';
function setup(t, names = ['ws1']) {
  const root = makeTempRoot('orca-mod-');
  t.after(() => cleanupDir(root));
  const library = path.join(root, 'lib');
  const home = path.join(root, 'home');
  fs.mkdirSync(home, { recursive: true });
  createLibrarySkill(library, 'a', '---\nname: a\n---\nv1\n');
  const ws = names.map((n) => {
    const p = path.join(root, n);
    fs.mkdirSync(p);
    return p;
  });
  const cli = (args, w = ws[0]) => runCliJson([args[0], '--workspace', w, ...args.slice(1)], { library, home });
  return { root, library, home, ws, cli };
}
const mirror = (ws) => path.join(ws, '.agents/skills/a');
const edit = (dir) => {
  fs.writeFileSync(path.join(dir, 'x.new'), EDIT);
  fs.renameSync(path.join(dir, 'x.new'), path.join(dir, 'SKILL.md'));
};
const record = (ws) => JSON.parse(fs.readFileSync(path.join(ws, '.orca-skills.json'), 'utf8')).enabled;
const exists = (p) => fs.existsSync(p);

test('disable without a choice changes nothing and keeps the record', (t) => {
  const { ws: [ws], cli } = setup(t);
  cli(['enable', 'a']);
  edit(mirror(ws));
  const res = cli(['disable', 'a']);
  assert.equal(res.status, 2);
  assert.equal(res.json.errors[0].code, 'MIRROR_MODIFIED');
  assert.equal(res.json.results[0].enabled, true);
  assert.equal(res.json.results[0].links['.agents/skills'].userModified, true);
  assert.deepEqual(record(ws).a, ['claude', 'antigravity', 'codebuddy', 'codex']);
  assert.ok(exists(path.join(ws, '.claude/skills/a')), 'the other links stay too');
  assert.equal(fs.readFileSync(path.join(mirror(ws), 'SKILL.md'), 'utf8'), EDIT);
});

test('disable --modified trash turns it off and the edited copy can be restored', (t) => {
  const { ws: [ws], cli, library } = setup(t);
  cli(['tags', 'a', 'docs']);
  cli(['enable', 'a']);
  edit(mirror(ws));
  const res = cli(['disable', 'a', '--modified', 'trash']);
  assert.equal(res.status, 0, JSON.stringify(res.json.errors));
  assert.equal(res.json.results[0].links['.agents/skills'].action, 'trashed');
  assert.deepEqual(record(ws), {});
  assert.equal(exists(mirror(ws)), false);

  const [item] = cli(['trash', 'list']).json.items;
  assert.equal(item.name, 'a');
  assert.equal(item.reason, 'modified-mirror');
  assert.equal(exists(path.join(library, '.trash', item.id, '.orca-skill-managed.json')), false);
  const back = cli(['trash', 'restore', '--replace', item.id]);
  assert.equal(back.status, 0, JSON.stringify(back.json.errors));
  assert.equal(fs.readFileSync(path.join(library, 'skills/a/SKILL.md'), 'utf8'), EDIT);
  assert.deepEqual(back.json.tags, ['docs']);
});

test('disable --modified keep leaves a private folder that no longer blocks remove', (t) => {
  const { ws: [ws], cli } = setup(t);
  runGit(ws, ['init', '-q']);
  cli(['enable', 'a']);
  edit(mirror(ws));
  const res = cli(['disable', 'a', '--modified', 'keep']);
  assert.equal(res.status, 0, JSON.stringify(res.json.errors));
  assert.equal(res.json.results[0].links['.agents/skills'].action, 'kept');
  assert.equal(exists(path.join(mirror(ws), '.orca-skill-managed.json')), false);
  assert.equal(fs.readFileSync(path.join(mirror(ws), 'SKILL.md'), 'utf8'), EDIT);
  // It belongs to the project now, so git shows it again.
  assert.match(runGit(ws, ['status', '--porcelain', '-uall']), /\.agents\/skills\/a\/SKILL\.md/);
  assert.equal(cli(['remove', 'a']).status, 0);
  assert.equal(fs.readFileSync(path.join(mirror(ws), 'SKILL.md'), 'utf8'), EDIT);
});

test('a deleted SKILL.md is a modification too, and the rest is still recoverable from the trash', (t) => {
  const { ws: [ws], cli, library } = setup(t);
  cli(['enable', 'a']);
  fs.unlinkSync(path.join(mirror(ws), 'SKILL.md'));
  fs.writeFileSync(path.join(mirror(ws), 'notes.md'), 'keep me\n');
  assert.equal(cli(['disable', 'a', '--modified', 'trash']).status, 0);
  const [item] = cli(['trash', 'list']).json.items;
  assert.equal(fs.readFileSync(path.join(library, '.trash', item.id, 'notes.md'), 'utf8'), 'keep me\n');
  const back = cli(['trash', 'restore', '--replace', item.id]);
  assert.equal(back.json.errors[0].code, 'TRASH_NO_SKILL_MD');
  assert.ok(exists(path.join(library, 'skills/a/SKILL.md')), 'the library copy is untouched');
});

test('enable with fewer agents asks for the choice before touching the folder it would drop', (t) => {
  const { ws: [ws], cli } = setup(t);
  cli(['enable', 'a']);
  edit(mirror(ws));
  const refused = cli(['enable', 'a', '--agents', 'claude']);
  assert.equal(refused.json.errors[0].code, 'MIRROR_MODIFIED');
  assert.equal(record(ws).a.length, 4);
  assert.ok(exists(path.join(ws, '.codebuddy/skills/a')));
  const done = cli(['enable', 'a', '--agents', 'claude', '--modified', 'trash']);
  assert.equal(done.status, 0, JSON.stringify(done.json.errors));
  assert.deepEqual(record(ws).a, ['claude']);
  assert.equal(exists(mirror(ws)), false);
});

for (const choice of ['trash', 'keep']) {
  test(`remove --modified ${choice} also settles other workspaces and the global folders`, (t) => {
    const { ws: [ws1, ws2], cli, home, library } = setup(t, ['ws1', 'ws2']);
    cli(['enable', 'a'], ws1);
    cli(['enable', 'a'], ws2);
    edit(mirror(ws2));
    // A leftover global copy that was edited while its category was global.
    cli(['tags', 'a', 'core']);
    fs.mkdirSync(path.join(home, '.agents/skills'), { recursive: true });
    fs.cpSync(mirror(ws1), path.join(home, '.agents/skills/a'), { recursive: true });
    edit(path.join(home, '.agents/skills/a'));

    const dry = cli(['remove', '--dry-run', 'a'], ws1);
    assert.equal(dry.json.errors[0].code, 'REMOVE_BLOCKED');
    assert.deepEqual(dry.json.modified.map((m) => m.scope), ['workspace', 'global']);
    assert.equal(dry.json.modified[0].workspace, fs.realpathSync(ws2));
    assert.equal(cli(['remove', 'a'], ws1).json.errors[0].code, 'REMOVE_BLOCKED');
    assert.ok(exists(path.join(library, 'skills/a')));

    const preview = cli(['remove', '--dry-run', '--modified', choice, 'a'], ws1);
    assert.equal(preview.status, 0);
    assert.equal(fs.readFileSync(path.join(mirror(ws2), 'SKILL.md'), 'utf8'), EDIT);

    const res = cli(['remove', '--modified', choice, 'a'], ws1);
    assert.equal(res.status, 0, JSON.stringify(res.json.errors));
    assert.equal(exists(path.join(library, 'skills/a')), false);
    for (const dir of [mirror(ws2), path.join(home, '.agents/skills/a')]) assert.equal(exists(dir), choice === 'keep');
    const mods = cli(['trash', 'list'], ws1).json.items.filter((i) => i.reason === 'modified-mirror');
    assert.equal(mods.length, choice === 'trash' ? 2 : 0);
    assert.deepEqual(record(ws2), {});
  });
}

test('doctor names the command, and doctor --fix --modified settles leftovers', (t) => {
  const { ws: [ws], cli } = setup(t);
  cli(['enable', 'a']);
  edit(mirror(ws));
  // v1.2.1 left exactly this behind: the folder is there, the record is empty.
  fs.writeFileSync(path.join(ws, '.orca-skills.json'), '{"version":2,"enabled":{}}\n');
  const issue = cli(['doctor', '--fix']).json.issues.find((i) => i.target === '.agents/skills');
  assert.equal(issue.userModified, true);
  assert.match(issue.message, /--modified trash\|keep/);
  assert.ok(exists(mirror(ws)), 'plain --fix never discards an edit');
  const fix = cli(['doctor', '--fix', '--modified', 'trash']);
  assert.equal(fix.status, 0, JSON.stringify(fix.json.errors));
  assert.ok(fix.json.fixed.some((f) => f.action === 'trashed_modified'));
  assert.equal(exists(mirror(ws)), false);
});

test('making a skill global keeps an edited project copy recorded instead of orphaning it', (t) => {
  const { ws: [ws], cli } = setup(t);
  cli(['enable', 'a']);
  edit(mirror(ws));
  cli(['tags', 'a', 'core']);
  cli(['global', 'set', 'core', 'on']);
  assert.ok(record(ws).a, 'still recorded: its files are still there');
  assert.equal(cli(['disable', 'a', '--modified', 'trash']).status, 0);
  assert.deepEqual(record(ws), {});
});

test('global resolve settles an edited global copy of one skill', (t) => {
  const { cli, home } = setup(t);
  cli(['tags', 'a', 'core']);
  cli(['global', 'set', 'core', 'on']);
  const dir = path.join(home, '.agents/skills/a');
  edit(dir);
  assert.equal(cli(['global', 'resolve', 'a']).status, 1);
  const res = cli(['global', 'resolve', 'a', '--modified', 'trash']);
  assert.equal(res.status, 0, JSON.stringify(res.json.errors));
  // Still global: the library version takes its place again.
  assert.match(fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'), /v1/);
  assert.equal(cli(['trash', 'list']).json.items.length, 1);
});

test('--modified is validated', (t) => {
  const { cli } = setup(t);
  assert.equal(cli(['disable', 'a', '--modified', 'maybe']).status, 1);
  assert.equal(cli(['tags', 'a', '--modified', 'trash']).status, 1);
  assert.equal(cli(['doctor', '--modified', 'trash']).status, 1);
});
