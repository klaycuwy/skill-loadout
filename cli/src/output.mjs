import zlib from 'node:zlib';
import {
  ALL_AGENT_IDS,
  ALL_GLOBAL_TARGETS,
  CLI_VERSION,
  EXIT_CODES,
  GLOBAL_TARGETS,
  TARGETS,
} from './constants.mjs';
import { LOCAL_COMMANDS } from './commands/local.mjs';
import { runCli } from './main.mjs';

// ---------------------------------------------------------------------------
// Output formatting (human / --json / --frame)
// ---------------------------------------------------------------------------

export function formatUsageText() {
  const targetList = TARGETS.map((t) => `${t.dir} [${t.mode}] (${t.agents.join(', ')})`).join(', ');
  const globalList = GLOBAL_TARGETS.map((t) => `${t.key} [${t.mode}] (${t.agents.join(', ')})`).join(', ');
  return [
    `orca-skill ${CLI_VERSION} — manage workspace & global skill links/mirrors across AI agents`,
    '',
    'Usage:',
    '  orca-skill [global-options] <command> [args]',
    '',
    'Commands:',
    '  list                                          List library skills, workspace & global status',
    '  discover                                      Show local skills and source revisions',
    '  import-local -- <choice-json...>              Adopt selected local skills',
    '  ignore-local -- <choice-json...>              Ignore or unignore selected local skills',
    '  clear-global -- <choice-json...>              Remove imported global targets',
    '  enable <name...> [--agents <a,b,...>]         Enable skill(s) for exact agent set (default: all)',
    '  disable <name...> [--modified trash|keep]     Disable skill(s) in the workspace',
    '  global                                        Show global categories and global skill links',
    '  global set <category> on|off                  Toggle a global category and sync',
    '  global sync                                   Reconcile global dirs and clean workspaces',
    '  global resolve <name> --modified trash|keep   Settle edited global copies of a skill',
    '  global skill <name> off|on                    Turn one skill of a global category off, or back on',
    '  import <path> [--name <n>] [--replace]        Import a skill folder into the library',
    '  install <github-url>                          Download a GitHub repo/folder and list the skills in it',
    '  install --from <token> [--replace] -- <name...>  Install skills listed by the previous step',
    '  doctor [--fix [--modified trash|keep]]        Check (and optionally fix) workspace & global links',
    '  tags <name> [--] [tag...]                     Set (or clear) tags for a library skill (auto-syncs global)',
    '  remove <name> [--dry-run] [--modified trash|keep]  Disable across workspaces & global dirs and trash skill',
    '  trash [list]                                  List skills currently in the library recycle bin',
    '  trash restore [--replace] <id>                Restore a skill (and its tags) from the recycle bin',
    '  trash delete <id>                             Permanently delete a skill from the recycle bin',
    '  trash empty                                   Permanently delete all skills from the recycle bin',
    '  resync [--stale] [name...]                    Rebuild mirrors in registered workspaces & global dirs',
    '',
    'Global options:',
    '  --workspace <path>                            Target workspace directory (default: cwd)',
    '  --library <path>                              Override ORCA_SKILL_LIBRARY (~/.orca-skill-library)',
    '  --modified trash|keep                         For copies you edited: move to the trash, or leave them',
    '                                                to the project (enable, disable, remove, doctor --fix)',
    '  --json                                        Output single JSON document on stdout',
    '  --frame <nonce>                               Output base64-framed JSON (<=64 char lines)',
    '  --gzip                                        With --frame: gzip the JSON before base64 (about 6x fewer lines)',
    '  -h, --help                                    Show this help message',
    '  -v, --version                                 Show version',
    '',
    `Agents:         ${ALL_AGENT_IDS.join(', ')}`,
    `Project dirs:   ${targetList}`,
    `Global dirs:    ${globalList}`,
    'Exit codes: 0 ok, 1 usage error, 2 partial/conflicts, 3 not found, 4 other failure',
  ].join('\n');
}

