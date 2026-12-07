/**
 * Unit and real-CLI integration tests for structured `marqdo call` adapter & Function-as-Tool projection (#55).
 */

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { MdhRuntime } from '../src/runtime.ts'
import { createProjectedFunctionTools, createTools } from '../src/tools/index.ts'
import {
  encodeMarqdoLiteral,
  functionParamsJsonSchema,
  MAX_SINGLE_ARG_BYTES,
  parseCallTarget,
  prepareFunctionCall,
  resolveCallSandbox,
} from '../src/execution/call-adapter.ts'
import { PROJECTED_TOOL_PREFIX } from '../src/execution/function-tools.ts'
import type { AnalysisFunction } from '../src/execution/analysis.ts'

const REAL_MARQDO_BIN = process.env.MARQDO_BIN
  || (existsSync('$HOME/marqdo/.build/cli-target/release/marqdo')
    ? '$HOME/marqdo/.build/cli-target/release/marqdo'
    : undefined)

async function withRuntime<T>(fn: (runtime: MdhRuntime, workspace: string) => Promise<T>): Promise<T> {
  const root = await mkdtemp(join(tmpdir(), 'mqdh-call-test-'))
  const home = join(root, 'home')
  const workspace = join(root, 'workspace')
  const prev = process.env.MQDH_CLI_BIN
  if (REAL_MARQDO_BIN) process.env.MQDH_CLI_BIN = REAL_MARQDO_BIN
  else delete process.env.MQDH_CLI_BIN
  try {
    const runtime = await MdhRuntime.create({ home, workspace })
    return await fn(runtime, workspace)
  } finally {
    if (prev === undefined) delete process.env.MQDH_CLI_BIN
    else process.env.MQDH_CLI_BIN = prev
    await rm(root, { recursive: true, force: true })
  }
}

test('encodeMarqdoLiteral handles all Marqdo constant types and rejects invalid inputs fail-closed', () => {
  assert.equal(encodeMarqdoLiteral(42, 'Int'), '42')
  assert.equal(encodeMarqdoLiteral(-7, 'Int'), '-7')
  assert.equal(encodeMarqdoLiteral(3, 'Float'), '3.0')
  assert.equal(encodeMarqdoLiteral(-1.5, 'Float'), '-1.5')
  assert.equal(encodeMarqdoLiteral('你好 "世界"\nline2', 'Text'), '"你好 \\"世界\\"\\nline2"')
  assert.equal(encodeMarqdoLiteral(true, 'Bool'), 'true')
  assert.equal(encodeMarqdoLiteral(false, 'Bool'), 'false')
  assert.equal(encodeMarqdoLiteral(null, 'Optional<Int>'), 'None')
  assert.equal(encodeMarqdoLiteral([1, 2, 3], 'List<Int>'), '[1, 2, 3]')
  assert.equal(encodeMarqdoLiteral({ 'b-c': 'ok', a: 1 }, 'Record'), '{a: 1, "b-c": "ok"}')

  assert.throws(() => encodeMarqdoLiteral(Number.NaN, 'Float'), /finite/)
  assert.throws(() => encodeMarqdoLiteral(Number.POSITIVE_INFINITY, 'Float'), /finite/)
  assert.throws(() => encodeMarqdoLiteral(1.5, 'Int'), /integer/)
  assert.throws(() => encodeMarqdoLiteral('abc\0def', 'Text'), /NUL/)
})

