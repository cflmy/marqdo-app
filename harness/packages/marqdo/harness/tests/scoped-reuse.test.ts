/**
 * Scoped invocation contract, business rule versioning (procurement v1/v2),
 * quantum pure-state binary entropy verification and cross-session reuse (#7).
 */

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { writeJsonAtomic } from '../src/core/fsx.ts'
import { ENVIRONMENT_SCHEMA } from '../src/ecosystem/manager.ts'
import type { EnvironmentManifest } from '../src/ecosystem/manager.ts'
import { ScopeError } from '../src/execution/scope.ts'
import { MdhRuntime } from '../src/runtime.ts'

const cliBin = process.env.MARQDO_BIN

const PROCUREMENT_V1 = `# @knowledge 采购规则

## @exec 评估供应商

\`a_ok = a_qual == 1 and a_days <= max_days\`
\`b_ok = b_qual == 1 and b_days <= max_days\`
\`c_ok = c_qual == 1 and c_days <= max_days\`
\`best_id = 0\`
\`best_price = 999999999\`
\`best_days = 999999999\`
\`if a_ok\`
\`best_id = 1\`
\`best_price = a_price\`
\`best_days = a_days\`
\`end\`
\`if b_ok and (best_id == 0 or b_price < best_price or (b_price == best_price and b_days < best_days))\`
\`best_id = 2\`
\`best_price = b_price\`
\`best_days = b_days\`
\`end\`
\`if c_ok and (best_id == 0 or c_price < best_price or (c_price == best_price and c_days < best_days))\`
\`best_id = 3\`
\`best_price = c_price\`
\`best_days = c_days\`
\`end\`
\`return best_id\`
`

const PROCUREMENT_V2 = `# @knowledge 采购规则v2

## @exec 评估供应商

\`max_days = 7\`
\`a_ok = a_qual == 1 and a_days <= max_days\`
\`b_ok = b_qual == 1 and b_days <= max_days\`
\`c_ok = c_qual == 1 and c_days <= max_days\`
\`best_id = 0\`
\`best_price = 999999999\`
\`best_days = 999999999\`
\`if a_ok\`
\`best_id = 1\`
\`best_price = a_price\`
\`best_days = a_days\`
\`end\`
\`if b_ok and (best_id == 0 or b_price < best_price or (b_price == best_price and b_days < best_days))\`
\`best_id = 2\`
\`best_price = b_price\`
\`best_days = b_days\`
\`end\`
\`if c_ok and (best_id == 0 or c_price < best_price or (c_price == best_price and c_days < best_days))\`
\`best_id = 3\`
\`best_price = c_price\`
\`best_days = c_days\`
\`end\`
\`return best_id\`
`

const QUANTUM_ENTROPY = `# @knowledge 量子纯态

## @exec 近似自然对数

\`t = (x - 1.0) / (x + 1.0)\`
\`t2 = t * t\`
\`term = t\`
\`acc = t\`
\`k = 1\`
\`while k <= 12\`
\`term = term * t2\`
\`acc = acc + term / (2 * k + 1)\`
\`k = k + 1\`
\`end\`
\`return 2.0 * acc\`

## @exec 二元熵

\`if p < 0.0 or p > 1.0\`
\`return -1.0\`
\`end\`
\`if p == 0.0 or p == 1.0\`
\`return 0.0\`
\`end\`
\`ln2 = 0.6931471805599453\`
\`q = 1.0 - p\`
\`return -(p * 近似自然对数(x=p) + q * 近似自然对数(x=q)) / ln2\`
`

/** Seed an installed environment pointing at the real CLI binary for E07 tests. */
async function seedRealCliEnv(environmentsDir: string, id: string, version: string, binaryPath: string): Promise<EnvironmentManifest> {
  const dir = join(environmentsDir, id)
  await mkdir(join(dir, 'tool-home'), { recursive: true })
  await mkdir(join(dir, 'stdlib'), { recursive: true })
  await symlink(binaryPath, join(dir, 'marqdo'))
  const manifest: EnvironmentManifest = {
    schema: ENVIRONMENT_SCHEMA,
    schema_version: 1,
    id,
    created_at: new Date().toISOString(),
    component: 'cli',
    tag: `v${version}`,
    version,
    platform: 'x86_64-unknown-linux-gnu',
    source_sha: 'a'.repeat(40),
    asset: { name: `marqdo-${version}.tar.gz`, size: 100, sha256: 'b'.repeat(64) },
    protocols: { analysis: 'marqdo.analysis', observation: 'marqdo.observation' },
    bundle: { version, tree_digest: `sha256:${'c'.repeat(64)}`, aliases_digest: null },
    cli_path: 'marqdo',
    worker_path: null,
    tool_home: 'tool-home',
    previous: null,
    ci: null,
  }
  await writeJsonAtomic(join(dir, 'environment.json'), manifest)
  return manifest
}

