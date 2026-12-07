/**
 * Structured `marqdo call` adapter: deterministic JSON-to-Marqdo constant encoding,
 * Analysis 3 signature & effects preflight, and JSON Schema projection.
 *
 * Consumes Analysis 3 read-only without duplicating a Marqdo parser or evaluator.
 * Every execution still routes through `MarqdoCli.execute({ action: 'call' })`.
 *
 * @module @marqdo/mqdh-harness/execution/call-adapter
 */

import type { AnalysisFunction, AnalysisParameter } from './analysis.ts'
import { formatSignature } from './analysis.ts'
import { checkArgument, ExecutionRejectedError, grantArguments } from './cli.ts'
import type { CheckedDocument, Grants, SandboxMode } from './cli.ts'

/** Maximum encoded byte length for a single `--arg name=value` entry. */
export const MAX_SINGLE_ARG_BYTES = 4096

/** Maximum total encoded byte length across all `--arg` entries in one call. */
export const MAX_TOTAL_ARGS_BYTES = 32 * 1024

const MAX_ENCODE_DEPTH = 16
const IDENTIFIER_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/

/** Parsed structured call target. */
export type ParsedCallTarget =
  | {
    readonly kind: 'path-function'
    readonly relativePath: string
    readonly functionName: string
    readonly expectedDigest: string | null
  }
  | {
    readonly kind: 'candidate-span'
    readonly relativePath: string
    readonly start: number
    readonly end: number
    readonly expectedDigest: string | null
  }

/** Checked, encoded, ready-to-approve call plan produced before spawning the CLI. */
export interface PreparedFunctionCall {
  readonly relativePath: string
  readonly qualifiedName: string
  readonly fn: AnalysisFunction
  readonly signature: string
  readonly encodedArgs: readonly string[]
  readonly mode: SandboxMode
  readonly grants: Grants
  readonly effects: readonly string[]
  readonly approvalReason: string
}

/** Canonical qualified name of an Analysis function. */
export function qualifiedFunctionName(fn: AnalysisFunction): string {
  return fn.namespace ? `${fn.namespace}.${fn.localName}` : fn.localName
}

/** Parse `<path>#<Function>` or `workspace:<path>#<start>-<end>[@<digest>]`. */
export function parseCallTarget(raw: string): ParsedCallTarget {
  const trimmed = raw.trim()
  if (trimmed === '') throw new ExecutionRejectedError('target must be a non-empty string')

  if (trimmed.startsWith('workspace:')) {
    const body = trimmed.slice('workspace:'.length)
    const atIndex = body.lastIndexOf('@')
    const location = atIndex >= 0 ? body.slice(0, atIndex) : body
    const expectedDigest = atIndex >= 0 ? body.slice(atIndex + 1) : null
    const hashIndex = location.indexOf('#')
    if (hashIndex <= 0) throw new ExecutionRejectedError(`invalid workspace candidate target: ${raw}`)
    const relativePath = location.slice(0, hashIndex)
    const tail = location.slice(hashIndex + 1)
    const spanMatch = /^(\d+)-(\d+)$/.exec(tail)
    if (spanMatch && spanMatch[1] !== undefined && spanMatch[2] !== undefined) {
      return {
        kind: 'candidate-span',
        relativePath,
        start: Number.parseInt(spanMatch[1], 10),
        end: Number.parseInt(spanMatch[2], 10),
        expectedDigest,
      }
    }
    if (tail === '') throw new ExecutionRejectedError(`missing function or span in target: ${raw}`)
    return { kind: 'path-function', relativePath, functionName: tail, expectedDigest }
  }

  const hashIndex = trimmed.indexOf('#')
  if (hashIndex <= 0 || hashIndex === trimmed.length - 1) {
    throw new ExecutionRejectedError(`target must be "<path>#<Namespace.function>" or a workspace candidate id: ${raw}`)
  }
  const relativePath = trimmed.slice(0, hashIndex).trim()
  const functionName = trimmed.slice(hashIndex + 1).trim()
  if (relativePath === '' || functionName === '') {
    throw new ExecutionRejectedError(`invalid call target: ${raw}`)
  }
  return { kind: 'path-function', relativePath, functionName, expectedDigest: null }
}

