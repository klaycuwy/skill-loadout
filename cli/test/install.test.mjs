import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseGithubUrl } from '../orca-skill.mjs';
import { makeTempRoot, cleanupDir, createSkillDir, runCliJson, runGit } from './helpers.mjs';

describe('parseGithubUrl', () => {
  it('accepts repository, tree and blob links', () => {
    assert.deepEqual(parseGithubUrl('https://github.com/acme/skills'), {
      owner: 'acme',
      repo: 'skills',
      ref: null,
      path: '',
      url: 'https://github.com/acme/skills',
    });
    assert.deepEqual(parseGithubUrl('github.com/acme/skills.git'), {
      owner: 'acme',
      repo: 'skills',
      ref: null,
      path: '',
      url: 'https://github.com/acme/skills',
    });
    assert.deepEqual(parseGithubUrl('https://github.com/acme/skills/tree/main/skills/pdf'), {
      owner: 'acme',
      repo: 'skills',
      ref: 'main',
      path: 'skills/pdf',
      url: 'https://github.com/acme/skills/tree/main/skills/pdf',
    });
    assert.equal(parseGithubUrl('https://github.com/acme/skills/blob/main/skills/pdf/SKILL.md').path, 'skills/pdf');
    assert.equal(parseGithubUrl('https://github.com/acme/skills/tree/v1').path, '');
  });

  it('rejects other hosts and unsafe paths', () => {
    for (const bad of [
      'https://gitlab.com/acme/skills',
      'https://github.com/acme',
      'https://github.com/acme/skills/issues/1',
      'https://github.com/acme/skills/tree/main/a%5Cb',
      // v1.0.0 review A#6: an encoded "/" must not smuggle ".." past the segment check.
      'https://github.com/acme/skills/tree/main/..%2F..%2Fprivate',
      'https://github.com/acme/skills/tree/main/a%2Fb',
      'https://github.com/acme/skills/tree/-x',
      'ftp://github.com/acme/skills',
      'not a url',
      '',
    ]) {
      assert.equal(parseGithubUrl(bad), null, bad);
    }
  });
});

