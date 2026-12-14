// Builds the `orca-skill` shell command, runs it in the workspace and decodes its framed reply
// (docs/cli-protocol.md, "--frame <nonce>").

import { SkillSyncError } from './errors'
import { outputTail, runInWorkspace, type RemoteTarget, type RunOptions } from './remote'
import type { OrcaSkillResult } from './protocol'
import { createNonce, hasControlCharacters, posixSingleQuote } from './shell'

export const DEFAULT_SERVER_CLI = '~/.orca-skill-library/bin/orca-skill'
// A conservative cap: the command is one CLI argument and one shell line.
const MAX_COMMAND_CHARS = 3500
const SKILL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

export type SkillCommand =
  | { subcommand: 'list' }
  | { subcommand: 'enable' | 'disable'; names: readonly string[] }
  | { subcommand: 'doctor'; fix?: boolean }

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
    typeof name === 'string' && name.length <= 255 && !name.includes('..') && SKILL_NAME_RE.test(name)
  )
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

export function buildSkillCommand(command: SkillCommand, options: BuildOptions): string {
  const words = [serverCliWord(options.serverCliPath), command.subcommand]
  if (command.subcommand === 'doctor' && command.fix) words.push('--fix')
  words.push('--workspace', quoteValue(options.workspacePath), '--frame', quoteValue(options.nonce))
  if (options.libraryPath) words.push('--library', quoteValue(options.libraryPath))
  if (command.subcommand === 'enable' || command.subcommand === 'disable') {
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
    payload = JSON.parse(Buffer.from(base64, 'base64').toString('utf8'))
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