/** Strip outer `Optional<...>` wrapper if present. */
function unwrapOptionalType(typeName: string | null): { readonly optional: boolean; readonly inner: string | null } {
  if (!typeName) return { optional: false, inner: null }
  const trimmed = typeName.trim()
  const match = /^Optional<\s*(.+)\s*>$/.exec(trimmed)
  if (match && match[1] !== undefined) return { optional: true, inner: match[1].trim() }
  if (trimmed.endsWith('?')) return { optional: true, inner: trimmed.slice(0, -1).trim() }
  return { optional: false, inner: trimmed }
}

/** Extract inner element type from `List<T>`. */
function listElementType(typeName: string | null): string | null {
  if (!typeName) return null
  const match = /^List<\s*(.+)\s*>$/.exec(typeName.trim())
  return match && match[1] !== undefined ? match[1].trim() : null
}

/** Validate a JSON value against a declared Marqdo parameter type before encoding. */
export function validateParamValue(paramName: string, declaredType: string | null, value: unknown): void {
  if (value === undefined) {
    throw new ExecutionRejectedError(`parameter "${paramName}" value must not be undefined`)
  }
  const { optional, inner } = unwrapOptionalType(declaredType)
  if (value === null) {
    if (optional || inner === null || inner === 'None' || inner === 'Any') return
    throw new ExecutionRejectedError(`parameter "${paramName}" expects ${declaredType}, got null`)
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new ExecutionRejectedError(`parameter "${paramName}" must be a finite number (NaN/Infinity rejected)`)
  }
  if (!inner || inner === 'Any') return

  if (inner === 'Int') {
    if (typeof value !== 'number' || !Number.isInteger(value)) {
      throw new ExecutionRejectedError(`parameter "${paramName}" expects Int, got ${typeof value === 'number' ? String(value) : typeof value}`)
    }
    return
  }
  if (inner === 'Float' || inner === 'Number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new ExecutionRejectedError(`parameter "${paramName}" expects Float, got ${typeof value}`)
    }
    return
  }
  if (inner === 'Text' || inner === 'String') {
    if (typeof value !== 'string') {
      throw new ExecutionRejectedError(`parameter "${paramName}" expects Text, got ${typeof value}`)
    }
    return
  }
  if (inner === 'Bool' || inner === 'Boolean') {
    if (typeof value !== 'boolean') {
      throw new ExecutionRejectedError(`parameter "${paramName}" expects Bool, got ${typeof value}`)
    }
    return
  }
  if (inner === 'None') {
    throw new ExecutionRejectedError(`parameter "${paramName}" expects None (null), got ${typeof value}`)
  }
  if (inner === 'List' || inner.startsWith('List<')) {
    if (!Array.isArray(value)) {
      throw new ExecutionRejectedError(`parameter "${paramName}" expects ${inner}, got ${typeof value}`)
    }
    const itemType = listElementType(inner)
    if (itemType) {
      for (let i = 0; i < value.length; i++) {
        validateParamValue(`${paramName}[${String(i)}]`, itemType, value[i])
      }
    }
    return
  }
  if (inner === 'Record' || inner === 'Map' || inner.startsWith('Map<') || inner.startsWith('Record<')) {
    if (typeof value !== 'object' || Array.isArray(value)) {
      throw new ExecutionRejectedError(`parameter "${paramName}" expects ${inner}, got ${Array.isArray(value) ? 'array' : typeof value}`)
    }
  }
}

/**
 * Deterministically encode a JSON value into a Marqdo CLI constant expression literal
 * compatible with `marqdo-cli/crates/cli/src/args.rs` and `marqdo-expression`.
 */
export function encodeMarqdoLiteral(value: unknown, declaredType: string | null = null, depth = 0): string {
  if (depth > MAX_ENCODE_DEPTH) {
    throw new ExecutionRejectedError(`argument value exceeds maximum nesting depth (${String(MAX_ENCODE_DEPTH)})`)
  }
  if (value === null) return 'None'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new ExecutionRejectedError('argument number must be finite (NaN/Infinity rejected)')
    }
    const { inner } = unwrapOptionalType(declaredType)
    if (inner === 'Int') {
      if (!Number.isInteger(value)) {
        throw new ExecutionRejectedError(`Int argument requires an integer, got ${String(value)}`)
      }
      return String(Object.is(value, -0) ? 0 : value)
    }
    if (inner === 'Float' && Number.isInteger(value)) {
      return `${String(Object.is(value, -0) ? 0 : value)}.0`
    }
    return String(Object.is(value, -0) ? 0 : value)
  }
  if (typeof value === 'string') {
    if (value.includes('\0')) {
      throw new ExecutionRejectedError('string argument must not contain NUL bytes')
    }
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    const { inner } = unwrapOptionalType(declaredType)
    const itemType = listElementType(inner)
    const encodedItems = value.map(item => encodeMarqdoLiteral(item, itemType, depth + 1))
    return `[${encodedItems.join(', ')}]`
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record).sort()
    const entries: string[] = []
    for (const key of keys) {
      if (key.includes('\0')) throw new ExecutionRejectedError('record key must not contain NUL bytes')
      const encodedKey = IDENTIFIER_KEY_RE.test(key) ? key : JSON.stringify(key)
      entries.push(`${encodedKey}: ${encodeMarqdoLiteral(record[key], null, depth + 1)}`)
    }
    return `{${entries.join(', ')}}`
  }
  throw new ExecutionRejectedError(`unsupported JSON parameter type: ${typeof value}`)
}