test('procurement v1/v2 scoped rules enforce targets, grants, staleness, budget and cancellation', {
  skip: cliBin ? false : 'MARQDO_BIN is not set; real CLI scoped execution is UNVERIFIED',
}, async () => {
  const root = await mkdtemp(join(tmpdir(), 'mqdh-scope-proc-'))
  const workspace = join(root, 'workspace')
  const home = join(root, 'home')
  await mkdir(workspace, { recursive: true })
  await writeFile(join(workspace, 'procurement-v1.mq.md'), PROCUREMENT_V1)
  await writeFile(join(workspace, 'procurement-v2.mq.md'), PROCUREMENT_V2)

  const previous = process.env.MQDH_CLI_BIN
  process.env.MQDH_CLI_BIN = cliBin
  try {
    const runtime = await MdhRuntime.create({ home, workspace })

    // Bind procurement rule v1 with budget=4.
    const stepV1 = await runtime.createScopedStep({
      sessionId: 'session-proc-1',
      ruleVersion: 'procurement-v1',
      relativePath: 'procurement-v1.mq.md',
      action: 'call',
      functionName: '采购规则.评估供应商',
      mode: 'pure',
      grants: {},
      maxRuns: 4,
    })
    assert.equal(stepV1.rule_version, 'procurement-v1')
    assert.equal(stepV1.function_name, '采购规则.评估供应商')
    assert.equal(stepV1.status, 'active')

    // 1. Standard case: A (pass, 8d, 10000), B (fail, 5d, 8000), C (pass, 11d, 9000) -> A (1).
    const r1 = await runtime.executeScopedStep({
      stepId: stepV1.step_id,
      args: [
        'max_days=10',
        'a_qual=1', 'a_days=8', 'a_price=10000',
        'b_qual=0', 'b_days=5', 'b_price=8000',
        'c_qual=1', 'c_days=11', 'c_price=9000',
      ],
    })
    assert.equal(r1.executed.observation.status, 'completed')
    assert.equal(r1.evidence.result.value_render, '1')

    // 2. Tie-break: same price & same days -> lowest ID (A=1 over B=2).
    const r2 = await runtime.executeScopedStep({
      stepId: stepV1.step_id,
      args: [
        'max_days=10',
        'a_qual=1', 'a_days=8', 'a_price=9000',
        'b_qual=1', 'b_days=8', 'b_price=9000',
        'c_qual=0', 'c_days=5', 'c_price=8000',
      ],
    })
    assert.equal(r2.evidence.result.value_render, '1')
    assert.notEqual(r2.evidence.run_id, r1.evidence.run_id)

    // 3. Unknown qualification (2 != 1) & no feasible candidate -> 0.
    const r3 = await runtime.executeScopedStep({
      stepId: stepV1.step_id,
      args: [
        'max_days=10',
        'a_qual=2', 'a_days=8', 'a_price=10000',
        'b_qual=0', 'b_days=5', 'b_price=8000',
        'c_qual=1', 'c_days=11', 'c_price=9000',
      ],
    })
    assert.equal(r3.evidence.result.value_render, '0')

    // Boundary checks: target mismatch and grant/mode escalation are rejected.
    await assert.rejects(
      runtime.executeScopedStep({ stepId: stepV1.step_id, document: 'procurement-v2.mq.md' }),
      (error: unknown) => error instanceof ScopeError && error.code === 'scope.target_mismatch',
    )
    await assert.rejects(
      runtime.executeScopedStep({ stepId: stepV1.step_id, mode: 'project', grants: { write: ['out/**'] } }),
      (error: unknown) => error instanceof ScopeError && error.code === 'scope.grant_exceeded',
    )

    // Approve new rule version v2 (max_days=7) while v1 and its evidence remain locatable.
    const stepV2 = await runtime.createScopedStep({
      sessionId: 'session-proc-1',
      ruleVersion: 'procurement-v2',
      relativePath: 'procurement-v2.mq.md',
      action: 'call',
      functionName: '采购规则v2.评估供应商',
      mode: 'pure',
      grants: {},
      maxRuns: 2,
    })
    const rV2 = await runtime.executeScopedStep({
      stepId: stepV2.step_id,
      args: [
        'a_qual=1', 'a_days=8', 'a_price=10000',
        'b_qual=0', 'b_days=5', 'b_price=8000',
        'c_qual=1', 'c_days=11', 'c_price=9000',
      ],
    })
    // Under 7-day cap, A (8d) is excluded too -> no feasible candidate (0).
    assert.equal(rV2.evidence.result.value_render, '0')

    // Old rule v1 and its evidence remain locatable.
    const loadedV1 = await runtime.scopes.read(stepV1.step_id)
    assert.equal(loadedV1?.rule_version, 'procurement-v1')
    assert.equal(loadedV1?.runs.length, 3)
    assert.equal((await runtime.evidence.read(r1.evidence.run_id, workspace))?.result.value_render, '1')

    // Source modification forces re-check & re-approval (scope.stale_source).
    await writeFile(join(workspace, 'procurement-v1.mq.md'), `${PROCUREMENT_V1}\n更新说明。\n`)
    await assert.rejects(
      runtime.executeScopedStep({ stepId: stepV1.step_id, args: ['max_days=10', 'a_qual=1', 'a_days=8', 'a_price=10000', 'b_qual=0', 'b_days=5', 'b_price=8000', 'c_qual=0', 'c_days=11', 'c_price=9000'] }),
      (error: unknown) => error instanceof ScopeError && error.code === 'scope.stale_source',
    )

    // Budget exhaustion and explicit cancellation close the scope cleanly.
    const rV2Second = await runtime.executeScopedStep({
      stepId: stepV2.step_id,
      args: ['a_qual=1', 'a_days=6', 'a_price=9500', 'b_qual=0', 'b_days=5', 'b_price=8000', 'c_qual=0', 'c_days=11', 'c_price=9000'],
    })
    assert.equal(rV2Second.evidence.result.value_render, '1')
    assert.equal(rV2Second.step.status, 'exhausted')
    await assert.rejects(
      runtime.executeScopedStep({ stepId: stepV2.step_id, args: [] }),
      (error: unknown) => error instanceof ScopeError && error.code === 'scope.closed',
    )

    const cancelled = await runtime.scopes.close(stepV1.step_id, 'cancelled', 'user exited step')
    assert.equal(cancelled.status, 'cancelled')
    assert.equal(cancelled.cancel_reason, 'user exited step')
  } finally {
    if (previous === undefined) delete process.env.MQDH_CLI_BIN
    else process.env.MQDH_CLI_BIN = previous
  }
})