test('resolveCallSandbox and functionParamsJsonSchema derive minimal permissions and strict schemas from Analysis 3', () => {
  const pureFn: AnalysisFunction = {
    id: 'm::Math.add',
    moduleId: 'm',
    localName: 'add',
    namespace: 'Math',
    signatureKind: 'explicit',
    parameters: [
      { name: 'a', required: true, type: 'Int', default: null },
      { name: 'b', required: false, type: 'Int', default: { kind: 'literal', value: 1 } },
    ],
    effects: [],
    span: { start: 0, end: 50 },
    headingSpan: { start: 0, end: 15 },
  }
  const schema = functionParamsJsonSchema(pureFn) as { required?: string[]; properties: Record<string, { type?: string }> }
  assert.deepEqual(schema.required, ['a'])
  assert.equal(schema.properties.a?.type, 'integer')
  assert.equal(schema.properties.b?.type, 'integer')

  const pureSandbox = resolveCallSandbox(pureFn)
  assert.equal(pureSandbox.mode, 'pure')
  assert.throws(() => resolveCallSandbox(pureFn, 'pure', { read: ['data/**'] }), /pure mode cannot carry resource grants/)

  const ioFn: AnalysisFunction = {
    ...pureFn,
    localName: 'read_cfg',
    effects: ['fs.read', 'net'],
  }
  assert.throws(() => resolveCallSandbox(ioFn, 'pure'), /cannot run in pure mode/)
  assert.throws(() => resolveCallSandbox(ioFn, 'project', { read: ['config/**'] }), /grants\.net/)
  const okIo = resolveCallSandbox(ioFn, 'project', { read: ['config/**'], net: ['api.example.com:443'] })
  assert.equal(okIo.mode, 'project')
})

