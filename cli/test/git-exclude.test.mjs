import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  makeTempRoot,
  cleanupDir,
  createLibrarySkill,
  runCliJson,
  runGit,
  deleteEntry,
} from './helpers.mjs';

describe('orca-skill git info/exclude management', () => {
  let root;
  let library;

  beforeEach(() => {
    root = makeTempRoot('orca-git-');
    library = path.join(root, 'library');
    fs.mkdirSync(library, { recursive: true });
    createLibrarySkill(library, 'alpha', '---\nname: alpha\n---\n');
    createLibrarySkill(library, 'beta', '---\nname: beta\n---\n');
  });

  afterEach(() => {
    cleanupDir(root);
  });

  it('skips git exclude silently in a non-git directory', () => {
    const plainWs = path.join(root, 'plain-dir');
    fs.mkdirSync(plainWs, { recursive: true });

    const en = runCliJson(['enable', 'alpha', '--workspace', plainWs], { library });
    assert.equal(en.status, 0);
    assert.equal(en.json.gitExclude.updated, false);
    assert.equal(en.json.gitExclude.path, null);
    assert.equal(fs.existsSync(path.join(plainWs, '.gitignore')), false);
  });

  it('creates and updates managed block in .git/info/exclude, preserves user lines, and never modifies .gitignore', () => {
    const repo = path.join(root, 'my repo');
    fs.mkdirSync(repo, { recursive: true });
    runGit(repo, ['init']);

    const gitignorePath = path.join(repo, '.gitignore');
    fs.writeFileSync(gitignorePath, 'dist/\n*.log\n', 'utf8');

    const excludePath = path.join(repo, '.git', 'info', 'exclude');
    fs.writeFileSync(excludePath, '# user header\n*.local\n', 'utf8');

    // Enable alpha
    const en1 = runCliJson(['enable', 'alpha', '--workspace', repo], { library });
    assert.equal(en1.status, 0);
    assert.equal(en1.json.gitExclude.updated, true);

    const content1 = fs.readFileSync(excludePath, 'utf8');
    assert.ok(content1.includes('# user header\n*.local\n'));
    assert.ok(content1.includes('# >>> orca-skill (managed)\n'));
    assert.ok(content1.includes('/.orca-skills.json\n'));
    assert.ok(content1.includes('/.claude/skills/alpha\n'));
    assert.ok(content1.includes('/.agents/skills/alpha\n'));
    assert.ok(content1.includes('/.codebuddy/skills/alpha\n'));
    assert.ok(content1.includes('# <<< orca-skill (managed)\n'));

    // git status should NOT show .orca-skills.json or our symlinks as untracked
    const st1 = runGit(repo, ['status', '--porcelain']);
    assert.equal(st1, '?? .gitignore');

    // Add a user footer after managed block, then enable beta
    fs.appendFileSync(excludePath, '\n# user footer\nfoo.tmp\n', 'utf8');
    const en2 = runCliJson(['enable', 'beta', '--workspace', repo], { library });
    assert.equal(en2.status, 0);

    const content2 = fs.readFileSync(excludePath, 'utf8');
    assert.ok(content2.includes('# user header\n*.local\n'));
    assert.ok(content2.includes('# user footer\nfoo.tmp\n'));
    assert.ok(content2.includes('/.claude/skills/alpha\n'));
    assert.ok(content2.includes('/.claude/skills/beta\n'));
    // Exactly one managed block (no duplication)
    assert.equal(content2.split('# >>> orca-skill (managed)').length - 1, 1);

    // Disable alpha -> alpha entries removed, beta remains
    const dis = runCliJson(['disable', 'alpha', '--workspace', repo], { library });
    assert.equal(dis.status, 0);
    const content3 = fs.readFileSync(excludePath, 'utf8');
    assert.equal(content3.includes('/.claude/skills/alpha'), false);
    assert.ok(content3.includes('/.claude/skills/beta\n'));
    assert.ok(content3.includes('/.orca-skills.json\n'));

    // .gitignore must be completely untouched
    assert.equal(fs.readFileSync(gitignorePath, 'utf8'), 'dist/\n*.log\n');
  });

  it('works in a linked git worktree created with git worktree add', () => {
    const mainRepo = path.join(root, 'main-repo');
    fs.mkdirSync(mainRepo, { recursive: true });
    runGit(mainRepo, ['init']);
    fs.writeFileSync(path.join(mainRepo, 'README.md'), '# Repo\n', 'utf8');
    runGit(mainRepo, ['add', 'README.md']);
    runGit(mainRepo, ['commit', '-m', 'init']);

    const linkedWt = path.join(root, 'linked worktree');
    runGit(mainRepo, ['worktree', 'add', '-b', 'feat-wt', linkedWt]);

    // Verify linkedWt has a .git file (not directory)
    assert.equal(fs.lstatSync(path.join(linkedWt, '.git')).isFile(), true);

    const en = runCliJson(['enable', 'alpha', '--workspace', linkedWt], { library });
    assert.equal(en.status, 0);
    assert.equal(en.json.gitExclude.updated, true);

    const expectedExclude = fs.realpathSync(path.join(mainRepo, '.git', 'info', 'exclude'));
    assert.equal(fs.realpathSync(en.json.gitExclude.path), expectedExclude);

    const excludeContent = fs.readFileSync(expectedExclude, 'utf8');
    assert.ok(excludeContent.includes('# >>> orca-skill (managed)'));
    assert.ok(excludeContent.includes('/.orca-skills.json'));
    assert.ok(excludeContent.includes('/.claude/skills/alpha'));
    assert.ok(excludeContent.includes('# <<< orca-skill (managed)'));

    // git status inside linked worktree should be clean
    const wtStatus = runGit(linkedWt, ['status', '--porcelain']);
    assert.equal(wtStatus, '');

    // doctor --fix regenerates git exclude too
    deleteEntry(path.join(linkedWt, '.claude/skills/alpha'));
    const docFix = runCliJson(['doctor', '--fix', '--workspace', linkedWt], { library });
    assert.equal(docFix.status, 0);
    assert.equal(docFix.json.gitExclude.updated, true);
    assert.equal(runGit(linkedWt, ['status', '--porcelain']), '');

    // .gitignore never created
    assert.equal(fs.existsSync(path.join(linkedWt, '.gitignore')), false);
  });

  // Regression (v1.0.0 review A#2): worktrees share one info/exclude. Changing skills in one
  // worktree must not drop the entries another worktree still needs.
  it('keeps the entries of other linked worktrees that share the same info/exclude', () => {
    const mainRepo = path.join(root, 'main-repo');
    fs.mkdirSync(mainRepo, { recursive: true });
    runGit(mainRepo, ['init']);
    fs.writeFileSync(path.join(mainRepo, 'README.md'), '# Repo\n', 'utf8');
    runGit(mainRepo, ['add', 'README.md']);
    runGit(mainRepo, ['commit', '-m', 'init']);
    const otherWt = path.join(root, 'other worktree');
    runGit(mainRepo, ['worktree', 'add', '-b', 'other', otherWt]);

    assert.equal(runCliJson(['enable', 'alpha', '--workspace', mainRepo], { library }).status, 0);
    assert.equal(runCliJson(['enable', 'beta', '--workspace', otherWt], { library }).status, 0);
    assert.equal(runGit(mainRepo, ['status', '--porcelain', '-uall']), '');
    assert.equal(runGit(otherWt, ['status', '--porcelain', '-uall']), '');

    // Disabling everything in one worktree still leaves the other one clean.
    assert.equal(runCliJson(['disable', 'beta', '--workspace', otherWt], { library }).status, 0);
    assert.equal(runGit(mainRepo, ['status', '--porcelain', '-uall']), '');

    // Once no worktree has a skill enabled, its entries are dropped.
    assert.equal(runCliJson(['disable', 'alpha', '--workspace', mainRepo], { library }).status, 0);
    const exclude = fs.readFileSync(path.join(mainRepo, '.git', 'info', 'exclude'), 'utf8');
    assert.equal(exclude.includes('/.claude/skills/alpha'), false);
    assert.equal(exclude.includes('/.claude/skills/beta'), false);
  });

  it('does not add conflicted real directories to info/exclude and handles git subdirectories', () => {
    const repo = path.join(root, 'sub-repo');
    const subWs = path.join(repo, 'packages', 'app one');
    fs.mkdirSync(subWs, { recursive: true });
    runGit(repo, ['init']);

    // Create a real directory conflict in .codebuddy/skills/alpha
    const realConflict = path.join(subWs, '.codebuddy/skills/alpha');
    fs.mkdirSync(realConflict, { recursive: true });
    fs.writeFileSync(path.join(realConflict, 'note.txt'), 'local\n');

    const en = runCliJson(['enable', 'alpha', '--workspace', subWs], { library });
    assert.equal(en.status, 2);
    assert.equal(en.json.gitExclude.updated, true);

    const excludePath = path.join(repo, '.git', 'info', 'exclude');
    const content = fs.readFileSync(excludePath, 'utf8');
    assert.ok(content.includes('/packages/app one/.orca-skills.json\n'));
    assert.ok(content.includes('/packages/app one/.claude/skills/alpha\n'));
    assert.ok(content.includes('/packages/app one/.agents/skills/alpha\n'));
    assert.equal(content.includes('/packages/app one/.codebuddy/skills/alpha'), false);
  });
});
