// Builds the `orca-skill` shell command, runs it in the workspace and decodes its framed reply
// (docs/cli-protocol.md, "--frame <nonce>").

import { gunzipSync } from 'node:zlib'
import { SkillSyncError } from './errors'
import { outputTail, runInWorkspace, type RemoteTarget, type RunOptions } from './remote'
import { AGENT_IDS, type AgentId, type ModifiedChoice, type OrcaSkillResult, type RestoreChoice } from './protocol'
import { createNonce, hasControlCharacters, posixSingleQuote } from './shell'

export const DEFAULT_SERVER_CLI = '~/.orca-skill-library/bin/orca-skill'
// A conservative cap: the command is one CLI argument and one shell line.
const MAX_COMMAND_CHARS = 3500
const SKILL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
// Same reserved names as `isReservedSkillName` in cli/orca-skill.mjs: Object.prototype members
// (they break plain-object lookups such as `enabled[name]`), Windows device names, trailing dots.
const OBJECT_PROTOTYPE_KEYS = new Set(Object.getOwnPropertyNames(Object.prototype))
const WINDOWS_DEVICE_NAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

function isReservedSkillName(name: string): boolean {
  if (OBJECT_PROTOTYPE_KEYS.has(name)) return true
  if (name.endsWith('.')) return true
  return WINDOWS_DEVICE_NAME_RE.test(name.split('.')[0] ?? '')
}
const AGENT_ID_SET = new Set<string>(AGENT_IDS)

export type SkillCommand =
  | { subcommand: 'discover' }
  | { subcommand: import('./protocol').LocalAction; choices: string[] }
  | { subcommand: 'list' }
  | { subcommand: 'enable'; names: readonly string[]; agents?: readonly AgentId[]; modified?: RestoreChoice }
  | { subcommand: 'disable'; names: readonly string[]; modified?: ModifiedChoice }
  | { subcommand: 'doctor'; fix?: boolean; modified?: ModifiedChoice }
  | { subcommand: 'resync'; stale?: boolean; names?: readonly string[] }
  | { subcommand: 'tags'; name: string; tags: readonly string[] }
  | { subcommand: 'remove'; name: string; dryRun?: boolean; modified?: ModifiedChoice }
  | { subcommand: 'trash'; action: 'list' }
  | { subcommand: 'trash'; action: 'restore'; id: string; replace?: boolean }
  | { subcommand: 'trash'; action: 'delete'; id: string }
  | { subcommand: 'trash'; action: 'empty' }
  | { subcommand: 'global'; action: 'set'; category: string; global: boolean }
  | { subcommand: 'global'; action: 'resolve'; name: string; modified: RestoreChoice }
  | { subcommand: 'global'; action: 'skill'; name: string; off: boolean; modified?: ModifiedChoice }
  | { subcommand: 'install'; url: string }
  | { subcommand: 'install'; from: string; names: readonly string[]; replace?: boolean }

export type BuildOptions = {
  workspacePath: string
  nonce: string
  serverCliPath?: string
  /** Passed as `--library`; the plugin leaves it unset so the server's default applies. */
  libraryPath?: string
}

/** Same rule as `isValidSkillName` in cli/orca-skill.mjs. */
export function isValidSkillName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    name.length <= 255 &&
    !name.includes('..') &&
    SKILL_NAME_RE.test(name) &&
    !isReservedSkillName(name)
  )
}

export function validateSkillName(name: unknown): string {
  if (!isValidSkillName(name)) {
    throw new SkillSyncError('invalid_name', `Invalid skill name: ${JSON.stringify(name)}`)
  }
  return name
}

export function validateTrashId(id: unknown): string {
  if (!isValidSkillName(id)) {
    throw new SkillSyncError('invalid_name', `Invalid trash entry id: ${JSON.stringify(id)}`)
  }
  return id
}

export function validateSkillNames(names: unknown): string[] {
  if (!Array.isArray(names) || names.length === 0) {
    throw new SkillSyncError('invalid_name', 'Give at least one skill name.')
  }
  const bad = names.find((name) => !isValidSkillName(name))
  if (bad !== undefined) {
    throw new SkillSyncError('invalid_name', `Invalid skill name: ${JSON.stringify(bad)}`)
  }
  return [...new Set(names as string[])]
}

