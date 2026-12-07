/**
 * Offline deterministic minimal runnable scaffolds for Marqdo `tool` / `std` / `ext` / `app`.
 *
 * Scaffolds write strictly inside the active workspace, refuse path traversal or
 * overwriting non-empty targets, and generate runnable minimal components that
 * satisfy Marqdo repository conventions and Analysis 3 positive/negative checks.
 *
 * @module @marqdo/mqdh-harness/dev/scaffold
 */

import { chmod, mkdir, readdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { resolveComponentRoot, REPO_CONVENTIONS_MARKER, SUPPORTED_ANALYSIS_VERSION, SUPPORTED_OBSERVATION_VERSION, SUPPORTED_TOOL_API_REVISION } from './inspect.ts'
import type { ComponentKind, ScaffoldRequest, ScaffoldResult } from './types.ts'

const COMPONENT_NAME_RE = /^[a-z][a-z0-9-]{1,48}$/
const DOMAIN_NAME_RE = /^[a-z][a-z0-9-]{1,32}$/

const POSITIVE_MQ = `# @knowledge 示例规则

用于验证组件最小正例与 Analysis 3 静态检查。

## @exec clamp_non_negative

将小于 0 的整数归零，其余原样返回。

\`params(value: Int)\`

\`if value < 0\`

\`return 0\`

\`end\`

\`return value\`
`

const NEGATIVE_MQ = `# @knowledge 负例规则

用于验证静态检查能够 fail-closed 拦截未闭合控制块。

## @exec unclosed_branch

\`params(value: Int)\`

\`if value < 0\`

\`return 0\`
`

interface PlannedFile {
  readonly path: string
  readonly content: string
  readonly executable?: boolean | undefined
}

function commonAgentsMd(kind: ComponentKind, name: string, extraRule: string): string {
  return `# AGENTS.md

${REPO_CONVENTIONS_MARKER}

本组件为 Marqdo \`${kind}\` 组件（\`${name}\`），遵守根仓库规范 [docs/REPOSITORY-CONVENTIONS.md](https://github.com/cflmy/marqdo/blob/main/docs/REPOSITORY-CONVENTIONS.md)。

- 保持单一事实源：不复制 Marqdo 解析器、不新建第二套 manifest/lock/发布服务。
- ${extraRule}
- 每次改动须通过 \`scripts/ci.sh\`，记录精确 SHA、命令、退出码与未验证项，禁止提交凭据或本地绝对路径。
`
}

function commonCiScript(name: string, extraLine?: string): string {
  return `#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

cli="\${MARQDO_BIN:-marqdo}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

echo "${name}: checking positive example"
"$cli" check examples/positive.mq.md --emit "$work/positive.analysis.json"

echo "${name}: verifying negative example fails closed"
if "$cli" check examples/negative.mq.md --emit "$work/negative.analysis.json" >/dev/null 2>&1; then
  echo "${name}: FAIL negative example unexpectedly passed" >&2
  exit 1
fi
${extraLine ? `\n${extraLine}\n` : ''}
echo "${name}: PASS"
`
}

function planFiles(request: ScaffoldRequest): PlannedFile[] {
  const { kind, name } = request
  const desc = request.description?.trim() || `Minimal compliant Marqdo ${kind} component (${name}).`
  const domain = (request.domain?.trim() || 'web').toLowerCase()
  if (kind === 'ext' && !DOMAIN_NAME_RE.test(domain)) {
    throw new Error(`invalid extension domain: ${domain}`)
  }

  if (kind === 'tool') {
    const manifest = {
      name,
      version: '0.1.0',
      description: desc,
      entry: 'src/main.mjs',
      requires: {
        api_revision: SUPPORTED_TOOL_API_REVISION,
        analysis: SUPPORTED_ANALYSIS_VERSION,
        observation: SUPPORTED_OBSERVATION_VERSION,
      },
    }
    return [
      { path: 'tool.json', content: `${JSON.stringify(manifest, null, 2)}\n` },
      {
        path: 'README.md',
        content: `# ${name}\n\n${desc}\n\n## Protocol\n\n- Consumes public CLI \`check --emit\` (Analysis ${String(SUPPORTED_ANALYSIS_VERSION)}) and Observation ${String(SUPPORTED_OBSERVATION_VERSION)}.\n- Verification entry: \`MARQDO_BIN=<marqdo> bash scripts/ci.sh\`.\n`,
      },
      {
        path: 'AGENTS.md',
        content: commonAgentsMd('tool', name, '仅通过公开 CLI Analysis 3 / Observation 1 与 `tool.json` 接口交互，保持只读与确定性。'),
      },
      {
        path: 'src/main.mjs',
        content: `#!/usr/bin/env node\nimport { readFileSync } from 'node:fs'\n\nconst file = process.argv[2]\nif (!file) {\n  console.error('usage: node src/main.mjs <analysis.json>')\n  process.exit(2)\n}\nconst doc = JSON.parse(readFileSync(file, 'utf8'))\nif (doc.schema !== 'marqdo.analysis' || doc.schema_version !== ${String(SUPPORTED_ANALYSIS_VERSION)}) {\n  console.error('unsupported Analysis payload')\n  process.exit(1)\n}\nconst fnCount = (doc.modules ?? []).reduce((sum, m) => sum + (m.functions?.length ?? 0), 0)\nconsole.log(JSON.stringify({ tool: ${JSON.stringify(name)}, modules: (doc.modules ?? []).length, functions: fnCount }))\n`,
        executable: true,
      },
      { path: 'examples/positive.mq.md', content: POSITIVE_MQ },
      { path: 'examples/negative.mq.md', content: NEGATIVE_MQ },
      {
        path: 'scripts/ci.sh',
        content: commonCiScript(name, 'node src/main.mjs "$work/positive.analysis.json"'),
        executable: true,
      },
    ]
  }

  if (kind === 'std') {
    const modSource = `# @knowledge ${name}

${desc}

## @exec identity_int

确定性最小导出函数：原样返回整数参数。

\`params(value: Int)\`

\`return value\`
`
    return [
      {
        path: 'README.md',
        content: `# ${name}\n\n${desc}\n\n## Exports\n\n- \`module.mq.md\`: deterministic Marqdo standard library module.\n- Verification entry: \`MARQDO_BIN=<marqdo> bash scripts/ci.sh\`.\n`,
      },
      {
        path: 'AGENTS.md',
        content: commonAgentsMd('std', name, '保持标准库纯函数与确定性语义、最小导出面，并维护正反例用例。'),
      },
      { path: 'module.mq.md', content: modSource },
      { path: 'examples/positive.mq.md', content: POSITIVE_MQ },
      { path: 'examples/negative.mq.md', content: NEGATIVE_MQ },
      {
        path: 'scripts/ci.sh',
        content: commonCiScript(name, '"$cli" check module.mq.md --emit "$work/module.analysis.json"'),
        executable: true,
      },
    ]
  }

  if (kind === 'ext') {
    const extManifest = {
      name,
      version: '0.1.0',
      domain,
      description: desc,
      offline: true,
      deterministic: true,
      finite: true,
      consumes: {
        analysis: SUPPORTED_ANALYSIS_VERSION,
      },
      entry: 'src/index.mjs',
    }
    return [
      { path: 'extension.json', content: `${JSON.stringify(extManifest, null, 2)}\n` },
      {
        path: 'README.md',
        content: `# ${name}\n\n${desc}\n\n## Domain Contract\n\n- Domain: \`${domain}\` (offline, finite, deterministic; consumes Analysis ${String(SUPPORTED_ANALYSIS_VERSION)} only).\n- Never duplicates a Marqdo parser, never depends on CLI private crates, and never injects raw HTML or business JS.\n- Verification entry: \`MARQDO_BIN=<marqdo> bash scripts/ci.sh\`.\n`,
      },
      {
        path: 'AGENTS.md',
        content: commonAgentsMd('ext', name, '严格遵循领域作者合同（有限、确定、离线）：只消费公开 Analysis 3，禁止依赖 CLI 私有 crate，禁止注入原始 HTML 或业务 JS。'),
      },
      {
        path: 'src/index.mjs',
        content: `/**\n * Pure deterministic Analysis ${String(SUPPORTED_ANALYSIS_VERSION)} projection for ${name}.\n */\nexport function projectAnalysis(analysis) {\n  if (!analysis || analysis.schema !== 'marqdo.analysis' || analysis.schema_version !== ${String(SUPPORTED_ANALYSIS_VERSION)}) {\n    throw new Error('unsupported Analysis payload')\n  }\n  return {\n    extension: ${JSON.stringify(name)},\n    domain: ${JSON.stringify(domain)},\n    offline: true,\n    modules: (analysis.modules ?? []).map(m => ({ id: m.id, path: m.relative_path })),\n  }\n}\n`,
      },
      { path: 'examples/positive.mq.md', content: POSITIVE_MQ },
      { path: 'examples/negative.mq.md', content: NEGATIVE_MQ },
      {
        path: 'scripts/ci.sh',
        content: commonCiScript(
          name,
          'node --input-type=module -e \'import { readFileSync } from "node:fs"; import { projectAnalysis } from "./src/index.mjs"; console.log(JSON.stringify(projectAnalysis(JSON.parse(readFileSync(process.argv[1], "utf8")))))\' "$work/positive.analysis.json"',
        ),
        executable: true,
      },
    ]
  }

  // kind === 'app'
  const appManifest = {
    name,
    version: '0.1.0',
    description: desc,
    entry: 'src/index.mjs',
    runtime: {
      cli: '>=3.1.0-beta.1',
      analysis: SUPPORTED_ANALYSIS_VERSION,
      observation: SUPPORTED_OBSERVATION_VERSION,
    },
    offline_config: 'config.offline.json',
  }
  const offlineConfig = {
    offline: true,
    sandbox_mode: 'pure',
    entry_document: 'examples/positive.mq.md',
  }
  return [
    { path: 'app.json', content: `${JSON.stringify(appManifest, null, 2)}\n` },
    { path: 'config.offline.json', content: `${JSON.stringify(offlineConfig, null, 2)}\n` },
    {
      path: 'README.md',
      content: `# ${name}\n\n${desc}\n\n## Runtime Contract\n\n- Uses pinned Marqdo CLI contract (Analysis ${String(SUPPORTED_ANALYSIS_VERSION)} / Observation ${String(SUPPORTED_OBSERVATION_VERSION)}) with offline config template \`config.offline.json\`.\n- Verification entry: \`MARQDO_BIN=<marqdo> bash scripts/ci.sh\`.\n`,
    },
    {
      path: 'AGENTS.md',
      content: commonAgentsMd('app', name, '固定运行时/CLI 兼容声明与离线配置模板，所有执行经公开 CLI 沙箱与审批边界。'),
    },
    {
      path: 'src/index.mjs',
      content: 'import { readFileSync } from \'node:fs\'\nimport { join } from \'node:path\'\n\nexport function loadOfflineConfig(rootDir) {\n  return JSON.parse(readFileSync(join(rootDir, \'config.offline.json\'), \'utf8\'))\n}\n',
    },
    { path: 'examples/positive.mq.md', content: POSITIVE_MQ },
    { path: 'examples/negative.mq.md', content: NEGATIVE_MQ },
    {
      path: 'scripts/ci.sh',
      content: commonCiScript(
        name,
        'node --input-type=module -e \'import { loadOfflineConfig } from "./src/index.mjs"; const cfg = loadOfflineConfig("."); if (cfg.offline !== true) process.exit(1); console.log(JSON.stringify(cfg))\'',
      ),
      executable: true,
    },
  ]
}

/** Generate a minimal runnable, convention-compliant component inside `workspace`. */
export async function scaffoldComponent(workspace: string, request: ScaffoldRequest): Promise<ScaffoldResult> {
  if (!['tool', 'std', 'ext', 'app'].includes(request.kind)) {
    throw new Error(`unsupported component kind: ${String(request.kind)}`)
  }
  const name = request.name.trim()
  if (!COMPONENT_NAME_RE.test(name)) {
    throw new Error(`component name must match ${COMPONENT_NAME_RE.source}: ${name}`)
  }
  const relDir = request.directory?.trim() || name
  const { root, relativeRoot } = resolveComponentRoot(workspace, relDir)
  if (relativeRoot === '.') {
    throw new Error('scaffold target must be a named subdirectory inside the workspace')
  }

  // Refuse to clobber an existing non-empty directory.
  const existing = await readdir(root).catch(() => null)
  if (existing !== null && existing.length > 0) {
    throw new Error(`target directory is not empty: ${relativeRoot}`)
  }

  const files = planFiles({ ...request, name })
  await mkdir(root, { recursive: true })
  const written: string[] = []
  for (const file of files) {
    const dest = join(root, file.path)
    await mkdir(dirname(dest), { recursive: true })
    await writeFile(dest, file.content, 'utf8')
    if (file.executable && process.platform !== 'win32') {
      await chmod(dest, 0o755)
    }
    written.push(file.path)
  }

  return {
    schema: 'marqdo.mqdh.dev-scaffold',
    schema_version: 1,
    kind: request.kind,
    name,
    relative_root: relativeRoot,
    files: written,
  }
}