/** Convert a single Marqdo type name from Analysis 3 into a JSON Schema fragment. */
function marqdoTypeToJsonSchema(typeName: string | null): Record<string, unknown> {
  const { optional, inner } = unwrapOptionalType(typeName)
  const wrapOptional = (schema: Record<string, unknown>): Record<string, unknown> => {
    if (!optional) return schema
    if (typeof schema.type === 'string') return { ...schema, type: [schema.type, 'null'] }
    return { anyOf: [schema, { type: 'null' }] }
  }
  if (!inner || inner === 'Any') return {}
  if (inner === 'Int') return wrapOptional({ type: 'integer' })
  if (inner === 'Float' || inner === 'Number') return wrapOptional({ type: 'number' })
  if (inner === 'Text' || inner === 'String') return wrapOptional({ type: 'string' })
  if (inner === 'Bool' || inner === 'Boolean') return wrapOptional({ type: 'boolean' })
  if (inner === 'None') return { type: 'null' }
  if (inner === 'List' || inner.startsWith('List<')) {
    const elem = listElementType(inner)
    return wrapOptional({ type: 'array', items: elem ? marqdoTypeToJsonSchema(elem) : {} })
  }
  if (inner === 'Record' || inner === 'Map' || inner.startsWith('Map<') || inner.startsWith('Record<')) {
    return wrapOptional({ type: 'object', additionalProperties: true })
  }
  return {}
}

/** Derive a JSON Schema object for an Analysis 3 function's parameters. */
export function functionParamsJsonSchema(fn: AnalysisFunction): Record<string, unknown> {
  const properties: Record<string, unknown> = {}
  const required: string[] = []
  for (const param of fn.parameters) {
    const prop = marqdoTypeToJsonSchema(param.type)
    const descParts: string[] = []
    if (param.type) descParts.push(`Marqdo type: ${param.type}`)
    if (param.default !== null) descParts.push('optional (has default)')
    properties[param.name] = {
      ...prop,
      ...(descParts.length > 0 ? { description: descParts.join('; ') } : {}),
    }
    if (param.required && param.default === null) {
      required.push(param.name)
    }
  }
  return {
    type: 'object',
    additionalProperties: false,
    properties,
    ...(required.length > 0 ? { required } : {}),
  }
}

/** Extract parameter default summary from Analysis 3. */
export function functionDefaultsMap(fn: AnalysisFunction): Record<string, unknown> {
  const defaults: Record<string, unknown> = {}
  for (const param of fn.parameters) {
    if (param.default !== null) defaults[param.name] = param.default
  }
  return defaults
}

/** Concrete side-effect categories declared in Analysis 3 `fn.effects`. */
function concreteEffectsOf(effects: readonly string[]): string[] {
  return effects
    .map(e => e.trim().toLowerCase())
    .filter(e => e !== '' && e !== 'pure' && e !== 'none' && e !== 'unknown')
}

function hasAnyGrants(grants: Grants): boolean {
  return Boolean(
    grants.read?.length || grants.write?.length || grants.net?.length
    || grants.env?.length || grants.process?.length || grants.random || grants.foreign,
  )
}

