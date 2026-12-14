// Error type shared by the worker modules: a stable `code` the panel can branch on.

export type SkillSyncErrorOptions = {
  /** Last lines read from the remote terminal, when there were any. */
  output?: string
  /** True when the local `orca` CLI answered `ok: false`, so the request was not carried out. */
  rejected?: boolean
}

export class SkillSyncError extends Error {
  code: string
  output?: string
  rejected: boolean

  constructor(code: string, message: string, options: SkillSyncErrorOptions = {}) {
    super(message)
    this.name = 'SkillSyncError'
    this.code = code
    this.output = options.output
    this.rejected = options.rejected === true
  }
}

export function cancelledError(): SkillSyncError {
  return new SkillSyncError('cancelled', 'The request was cancelled.')
}

export function errorMessageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