export function validateAgentIds(agents: unknown): AgentId[] {
  if (!Array.isArray(agents)) {
    throw new SkillSyncError('invalid_agent', 'Agents must be an array of agent ids.')
  }
  const seen = new Set<AgentId>()
  for (const agent of agents) {
    if (typeof agent !== 'string' || !AGENT_ID_SET.has(agent)) {
      throw new SkillSyncError('invalid_agent', `Invalid agent id: ${JSON.stringify(agent)}`)
    }
    seen.add(agent as AgentId)
  }
  return AGENT_IDS.filter((id) => seen.has(id))
}

/** The user's decision about copies they edited; undefined means "not asked yet", so the CLI changes nothing. */
export function validateModifiedChoice(choice: unknown): ModifiedChoice | undefined {
  if (choice === undefined || choice === 'trash' || choice === 'keep') return choice
  throw new SkillSyncError('invalid_input', 'modified must be "trash" or "keep".')
}

const INSTALL_TOKEN_RE = /^[a-f0-9]{24}$/

/** The server checks that it is a GitHub link; here it only has to be one safe shell word. */
export function validateInstallUrl(url: unknown): string {
  const text = typeof url === 'string' ? url.trim() : ''
  if (!text || text.length > 2000 || hasControlCharacters(text)) {
    throw new SkillSyncError('INVALID_URL', 'Paste a GitHub link.')
  }
  return text
}

export function validateInstallToken(token: unknown): string {
  if (typeof token !== 'string' || !INSTALL_TOKEN_RE.test(token)) {
    throw new SkillSyncError('invalid_input', 'Invalid download token.')
  }
  return token
}

export function validateCategory(category: unknown): string {
  if (typeof category !== 'string') {
    throw new SkillSyncError('invalid_tag', `Invalid tag: ${JSON.stringify(category)}`)
  }
  if (category.length < 1 || Array.from(category).length > 32 || category.trim().length === 0) {
    throw new SkillSyncError(
      'invalid_tag',
      `Tag must be 1–32 non-empty characters: ${JSON.stringify(category)}`
    )
  }
  if (/[,\r\n]/.test(category) || hasControlCharacters(category)) {
    throw new SkillSyncError(
      'invalid_tag',
      `Tag cannot contain commas or newlines: ${JSON.stringify(category)}`
    )
  }
  return category
}

export function validateTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) {
    throw new SkillSyncError('invalid_tag', 'Tags must be an array of strings.')
  }
  const normalized: string[] = []
  for (const tag of tags) {
    const valid = validateCategory(tag)
    if (!normalized.includes(valid)) normalized.push(valid)
  }
  if (normalized.length > 20) {
    throw new SkillSyncError('invalid_tag', 'At most 20 tags are allowed per skill.')
  }
  return normalized
}

function quoteValue(value: string): string {
  if (hasControlCharacters(value)) {
    throw new SkillSyncError('invalid_path', `Path contains control characters: ${JSON.stringify(value)}`)
  }
  return posixSingleQuote(value)
}

/** The remote CLI as a shell word; only a leading home directory is left for the shell to expand. */
export function serverCliWord(serverCliPath: string | undefined): string {
  const path = (serverCliPath ?? '').trim() || DEFAULT_SERVER_CLI
  if (path === DEFAULT_SERVER_CLI) return '"$HOME/.orca-skill-library/bin/orca-skill"'
  const home = /^(?:~|\$HOME)(?=\/)/.exec(path)
  return home ? `"$HOME"${quoteValue(path.slice(home[0].length))}` : quoteValue(path)
}

export type LocalBuildOptions = {
  workspacePath: string
  libraryPath?: string
}