/** Derive or validate sandbox mode and resource grants against declared Analysis 3 effects. */
export function resolveCallSandbox(
  fn: AnalysisFunction,
  requestedMode?: SandboxMode,
  requestedGrants: Grants = {},
): { readonly mode: SandboxMode; readonly grants: Grants; readonly concreteEffects: readonly string[] } {
  const concrete = concreteEffectsOf(fn.effects)
  if (concrete.length === 0) {
    const mode = requestedMode ?? 'pure'
    if (mode === 'pure' && hasAnyGrants(requestedGrants)) {
      throw new ExecutionRejectedError('pure mode cannot carry resource grants')
    }
    // Validate grant syntax even when caller explicitly selects project/strict.
    grantArguments(mode, requestedGrants)
    return { mode, grants: requestedGrants, concreteEffects: concrete }
  }

  // Function declares explicit side effects.
  const mode = requestedMode ?? 'project'
  if (mode === 'pure') {
    throw new ExecutionRejectedError(
      `function ${qualifiedFunctionName(fn)} declares effects [${concrete.join(', ')}] and cannot run in pure mode; specify mode="project" or "strict" with matching grants`,
    )
  }
  grantArguments(mode, requestedGrants)

  const missing: string[] = []
  const unknownPermissions: string[] = []
  for (const effect of concrete) {
    if (effect === 'fs.read' || effect === 'read' || effect === 'io.read') {
      if (!(requestedGrants.read?.length)) missing.push('grants.read')
    } else if (effect === 'fs.write' || effect === 'write' || effect === 'io.write') {
      if (!(requestedGrants.write?.length)) missing.push('grants.write')
    } else if (effect === 'net' || effect === 'network' || effect.startsWith('net.')) {
      if (!(requestedGrants.net?.length)) missing.push('grants.net')
    } else if (effect === 'env' || effect.startsWith('env.')) {
      if (!(requestedGrants.env?.length)) missing.push('grants.env')
    } else if (effect === 'process' || effect === 'exec' || effect.startsWith('process.')) {
      if (!(requestedGrants.process?.length)) missing.push('grants.process')
    } else if (effect === 'random') {
      if (requestedGrants.random !== true) missing.push('grants.random=true')
    } else if (effect === 'foreign') {
      if (requestedGrants.foreign !== true) missing.push('grants.foreign=true')
    } else {
      unknownPermissions.push(effect)
    }
  }
  if (unknownPermissions.length > 0) {
    throw new ExecutionRejectedError(
      `function ${qualifiedFunctionName(fn)} declares unknown required permission(s) [${unknownPermissions.join(', ')}]; cannot safely authorize or execute`,
    )
  }
  if (missing.length > 0) {
    throw new ExecutionRejectedError(
      `function ${qualifiedFunctionName(fn)} declares effects [${concrete.join(', ')}] requiring ${missing.join(', ')}`,
    )
  }
  return { mode, grants: requestedGrants, concreteEffects: concrete }
}

/** Resolve one unambiguous Analysis function for a parsed target. */
export function resolveAnalysisFunction(checked: CheckedDocument, target: ParsedCallTarget): AnalysisFunction {
  if (target.expectedDigest && target.expectedDigest !== checked.sourceDigest) {
    throw new ExecutionRejectedError(
      `source digest changed for ${checked.relativePath} (expected ${target.expectedDigest}, current ${checked.sourceDigest}); re-check before calling`,
    )
  }
  const fns = checked.analysis.functions
  if (target.kind === 'candidate-span') {
    const exact = fns.filter(fn => fn.span !== null && fn.span.start === target.start && fn.span.end === target.end)
    if (exact.length === 1 && exact[0] !== undefined) return exact[0]
    throw new ExecutionRejectedError(
      `no unique function matches span ${String(target.start)}-${String(target.end)} in ${checked.relativePath}`,
    )
  }
  const exactQualified = fns.filter(fn => qualifiedFunctionName(fn) === target.functionName || fn.id === target.functionName)
  if (exactQualified.length === 1 && exactQualified[0] !== undefined) return exactQualified[0]
  if (exactQualified.length > 1) {
    throw new ExecutionRejectedError(`ambiguous function "${target.functionName}" in ${checked.relativePath}`)
  }
  const byLocal = fns.filter(fn => fn.localName === target.functionName)
  if (byLocal.length === 1 && byLocal[0] !== undefined) return byLocal[0]
  if (byLocal.length > 1) {
    const candidates = byLocal.map(qualifiedFunctionName).join(', ')
    throw new ExecutionRejectedError(
      `ambiguous unqualified function "${target.functionName}" in ${checked.relativePath}; disambiguate using one of: ${candidates}`,
    )
  }
  const available = fns.map(qualifiedFunctionName).join(', ') || '(none)'
  throw new ExecutionRejectedError(
    `function "${target.functionName}" not found in ${checked.relativePath}; available: ${available}`,
  )
}