describe('orca-skill install command', () => {
  let root;
  let library;
  let base;
  let env;

  /** Creates <base>/acme/<repo>.git from `files` and returns the commit hash. */
  function makeRepo(repo, files) {
    const work = path.join(root, 'work', repo);
    for (const [rel, content] of Object.entries(files)) {
      const full = path.join(work, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    }
    runGit(work, ['init', '-q', '-b', 'main']);
    // Store the bytes as given, whatever this machine's git would do to line endings.
    runGit(work, ['-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', 'add', '-A']);
    runGit(work, ['commit', '-q', '-m', 'init']);
    const bare = path.join(base, 'acme', `${repo}.git`);
    fs.mkdirSync(path.dirname(bare), { recursive: true });
    runGit(root, ['clone', '-q', '--bare', work, bare]);
    return runGit(work, ['rev-parse', 'HEAD']);
  }

  const skillMd = (name, desc) => `---\nname: ${name}\ndescription: ${desc}\n---\n# ${name}\n`;

  beforeEach(() => {
    root = makeTempRoot('orca-install-');
    library = path.join(root, 'library');
    base = path.join(root, 'github');
    env = { ORCA_SKILL_GITHUB_BASE: `file://${base}` };
  });

  afterEach(() => {
    cleanupDir(root);
  });

  it('lists the skills in a repository, then installs the chosen ones and records their source', () => {
    const commit = makeRepo('pack', {
      'README.md': '# pack\n',
      'skills/alpha/SKILL.md': skillMd('alpha', 'First skill'),
      'skills/alpha/scripts/run.sh': 'echo hi\n',
      'skills/beta/SKILL.md': skillMd('beta', 'Second skill'),
      'skills/beta/nested/SKILL.md': skillMd('beta-nested', 'not searched'),
      'other/gamma/SKILL.md': skillMd('gamma', 'Third'),
    });
    createSkillDir(path.join(library, 'skills'), 'beta', skillMd('beta', 'local'));

    const scan = runCliJson(['install', 'https://github.com/acme/pack'], { library, env });
    assert.equal(scan.status, 0, scan.stderr);
    assert.equal(scan.json.ok, true);
    assert.equal(scan.json.phase, 'scan');
    assert.equal(scan.json.source.commit, commit);
    assert.match(scan.json.token, /^[a-f0-9]{24}$/);
    assert.deepEqual(
      scan.json.candidates.map((c) => [c.name, c.path, c.exists, c.fileCount]),
      [
        ['gamma', 'other/gamma', false, 1],
        ['alpha', 'skills/alpha', false, 2],
        ['beta', 'skills/beta', true, 2],
      ]
    );
    assert.equal(scan.json.candidates[1].description, 'First skill');

    const inst = runCliJson(['install', '--from', scan.json.token, '--', 'alpha', 'gamma'], { library, env });
    assert.equal(inst.status, 0, inst.stderr);
    assert.equal(inst.json.ok, true);
    assert.deepEqual(
      inst.json.installed.map((i) => [i.name, i.replaced]),
      [
        ['alpha', false],
        ['gamma', false],
      ]
    );
    assert.equal(fs.readFileSync(path.join(library, 'skills/alpha/scripts/run.sh'), 'utf8'), 'echo hi\n');
    assert.ok(!fs.existsSync(path.join(library, 'skills/alpha/.git')));
    const meta = JSON.parse(fs.readFileSync(path.join(library, 'meta.json'), 'utf8'));
    assert.deepEqual(
      { ...meta.skills.alpha.source, installedAt: undefined },
      {
        type: 'github',
        repo: 'acme/pack',
        ref: null,
        path: 'skills/alpha',
        commit,
        url: 'https://github.com/acme/pack',
        installedAt: undefined,
      }
    );
    // list surfaces the recorded install source repo for installed skills and omits it for local ones.
    const listed = runCliJson(['list'], { workspace: root, library, env });
    assert.equal(listed.status, 0, listed.stderr);
    const listedAlpha = listed.json.skills.find((s) => s.name === 'alpha');
    const listedBeta = listed.json.skills.find((s) => s.name === 'beta');
    assert.deepEqual(listedAlpha.source, { type: 'github', repo: 'acme/pack' });
    assert.equal(listedBeta.source, undefined);
    // The download is removed once used.
    assert.deepEqual(fs.readdirSync(path.join(library, '.downloads')), []);
    const again = runCliJson(['install', '--from', scan.json.token, '--', 'alpha'], { library, env });
    assert.equal(again.json.errors[0].code, 'DOWNLOAD_EXPIRED');
  });

  // Git for Windows writes CRLF by default, which breaks shell scripts. The settings below are the
  // worst case, given as the user's own configuration, on every system.
  for (const [kind, attributes, eol] of [
    ['no .gitattributes', null, '\n'],
    ['text=auto', '* text=auto\n', '\n'],
    ['an explicit eol=crlf', '*.sh text eol=crlf\n', '\r\n'],
  ]) {
    it(`installs files as the repository stores them, whatever git is set to: ${kind}`, () => {
      const commit = makeRepo('eol', {
        ...(attributes ? { '.gitattributes': attributes } : {}),
        'skills/a/SKILL.md': skillMd('a', 'x'),
        'skills/a/run.sh': '#!/bin/sh\necho hi\n',
        // Stored with CRLF on purpose: must not be "repaired" either.
        ...(attributes ? {} : { 'skills/a/dos.bat': 'echo hi\r\n' }),
      });
      const config = path.join(root, 'user.gitconfig');
      fs.writeFileSync(config, '[core]\n\tautocrlf = true\n\teol = crlf\n');
      const userEnv = { ...env, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_COUNT: '0' };

      // Without this the test could pass just because git ignored the settings.
      const plain = path.join(root, 'plain');
      execFileSync('git', ['clone', '-q', path.join(base, 'acme/eol.git'), plain], { env: { ...process.env, ...userEnv } });
      assert.equal(fs.readFileSync(path.join(plain, 'skills/a/run.sh'), 'utf8'), '#!/bin/sh\r\necho hi\r\n');

      // The three ways to download: default branch, a folder of a branch, a commit.
      for (const suffix of ['', '/tree/main/skills', `/tree/${commit}`]) {
        const scan = runCliJson(['install', `https://github.com/acme/eol${suffix}`], { library, env: userEnv });
        assert.equal(scan.status, 0, JSON.stringify(scan.json.errors));
        const inst = runCliJson(['install', '--from', scan.json.token, '--replace', '--', 'a'], { library, env: userEnv });
        assert.equal(inst.status, 0, JSON.stringify(inst.json.errors));
        const read = (name) => fs.readFileSync(path.join(library, 'skills/a', name), 'utf8');
        assert.equal(read('run.sh'), `#!/bin/sh${eol}echo hi${eol}`, suffix);
        assert.equal(read('SKILL.md'), skillMd('a', 'x'), suffix);
        if (!attributes) assert.equal(read('dos.bat'), 'echo hi\r\n', suffix);
      }
    });
  }

  it('lists the skills below a root skill and never installs .git', () => {
    const files = {
      'SKILL.md': skillMd('pack-root', 'Root'),
      'skills/one/SKILL.md': skillMd('one', '1'),
      'skills/two/SKILL.md': skillMd('two', '2'),
      'skills/two/inner/SKILL.md': skillMd('inner', 'not searched'),
    };
    makeRepo('rooted', files);
    const scan = runCliJson(['install', 'https://github.com/acme/rooted'], { library, env });
    assert.deepEqual(
      scan.json.candidates.map((c) => [c.name, c.path, c.fileCount, c.problem]),
      [
        // The root skill is its whole folder, so the nested ones count as its files.
        ['pack-root', '', 4, null],
        ['one', 'skills/one', 1, null],
        ['two', 'skills/two', 2, null],
      ]
    );
    const total = Object.values(files).reduce((n, text) => n + Buffer.byteLength(text), 0);
    assert.equal(scan.json.candidates[0].totalBytes, total);

    const inst = runCliJson(['install', '--from', scan.json.token, '--', 'pack-root', 'one'], { library, env });
    assert.equal(inst.status, 0, JSON.stringify(inst.json.errors));
    const lib = path.join(library, 'skills');
    assert.deepEqual(fs.readdirSync(lib).sort(), ['one', 'pack-root']);
    assert.equal(fs.existsSync(path.join(lib, 'pack-root/.git')), false);
    assert.ok(fs.existsSync(path.join(lib, 'pack-root/skills/two/SKILL.md')), 'nested skills stay as plain files');
    // Only what is directly under skills/ is a library skill.
    assert.deepEqual(runCliJson(['list'], { library }).json.skills.map((s) => s.name), ['one', 'pack-root']);

    const ws = path.join(root, 'ws');
    fs.mkdirSync(ws);
    assert.equal(runCliJson(['enable', 'pack-root', '--workspace', ws], { library }).status, 0);
    assert.equal(fs.existsSync(path.join(ws, '.agents/skills/pack-root/.git')), false);
  });

  it('finds a branch whose name contains slashes, or says that none matches', () => {
    makeRepo('slash', { 'skills/a/SKILL.md': skillMd('a', 'main') });
    const work = path.join(root, 'work/slash');
    runGit(work, ['checkout', '-q', '-b', 'feature/x']);
    fs.writeFileSync(path.join(work, 'skills/a/SKILL.md'), skillMd('a', 'feature'));
    runGit(work, ['commit', '-qam', 'x']);
    runGit(work, ['tag', 'rel/v1/final']);
    runGit(work, ['push', '-q', path.join(base, 'acme/slash.git'), 'feature/x', 'rel/v1/final']);
    for (const [url, ref, p] of [
      ['tree/feature/x', 'feature/x', ''],
      ['tree/feature/x/skills/a', 'feature/x', 'skills/a'],
      ['blob/feature/x/skills/a/SKILL.md', 'feature/x', 'skills/a'],
      ['tree/rel/v1/final/skills', 'rel/v1/final', 'skills'],
    ]) {
      const res = runCliJson(['install', `https://github.com/acme/slash/${url}`], { library, env });
      assert.equal(res.status, 0, `${url}: ${JSON.stringify(res.json.errors)}`);
      assert.deepEqual([res.json.source.ref, res.json.source.path], [ref, p]);
      assert.equal(res.json.candidates[0].description, 'feature');
    }
    const none = runCliJson(['install', 'https://github.com/acme/slash/tree/feature/y/skills'], { library, env });
    assert.equal(none.json.errors[0].code, 'REF_NOT_FOUND');
    assert.match(none.json.errors[0].message, /No branch or tag .* "feature\/y\/skills"/);
  });

  it('refuses an existing skill unless --replace, and keeps its tags when replacing', () => {
    makeRepo('one', { 'SKILL.md': skillMd('solo', 'from github') });
    createSkillDir(path.join(library, 'skills'), 'solo', skillMd('solo', 'local'));
    fs.writeFileSync(
      path.join(library, 'meta.json'),
      JSON.stringify({ version: 1, skills: { solo: { tags: ['docs'] } } })
    );

    const scan = runCliJson(['install', 'github.com/acme/one'], { library, env });
    assert.deepEqual(
      scan.json.candidates.map((c) => [c.name, c.path, c.exists]),
      [['solo', '', true]]
    );
    const refused = runCliJson(['install', '--from', scan.json.token, '--', 'solo'], { library, env });
    assert.equal(refused.status, 4);
    assert.equal(refused.json.failed[0].error.code, 'SKILL_ALREADY_EXISTS');

    const scan2 = runCliJson(['install', 'github.com/acme/one'], { library, env });
    const replaced = runCliJson(['install', '--from', scan2.json.token, '--replace', '--', 'solo'], { library, env });
    assert.equal(replaced.status, 0, replaced.stderr);
    assert.equal(replaced.json.installed[0].replaced, true);
    assert.match(fs.readFileSync(path.join(library, 'skills/solo/SKILL.md'), 'utf8'), /from github/);
    const meta = JSON.parse(fs.readFileSync(path.join(library, 'meta.json'), 'utf8'));
    assert.deepEqual(meta.skills.solo.tags, ['docs']);
    assert.equal(meta.skills.solo.source.repo, 'acme/one');
  });

  it('reinstalling over a skill that is turned off globally keeps it off', () => {
    makeRepo('one', { 'SKILL.md': skillMd('solo', 'from github') });
    const home = path.join(root, 'home');
    fs.mkdirSync(home);
    const run = (args) => runCliJson(args, { library, home, env }).json;
    const install = (...flags) => {
      const scan = run(['install', 'github.com/acme/one']);
      assert.equal(run(['install', '--from', scan.token, ...flags, '--', 'solo']).ok, true);
    };
    install();
    run(['tags', 'solo', 'docs']);
    run(['global', 'set', 'docs', 'on']);
    assert.equal(run(['global', 'skill', 'solo', 'off']).ok, true);
    install('--replace');
    const listed = run(['list']).skills.find((s) => s.name === 'solo');
    assert.equal(listed.globalOff, true);
    assert.equal(run(['global', 'sync']).linked.length, 0);
    assert.equal(fs.existsSync(path.join(home, '.claude/skills/solo')), false);
  });

  it('rebuilds mirrors of a replaced skill in workspaces that enable it', () => {
    makeRepo('mir', { 'skills/m/SKILL.md': skillMd('m', 'new') });
    createSkillDir(path.join(library, 'skills'), 'm', skillMd('m', 'old'));
    const ws = path.join(root, 'ws');
    fs.mkdirSync(ws);
    const en = runCliJson(['enable', 'm', '--agents', 'codex', '--workspace', ws], { library });
    assert.equal(en.status, 0, en.stderr);

    const scan = runCliJson(['install', 'https://github.com/acme/mir/tree/main/skills/m'], { library, env });
    assert.deepEqual(scan.json.candidates.map((c) => c.path), ['skills/m']);
    const inst = runCliJson(['install', '--from', scan.json.token, '--replace', '--', 'm'], { library, env });
    assert.equal(inst.status, 0, JSON.stringify(inst.json.errors));
    assert.match(fs.readFileSync(path.join(ws, '.agents/skills/m/SKILL.md'), 'utf8'), /description: new/);
    const list = runCliJson(['list', '--workspace', ws], { library });
    assert.equal(list.json.skills.find((s) => s.name === 'm').links['.agents/skills'].status, 'linked');
  });

  it('reports bad links, missing repositories, branches and folders', () => {
    makeRepo('r', { 'a/SKILL.md': skillMd('a', 'x') });
    const cases = [
      ['https://gitlab.com/acme/r', 1, 'INVALID_URL'],
      ['https://github.com/acme/missing', 4, null],
      ['https://github.com/acme/r/tree/nope', 4, 'REF_NOT_FOUND'],
      ['https://github.com/acme/r/tree/main/zzz', 3, 'PATH_NOT_FOUND'],
    ];
    for (const [url, status, code] of cases) {
      const res = runCliJson(['install', url], { library, env });
      assert.equal(res.status, status, url);
      assert.equal(res.json.ok, false, url);
      if (code) assert.equal(res.json.errors[0].code, code, url);
    }
    // A repository with no SKILL.md is not an error: nothing is listed.
    makeRepo('empty', { 'README.md': 'x' });
    const empty = runCliJson(['install', 'https://github.com/acme/empty'], { library, env });
    assert.equal(empty.json.ok, true);
    assert.deepEqual(empty.json.candidates, []);
    assert.equal(empty.json.token, null);
  });

  it('validates install usage', () => {
    assert.equal(runCliJson(['install'], { library, env }).status, 1);
    assert.equal(runCliJson(['install', '--replace', 'https://github.com/a/b'], { library, env }).status, 1);
    assert.equal(runCliJson(['install', '--from', 'bad', '--', 'x'], { library, env }).json.errors[0].code, 'USAGE_ERROR');
    assert.equal(runCliJson(['list', '--from', 'x'], { library, env }).status, 1);
  });
});