/** Builds the raw argv array for running `orca-skill.mjs` directly (no shell, `--json`). */
export function buildSkillArgv(command: SkillCommand, options: LocalBuildOptions): string[] {
  if (hasControlCharacters(options.workspacePath)) {
    throw new SkillSyncError(
      'invalid_path',
      `Path contains control characters: ${JSON.stringify(options.workspacePath)}`
    )
  }
  if (options.libraryPath && hasControlCharacters(options.libraryPath)) {
    throw new SkillSyncError(
      'invalid_path',
      `Path contains control characters: ${JSON.stringify(options.libraryPath)}`
    )
  }
  const args: string[] = [command.subcommand]
  if (command.subcommand === 'global') args.push(command.action)
  if (command.subcommand === 'trash') {
    args.push(command.action)
    if (command.action === 'restore' && command.replace) args.push('--replace')
  }
  if (command.subcommand === 'doctor' && command.fix) args.push('--fix')
  if (command.subcommand === 'resync' && command.stale) args.push('--stale')
  if (command.subcommand === 'remove' && command.dryRun) args.push('--dry-run')
  if ('modified' in command && command.modified) args.push('--modified', command.modified)
  if (command.subcommand === 'install' && 'from' in command) {
    args.push('--from', validateInstallToken(command.from))
    if (command.replace) args.push('--replace')
  }
  if (command.subcommand === 'enable' && command.agents !== undefined) {
    const validated = validateAgentIds(command.agents)
    if (validated.length === 0) {
      throw new SkillSyncError('invalid_agent', 'Give at least one agent id for enable.')
    }
    args.push('--agents', validated.join(','))
  }
  args.push('--workspace', options.workspacePath, '--json')
  if (options.libraryPath) args.push('--library', options.libraryPath)
  if ('choices' in command) args.push('--', ...command.choices)
  if (command.subcommand === 'enable' || command.subcommand === 'disable') {
    args.push('--', ...validateSkillNames(command.names))
  } else if (command.subcommand === 'tags') {
    args.push('--', validateSkillName(command.name), ...validateTags(command.tags))
  } else if (command.subcommand === 'remove') {
    args.push('--', validateSkillName(command.name))
  } else if (command.subcommand === 'trash') {
    if (command.action === 'restore' || command.action === 'delete') {
      args.push('--', validateTrashId(command.id))
    }
  } else if (command.subcommand === 'install') {
    if ('from' in command) args.push('--', ...validateSkillNames(command.names))
    else args.push('--', validateInstallUrl(command.url))
  } else if (command.subcommand === 'global' && command.action === 'resolve') {
    args.push('--', validateSkillName(command.name))
  } else if (command.subcommand === 'global' && command.action === 'skill') {
    args.push('--', validateSkillName(command.name), command.off ? 'off' : 'on')
  } else if (command.subcommand === 'global') {
    args.push('--', validateCategory(command.category), command.global ? 'on' : 'off')
  } else if (command.subcommand === 'resync' && command.names && command.names.length > 0) {
    args.push('--', ...validateSkillNames(command.names))
  }
  return args
}

export function buildSkillCommand(command: SkillCommand, options: BuildOptions): string {
  const words = [serverCliWord(options.serverCliPath), command.subcommand]
  if (command.subcommand === 'global') words.push(command.action)
  if (command.subcommand === 'trash') {
    words.push(command.action)
    if (command.action === 'restore' && command.replace) words.push('--replace')
  }
  if (command.subcommand === 'doctor' && command.fix) words.push('--fix')
  if (command.subcommand === 'resync' && command.stale) words.push('--stale')
  if (command.subcommand === 'remove' && command.dryRun) words.push('--dry-run')
  if ('modified' in command && command.modified) words.push('--modified', command.modified)
  if (command.subcommand === 'install' && 'from' in command) {
    words.push('--from', quoteValue(validateInstallToken(command.from)))
    if (command.replace) words.push('--replace')
  }
  if (command.subcommand === 'enable' && command.agents !== undefined) {
    const validated = validateAgentIds(command.agents)
    if (validated.length === 0) {
      throw new SkillSyncError('invalid_agent', 'Give at least one agent id for enable.')
    }
    words.push('--agents', quoteValue(validated.join(',')))
  }
  words.push('--workspace', quoteValue(options.workspacePath), '--frame', quoteValue(options.nonce), '--gzip')
  if (options.libraryPath) words.push('--library', quoteValue(options.libraryPath))
  if ('choices' in command) words.push('--', ...command.choices.map(quoteValue))
  if (command.subcommand === 'enable' || command.subcommand === 'disable') {
    words.push('--', ...validateSkillNames(command.names).map(quoteValue))
  } else if (command.subcommand === 'tags') {
    words.push('--', quoteValue(validateSkillName(command.name)), ...validateTags(command.tags).map(quoteValue))
  } else if (command.subcommand === 'remove') {
    words.push('--', quoteValue(validateSkillName(command.name)))
  } else if (command.subcommand === 'trash') {
    if (command.action === 'restore' || command.action === 'delete') {
      words.push('--', quoteValue(validateTrashId(command.id)))
    }
  } else if (command.subcommand === 'install') {
    if ('from' in command) words.push('--', ...validateSkillNames(command.names).map(quoteValue))
    else words.push('--', quoteValue(validateInstallUrl(command.url)))
  } else if (command.subcommand === 'global' && command.action === 'resolve') {
    words.push('--', quoteValue(validateSkillName(command.name)))
  } else if (command.subcommand === 'global' && command.action === 'skill') {
    words.push('--', quoteValue(validateSkillName(command.name)), quoteValue(command.off ? 'off' : 'on'))
  } else if (command.subcommand === 'global') {
    words.push(
      '--',
      quoteValue(validateCategory(command.category)),
      quoteValue(command.global ? 'on' : 'off')
    )
  } else if (command.subcommand === 'resync' && command.names && command.names.length > 0) {
    words.push('--', ...validateSkillNames(command.names).map(quoteValue))
  }
  const text = words.join(' ')
  if (text.length > MAX_COMMAND_CHARS) {
    throw new SkillSyncError('command_too_long', 'Too many skill names at once; send fewer per request.')
  }
  return text
}