function summarizeGrants(grants: Grants): string {
  const parts: string[] = []
  for (const key of ['read', 'write', 'net', 'env', 'process'] as const) {
    const list = grants[key]
    if (list && list.length > 0) parts.push(`${key}=${list.join(',')}`)
  }
  if (grants.random) parts.push('random')
  if (grants.foreign) parts.push('foreign')
  return parts.length > 0 ? parts.join(' ') : 'no resource grants'
}

/**
 * Validate parameters, encode Marqdo constant literals, verify sandbox/grants,
 * and assemble the approval prompt before executing `marqdo call`.
 */
export function prepareFunctionCall(options: {
  readonly checked: CheckedDocument
  readonly target: ParsedCallTarget
  readonly params?: Record<string, unknown> | undefined
  readonly mode?: SandboxMode | undefined
  readonly grants?: Grants | undefined
  readonly ruleSource?: string | undefined
}): PreparedFunctionCall {
  const { checked, target } = options
  const errors = checked.analysis.diagnostics.filter(d => d.severity === 'error')
  if (errors.length > 0) {
    throw new ExecutionRejectedError(
      `document ${checked.relativePath} has ${String(errors.length)} static check error(s): ${errors[0]?.message ?? 'unknown error'}`,
    )
  }

  const fn = resolveAnalysisFunction(checked, target)
  const qualifiedName = qualifiedFunctionName(fn)
  const signature = formatSignature(fn)
  const params = options.params ?? {}
  if (typeof params !== 'object' || params === null || Array.isArray(params)) {
    throw new ExecutionRejectedError('params must be a JSON object mapping parameter names to values')
  }

  const paramMap = new Map<string, AnalysisParameter>(fn.parameters.map(p => [p.name, p]))
  // 1. Reject unknown parameter names fail-closed.
  for (const key of Object.keys(params)) {
    if (!paramMap.has(key)) {
      throw new ExecutionRejectedError(
        `unknown parameter "${key}" for ${signature}; declared parameters: ${fn.parameters.map(p => p.name).join(', ') || '(none)'}`,
      )
    }
  }
  // 2. Reject missing required parameters (those without defaults).
  for (const param of fn.parameters) {
    const provided = Object.prototype.hasOwnProperty.call(params, param.name) && params[param.name] !== undefined
    if (!provided && param.required && param.default === null) {
      throw new ExecutionRejectedError(
        `missing required parameter "${param.name}"${param.type ? ` (${param.type})` : ''} for ${signature}`,
      )
    }
  }

  // 3. Validate types and encode each provided parameter deterministically.
  const encodedArgs: string[] = []
  let totalBytes = 0
  for (const param of fn.parameters) {
    if (!Object.prototype.hasOwnProperty.call(params, param.name)) continue
    const rawValue = params[param.name]
    if (rawValue === undefined) continue
    validateParamValue(param.name, param.type, rawValue)
    const literal = encodeMarqdoLiteral(rawValue, param.type)
    const pair = checkArgument(`${param.name}=${literal}`, MAX_SINGLE_ARG_BYTES)
    totalBytes += Buffer.byteLength(pair, 'utf8')
    if (totalBytes > MAX_TOTAL_ARGS_BYTES) {
      throw new ExecutionRejectedError(
        `total encoded arguments exceed limit (${String(MAX_TOTAL_ARGS_BYTES)} bytes); pass smaller structured inputs`,
      )
    }
    encodedArgs.push(pair)
  }

  // 4. Resolve sandbox mode & grants from Analysis 3 effects.
  const { mode, grants } = resolveCallSandbox(fn, options.mode, options.grants ?? {})
  const effectsLabel = fn.effects.length > 0 ? fn.effects.join(', ') : 'none'
  const argsSummary = encodedArgs.length > 0 ? encodedArgs.join(', ') : '(no args)'
  const ruleLine = options.ruleSource ? `Rule source: ${options.ruleSource}; ` : ''
  const approvalReason = `${ruleLine}Call ${checked.relativePath}#${signature} with (${argsSummary}); effects=[${effectsLabel}]; mode=${mode}, ${summarizeGrants(grants)}; Analysis ${checked.analysis.digest}`

  return {
    relativePath: checked.relativePath,
    qualifiedName,
    fn,
    signature,
    encodedArgs,
    mode,
    grants,
    effects: fn.effects,
    approvalReason,
  }
}
