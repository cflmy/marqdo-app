/**
 * Opt-in workspace `.mq.md` Function-as-Tool projection manager (#55 M3).
 *
 * Users explicitly opt in specific checked `.mq.md` documents in
 * `<workspace>/.mqdh/function-tools.json`. Exported functions are projected into
 * strongly-typed tool descriptors with isolated `mq_fn__` names, strict count
 * limits, and `source_digest` binding so stale signatures are never executed.
 *
 * @module @marqdo/mqdh-harness/execution/function-tools
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isFile } from '../core/fsx.ts'
import type { CheckedDocument } from './cli.ts'
import { documentPath } from './cli.ts'
import { formatSignature } from './analysis.ts'
import { functionDefaultsMap, functionParamsJsonSchema, qualifiedFunctionName } from './call-adapter.ts'

/** Hard upper bound on dynamically projected `.mq.md` function tools per workspace. */
export const MAX_PROJECTED_FUNCTION_TOOLS = 24

/** Namespace prefix isolating projected `.mq.md` functions from built-in tools. */
export const PROJECTED_TOOL_PREFIX = 'mq_fn__'

const CONFIG_REL_PATH = '.mqdh/function-tools.json'

/** Persisted workspace opt-in configuration for Function-as-Tool projection. */
export interface FunctionToolsConfig {
  readonly enabled: boolean
  readonly documents: readonly string[]
  readonly maxTools: number
}

/** One projected function descriptor bound to a verified Analysis 3 snapshot. */
export interface ProjectedFunctionTool {
  readonly toolName: string
  readonly target: string
  readonly relativePath: string
  readonly qualifiedName: string
  readonly signature: string
  readonly effects: readonly string[]
  readonly sourceDigest: string
  readonly analysisDigest: string
  readonly paramSchema: Record<string, unknown>
  readonly defaults: Record<string, unknown>
  readonly description: string
}

/** Snapshot of all opt-in projected function tools and any skipped/stale diagnostics. */
export interface FunctionToolsProjection {
  readonly config: FunctionToolsConfig
  readonly tools: readonly ProjectedFunctionTool[]
  readonly truncated: boolean
  readonly warnings: readonly string[]
}

function sanitizeIdentifier(value: string): string {
  return value
    .replace(/\.mq\.md$/i, '')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase() || 'fn'
}

/** Deterministic isolated tool name for a workspace `.mq.md` function. */
export function projectedToolName(relativePath: string, qualifiedName: string): string {
  const docPart = sanitizeIdentifier(relativePath).slice(0, 24)
  const fnPart = sanitizeIdentifier(qualifiedName).slice(0, 28)
  return `${PROJECTED_TOOL_PREFIX}${docPart}__${fnPart}`
}

/** Extract a concise bounded Markdown description around the function's heading/body. */
export function extractSectionSummary(sourceText: string, start: number | null, end: number | null): string {
  if (start === null || end === null || start < 0 || end <= start) return ''
  const slice = Buffer.from(sourceText, 'utf8').subarray(start, Math.min(end, start + 1024)).toString('utf8')
  const proseLines = slice
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line !== '' && !line.startsWith('#') && !line.startsWith('`'))
  const summary = proseLines.join(' ').trim()
  return summary.length > 240 ? `${summary.slice(0, 237)}...` : summary
}

/** Manage opt-in workspace `.mq.md` function tool projection. */
export class FunctionToolRegistry {
  readonly #workspace: () => string
  readonly #check: (relativePath: string) => Promise<CheckedDocument>
  readonly #cached = new Map<string, { readonly sourceDigest: string; readonly tools: readonly ProjectedFunctionTool[] }>()

  constructor(deps: {
    readonly workspace: () => string
    readonly check: (relativePath: string) => Promise<CheckedDocument>
  }) {
    this.#workspace = deps.workspace
    this.#check = deps.check
  }