test('marqdo_call executes real .mq.md functions with natural JSON params, enforces preflight & approval, and enriches find/check', async (t) => {
  if (!REAL_MARQDO_BIN) {
    t.skip('MARQDO_BIN not available')
    return
  }
  await withRuntime(async (runtime, workspace) => {
    const doc = `# @knowledge Geometry

计算几何与全类型参数测试。

## @exec circle_area

根据半径 r（米）计算圆面积，unit 可省略。

\`params(r: Float, unit: Text = "m2")\`

\`return r * r * 3.14159\`

## @exec echo_all

原样返回所有结构化参数。

\`params(n: Int, f: Float, s: Text, b: Bool, opt: Optional<Int>, xs: List<Int>, rec: Record)\`

\`return [n, f, s, b, opt, xs, rec]\`
`
    await writeFile(join(workspace, 'geometry.mq.md'), doc, 'utf8')

    let approvalOutcome: 'allowed-once' | 'rejected' = 'allowed-once'
    let lastApprovalReason = ''
    const fakeCtx = {
      get(key: string) {
        if (key === 'approval') {
          return {
            request: async (req: { reason?: string }) => {
              lastApprovalReason = req.reason ?? ''
              return approvalOutcome
            },
          }
        }
        return undefined
      },
    }
    const tools = createTools(fakeCtx as never, runtime)
    const findTool = tools.find(tool => tool.name === 'marqdo_find')!
    const checkTool = tools.find(tool => tool.name === 'marqdo_check')!
    const callTool = tools.find(tool => tool.name === 'marqdo_call')!
    const exec = { agent: { id: 'sess-1' }, callId: 'c1', signal: new AbortController().signal }

    // 1. marqdo_find & marqdo_check expose param_schema, defaults, target, doc_summary
    const found = await findTool.execute({ query: 'circle_area', kind: 'function' }, exec) as {
      candidates: {
        id: string
        target?: string
        param_schema?: { required?: string[] }
        defaults?: Record<string, unknown>
        doc_summary?: string
      }[]
    }
    assert.equal(found.candidates.length, 1)
    assert.equal(found.candidates[0]!.target, 'geometry.mq.md#Geometry.circle_area')
    assert.deepEqual(found.candidates[0]!.param_schema?.required, ['r'])
    assert.ok(found.candidates[0]!.defaults && 'unit' in found.candidates[0]!.defaults)
    assert.ok(found.candidates[0]!.doc_summary?.includes('半径'))

    const checkedOut = await checkTool.execute({ path: 'geometry.mq.md' }, exec) as {
      ok: boolean
      functions: { name: string; target: string; param_schema: { required?: string[] } }[]
    }
    assert.equal(checkedOut.ok, true)
    assert.ok(checkedOut.functions.some(f => f.target === 'geometry.mq.md#Geometry.circle_area'))

    // 2. Call pure function omitting default param `unit` and omitting `mode`
    const res1 = await callTool.execute({
      target: 'geometry.mq.md#Geometry.circle_area',
      params: { r: 3 },
      rule_source: 'policy.md#几何规范',
    }, exec) as { status: string; executed: boolean; mode: string; evidence_id?: string; value?: { value?: number } }
    assert.equal(res1.status, 'completed')
    assert.equal(res1.executed, true)
    assert.equal(res1.mode, 'pure')
    assert.ok(res1.evidence_id)
    assert.ok(Math.abs((res1.value?.value ?? 0) - 28.27431) < 1e-4)
    assert.ok(lastApprovalReason.includes('policy.md#几何规范'))
    assert.ok(lastApprovalReason.includes('Analysis '))

    // 3. Call via candidate ID with ALL Marqdo constant types (Int, Float, Text, Bool, None, List, Record)
    const res2 = await callTool.execute({
      target: 'geometry.mq.md#Geometry.echo_all',
      params: {
        n: -5,
        f: 2.5,
        s: '你好 "小明"\n换行',
        b: true,
        opt: null,
        xs: [1, 2, 3],
        rec: { 'k-1': 'v1', a: 10 },
      },
    }, exec) as { status: string; executed: boolean; evidence_id?: string }
    assert.equal(res2.status, 'completed')
    assert.equal(res2.executed, true)
    assert.ok(res2.evidence_id)

    // 4. Preflight fail-closed rejections before spawning CLI:
    //    missing required param, unknown param, bad Int type, oversized arg, grants on pure
    const missingReq = await callTool.execute({ target: 'geometry.mq.md#Geometry.circle_area', params: {} }, exec) as { status: string; executed: boolean }
    assert.equal(missingReq.status, 'preflight_rejected')
    assert.equal(missingReq.executed, false)

    const unknownParam = await callTool.execute({ target: 'geometry.mq.md#Geometry.circle_area', params: { r: 3, bogus: 1 } }, exec) as { status: string }
    assert.equal(unknownParam.status, 'preflight_rejected')

    const badInt = await callTool.execute({
      target: 'geometry.mq.md#Geometry.echo_all',
      params: { n: 1.5, f: 1, s: 'a', b: true, opt: null, xs: [], rec: {} },
    }, exec) as { status: string }
    assert.equal(badInt.status, 'preflight_rejected')

    const hugeArg = await callTool.execute({
      target: 'geometry.mq.md#Geometry.circle_area',
      params: { r: 3, unit: 'x'.repeat(MAX_SINGLE_ARG_BYTES + 10) },
    }, exec) as { status: string }
    assert.equal(hugeArg.status, 'preflight_rejected')

    const badGrants = await callTool.execute({
      target: 'geometry.mq.md#Geometry.circle_area',
      params: { r: 3 },
      grants: { read: ['**'] },
    }, exec) as { status: string }
    assert.equal(badGrants.status, 'preflight_rejected')

    // 5. Approval rejection stops execution
    approvalOutcome = 'rejected'
    const denied = await callTool.execute({ target: 'geometry.mq.md#Geometry.circle_area', params: { r: 3 } }, exec) as { status: string; executed: boolean }
    assert.equal(denied.status, 'not_approved')
    assert.equal(denied.executed, false)

    // 6. Candidate id with stale digest fails closed
    approvalOutcome = 'allowed-once'
    const staleRes = await callTool.execute({
      target: `${found.candidates[0]!.id.split('@')[0]}@sha256:0000000000000000000000000000000000000000000000000000000000000000`,
      params: { r: 3 },
    }, exec) as { status: string }
    assert.equal(staleRes.status, 'preflight_rejected')
  })
})

