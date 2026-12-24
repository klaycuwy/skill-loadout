import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  makeTempRoot,
  cleanupDir,
  createLibrarySkill,
  runCliProc,
  runCliJson,
  parseFramedOutput,
} from './helpers.mjs';
import { parseSkillFrontmatter } from '../orca-skill.mjs';

describe('orca-skill --frame protocol', () => {
  let root;
  let library;
  let workspace;

  beforeEach(() => {
    root = makeTempRoot('orca-frame-');
    library = path.join(root, 'library');
    workspace = path.join(root, 'workspace');
    fs.mkdirSync(library, { recursive: true });
    fs.mkdirSync(workspace, { recursive: true });
  });

  afterEach(() => {
    cleanupDir(root);
  });

  it('encodes exact JSON as base64 chunks <= 64 chars with BEGIN/END nonce and exit code', () => {
    createLibrarySkill(
      library,
      'framed-skill',
      '---\nname: Framed Skill\ndescription: A longer description with Unicode 中文 and emojis to test UTF-8 base64 round-trip cleanly\n---\n# Skill\n'
    );

    const nonce = 'nonce_a1b2c3d4e5f6';
    const jsonRes = runCliJson(['list', '--workspace', workspace], { library });
    const frameRes = runCliProc(['list', '--workspace', workspace, '--frame', nonce], { library });

    assert.equal(frameRes.status, 0);
    assert.equal(frameRes.stderr, '');

    const parsed = parseFramedOutput(frameRes.stdout, nonce);
    assert.equal(parsed.beginIdx, 0);
    assert.equal(parsed.endIdx, parsed.lines.length - 1);
    assert.equal(parsed.frameExitCode, 0);

    // Every single line (including BEGIN, base64 lines, END) must be <= 64 chars for this nonce
    for (const line of parsed.lines) {
      assert.ok(line.length <= 64, `line exceeded 64 chars (${line.length}): ${line}`);
    }
    assert.ok(parsed.b64Lines.length >= 2, 'payload should span multiple <=64-char base64 lines');

    // Decoded JSON must match --json output identically
    assert.deepEqual(parsed.json, jsonRes.json);

    // --gzip: same JSON, gzipped before base64, with fewer lines
    const gzRes = runCliProc(['list', '--workspace', workspace, '--frame', nonce, '--gzip'], { library });
    assert.equal(gzRes.status, 0);
    const gzLines = gzRes.stdout.trim().split('\n');
    assert.equal(gzLines[0], `ORCA-SKILL-BEGIN ${nonce}`);
    assert.equal(gzLines.at(-1), `ORCA-SKILL-END ${nonce} 0`);
    const body = Buffer.from(gzLines.slice(1, -1).join(''), 'base64');
    assert.deepEqual([body[0], body[1]], [0x1f, 0x8b]);
    assert.deepEqual(JSON.parse(zlib.gunzipSync(body).toString('utf8')), jsonRes.json);
  });

  it('frames errors cleanly on stdout with empty stderr and matching exit code', () => {
    const nonce = 'err_nonce_998877';

    // Not found error (exit 3)
    const nf = runCliProc(['enable', 'no-such-skill', '--workspace', workspace, '--frame', nonce], { library });
    assert.equal(nf.status, 3);
    assert.equal(nf.stderr, '');
    const parsedNf = parseFramedOutput(nf.stdout, nonce);
    assert.equal(parsedNf.frameExitCode, 3);
    assert.equal(parsedNf.json.ok, false);
    assert.equal(parsedNf.json.errors[0].code, 'SKILL_NOT_FOUND');
    for (const line of parsedNf.b64Lines) {
      assert.ok(line.length <= 64);
    }

    // Usage error (exit 1)
    const usage = runCliProc(['enable', '--workspace', workspace, '--frame', nonce], { library });
    assert.equal(usage.status, 1);
    assert.equal(usage.stderr, '');
    const parsedUsage = parseFramedOutput(usage.stdout, nonce);
    assert.equal(parsedUsage.frameExitCode, 1);
    assert.equal(parsedUsage.json.ok, false);
    assert.equal(parsedUsage.json.errors[0].code, 'USAGE_ERROR');
  });
});

