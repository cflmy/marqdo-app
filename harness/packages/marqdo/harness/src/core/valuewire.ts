/**
 * ValueWire correctness at the JSON boundary.
 *
 * Marqdo integers cross the boundary as `{ type: "int", decimal: "…" }`; a plain
 * JSON number must never silently lose precision. Before a tool returns a value
 * to DSH, the Harness scans the captured JSON for numeric literals that cannot
 * round-trip through a JavaScript number and fails closed.
 *
 * @module @marqdo/mqdh-harness/core/valuewire
 */

/** One unsafe numeric literal found outside a JSON string. */
export interface UnsafeNumber {
  readonly offset: number
  readonly literal: string
  readonly reason: string
}

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y

/**
 * Scan JSON text for numeric literals that a JavaScript `number` cannot
 * represent exactly. Quoted strings (including `decimal` fields) are skipped.
 */
export function scanUnsafeNumbers(json: string): UnsafeNumber[] {
  const unsafe: UnsafeNumber[] = []
  let index = 0
  while (index < json.length) {
    const char = json[index]
    if (char === undefined) break
    if (char === '"') {
      index++
      while (index < json.length) {
        const inner = json[index]
        if (inner === undefined) break
        if (inner === '\\') index += 2
        else if (inner === '"') { index++; break }
        else index++
      }
      continue
    }
    if (char === '-' || (char >= '0' && char <= '9')) {
      NUMBER.lastIndex = index
      const match = NUMBER.exec(json)
      if (match) {
        const literal = match[0]
        const reason = unsafeReason(literal)
        if (reason) unsafe.push({ offset: index, literal, reason })
        index += literal.length
        continue
      }
    }
    index++
  }
  return unsafe
}

/** Why one literal loses precision, or `undefined` when it is safe. */
function unsafeReason(literal: string): string | undefined {
  if (!/^-?\d+$/.test(literal)) return undefined
  const negative = literal.startsWith('-')
  const digits = (negative ? literal.slice(1) : literal).replace(/^0+(?=\d)/, '')
  if (digits.length > 16) return 'integer has more than 16 digits'
  const numeric = Number(literal)
  if (!Number.isSafeInteger(numeric)) return 'integer exceeds the safe JavaScript range'
  return undefined
}

/** Parse JSON after proving every numeric literal round-trips exactly. */
export function safeJsonParse<T = unknown>(text: string): T {
  const unsafe = scanUnsafeNumbers(text)
  const first = unsafe[0]
  if (first !== undefined) {
    throw new Error(`ValueWire precision loss at offset ${first.offset}: ${first.reason} (${first.literal})`)
  }
  return JSON.parse(text) as T
}

/** Render a Marqdo integer value without converting it to a JS number. */
export function wireInteger(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  if (record.type === 'int' && typeof record.decimal === 'string' && /^-?\d+$/.test(record.decimal)) {
    return record.decimal
  }
  if (record.type === 'float' && typeof record.decimal === 'string') return record.decimal
  return undefined
}