test('opt-in workspace Function-as-Tool projection respects caps, approval, and source_digest invalidation', async (t) => {
  if (!REAL_MARQDO_BIN) {
    t.skip('MARQDO_BIN not available')
    return
  }
  await withRuntime(async (runtime, workspace) => {
    await writeFile(join(workspace, 'rules.mq.md'), `# @knowledge Rules

## @exec ok_days

判断交期是否在 10 天内。

\`params(days: Int)\`

\`return days <= 10\`

## @exec double_val

\`params(x: Int)\`

\`return x * 2\`
`, 'utf8')

    // Default: disabled (opt-in only)
    const initial = await runtime.functionTools.project()
    assert.equal(initial.config.enabled, false)
    assert.equal(initial.tools.length, 0)

    // Enable with maxTools cap = 1
    await runtime.functionTools.writeConfig({ enabled: true, documents: ['rules.mq.md'], maxTools: 1 })
    const capped = await runtime.functionTools.project()
    assert.equal(capped.tools.length, 1)
    assert.equal(capped.truncated, true)

    // Enable with full cap
    await runtime.functionTools.writeConfig({ enabled: true, documents: ['rules.mq.md'], maxTools: 10 })
    const fakeCtx = {
      get(key: string) {
        if (key === 'approval') return { request: async () => 'allowed-once' as const }
        return undefined
      },
    }
    const projectedTools = await createProjectedFunctionTools(fakeCtx as never, runtime)
    assert.equal(projectedTools.length, 2)
    const okDaysTool = projectedTools.find(tool => tool.name.includes('ok_days'))!
    assert.ok(okDaysTool.name.startsWith(PROJECTED_TOOL_PREFIX))

    const exec = { agent: { id: 'sess-2' }, callId: 'c2', signal: new AbortController().signal }
    const callRes = await okDaysTool.execute({ days: 8 }, exec) as { status: string; value?: { value?: boolean } }
    assert.equal(callRes.status, 'completed')
    assert.equal(callRes.value?.value, true)

    // Mutate rules.mq.md: stale projected tool must refuse execution instead of running stale signature
    await writeFile(join(workspace, 'rules.mq.md'), `# @knowledge Rules

## @exec ok_days

\`params(days: Int)\`

\`return days <= 5\`
`, 'utf8')
    const staleCall = await okDaysTool.execute({ days: 8 }, exec) as { status: string; executed: boolean }
    assert.equal(staleCall.status, 'stale_signature')
    assert.equal(staleCall.executed, false)

    // Re-projecting picks up the fresh digest and new rule
    const refreshed = await createProjectedFunctionTools(fakeCtx as never, runtime)
    const refreshedTool = refreshed.find(tool => tool.name.includes('ok_days'))!
    const freshCall = await refreshedTool.execute({ days: 8 }, exec) as { status: string; value?: { value?: boolean } }
    assert.equal(freshCall.status, 'completed')
    assert.equal(freshCall.value?.value, false)
  })
})

test('parseCallTarget and prepareFunctionCall reject ambiguous unqualified names cleanly', () => {
  const parsed = parseCallTarget('a.mq.md#foo')
  assert.equal(parsed.kind, 'path-function')
  const checked = {
    relativePath: 'a.mq.md',
    sourceDigest: 'sha256:abc',
    run: { exitCode: 0, signal: null, stdout: '', stderr: '', timedOut: false, aborted: false, truncated: false, durationMs: 0 },
    analysis: {
      schema: 'marqdo.analysis',
      schemaVersion: 3,
      digest: 'sha256:def',
      modules: [],
      diagnostics: [],
      raw: {},
      functions: [
        { id: '1', moduleId: 'm', localName: 'foo', namespace: 'A', signatureKind: 'explicit', parameters: [], effects: [], span: null, headingSpan: null },
        { id: '2', moduleId: 'm', localName: 'foo', namespace: 'B', signatureKind: 'explicit', parameters: [], effects: [], span: null, headingSpan: null },
      ],
    },
  }
  assert.throws(() => prepareFunctionCall({ checked, target: parsed, params: {} }), /ambiguous unqualified function/)
})
