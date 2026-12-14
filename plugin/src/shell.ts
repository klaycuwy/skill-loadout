// POSIX quoting and terminal text cleanup.

import { randomBytes } from 'node:crypto'

// Strips OSC, DCS/SOS/PM/APC, CSI, charset, and 2-byte ESC sequences.
const ANSI_ESCAPE_RE =
  /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[PX^_][\s\S]*?(?:\x1b\\|\x07)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[()][0-9A-Za-z]|\x1b[@-Z\\-_]/g

/** Single-quotes a value safely for POSIX sh / bash / zsh. */
export function posixSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/** Removes ANSI escape sequences and splits on any line ending, including a lone `\r`. */
export function cleanTerminalLines(lines: readonly string[]): string[] {
  return lines.flatMap((line) =>
    line.replace(ANSI_ESCAPE_RE, '').replace(/\r+$/, '').split(/\r\n|\r|\n/)
  )
}

export function createNonce(): string {
  return randomBytes(12).toString('hex')
}

/** A newline or tab typed into an interactive shell is not data, so such values are refused. */
export function hasControlCharacters(value: string): boolean {
  return /[\x00-\x1f\x7f]/.test(value)
}