function formatHuman(payload) {
  const lines = [];
  const cmd = payload.command;

  if (cmd === 'discover') {
    for (const row of payload.skills || []) {
      lines.push(`${row.name} ${row.revision} ${row.blocked || (row.ignored ? 'ignored' : '')}`);
      for (const source of row.sources) lines.push('  ' + source.path);
    }
  } else if (LOCAL_COMMANDS.includes(cmd)) {
    for (const r of payload.results || []) lines.push(`${r.name}: ${r.ok ? 'ok' : 'failed'}`);
  } else if (cmd === 'list') {
    lines.push(`Workspace: ${payload.workspace}`);
    lines.push(`Library:   ${payload.library}`);
    if (payload.globalCategories && payload.globalCategories.length > 0) {
      lines.push(`Global:    ${payload.globalCategories.join(', ')}`);
    }
    if (payload.skills.length === 0) {
      lines.push('No skills in library.');
    } else {
      for (const s of payload.skills) {
        const mark = s.global || s.globalTargets?.length ? '[glb]' : s.enabled ? '[on] ' : '[off]';
        const linkSummary = TARGETS.map((t) => `${t.id}:${s.links[t.dir].status}`).join(' ');
        const tagSummary = s.tags && s.tags.length > 0 ? ` [${s.tags.join(', ')}]` : '';
        const desc = s.description ? ` — ${s.description}` : '';
        lines.push(`${mark} ${s.name} (${linkSummary})${tagSummary}${desc}`);
      }
    }
    if (payload.missingFromLibrary && payload.missingFromLibrary.length > 0) {
      lines.push('');
      lines.push('Enabled in record but missing from library:');
      for (const m of payload.missingFromLibrary) {
        const linkSummary = TARGETS.map((t) => `${t.id}:${m.links[t.dir].status}`).join(' ');
        lines.push(`  ! ${m.name} (${linkSummary})`);
      }
    }
  } else if (cmd === 'enable' || cmd === 'disable') {
    for (const r of payload.results || []) {
      const linkSummary = TARGETS.map((t) => {
        const l = r.links[t.dir];
        return l ? `${t.id}:${l.action || l.status}` : `${t.id}:-`;
      }).join(' ');
      const state = r.ok ? 'ok' : 'partial/error';
      lines.push(`${cmd} ${r.name}: ${state} (${linkSummary})`);
    }
  } else if (cmd === 'global') {
    const cats = payload.globalCategories && payload.globalCategories.length > 0
      ? payload.globalCategories.join(', ')
      : '(none)';
    if (payload.action === 'status') {
      lines.push(`Global categories: ${cats}`);
      if (!payload.skills || payload.skills.length === 0) {
        lines.push('No global skills.');
      } else {
        for (const s of payload.skills) {
          const linkSummary = ALL_GLOBAL_TARGETS.filter((t) => s.links[t.key]).map((t) => `${t.id}:${s.links[t.key].status}`).join(' ');
          const tagSummary = s.tags && s.tags.length > 0 ? ` [${s.tags.join(', ')}]` : '';
          lines.push(`  * ${s.name} (${linkSummary})${tagSummary}`);
        }
      }
      if (payload.conflicts && payload.conflicts.length > 0) {
        lines.push(`Conflicts (${payload.conflicts.length}):`);
        for (const c of payload.conflicts) {
          lines.push(`  - ${c.name} at ${c.dir} (${c.detail || 'conflict'})`);
        }
      }
    } else if (payload.action === 'resolve') {
      for (const s of payload.settled || []) lines.push(`${s.action}: ${s.path}`);
    } else {
      for (const s of payload.settled || []) lines.push(`${s.action}: ${s.path}`);
      const header =
        payload.action === 'set' && payload.category !== undefined
          ? `global set "${payload.category}" ${payload.enabled ? 'on' : 'off'}`
          : payload.action === 'skill'
            ? `global skill "${payload.name}" ${payload.off ? 'off' : 'on'}`
            : 'global sync';
      lines.push(
        `${header}: categories=[${cats}] linked=${(payload.linked || []).length} removed=${(payload.removed || []).length} conflicts=${(payload.conflicts || []).length} workspacesCleaned=${(payload.workspacesCleaned || []).length}`
      );
    }
  } else if (cmd === 'import') {
    if (payload.ok) {
      const replacedMsg = payload.replaced ? ` (previous copy moved to ${payload.trashedPath})` : '';
      lines.push(
        `Imported "${payload.name}" -> ${payload.destination} (${payload.fileCount} files, ${payload.totalBytes} bytes)${replacedMsg}`
      );
    }
  } else if (cmd === 'install') {
    if (payload.phase === 'scan' && payload.ok) {
      const src = payload.source;
      lines.push(`Source: ${src.url} @ ${String(src.commit).slice(0, 12)}`);
      if (payload.candidates.length === 0) {
        lines.push('No SKILL.md found.');
      } else {
        for (const c of payload.candidates) {
          const flag = c.problem ? ` [${c.problem.code}]` : c.exists ? ' [exists]' : '';
          lines.push(`  - ${c.name}${flag}  ${c.path || '.'}  (${c.fileCount} files)`);
        }
        lines.push(`Install with: orca-skill install --from ${payload.token} -- <name...>`);
      }
    } else if (payload.phase === 'install') {
      for (const item of payload.installed || []) {
        lines.push(`Installed "${item.name}"${item.replaced ? ' (replaced; previous copy in .trash)' : ''}`);
      }
    }
  } else if (cmd === 'doctor') {
    if (payload.fixed && payload.fixed.length > 0) {
      lines.push(`Fixed (${payload.fixed.length}):`);
      for (const f of payload.fixed) {
        lines.push(`  - ${f.action}: ${f.path}`);
      }
    }
    if (payload.issues && payload.issues.length > 0) {
      lines.push(`Issues (${payload.issues.length}):`);
      for (const iss of payload.issues) {
        lines.push(`  - [${iss.type}] ${iss.message}`);
      }
    } else if (payload.ok) {
      lines.push('Doctor: all checks passed.');
    }
  } else if (cmd === 'tags') {
    if (payload.ok) {
      const tagStr = payload.tags && payload.tags.length > 0 ? payload.tags.join(', ') : '(none)';
      lines.push(`tags ${payload.name}: ${tagStr}`);
    }
  } else if (cmd === 'remove') {
    if (payload.dryRun && payload.ok) {
      const presentWs = (payload.workspaces || []).filter((w) => w.present);
      lines.push(`remove ${payload.name} (dry-run): would disable in ${presentWs.length} workspace(s)`);
      for (const w of payload.workspaces || []) {
        lines.push(`  - [${w.action}] ${w.path}`);
      }
    } else if (!payload.dryRun && payload.ok) {
      const disabledCount = (payload.workspaces || []).filter((w) => w.action === 'disabled').length;
      lines.push(`Removed "${payload.name}" -> ${payload.trashedTo} (disabled in ${disabledCount} workspace(s))`);
    } else if (payload.workspaces && payload.workspaces.length > 0) {
      for (const w of payload.workspaces) {
        lines.push(`  - [${w.action}] ${w.path}`);
      }
      for (const m of payload.modified || []) lines.push(`  edited copy: ${m.path}`);
      if ((payload.modified || []).length > 0) {
        lines.push(`Decide with: orca-skill remove ${payload.name} --modified trash|keep`);
      }
    }
  } else if (cmd === 'trash') {
    if (payload.action === 'list') {
      if (!payload.items || payload.items.length === 0) {
        lines.push('Trash is empty.');
      } else {
        lines.push(`Trash (${payload.items.length}):`);
        for (const item of payload.items) {
          const tagSummary = item.tags && item.tags.length > 0 ? ` [${item.tags.join(', ')}]` : '';
          const conflictMark = item.existsInLibrary ? ' [exists in library]' : '';
          lines.push(`  - ${item.id} (${item.name}, ${item.trashedAt})${tagSummary}${conflictMark}`);
        }
      }
    } else if (payload.action === 'restore' && payload.ok) {
      const rep = payload.replaced ? ' (replaced existing copy; previous copy moved to trash)' : '';
      lines.push(`Restored "${payload.name}" from ${payload.id}${rep}`);
    } else if (payload.action === 'delete' && payload.ok) {
      lines.push(`Permanently deleted "${payload.id}" from trash.`);
    } else if (payload.action === 'empty' && payload.ok) {
      lines.push(`Emptied trash (${payload.deletedCount} item(s) permanently deleted).`);
    }
  } else if (cmd === 'resync') {
    lines.push(`Resynced ${(payload.synced || []).length} skill(s).`);
  }

  if (payload.errors && payload.errors.length > 0) {
    // Avoid duplicating doctor issues already printed above
    if (cmd !== 'doctor') {
      for (const err of payload.errors) {
        lines.push(`Error [${err.code}]: ${err.message}`);
      }
    }
  }

  return lines.join('\n');
}

