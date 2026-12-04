/**
 * Redaction for local diagnostic reports.
 *
 * A report is written locally first and may be sent to an issue tracker only
 * after the user reviews it. Redaction removes the home/workspace paths,
 * host/user identifiers, configured secrets and token-like fields before any
 * bytes reach disk, so a later "submit" cannot leak what was never stored.
 *
 * @module @marqdo/mqdh-harness/diagnostics/redact
 */

import { homedir, hostname, userInfo } from 'node:os'
import { resolve } from 'node:path'

/** Inputs that make a redaction run reproducible. */
export interface RedactionContext {
  /** Application home path. */
  readonly home?: string | undefined
  /** Workspace path. */
  readonly workspace?: string | undefined
  /** Additional secret values (tokens, passwords). */
  readonly secrets?: readonly string[] | undefined
}

/** Result of redacting one text or value tree. */
export interface RedactionResult {
  readonly text: string
  readonly fields_removed: readonly string[]
}

/** Keys whose values are never persisted. */
const SENSITIVE_KEY = /(?:^|_)(?:token|secret|password|passwd|authorization|cookie|credential|api[_-]?key|private[_-]?key)(?:$|_)/i

/** Values shorter than this are not treated as secrets (avoids over-redaction). */
const MINIMUM_SECRET_LENGTH = 8

/** Escape a literal for use in a regular expression. */
function escaped(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Replace every occurrence of a literal. */
function replaceAll(text: string, needle: string, replacement: string): string {
  if (needle.trim() === '') return text
  return text.split(needle).join(replacement)
}

/** Secret values from the environment, excluding public keys. */
export function environmentSecrets(env: NodeJS.ProcessEnv = process.env): string[] {
  const secrets: string[] = []
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined || value.length < MINIMUM_SECRET_LENGTH) continue
    if (!SENSITIVE_KEY.test(name)) continue
    if (name === 'MQDH_RELEASE_PUBLIC_KEY') continue
    secrets.push(value)
  }
  return secrets
}

/**
 * Redact one text document.
 * @param text - candidate text.
 * @param context - paths and extra secrets.
 */
export function redactText(text: string, context: RedactionContext = {}): RedactionResult {
  let output = text
  const removed: string[] = []
  const home = context.home === undefined || context.home.trim() === '' ? undefined : resolve(context.home)
  if (home !== undefined) {
    const before = output
    output = replaceAll(output, home, '$MQDH_HOME')
    if (before !== output) removed.push('absolute_home_path')
  }
  if (context.workspace !== undefined && context.workspace.trim() !== '') {
    const workspace = resolve(context.workspace)
    const before = output
    output = replaceAll(output, workspace, '$WORKSPACE')
    if (before !== output) removed.push('absolute_workspace_path')
  }
  const userHome = homedir()
  if (userHome !== home && userHome !== '') {
    const before = output
    output = replaceAll(output, userHome, '$HOME')
    if (before !== output) removed.push('user_home_path')
  }
  const machine = hostname()
  if (machine !== '' && machine.length >= 3) {
    const before = output
    output = replaceAll(output, machine, '$HOST')
    if (before !== output) removed.push('hostname')
  }
  try {
    const user = userInfo().username
    if (user.length >= 3 && !/^(root|user|runner|node)$/i.test(user)) {
      const before = output
      output = output.replace(new RegExp(`\\b${escaped(user)}\\b`, 'g'), '$USER')
      if (before !== output) removed.push('username')
    }
  } catch (error) {
    void error
  }
  for (const secret of [...(context.secrets ?? []), ...environmentSecrets()]) {
    if (secret.length < MINIMUM_SECRET_LENGTH) continue
    const before = output
    output = replaceAll(output, secret, '$SECRET')
    if (before !== output) removed.push('secret_value')
  }
  const beforeTokens = output
  output = output
    .replace(/(authorization\s*[:=]\s*)(?:bearer\s+)?[^\s,;"']+/gi, '$1$REDACTED')
    .replace(/((?:token|secret|password|api[_-]?key)\s*[:=]\s*)[^\s,;"']+/gi, '$1$REDACTED')
    .replace(/\/\/[^/\s:@]+:[^/\s@]+@/g, '//$CREDENTIALS@')
  if (beforeTokens !== output) removed.push('credential_literal')
  return { text: output, fields_removed: [...new Set(removed)] }
}

/**
 * Recursively redact a JSON-like value.
 * @param value - untrusted structured detail.
 * @param context - paths and extra secrets.
 * @returns a bounded, redacted value and the removed field paths.
 */
export function redactValue(value: unknown, context: RedactionContext = {}): { value: unknown; fields_removed: string[] } {
  const removed: string[] = []
  const walk = (current: unknown, path: string, depth: number): unknown => {
    if (depth > 8) return '[truncated: depth]'
    if (typeof current === 'string') {
      const limit = 8 * 1024
      const clipped = current.length > limit ? `${current.slice(0, limit)}…[truncated]` : current
      const result = redactText(clipped, context)
      removed.push(...result.fields_removed.map(field => `${path}:${field}`))
      return result.text
    }
    if (typeof current === 'number' || typeof current === 'boolean' || current === null) return current
    if (Array.isArray(current)) {
      return current.slice(0, 100).map((item, index) => walk(item, `${path}[${index}]`, depth + 1))
    }
    if (typeof current === 'object') {
      const result: Record<string, unknown> = {}
      const entries = Object.entries(current).slice(0, 100)
      for (const [key, child] of entries) {
        if (SENSITIVE_KEY.test(key)) {
          removed.push(`${path}.${key}`)
          continue
        }
        result[key] = walk(child, path === '' ? key : `${path}.${key}`, depth + 1)
      }
      return result
    }
    return '[unsupported value]'
  }
  return { value: walk(value, '', 0), fields_removed: [...new Set(removed)] }
}
