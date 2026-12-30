import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLI_VERSION, EXIT_CODES } from './constants.mjs';
import {
  canonicalPath,
  expandHome,
  makeError,
  pathsEqual,
  realpathSyncNative,
  resolveHomeDir,
  resolveLibraryRoot,
  resolveWorkspaceDir,
  withCanonicalCache,
} from './fs-utils.mjs';
import { acquireLibraryLock, lockTimeoutResult, releaseLibraryLock } from './lock.mjs';
import { sweepLeftovers } from './mirror.mjs';
import { LOCAL_COMMANDS, cmdLocal } from './commands/local.mjs';
import { cmdList } from './commands/list.mjs';
import { cmdDisable, cmdEnable } from './commands/enable.mjs';
import { cmdImport } from './commands/import.mjs';
import { cmdInstallFrom, cmdInstallScan } from './commands/install.mjs';
import { cmdDoctor } from './commands/doctor.mjs';
import { cmdGlobal } from './commands/global.mjs';
import { cmdTags } from './commands/tags.mjs';
import { cmdRemove } from './commands/remove.mjs';
import { cmdTrash } from './commands/trash.mjs';
import { cmdResync } from './commands/resync.mjs';
import { parseArgs } from './args.mjs';
import { emitOutput, formatUsageText, writeStdout } from './output.mjs';

// ---------------------------------------------------------------------------
// Main CLI entrypoint
// ---------------------------------------------------------------------------

