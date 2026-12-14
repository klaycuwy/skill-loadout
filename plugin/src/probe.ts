// Pure helpers for constructing the POSIX shell probe command and parsing terminal output.

const BEGIN_PREFIX = 'OSK_BEGIN'
const END_PREFIX = 'OSK_END'
const END_SUFFIX = 'END'

// Strips OSC, DCS/SOS/PM/APC, CSI, charset, and 2-byte ESC sequences.
const ANSI_ESCAPE_RE =
  /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[PX^_][\s\S]*?(?:\x1b\\|\x07)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[()][0-9A-Za-z]|\x1b[@-Z\\-_]/g

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function createNonce(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 16)
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
}

/** Single-quotes a value safely for POSIX sh / bash / zsh. */
export function posixSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/**
 * Builds a POSIX shell command that changes into `workspacePath`, prints a begin marker,
 * runs `pwd`, `node -v`, and `uname -n`, and prints an end marker containing the exit status.
 *
 * The marker prefixes and nonce are kept separate in `printf` so the echoed command line
 * never contains the full begin or end marker string.
 */
export function buildProbeCommand(workspacePath: string, nonce: string): string {
  const quotedPath = posixSingleQuote(workspacePath)
  const quotedNonce = posixSingleQuote(nonce)
  return [
    `n=${quotedNonce}`,
    `printf '\\n%s_%s\\n' '${BEGIN_PREFIX}' "$n"`,
    `if cd ${quotedPath}; then st=0; pwd || st=$?; node -v || st=$?; uname -n || st=$?; else st=$?; fi`,
    `printf '%s_%s:%d:%s\\n' '${END_PREFIX}' "$n" "$st" '${END_SUFFIX}'`
  ].join('; ')
}

/** Removes ANSI terminal escape sequences and carriage returns. */
export function cleanTerminalText(text: string): string {
  return text.replace(ANSI_ESCAPE_RE, '').replace(/\r/g, '')
}

export type ProbeExtraction =
  | { found: false }
  | { found: true; output: string; exitCode: number }

/**
 * Extracts text between the begin and end markers for `nonce` from cleaned terminal output.
 * Ignores any echoed command line because the command never contains the joined marker text.
 */
export function extractProbeOutput(cleanedText: string, nonce: string): ProbeExtraction {
  const beginMarker = `${BEGIN_PREFIX}_${nonce}`
  const beginIdx = cleanedText.indexOf(beginMarker)
  if (beginIdx === -1) {
    return { found: false }
  }

  let contentStart = beginIdx + beginMarker.length
  while (
    contentStart < cleanedText.length &&
    (cleanedText[contentStart] === ' ' || cleanedText[contentStart] === '\t')
  ) {
    contentStart++
  }
  if (cleanedText[contentStart] === '\n') {
    contentStart++
  }

  const rest = cleanedText.slice(contentStart)
  const endRe = new RegExp(`${END_PREFIX}_${escapeRegExp(nonce)}:(\\d+):${END_SUFFIX}`)
  const match = endRe.exec(rest)
  if (!match) {
    return { found: false }
  }

  let output = rest.slice(0, match.index)
  if (output.endsWith('\n')) {
    output = output.slice(0, -1)
  }

  return {
    found: true,
    output,
    exitCode: Number.parseInt(match[1], 10)
  }
}