export type Frame =
  | { kind: 'ok'; exitCode: number; payload: OrcaSkillResult }
  | { kind: 'none' }
  /** The end marker arrived but the begin marker is gone from the terminal's buffer. */
  | { kind: 'truncated' }

/** `lines` must already be free of escape sequences. Markers match whole lines only. */
export function parseFrame(lines: readonly string[], nonce: string): Frame {
  const trimmed = lines.map((line) => line.trim())
  const begin = trimmed.indexOf(`ORCA-SKILL-BEGIN ${nonce}`)
  const endPrefix = `ORCA-SKILL-END ${nonce} `
  const end = trimmed.findIndex((line, i) => i > begin && line.startsWith(endPrefix))
  if (end === -1) return { kind: 'none' }
  if (begin === -1) return { kind: 'truncated' }

  const base64 = trimmed
    .slice(begin + 1, end)
    .filter((line) => /^[A-Za-z0-9+/]+={0,2}$/.test(line))
    .join('')
  let payload: unknown
  try {
    const body = Buffer.from(base64, 'base64')
    // `--gzip` replies start with the gzip magic bytes; plain JSON never does.
    const json = body[0] === 0x1f && body[1] === 0x8b ? gunzipSync(body) : body
    payload = JSON.parse(json.toString('utf8'))
  } catch {
    payload = null
  }
  if (!payload || typeof payload !== 'object' || !('ok' in payload)) {
    throw new SkillSyncError('bad_frame', 'The reply from orca-skill could not be decoded.', {
      output: outputTail(lines)
    })
  }
  return {
    kind: 'ok',
    exitCode: Number.parseInt(trimmed[end].slice(endPrefix.length), 10),
    payload: payload as OrcaSkillResult
  }
}

export type SkillRunOptions = RunOptions & { serverCliPath?: string; libraryPath?: string }

export async function runSkillCommand(
  target: RemoteTarget,
  command: SkillCommand,
  options: SkillRunOptions
): Promise<OrcaSkillResult> {
  const nonce = options.nonce ?? createNonce()
  const shellCommand = buildSkillCommand(command, {
    workspacePath: target.path,
    nonce,
    serverCliPath: options.serverCliPath,
    libraryPath: options.libraryPath
  })
  const output = await runInWorkspace(target, shellCommand, { ...options, nonce })
  const frame = parseFrame(output.lines, nonce)
  if (frame.kind === 'ok') return frame.payload

  if (frame.kind === 'truncated') {
    throw new SkillSyncError(
      'output_truncated',
      'The reply was longer than the terminal keeps, so it could not be read in full.',
      { output: outputTail(output.lines, 5) }
    )
  }
  if (output.exitCode === 127) {
    throw new SkillSyncError(
      'server_cli_not_installed',
      `orca-skill was not found on the server (${options.serverCliPath?.trim() || DEFAULT_SERVER_CLI}), ` +
        'or `node` is not on the server shell PATH.',
      { output: outputTail(output.lines) }
    )
  }
  throw new SkillSyncError(
    'remote_command_failed',
    `orca-skill exited with status ${output.exitCode} without a reply.`,
    { output: outputTail(output.lines) }
  )
}