describe('SKILL.md frontmatter parsing', () => {
  let root;
  let library;
  let workspace;

  beforeEach(() => {
    root = makeTempRoot('orca-fm-');
    library = path.join(root, 'library');
    workspace = path.join(root, 'workspace');
    fs.mkdirSync(library, { recursive: true });
    fs.mkdirSync(workspace, { recursive: true });
  });

  afterEach(() => {
    cleanupDir(root);
  });

  it('parses standard, quoted, multiline block, and CRLF/BOM frontmatter', () => {
    assert.deepEqual(
      parseSkillFrontmatter('---\nname: My Skill\ndescription: Simple desc # trailing comment\n---\n# Body\n'),
      { name: 'My Skill', description: 'Simple desc' }
    );

    assert.deepEqual(
      parseSkillFrontmatter('\uFEFF---\r\nname: "Quoted: Name"\r\ndescription: \'It\'\'s # not a comment\'\r\n---\r\n'),
      { name: 'Quoted: Name', description: "It's # not a comment" }
    );

    assert.deepEqual(
      parseSkillFrontmatter('---\nname: folded\ndescription: >-\n  First line\n  second line\n---\n'),
      { name: 'folded', description: 'First line second line' }
    );

    assert.deepEqual(
      parseSkillFrontmatter('---\nname: literal\ndescription: |\n  Line 1\n  Line 2\n---\n'),
      { name: 'literal', description: 'Line 1\nLine 2' }
    );
  });

  it('parses quoted values with a trailing comment or spanning several lines', () => {
    const fm = (body) => parseSkillFrontmatter(`---\n${body}\n---\n`);
    assert.deepEqual(fm('name: "b" # c\ndescription: \'it\'\'s # here\'   # note'), { name: 'b', description: "it's # here" });
    assert.deepEqual(fm('name: a\ndescription: "first line\n  second \\"line\\"\n\n  new paragraph" # c\nlicense: MIT'), {
      name: 'a',
      description: 'first line second "line"\nnew paragraph',
    });
    assert.deepEqual(fm("description: 'one\n  two''s\n  three'\nname: after"), { name: 'after', description: "one two's three" });
    assert.deepEqual(fm('description:\n  "on the next line"\nname: "\\u4e2d\\x41 \\\n  joined"'), {
      name: '\u4e2dA joined',
      description: 'on the next line',
    });
    // Not valid YAML: shown as written, and the following key is still read.
    assert.deepEqual(fm('description: "a" and "b"\nname: x'), { name: 'x', description: '"a" and "b"' });
    assert.deepEqual(fm('description: "never closed\nname: x'), { name: 'x', description: '"never closed' });
  });

  it('tolerates missing, empty, unclosed, or malformed frontmatter in list', () => {
    assert.deepEqual(parseSkillFrontmatter('# Just a markdown file\nNo frontmatter here.\n'), {
      name: null,
      description: '',
    });
    assert.deepEqual(parseSkillFrontmatter('---\nname: unclosed\nno closing delimiter'), {
      name: null,
      description: '',
    });
    assert.deepEqual(parseSkillFrontmatter('---\n:::invalid yaml\n\t\tbroken\n---\n'), {
      name: null,
      description: '',
    });

    createLibrarySkill(library, 'with-fm', '---\nname: Nice Skill\ndescription: Helpful tool\n---\n# Body\n');
    createLibrarySkill(library, 'no-fm', '# No Frontmatter\nJust plain markdown.\n');
    createLibrarySkill(library, 'bad-fm', '---\n:::\nbad: [unclosed\n---\n');

    const li = runCliJson(['list', '--workspace', workspace], { library });
    assert.equal(li.status, 0);
    assert.equal(li.json.ok, true);

    const byName = Object.fromEntries(li.json.skills.map((s) => [s.name, s]));
    assert.equal(byName['with-fm'].displayName, 'Nice Skill');
    assert.equal(byName['with-fm'].description, 'Helpful tool');
    assert.equal(byName['no-fm'].displayName, 'no-fm');
    assert.equal(byName['no-fm'].description, '');
    assert.equal(byName['bad-fm'].displayName, 'bad-fm');
    assert.equal(byName['bad-fm'].description, '');
  });
});