  /** Read the workspace opt-in configuration (defaults to disabled/empty). */
  async readConfig(): Promise<FunctionToolsConfig> {
    const file = join(this.#workspace(), CONFIG_REL_PATH)
    if (!(await isFile(file))) {
      return { enabled: false, documents: [], maxTools: MAX_PROJECTED_FUNCTION_TOOLS }
    }
    try {
      const parsed = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
      const enabled = parsed.enabled === true
      const rawDocs = Array.isArray(parsed.documents)
        ? parsed.documents.filter((d): d is string => typeof d === 'string' && d.trim() !== '')
        : []
      const uniqueDocs = [...new Set(rawDocs.map(d => d.trim().replaceAll('\\', '/')))]
      const rawMax = typeof parsed.maxTools === 'number' && Number.isInteger(parsed.maxTools) ? parsed.maxTools : MAX_PROJECTED_FUNCTION_TOOLS
      const maxTools = Math.max(1, Math.min(rawMax, MAX_PROJECTED_FUNCTION_TOOLS))
      return { enabled, documents: uniqueDocs, maxTools }
    } catch {
      return { enabled: false, documents: [], maxTools: MAX_PROJECTED_FUNCTION_TOOLS }
    }
  }

  /** Save opt-in workspace function tools configuration after validating all document paths. */
  async writeConfig(next: {
    readonly enabled: boolean
    readonly documents: readonly string[]
    readonly maxTools?: number | undefined
  }): Promise<FunctionToolsConfig> {
    const ws = this.#workspace()
    const cleanDocs: string[] = []
    for (const raw of next.documents) {
      const normalized = raw.trim().replaceAll('\\', '/')
      if (!normalized.endsWith('.mq.md')) {
        throw new Error(`function tool document must be a .mq.md file: ${raw}`)
      }
      documentPath(ws, normalized)
      if (!cleanDocs.includes(normalized)) cleanDocs.push(normalized)
    }
    const maxTools = Math.max(1, Math.min(next.maxTools ?? MAX_PROJECTED_FUNCTION_TOOLS, MAX_PROJECTED_FUNCTION_TOOLS))
    const config: FunctionToolsConfig = {
      enabled: next.enabled === true,
      documents: cleanDocs,
      maxTools,
    }
    const file = join(ws, CONFIG_REL_PATH)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, `${JSON.stringify(config, null, 2)}\n`, 'utf8')
    this.#cached.clear()
    return config
  }

  /** Compute current projected function tools, refreshing automatically whenever any document's `sourceDigest` changes. */
  async project(): Promise<FunctionToolsProjection> {
    const config = await this.readConfig()
    if (!config.enabled || config.documents.length === 0) {
      return { config, tools: [], truncated: false, warnings: [] }
    }
    const ws = this.#workspace()
    const tools: ProjectedFunctionTool[] = []
    const usedNames = new Set<string>()
    const warnings: string[] = []
    let truncated = false

    for (const relPath of config.documents) {
      let checked: CheckedDocument
      try {
        checked = await this.#check(relPath)
      } catch (error) {
        warnings.push(`${relPath}: check failed (${error instanceof Error ? error.message : String(error)})`)
        continue
      }
      const errors = checked.analysis.diagnostics.filter(d => d.severity === 'error')
      if (errors.length > 0) {
        warnings.push(`${relPath}: skipped due to ${String(errors.length)} static error(s)`)
        continue
      }
      const existing = this.#cached.get(relPath)
      let docTools: readonly ProjectedFunctionTool[]
      if (existing && existing.sourceDigest === checked.sourceDigest) {
        docTools = existing.tools
      } else {
        const abs = documentPath(ws, relPath)
        const sourceText = await readFile(abs, 'utf8').catch(() => '')
        const built: ProjectedFunctionTool[] = []
        for (const fn of checked.analysis.functions) {
          const qName = qualifiedFunctionName(fn)
          const signature = formatSignature(fn)
          const summary = extractSectionSummary(sourceText, fn.span?.start ?? null, fn.span?.end ?? null)
          const effectsText = fn.effects.length > 0 ? fn.effects.join(', ') : 'none'
          built.push({
            toolName: projectedToolName(relPath, qName),
            target: `${relPath}#${qName}`,
            relativePath: relPath,
            qualifiedName: qName,
            signature,
            effects: fn.effects,
            sourceDigest: checked.sourceDigest,
            analysisDigest: checked.analysis.digest,
            paramSchema: functionParamsJsonSchema(fn),
            defaults: functionDefaultsMap(fn),
            description: `${summary ? `${summary} — ` : ''}Marqdo function ${signature} from ${relPath} (effects: ${effectsText}). Executes through approved marqdo call + Observation 1.`,
          })
        }
        docTools = built
        this.#cached.set(relPath, { sourceDigest: checked.sourceDigest, tools: docTools })
      }

      for (const item of docTools) {
        if (tools.length >= config.maxTools) {
          truncated = true
          warnings.push(`projected tool cap reached (${String(config.maxTools)}); remaining functions omitted`)
          break
        }
        let toolName = item.toolName
        let suffix = 2
        while (usedNames.has(toolName)) {
          toolName = `${item.toolName}_${String(suffix++)}`
        }
        usedNames.add(toolName)
        tools.push(toolName === item.toolName ? item : { ...item, toolName })
      }
      if (truncated) break
    }

    return { config, tools, truncated, warnings }
  }
}
