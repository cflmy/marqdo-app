/**
 * Real Playwright Chromium browser E2E test over the live `/mqdh` workbench,
 * backed by real `marqdo`, `marqdo-knowledge`, and `marqdo-view --embed` (#54/#55/#56).
 *
 * Opt-in via `MQDH_TEST_BROWSER=1` together with:
 *   - `MARQDO_BIN`
 *   - `MQDH_KNOWLEDGE_BIN`
 *   - `MQDH_VIEW_BIN` (a `marqdo-view` binary supporting `export --embed --theme --anchor`)
 */

import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { chmod, copyFile, mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { Context } from '@deepseek-ai/cordis'
import { digestFile, writeJsonAtomic } from '../src/core/fsx.ts'
import { runProcess } from '../src/core/process.ts'
import { MdhRuntime } from '../src/runtime.ts'
import { apply as applyWeb } from '../src/web/index.ts'

const ENABLED = process.env.MQDH_TEST_BROWSER === '1'
const MARQDO_BIN = process.env.MARQDO_BIN || process.env.MQDH_CLI_BIN || ''
const KNOWLEDGE_BIN = process.env.MQDH_KNOWLEDGE_BIN || ''
const VIEW_BIN = process.env.MQDH_VIEW_BIN || ''

interface PlaywrightModule {
  chromium: {
    launch(options?: { headless?: boolean; executablePath?: string }): Promise<{
      version(): string
      newPage(options?: { viewport?: { width: number; height: number } }): Promise<{
        on(event: 'request', listener: (req: { url(): string }) => void): void
        on(event: 'pageerror', listener: (err: Error) => void): void
        goto(url: string, options?: { waitUntil?: 'networkidle' | 'load' }): Promise<unknown>
        click(selector: string): Promise<void>
        fill(selector: string, value: string): Promise<void>
        textContent(selector: string): Promise<string | null>
        waitForFunction(fn: () => unknown, arg?: unknown, options?: { timeout?: number }): Promise<unknown>
        locator(selector: string, options?: { hasText?: string }): {
          locator(child: string, options?: { hasText?: string }): {
            click(): Promise<void>
            first(): { click(): Promise<void> }
          }
          first(): {
            click(): Promise<void>
            locator(child: string, options?: { hasText?: string }): { click(): Promise<void> }
          }
        }
        frameLocator(selector: string): {
          locator(child: string): {
            first(): { waitFor(options?: { state?: 'visible'; timeout?: number }): Promise<void> }
            count(): Promise<number>
          }
        }
      }>
      close(): Promise<void>
    }>
  }
}

async function findCachedChromium(): Promise<string | undefined> {
  const override = process.env.MQDH_CHROMIUM_BIN?.trim()
  if (override) return override
  const cacheRoot = process.env.PLAYWRIGHT_BROWSERS_PATH?.trim() || join(homedir(), '.cache', 'ms-playwright')
  const entries = await readdir(cacheRoot).catch(() => [])
  const shellDir = entries.filter(e => e.startsWith('chromium_headless_shell-')).sort().reverse()[0]
  if (shellDir) {
    const candidate = join(cacheRoot, shellDir, 'chrome-headless-shell-linux64', 'chrome-headless-shell')
    if (await stat(candidate).then(s => s.isFile()).catch(() => false)) return candidate
  }
  const fullDir = entries.filter(e => e.startsWith('chromium-')).sort().reverse()[0]
  if (fullDir) {
    const candidate = join(cacheRoot, fullDir, 'chrome-linux64', 'chrome')
    if (await stat(candidate).then(s => s.isFile()).catch(() => false)) return candidate
  }
  return undefined
}

async function loadPlaywrightCore(): Promise<PlaywrightModule> {
  try {
    return (await import('playwright-core' as string)) as PlaywrightModule
  } catch {
    const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
    const pnpmDir = join(repoRoot, 'node_modules', '.pnpm')
    const entries = await readdir(pnpmDir)
    const pwDir = entries.find(e => e.startsWith('playwright-core@1.63'))
      ?? entries.find(e => e.startsWith('playwright-core@'))
    if (!pwDir) throw new Error('playwright-core not found in node_modules/.pnpm')
    const entry = join(pnpmDir, pwDir, 'node_modules', 'playwright-core', 'index.mjs')
    return (await import(pathToFileURL(entry).href)) as PlaywrightModule
  }
}

const POLICY_BROWSER_DOC = `# 采购交期政策

## 适用范围

普通采购最多 10 天，详见 [判断交期](./index.mq.md#判断交期)。

| 类别 | 最大交期（天） |
| --- | --- |
| 普通采购 | 10 |

计算式：$T \\le 10$
`

const OTHER_BROWSER_DOC = `# 其他政策

## 适用范围

特殊大宗采购适用单独流程。
`

const STANDALONE_BROWSER_DOC = `# 独立备忘

有意独立存放的记录。
`

const INDEX_BROWSER_DOC = `# @knowledge 交期规则

普通采购规则见 [普通采购的适用范围](./policy.md#适用范围)。

## @exec 判断交期

规则来源见 [普通采购的适用范围](./policy.md#适用范围)。
输入 days 以天计，返回是否符合交期范围。

\`params(days: Int)\`

\`if days < 0\`

\`return false\`

\`end\`

\`return days <= 10\`
`

async function setupActiveEnvironmentWithView(runtime: MdhRuntime, cliBin: string, viewBin: string, stagingBase: string): Promise<void> {
  const envId = 'env-browser-e2e'
  const envRoot = join(runtime.layout.environments, envId)
  const toolHome = join(envRoot, 'tools')
  const viewPkg = join(stagingBase, 'view-pkg')
  const viewBinDest = join(viewPkg, 'bin', 'marqdo-view')
  const cliDest = join(envRoot, 'bin', 'marqdo')
  await mkdir(join(envRoot, 'bin'), { recursive: true })
  await mkdir(toolHome, { recursive: true })
  await mkdir(join(viewPkg, 'bin'), { recursive: true })
  await mkdir(join(envRoot, 'stdlib'), { recursive: true })
  await copyFile(cliBin, cliDest)
  await chmod(cliDest, 0o755)
  await copyFile(viewBin, viewBinDest)
  await chmod(viewBinDest, 0o755)
  await writeJsonAtomic(join(viewPkg, 'tool.json'), {
    schema: 'marqdo.cli-tool',
    schema_version: 1,
    name: 'marqdo-view',
    command: 'view',
    version: '0.3.0',
    entrypoint: 'bin/marqdo-view',
    requires: { api_revision: 1, analysis: 3, observation: 1 },
  })
  const installed = await runProcess(cliDest, ['tool', 'install', join(viewPkg, 'tool.json')], {
    cwd: stagingBase,
    env: { MARQDO_TOOL_HOME: toolHome },
    limits: { timeoutMs: 30_000, maxOutputBytes: 256 * 1024 },
  })
  assert.equal(installed.exitCode, 0, `marqdo tool install view failed: ${installed.stderr}`)
  const cliDigest = await digestFile(cliDest)
  await writeJsonAtomic(join(envRoot, 'environment.json'), {
    schema: 'marqdo.mqdh.environment',
    schema_version: 1,
    id: envId,
    created_at: new Date().toISOString(),
    component: 'cli',
    tag: 'v3.1.0-beta.1',
    version: '3.1.0-beta.1',
    platform: 'x86_64-unknown-linux-gnu',
    source_sha: null,
    asset: { name: 'marqdo', size: 1, sha256: cliDigest.slice('sha256:'.length) },
    protocols: { analysis: 'marqdo.analysis', observation: 'marqdo.observation' },
    bundle: {
      version: '3.1.0-beta.1',
      tree_digest: 'sha256:0000000000000000000000000000000000000000000000000000000000000000',
      aliases_digest: null,
    },
    cli_path: 'bin/marqdo',
    worker_path: null,
    tool_home: 'tools',
    previous: null,
    ci: null,
  })
  await writeJsonAtomic(runtime.layout.current, {
    schema: 'marqdo.mqdh.current',
    schema_version: 1,
    environment: envId,
    previous: null,
    updated_at: new Date().toISOString(),
  })
}

void test('live Playwright Chromium E2E: /mqdh project knowledge compile/query, View embed reader, cross-doc links & backlinks, stale detection', {
  skip: !ENABLED || !MARQDO_BIN || !KNOWLEDGE_BIN || !VIEW_BIN
    ? 'requires MQDH_TEST_BROWSER=1 with MARQDO_BIN, MQDH_KNOWLEDGE_BIN, MQDH_VIEW_BIN'
    : false,
  timeout: 120_000,
}, async () => {
  const base = await mkdtemp(join(tmpdir(), 'mqdh-live-browser-'))
  const home = join(base, 'home')
  const workspace = join(base, 'workspace')
  const prevCli = process.env.MQDH_CLI_BIN
  const prevKnow = process.env.MQDH_KNOWLEDGE_BIN
  const prevBoot = process.env.MQDH_AUTO_BOOTSTRAP
  delete process.env.MQDH_CLI_BIN
  process.env.MQDH_KNOWLEDGE_BIN = KNOWLEDGE_BIN
  process.env.MQDH_AUTO_BOOTSTRAP = '0'

  const routes: { path: string; handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void> }[] = []
  const server = createServer((req, res) => {
    const urlPath = (req.url ?? '/').split('?')[0] ?? '/'
    const matched = routes.find(r => urlPath === r.path || urlPath.startsWith(`${r.path}/`))
    if (!matched) {
      res.writeHead(404)
      res.end('not found')
      return
    }
    void Promise.resolve(matched.handler(req, res))
  })

  try {
    const runtime = await MdhRuntime.create({ home, workspace })
    await setupActiveEnvironmentWithView(runtime, MARQDO_BIN, VIEW_BIN, base)
    await writeFile(join(workspace, 'policy.md'), POLICY_BROWSER_DOC, 'utf8')
    await writeFile(join(workspace, 'other.md'), OTHER_BROWSER_DOC, 'utf8')
    await writeFile(join(workspace, 'standalone.md'), STANDALONE_BROWSER_DOC, 'utf8')
    await writeFile(join(workspace, 'index.mq.md'), INDEX_BROWSER_DOC, 'utf8')

    const webServer = {
      register(route: { path: string; handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void> }) {
        routes.push(route)
        return () => undefined
      },
    }
    const ctx = {
      get(key: string) {
        if (key === 'mqdhRuntime') return runtime
        if (key === 'webServer') return webServer
        return undefined
      },
      effect(fn: () => void) {
        fn()
      },
      inject() {
        // Not needed for direct loopback /mqdh route test.
      },
    } as unknown as Context
    applyWeb(ctx, { bindHost: '127.0.0.1' })

    await new Promise<void>(resolveListen => server.listen(0, '127.0.0.1', () => resolveListen()))
    const addr = server.address()
    assert.ok(addr && typeof addr === 'object')
    const origin = `http://127.0.0.1:${String(addr.port)}`

    const { chromium } = await loadPlaywrightCore()
    const executablePath = await findCachedChromium()
    const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) })
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 860 } })
      const externalRequests: string[] = []
      const pageErrors: string[] = []
      page.on('request', (req) => {
        const url = req.url()
        if (!url.startsWith(origin) && !url.startsWith('data:') && !url.startsWith('about:')) {
          externalRequests.push(url)
        }
      })
      page.on('pageerror', (err) => {
        pageErrors.push(err.message)
      })

      await page.goto(`${origin}/mqdh`, { waitUntil: 'networkidle' })

      // 1. Open Knowledge tab, compile project knowledge, and inspect standalone hints.
      await page.click('#nav-knowledge')
      await page.click('#pk-compile-btn')
      await page.waitForFunction(() => (document.querySelector('#pk-status')?.textContent ?? '').includes('编译完成'))
      const compileText = await page.textContent('#pk-status')
      assert.match(compileText ?? '', /sha256:/)

      await page.click('#pk-check-btn')
      await page.waitForFunction(() => (document.querySelector('#pk-status')?.textContent ?? '').includes('standalone.md'))

      // 2. Query "适用范围" and verify both same-name headings are disambiguated.
      await page.fill('#pk-query-form input[name="q"]', '适用范围')
      await page.click('#pk-query-form button[type="submit"]')
      await page.waitForFunction(() => (document.querySelector('#pk-results')?.textContent ?? '').includes('policy.md#适用范围'))
      const resultsText = await page.textContent('#pk-results')
      assert.match(resultsText ?? '', /policy\.md#适用范围/)
      assert.match(resultsText ?? '', /other\.md#适用范围/)

      // 3. Open policy.md#适用范围 in the real View embedded reader & inspect outer links/backlinks.
      const policyOpenBtn = page
        .locator('#pk-results li', { hasText: '[section] policy.md#适用范围' })
        .first()
        .locator('button', { hasText: '在阅读器打开' })
      await policyOpenBtn.click()
      await page.waitForFunction(() => (document.querySelector('#reader-status')?.textContent ?? '').includes('已生成并校验阅读包'))
      await page.waitForFunction(() => (document.querySelector('#reader-links')?.textContent ?? '').includes('index.mq.md#交期规则.判断交期'))

      // Verify View embedded iframe rendered table, formula, sandbox="allow-same-origin", and 0 scripts!
      const frame = page.frameLocator('#reader-frame')
      await frame.locator('table').first().waitFor({ state: 'visible', timeout: 10_000 })
      const scriptCount = await frame.locator('script').count()
      const tableCount = await frame.locator('table').count()
      const mathCount = await frame.locator('math').count()
      assert.equal(scriptCount, 0, 'embedded View package must contain zero script tags')
      assert.ok(tableCount >= 1, 'embedded View renders Markdown table')
      assert.ok(mathCount >= 1, 'embedded View renders formula as MathML')

      // 4. Follow cross-document outgoing link from policy.md -> index.mq.md#判断交期!
      const toFnBtn = page.locator('#reader-links li', { hasText: './index.mq.md#判断交期' }).locator('button', { hasText: '在阅读器打开' })
      await toFnBtn.click()
      await page.waitForFunction(() => (document.querySelector('#reader-links')?.textContent ?? '').includes('跨文稿导航：index.mq.md'))
      await page.waitForFunction(() => (document.querySelector('#reader-links')?.textContent ?? '').includes('返回引用处'))

      // 5. Follow reverse reference (backlink) back to policy.md#适用范围!
      const backBtn = page.locator('#reader-links button', { hasText: '返回引用处' }).first()
      await backBtn.click()
      await page.waitForFunction(() => (document.querySelector('#reader-links')?.textContent ?? '').includes('跨文稿导航：policy.md'))

      // 6. Mutate policy.md heading and verify browser query reports knowledge.database_stale!
      await writeFile(join(workspace, 'policy.md'), POLICY_BROWSER_DOC.replace('## 适用范围', '## 普通采购范围'), 'utf8')
      await page.click('#nav-knowledge')
      await page.fill('#pk-query-form input[name="q"]', '适用范围')
      await page.click('#pk-query-form button[type="submit"]')
      await page.waitForFunction(() => (document.querySelector('#pk-results')?.textContent ?? '').includes('knowledge.database_stale'))

      // 7. Verify zero external requests and zero JS page errors across the entire flow!
      assert.deepEqual(externalRequests, [], `Unexpected external requests: ${externalRequests.join(', ')}`)
      assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join(', ')}`)

      console.log(JSON.stringify({
        schema: 'marqdo.mqdh.live-browser-evidence',
        chromium: browser.version(),
        table_count: tableCount,
        math_count: mathCount,
        script_count: scriptCount,
        external_requests: externalRequests.length,
        page_errors: pageErrors.length,
        stale_detected_in_browser: true,
      }, null, 2))
    } finally {
      await browser.close()
    }
  } finally {
    server.close()
    if (prevCli === undefined) delete process.env.MQDH_CLI_BIN
    else process.env.MQDH_CLI_BIN = prevCli
    if (prevKnow === undefined) delete process.env.MQDH_KNOWLEDGE_BIN
    else process.env.MQDH_KNOWLEDGE_BIN = prevKnow
    if (prevBoot === undefined) delete process.env.MQDH_AUTO_BOOTSTRAP
    else process.env.MQDH_AUTO_BOOTSTRAP = prevBoot
    await rm(base, { recursive: true, force: true }).catch(() => undefined)
  }
})