export function runCli(argv) {
  const opts = parseArgs(argv);
  const library = resolveLibraryRoot(opts.library);
  const home = resolveHomeDir();

  if (opts.help && opts.frame === null && !opts.json) {
    writeStdout(formatUsageText() + '\n');
    return EXIT_CODES.OK;
  }
  if (opts.version && opts.frame === null && !opts.json) {
    writeStdout(`${CLI_VERSION}\n`);
    return EXIT_CODES.OK;
  }

  const fallbackWorkspace = opts.workspace ? path.resolve(expandHome(opts.workspace)) : process.cwd();

  if (opts.parseErrors.length > 0) {
    const payload = {
      ok: false,
      command: opts.command || null,
      workspace: fallbackWorkspace,
      library,
      errors: opts.parseErrors,
    };
    emitOutput(opts, payload, EXIT_CODES.USAGE);
    return EXIT_CODES.USAGE;
  }

  if (!opts.command) {
    if (!opts.json && opts.frame === null) {
      writeStdout(formatUsageText() + '\n');
      return EXIT_CODES.USAGE;
    }
    const payload = {
      ok: false,
      command: null,
      workspace: fallbackWorkspace,
      library,
      errors: [makeError('USAGE_ERROR', 'Missing command. Expected one of: list, enable, disable, global, import, install, doctor, tags, remove, trash, resync, discover, import-local, ignore-local, clear-global')],
    };
    emitOutput(opts, payload, EXIT_CODES.USAGE);
    return EXIT_CODES.USAGE;
  }

  const validCommands = new Set([...LOCAL_COMMANDS, 'list', 'enable', 'disable', 'global', 'import', 'install', 'doctor', 'tags', 'remove', 'trash', 'resync']);
  if (!validCommands.has(opts.command)) {
    const payload = {
      ok: false,
      command: opts.command,
      workspace: fallbackWorkspace,
      library,
      errors: [
        makeError(
          'UNKNOWN_COMMAND',
          `Unknown command "${opts.command}". Expected one of: list, enable, disable, global, import, install, doctor, tags, remove, trash, resync, discover, import-local, ignore-local, clear-global`
        ),
      ],
    };
    emitOutput(opts, payload, EXIT_CODES.USAGE);
    return EXIT_CODES.USAGE;
  }

  // Validate command-specific flags
  if (
    (opts.command !== 'import' && opts.name !== undefined) ||
    (opts.command !== 'import' && opts.command !== 'install' && opts.command !== 'trash' && opts.replace)
  ) {
    const payload = {
      ok: false,
      command: opts.command,
      workspace: fallbackWorkspace,
      library,
      errors: [makeError('USAGE_ERROR', '--name is only valid with import; --replace only with import, install, and trash restore')],
    };
    emitOutput(opts, payload, EXIT_CODES.USAGE);
    return EXIT_CODES.USAGE;
  }
  if (opts.command !== 'install' && opts.from !== undefined) {
    const payload = {
      ok: false,
      command: opts.command,
      workspace: fallbackWorkspace,
      library,
      errors: [makeError('USAGE_ERROR', '--from is only valid with the install command')],
    };
    emitOutput(opts, payload, EXIT_CODES.USAGE);
    return EXIT_CODES.USAGE;
  }
  if (opts.command === 'install' && opts.from === undefined && (opts.positionals.length !== 1 || opts.replace)) {
    const payload = {
      ok: false,
      command: 'install',
      workspace: fallbackWorkspace,
      library,
      errors: [
        makeError(
          'USAGE_ERROR',
          'install takes one GitHub link; to install from a download use install --from <token> [--replace] -- <name...>'
        ),
      ],
    };
    emitOutput(opts, payload, EXIT_CODES.USAGE);
    return EXIT_CODES.USAGE;
  }
  if (opts.command !== 'enable' && opts.agents !== undefined) {
    const payload = {
      ok: false,
      command: opts.command,
      workspace: fallbackWorkspace,
      library,
      errors: [makeError('USAGE_ERROR', '--agents is only valid with the enable command')],
    };
    emitOutput(opts, payload, EXIT_CODES.USAGE);
    return EXIT_CODES.USAGE;
  }
  const takesModified =
    opts.command === 'enable' ||
    opts.command === 'disable' ||
    opts.command === 'remove' ||
    (opts.command === 'doctor' && opts.fix) ||
    (opts.command === 'global' && ['resolve', 'skill'].includes(opts.positionals[0]));
  if (!takesModified && opts.modified !== undefined) {
    const payload = {
      ok: false,
      command: opts.command,
      workspace: fallbackWorkspace,
      library,
      errors: [makeError('USAGE_ERROR', '--modified is only valid with enable, disable, remove, doctor --fix, global resolve and global skill')],
    };
    emitOutput(opts, payload, EXIT_CODES.USAGE);
    return EXIT_CODES.USAGE;
  }
  const takesRestore =
    (opts.command === 'enable' && opts.agents === undefined) ||
    (opts.command === 'global' && opts.positionals[0] === 'resolve');
  if (opts.modified === 'restore' && !takesRestore) {
    const payload = {
      ok: false,
      command: opts.command,
      workspace: fallbackWorkspace,
      library,
      errors: [makeError('USAGE_ERROR', '--modified restore is only valid with enable (without --agents) and global resolve')],
    };
    emitOutput(opts, payload, EXIT_CODES.USAGE);
    return EXIT_CODES.USAGE;
  }
  if (opts.command !== 'doctor' && opts.fix) {
    const payload = {
      ok: false,
      command: opts.command,
      workspace: fallbackWorkspace,
      library,
      errors: [makeError('USAGE_ERROR', '--fix is only valid with the doctor command')],
    };
    emitOutput(opts, payload, EXIT_CODES.USAGE);
    return EXIT_CODES.USAGE;
  }
  if (opts.command !== 'remove' && opts.dryRun) {
    const payload = {
      ok: false,
      command: opts.command,
      workspace: fallbackWorkspace,
      library,
      errors: [makeError('USAGE_ERROR', '--dry-run is only valid with the remove command')],
    };
    emitOutput(opts, payload, EXIT_CODES.USAGE);
    return EXIT_CODES.USAGE;
  }
  if (opts.command !== 'resync' && opts.stale) {
    const payload = {
      ok: false,
      command: opts.command,
      workspace: fallbackWorkspace,
      library,
      errors: [makeError('USAGE_ERROR', '--stale is only valid with the resync command')],
    };
    emitOutput(opts, payload, EXIT_CODES.USAGE);
    return EXIT_CODES.USAGE;
  }
  if ((opts.command === 'list' || opts.command === 'doctor') && opts.positionals.length > 0) {
    const payload = {
      ok: false,
      command: opts.command,
      workspace: fallbackWorkspace,
      library,
      errors: [makeError('USAGE_ERROR', `${opts.command} does not accept positional arguments`)],
    };
    emitOutput(opts, payload, EXIT_CODES.USAGE);
    return EXIT_CODES.USAGE;
  }
  if (opts.command === 'import' && opts.positionals.length > 1) {
    const payload = {
      ok: false,
      command: 'import',
      workspace: fallbackWorkspace,
      library,
      errors: [makeError('USAGE_ERROR', 'import accepts exactly one source path')],
    };
    emitOutput(opts, payload, EXIT_CODES.USAGE);
    return EXIT_CODES.USAGE;
  }
  if (opts.command === 'remove' && opts.positionals.length > 1) {
    const payload = {
      ok: false,
      command: 'remove',
      workspace: fallbackWorkspace,
      library,
      name: opts.positionals[0] || null,
      dryRun: opts.dryRun,
      workspaces: [],
      trashedTo: null,
      errors: [makeError('USAGE_ERROR', 'remove accepts exactly one skill name')],
    };
    emitOutput(opts, payload, EXIT_CODES.USAGE);
    return EXIT_CODES.USAGE;
  }

  // Resolve workspace (required for workspace commands; best-effort for import/tags/global/trash)
  let workspace;
  if (
    (opts.command === 'import' ||
      opts.command === 'install' ||
      opts.command === 'tags' ||
      opts.command === 'global' ||
      opts.command === 'trash' ||
      opts.command === 'resync') &&
    !opts.workspace
  ) {
    workspace = canonicalPath(process.cwd());
  } else {
    const wsRes = resolveWorkspaceDir(opts.workspace);
    if (!wsRes.ok) {
      const payload = {
        ok: false,
        command: opts.command,
        workspace: fallbackWorkspace,
        library,
        errors: [wsRes.error],
      };
      emitOutput(opts, payload, wsRes.exitCode);
      return wsRes.exitCode;
    }
    workspace = wsRes.workspace;
  }

  // Everything that changes shared files runs under the library lock (lock.mjs). Read-only commands
  // and downloads do not, so they never wait for one.
  const [sub] = opts.positionals;
  const changes =
    ['enable', 'disable', 'tags', 'import', 'resync', 'import-local', 'ignore-local', 'clear-global'].includes(opts.command) ||
    (opts.command === 'install' && opts.from !== undefined) ||
    (opts.command === 'doctor' && opts.fix) ||
    (opts.command === 'remove' && !opts.dryRun) ||
    (opts.command === 'global' && sub !== undefined) ||
    (opts.command === 'trash' && sub !== undefined && sub !== 'list');

  let result;
  let locked = false;
  let createdLibrary = false;
  try {
    if (changes) {
      // The first import creates the library; the lock file has to live in it from the start.
      if (['import', 'install', 'import-local'].includes(opts.command)) {
        createdLibrary = fs.mkdirSync(library, { recursive: true }) !== undefined;
      }
      locked = acquireLibraryLock(library);
      if (locked) sweepLeftovers({ library, home, workspace });
    }
    if (changes && !locked) {
      result = lockTimeoutResult({ command: opts.command, workspace, library });
    } else if (LOCAL_COMMANDS.includes(opts.command)) {
      result = cmdLocal({ workspace, library, home }, opts.command, opts.positionals);
    } else if (opts.command === 'list') {
      result = withCanonicalCache(() => cmdList({ workspace, library, home }));
    } else if (opts.command === 'enable') {
      result = cmdEnable({ workspace, library, names: opts.positionals, agents: opts.agents, modified: opts.modified });
    } else if (opts.command === 'disable') {
      result = cmdDisable({ workspace, library, names: opts.positionals, modified: opts.modified });
    } else if (opts.command === 'global') {
      result = cmdGlobal({ workspace, library, home, args: opts.positionals, modified: opts.modified });
    } else if (opts.command === 'import') {
      result = cmdImport({
        workspace,
        library,
        home,
        sourcePath: opts.positionals[0],
        explicitName: opts.name,
        replace: opts.replace,
      });
    } else if (opts.command === 'install') {
      result =
        opts.from !== undefined
          ? cmdInstallFrom({ workspace, library, home, token: opts.from, names: opts.positionals, replace: opts.replace })
          : cmdInstallScan({ workspace, library, url: opts.positionals[0] });
    } else if (opts.command === 'doctor') {
      result = cmdDoctor({ workspace, library, home, fix: opts.fix, modified: opts.modified });
    } else if (opts.command === 'tags') {
      result = cmdTags({ workspace, library, home, args: opts.positionals });
    } else if (opts.command === 'remove') {
      result = cmdRemove({
        workspace,
        library,
        home,
        name: opts.positionals[0],
        dryRun: opts.dryRun,
        modified: opts.modified,
      });
    } else if (opts.command === 'trash') {
      result = cmdTrash({
        workspace,
        library,
        home,
        args: opts.positionals,
        replace: opts.replace,
      });
    } else if (opts.command === 'resync') {
      result = cmdResync({
        workspace,
        library,
        home,
        names: opts.positionals,
        stale: opts.stale,
      });
    }
  } catch (err) {
    result = {
      exitCode: EXIT_CODES.FAILURE,
      payload: {
        ok: false,
        command: opts.command,
        workspace,
        library,
        errors: [makeError('INTERNAL_ERROR', err && err.message ? err.message : String(err))],
      },
    };
  } finally {
    if (locked) releaseLibraryLock();
    if (createdLibrary) {
      try {
        // The command was refused: do not leave an empty library behind (fails when it has content).
        fs.rmdirSync(library);
      } catch {
        // in use now
      }
    }
  }

  emitOutput(opts, result.payload, result.exitCode);
  return result.exitCode;
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  try {
    return pathsEqual(realpathSyncNative(process.argv[1]), realpathSyncNative(fileURLToPath(import.meta.url)));
  } catch {
    return false;
  }
})();

if (isMain) {
  process.exitCode = runCli(process.argv.slice(2));
}
