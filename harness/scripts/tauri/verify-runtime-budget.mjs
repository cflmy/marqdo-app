#!/usr/bin/env node
/**
 * CI & packaging runtime archive size budget and forbidden-content gate.
 *
 * Enforces marqdo-app-harness#46 Phase 2 guardrails:
 *   1. Total staged runtime archive bytes (single or app + node layers) <= 95 MiB
 *      (configurable via --max-bytes or MQDH_RUNTIME_MAX_BYTES).
 *   2. Zero forbidden heavy/experimental/dev packages or unpruned build artifacts
 *      (codex, claude-agent-sdk, libreoffice-kit-wasm, chrome-devtools-frontend,
 *      tmeet, cua-driver, sherpa-onnx, apps/desktop, packages/experimental,
 *      *.map, *.d.ts, *.tsbuildinfo, tests/, .pnpm/).
 *
 * Usage:
 *   node scripts/tauri/verify-runtime-budget.mjs <archive1> [archive2 ...] [--max-bytes 99614720] [--out report.json]
 */

import { execFileSync } from 'node:child_process'
import { statSync, writeFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'

export const DEFAULT_MAX_BYTES = 95 * 1024 * 1024 // 95 MiB = 99,614,720 bytes

export const FORBIDDEN_PATTERNS = [
  { id: 'openai-codex', pattern: /(?:^|\/)(?:@openai\/codex|@openai\+codex)(?:\/|$)/u },
  { id: 'claude-agent-sdk', pattern: /(?:^|\/)(?:@anthropic-ai\/claude-agent-sdk|claude-agent-sdk)(?:\/|$)/u },
  { id: 'libreoffice-kit-engine', pattern: /libreoffice-kit-(?:wasm|darwin-arm64|darwin-x64|win32-arm64|win32-x64)/u },
  { id: 'chrome-devtools-frontend', pattern: /(?:^|\/)chrome-devtools-frontend(?:\/|$)/u },
  { id: 'tencentcloud-tmeet', pattern: /(?:^|\/)(?:@tencentcloud\/tmeet|tmeet)(?:\/|$)/u },
  { id: 'cua-driver', pattern: /(?:^|\/)(?:@trycua\/cua-driver|cua-driver)(?:\/|$)/u },
  { id: 'sherpa-onnx', pattern: /(?:^|\/)sherpa-onnx/u },
  { id: 'electron', pattern: /(?:^|\/)node_modules\/(?:electron|electron-builder|electron-winstaller)(?:\/|$)/u },
  { id: 'apps-desktop', pattern: /(?:^|\/)apps\/desktop(?:\/|$)/u },
  { id: 'packages-experimental', pattern: /(?:^|\/)packages\/experimental(?:\/|$)/u },
  { id: 'pnpm-store-metadata', pattern: /(?:^|\/)\.pnpm(?:\/|$)/u },
  { id: 'source-map', pattern: /\.(?:[cm]?[jt]s|css)\.map$/u },
  { id: 'dts-declaration', pattern: /\.d\.[cm]?ts$/u },
  { id: 'tsbuildinfo', pattern: /\.tsbuildinfo$/u },
  { id: 'test-directory', pattern: /(?:^|\/)(?:tests|__tests__)(?:\/|$)/u },
]

function listArchiveEntries(archivePath) {
  const tar = process.platform === 'win32' ? 'tar.exe' : 'tar'
  let gnuTar = false
  if (process.platform === 'win32') {
    try {
      gnuTar = /gnu tar/iu.test(execFileSync(tar, ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))
    } catch {
      gnuTar = false
    }
  }
  const targetArg = process.platform === 'win32' ? archivePath.replaceAll('\\', '/') : archivePath
  const args = gnuTar ? ['--force-local', '-tf', targetArg] : ['-tf', targetArg]
  const output = execFileSync(tar, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  return output.split(/\r?\n/u).map(line => line.trim()).filter(Boolean)
}

export function verifyRuntimeArchives(archivePaths, maxBytes = DEFAULT_MAX_BYTES) {
  if (archivePaths.length === 0) {
    throw new Error('verify-runtime-budget: at least one archive path is required')
  }
  const archives = []
  const violations = []
  let totalBytes = 0

  for (const rawPath of archivePaths) {
    const absPath = resolve(rawPath)
    const bytes = statSync(absPath).size
    totalBytes += bytes
    const entries = listArchiveEntries(absPath)
    const archiveViolations = []
    for (const entry of entries) {
      for (const rule of FORBIDDEN_PATTERNS) {
        if (rule.pattern.test(entry)) {
          archiveViolations.push({ rule: rule.id, entry })
          if (archiveViolations.length >= 25) break
        }
      }
      if (archiveViolations.length >= 25) break
    }
    if (archiveViolations.length > 0) {
      violations.push({ archive: basename(absPath), matches: archiveViolations })
    }
    archives.push({
      name: basename(absPath),
      bytes,
      mib: Number((bytes / (1024 * 1024)).toFixed(2)),
      entryCount: entries.length,
    })
  }

  const totalMiB = Number((totalBytes / (1024 * 1024)).toFixed(2))
  const maxMiB = Number((maxBytes / (1024 * 1024)).toFixed(2))
  const overBudget = totalBytes > maxBytes
  const status = !overBudget && violations.length === 0 ? 'PASS' : 'FAIL'

  return {
    schema: 'marqdo.mqdh.runtime-budget',
    schema_version: 1,
    status,
    maxBytes,
    maxMiB,
    totalBytes,
    totalMiB,
    overBudget,
    archives,
    violations,
  }
}

function main() {
  const args = process.argv.slice(2)
  const paths = []
  let maxBytes = Number(process.env.MQDH_RUNTIME_MAX_BYTES ?? DEFAULT_MAX_BYTES)
  let outPath = null

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--max-bytes') {
      maxBytes = Number(args[++i])
      if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
        throw new Error(`invalid --max-bytes: ${args[i]}`)
      }
    } else if (arg === '--out') {
      outPath = resolve(args[++i])
    } else {
      paths.push(arg)
    }
  }

  const report = verifyRuntimeArchives(paths, maxBytes)
  const json = `${JSON.stringify(report, null, 2)}\n`
  if (outPath) writeFileSync(outPath, json)
  process.stdout.write(json)

  if (report.status !== 'PASS') {
    if (report.overBudget) {
      process.stderr.write(`verify-runtime-budget: FAIL total ${report.totalMiB} MiB exceeds ${report.maxMiB} MiB limit\n`)
    }
    if (report.violations.length > 0) {
      process.stderr.write(`verify-runtime-budget: FAIL forbidden entries detected in ${report.violations.length} archive(s)\n`)
    }
    process.exit(1)
  }
}

if (import.meta.main) main()