test('quantum pure-state binary entropy supports cross-session knowledge reuse, staleness and E07 environment isolation', {
  skip: cliBin ? false : 'MARQDO_BIN is not set; real CLI cross-session reuse is UNVERIFIED',
}, async () => {
  const root = await mkdtemp(join(tmpdir(), 'mqdh-scope-quantum-'))
  const workspace = join(root, 'workspace')
  const home = join(root, 'home')
  await mkdir(workspace, { recursive: true })
  await writeFile(join(workspace, 'quantum.mq.md'), QUANTUM_ENTROPY)

  const previous = process.env.MQDH_CLI_BIN
  delete process.env.MQDH_CLI_BIN
  try {
    const runtime = await MdhRuntime.create({ home, workspace })
    const envA = await seedRealCliEnv(runtime.layout.environments, 'cli-3.0.0-envaaaaaaaaa', '3.0.0', cliBin!)
    const envB = await seedRealCliEnv(runtime.layout.environments, 'cli-3.0.1-envbbbbbbbbb', '3.0.1', cliBin!)
    await writeJsonAtomic(runtime.layout.current, {
      schema: 'marqdo.mqdh.current',
      schema_version: 1,
      environment: envA.id,
      previous: null,
      updated_at: new Date().toISOString(),
    })

    // Session 1: verify boundary values and maximally entangled state under envA.
    const stepS1 = await runtime.createScopedStep({
      sessionId: 'session-quantum-1',
      ruleVersion: 'quantum-entropy-v1',
      relativePath: 'quantum.mq.md',
      action: 'call',
      functionName: '量子纯态.二元熵',
      mode: 'pure',
      grants: {},
      maxRuns: 5,
    })
    assert.equal(stepS1.environment_id, envA.id)

    const pZero = await runtime.executeScopedStep({ stepId: stepS1.step_id, args: ['p=0.0'] })
    const pOne = await runtime.executeScopedStep({ stepId: stepS1.step_id, args: ['p=1.0'] })
    const pHalf = await runtime.executeScopedStep({ stepId: stepS1.step_id, args: ['p=0.5'] })
    const pBad = await runtime.executeScopedStep({ stepId: stepS1.step_id, args: ['p=1.5'] })
    assert.equal(Number(pZero.evidence.result.value_render), 0)
    assert.equal(Number(pOne.evidence.result.value_render), 0)
    assert.ok(Math.abs(Number(pHalf.evidence.result.value_render) - 1.0) < 1e-5, `expected ~1.0, got ${pHalf.evidence.result.value_render}`)
    assert.equal(Number(pBad.evidence.result.value_render), -1)

    // Save reviewed outcome into private knowledge (static, non-executable).
    await runtime.knowledge.saveOutcome({
      title: '双比特纯态二元熵计算',
      applicability: '双比特纯态纠缠熵计算，输入 p 范围 [0, 1]，调用 quantum.mq.md 中 量子纯态.二元熵',
      notes: '纯态限制：仅适用于纯态约化密度矩阵特征值 (p, 1-p)；边界 p=0/1 得 0，p=0.5 得 1.0。',
      source: {
        document: 'quantum.mq.md',
        documentDigest: pHalf.evidence.document_digest,
        analysisDigest: pHalf.evidence.analysis_digest,
        functionName: '量子纯态.二元熵',
        runId: pHalf.evidence.run_id,
        evidenceId: pHalf.evidence.run_id,
        valueRender: pHalf.evidence.result.value_render,
        mode: 'pure',
        environmentId: envA.id,
      },
    })

    // Switch default current environment to envB while Session 1 is still active.
    await writeJsonAtomic(runtime.layout.current, {
      schema: 'marqdo.mqdh.current',
      schema_version: 1,
      environment: envB.id,
      previous: envA.id,
      updated_at: new Date().toISOString(),
    })

    // Session 1 still executes on its pinned envA!
    const s1AfterSwitch = await runtime.executeScopedStep({ stepId: stepS1.step_id, args: ['p=0.25'] })
    assert.equal(s1AfterSwitch.evidence.environment_id, envA.id)
    assert.ok(Math.abs(Number(s1AfterSwitch.evidence.result.value_render) - 0.811278) < 1e-4)

    // Session 2 (new session): locates capability via private knowledge and executes with new input under envB.
    const hits = await runtime.searchKnowledge('双比特纯态二元熵')
    assert.ok(hits.hits.length >= 1)
    assert.match(hits.hits[0]?.snippet ?? '', /quantum\.mq\.md/)

    const stepS2 = await runtime.createScopedStep({
      sessionId: 'session-quantum-2',
      ruleVersion: 'quantum-entropy-v1',
      relativePath: 'quantum.mq.md',
      action: 'call',
      functionName: '量子纯态.二元熵',
      mode: 'pure',
      grants: {},
      maxRuns: 2,
    })
    assert.equal(stepS2.environment_id, envB.id)

    const s2Run = await runtime.executeScopedStep({ stepId: stepS2.step_id, args: ['p=0.25'] })
    assert.equal(s2Run.evidence.environment_id, envB.id)
    assert.notEqual(s2Run.evidence.run_id, s1AfterSwitch.evidence.run_id)
    assert.ok(Math.abs(Number(s2Run.evidence.result.value_render) - 0.811278) < 1e-4)

    // Modifying marqdo.lock invalidates scope and marks old evidence stale.
    await writeFile(join(workspace, 'marqdo.lock'), 'lock_version: 4\npackages: []\n')
    await assert.rejects(
      runtime.executeScopedStep({ stepId: stepS2.step_id, args: ['p=0.5'] }),
      (error: unknown) => error instanceof ScopeError && error.code === 'scope.stale_lock',
    )
    const stale = await runtime.evidence.read(s2Run.evidence.run_id, workspace)
    assert.equal(stale?.freshness, 'stale')
  } finally {
    if (previous === undefined) delete process.env.MQDH_CLI_BIN
    else process.env.MQDH_CLI_BIN = previous
  }
})