export function encodeFramedOutput(payload, nonce, exitCode, gzip = false) {
  const json = Buffer.from(JSON.stringify(payload), 'utf8');
  // A gzipped body starts with 1f 8b, which plain JSON never does, so readers can tell them apart.
  const b64 = (gzip ? zlib.gzipSync(json, { level: 9 }) : json).toString('base64');
  const chunks = b64.match(/.{1,64}/g) || [];
  return [`ORCA-SKILL-BEGIN ${nonce}`, ...chunks, `ORCA-SKILL-END ${nonce} ${exitCode}`].join('\n') + '\n';
}

// While `runCliCaptured` runs, output goes to a buffer instead of the process streams.
let outputSink = null;

export function writeStdout(text) {
  if (outputSink) outputSink.stdout += text;
  else process.stdout.write(text);
}

function writeStderr(text) {
  if (outputSink) outputSink.stderr += text;
  else process.stderr.write(text);
}

/**
 * Runs the CLI inside the calling process and returns what it would have printed. The Loadout
 * worker uses it for quick commands, so a refresh costs no new Node process (slow on Windows).
 */
export function runCliCaptured(argv) {
  const outer = outputSink;
  outputSink = { stdout: '', stderr: '' };
  try {
    const exitCode = runCli(argv);
    return { exitCode, stdout: outputSink.stdout, stderr: outputSink.stderr };
  } finally {
    outputSink = outer;
  }
}

export function emitOutput(opts, payload, exitCode) {
  if (opts.frame !== null) {
    // Single write to stdout; nothing on stderr so PTY stream stays intact
    writeStdout(encodeFramedOutput(payload, opts.frame, exitCode, opts.gzip));
    return;
  }
  if (opts.json) {
    writeStdout(JSON.stringify(payload, null, 2) + '\n');
    return;
  }
  const text = formatHuman(payload);
  if (text.length > 0) {
    if (exitCode === EXIT_CODES.OK || exitCode === EXIT_CODES.PARTIAL) {
      writeStdout(text + '\n');
    } else {
      writeStderr(text + '\n');
    }
  }
}
