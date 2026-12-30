import { NONCE_RE } from './constants.mjs';
import { makeError } from './fs-utils.mjs';
import { MODIFIED_CHOICES } from './modified.mjs';

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

export function parseArgs(argv) {
  const opts = {
    command: null,
    positionals: [],
    workspace: null,
    library: null,
    json: false,
    frame: null,
    gzip: false,
    name: undefined,
    agents: undefined,
    from: undefined,
    modified: undefined,
    replace: false,
    fix: false,
    dryRun: false,
    stale: false,
    help: false,
    version: false,
    parseErrors: [],
  };

  let stopFlags = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (stopFlags) {
      if (opts.command === null) opts.command = arg;
      else opts.positionals.push(arg);
      continue;
    }

    if (arg === '--') {
      stopFlags = true;
      continue;
    }

    if (arg === '-h' || arg === '--help') {
      opts.help = true;
      continue;
    }
    if (arg === '-v' || arg === '--version') {
      opts.version = true;
      continue;
    }
    if (arg === '--json') {
      opts.json = true;
      continue;
    }
    if (arg === '--gzip') {
      opts.gzip = true;
      continue;
    }
    if (arg === '--replace') {
      opts.replace = true;
      continue;
    }
    if (arg === '--fix') {
      opts.fix = true;
      continue;
    }
    if (arg === '--dry-run') {
      opts.dryRun = true;
      continue;
    }
    if (arg === '--stale') {
      opts.stale = true;
      continue;
    }

    const readValue = (flagName) => {
      if (arg.startsWith(`${flagName}=`)) {
        return arg.slice(flagName.length + 1);
      }
      if (i + 1 >= argv.length) {
        opts.parseErrors.push(makeError('USAGE_ERROR', `Flag ${flagName} requires a value`));
        return null;
      }
      i++;
      return argv[i];
    };

    if (arg === '--workspace' || arg.startsWith('--workspace=')) {
      opts.workspace = readValue('--workspace');
      continue;
    }
    if (arg === '--library' || arg.startsWith('--library=')) {
      opts.library = readValue('--library');
      continue;
    }
    if (arg === '--frame' || arg.startsWith('--frame=')) {
      const nonce = readValue('--frame');
      if (nonce !== null) {
        if (!NONCE_RE.test(nonce)) {
          opts.parseErrors.push(
            makeError('USAGE_ERROR', `Invalid --frame nonce "${nonce}": must match ${NONCE_RE}`)
          );
        } else {
          opts.frame = nonce;
        }
      }
      continue;
    }
    if (arg === '--name' || arg.startsWith('--name=')) {
      opts.name = readValue('--name');
      continue;
    }
    if (arg === '--agents' || arg.startsWith('--agents=')) {
      opts.agents = readValue('--agents');
      continue;
    }
    if (arg === '--from' || arg.startsWith('--from=')) {
      opts.from = readValue('--from');
      continue;
    }

    if (arg === '--modified' || arg.startsWith('--modified=')) {
      const choice = readValue('--modified');
      if (choice !== null && !MODIFIED_CHOICES.includes(choice)) {
        opts.parseErrors.push(makeError('USAGE_ERROR', `Invalid --modified value "${choice}": expected trash, keep or restore`));
      }
      opts.modified = choice;
      continue;
    }

    if (arg.startsWith('-')) {
      opts.parseErrors.push(makeError('UNKNOWN_FLAG', `Unknown flag: ${arg}`));
      continue;
    }

    if (opts.command === null) {
      opts.command = arg;
    } else {
      opts.positionals.push(arg);
    }
  }

  if (opts.json && opts.frame !== null) {
    opts.parseErrors.push(makeError('CONFLICTING_FLAGS', 'Cannot combine --json and --frame'));
  }

  return opts;
}
