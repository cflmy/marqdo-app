/**
 * Static assets for the `/mqdh` workbench.
 *
 * They are inline strings so a packaged application needs no extra file copy
 * step and cannot accidentally reference an online asset. The page contains no
 * inline script or style, which lets the route send a strict CSP.
 *
 * @module @marqdo/mqdh-harness/web/assets
 */

import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

function readBrandAsset(filename: string): Buffer {
  for (const prefix of ['../../assets/', '../assets/']) {
    const file = fileURLToPath(new URL(`${prefix}${filename}`, import.meta.url))
    if (existsSync(file)) return readFileSync(file)
  }
  throw new Error(`mqdh-web: missing brand asset ${filename}`)
}

/** Local variants of the official Marqdo mark shared by the workbench and the shell. */
export const BRAND_IMAGES = new Map([
  ['/mqdh/brand-light.png', readBrandAsset('marqdo-logo-black.png')],
  ['/mqdh/brand-dark.png', readBrandAsset('marqdo-logo-white.png')],
])

/** The workbench document. */
export const APP_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Marqdo Harness</title>
<link rel="icon" href="/mqdh/brand-light.png" type="image/png">
<link rel="icon" href="/mqdh/brand-dark.png" type="image/png" media="(prefers-color-scheme: dark)">
<link rel="stylesheet" href="/mqdh/app.css">
<script type="module" src="/mqdh/app.js"></script>
</head>
<body__MQDH_EMBEDDED__>
<header class="top">
  <div class="brand"><img src="/mqdh/brand-light.png" width="28" height="28" alt=""><strong>Marqdo Harness</strong><span class="sub">本地单用户工作台</span></div>
  <nav class="links" aria-label="独立页导航">
    <a href="/">对话</a>
    <a href="/mqdh#overview" aria-current="page">工作台</a>
    <a href="/mqdh#runs">运行记录</a>
    <a href="/mqdh#diagnostics">诊断</a>
  </nav>
</header>
<main class="wb">
  <header class="wb-head">
    <h1 class="wb-title">Marqdo 工作台</h1>
    <div class="wb-meta">
      <span class="wb-workspace" id="wb-workspace">当前工作区 · 读取中…</span>
      <button type="button" id="open-maintenance" class="btn-outline">应用维护</button>
    </div>
  </header>

  <nav class="tabs" id="primary-tabs" role="tablist" aria-label="工作台视图">
    <button type="button" role="tab" id="nav-overview" data-tab="overview" aria-controls="tab-overview" aria-selected="true">概览</button>
    <button type="button" role="tab" id="nav-capabilities" data-tab="capabilities" aria-controls="tab-capabilities" aria-selected="false">能力与扩展</button>
    <button type="button" role="tab" id="nav-knowledge" data-tab="knowledge" aria-controls="tab-knowledge" aria-selected="false">私人知识</button>
    <button type="button" role="tab" id="nav-work" data-tab="work" aria-controls="tab-work" aria-selected="false">文稿与运行</button>
  </nav>

  <section id="task-banner" class="task-banner" aria-live="polite" hidden>
    <div class="task-banner-head">
      <strong id="task-label">正在执行操作…</strong>
      <span id="task-reading" class="muted">进行中…</span>
    </div>
    <div id="task-track" class="bar-track" role="progressbar" aria-label="当前操作进度">
      <div id="task-fill" class="bar-fill"></div>
    </div>
  </section>

  <section id="error-banner" class="error-banner" role="alert" hidden>
    <div class="row">
      <span id="error"></span>
      <div class="row">
        <button type="button" id="error-retry" class="btn-outline" hidden>重试</button>
        <button type="button" id="error-dismiss" class="ghost">关闭</button>
      </div>
    </div>
  </section>

  <section id="tab-overview" class="panel" role="tabpanel" aria-labelledby="nav-overview">
    <section class="surface-card env-card" aria-labelledby="env-card-title">
      <div class="card-head">
        <h2 id="env-card-title">本地运行环境</h2>
        <button type="button" id="open-environment" class="btn-outline">查看环境</button>
      </div>
      <div class="env-flow">
        <div class="env-node">
          <div class="node-head">
            <strong>Runtime</strong>
            <span id="ov-runtime-badge" class="badge">读取中</span>
          </div>
          <p id="ov-runtime-desc" class="muted">CLI 与 Worker · 正在读取状态…</p>
        </div>
        <div class="env-link" aria-hidden="true">
          <span class="env-link-label">随 Runtime 安装</span>
          <span class="env-link-arrow"></span>
        </div>
        <div class="env-node">
          <div class="node-head">
            <strong>Std Bundle</strong>
            <span id="ov-std-badge" class="badge">读取中</span>
          </div>
          <p id="ov-std-desc" class="muted">标准库 · 按命名空间查看</p>
        </div>
      </div>
      <div id="env-setup-inline" class="env-setup" aria-live="polite" hidden></div>
    </section>

    <h2 class="section-heading">能力与扩展</h2>
    <div class="grid-2">
      <section class="surface-card feature-card">
        <div>
          <h3>工具 · Tool</h3>
          <p class="muted">工具注册到当前 Runtime，显式启用后才可供模型使用。</p>
        </div>
        <div class="feature-foot">
          <span id="ov-tool-summary" class="muted">读取中…</span>
          <button type="button" id="ov-manage-tools" class="link-btn">管理工具 →</button>
        </div>
      </section>
      <section class="surface-card feature-card">
        <div>
          <h3>项目扩展 · Ext</h3>
          <p class="muted">可用扩展由当前项目声明和锁文件确定。</p>
        </div>
        <div class="feature-foot">
          <span id="ov-ext-summary" class="muted">读取中…</span>
          <button type="button" id="ov-view-ext" class="link-btn">查看项目扩展 →</button>
        </div>
      </section>
    </div>

    <section class="surface-card knowledge-card">
      <div>
        <h3>私人知识</h3>
        <p id="ov-knowledge-summary" class="muted">读取中…</p>
      </div>
      <button type="button" id="ov-open-knowledge" class="link-btn">打开集合 →</button>
    </section>
  </section>

  <section id="tab-capabilities" class="panel" role="tabpanel" aria-labelledby="nav-capabilities" hidden>
    <div class="cap-split">
      <section class="surface-card" aria-labelledby="proj-ext-title">
        <div class="card-head">
          <div>
            <h2 id="proj-ext-title">项目扩展</h2>
            <p class="muted" id="cap-workspace-sub">当前工作区</p>
          </div>
          <span id="cap-lock-badge" class="badge">未校验</span>
        </div>
        <div class="inner-stack">
          <div class="inner-card">
            <div class="inner-head">
              <strong>项目声明</strong>
              <span class="mono muted">marqdo.yaml</span>
            </div>
            <p id="cap-manifest-desc" class="muted">项目需要哪些扩展，由声明文件指定。</p>
          </div>
          <div class="inner-card">
            <div class="inner-head">
              <strong>锁定结果</strong>
              <span class="mono muted">marqdo.lock</span>
            </div>
            <p id="cap-lock-desc" class="muted">版本以 CLI 校验结果为准。</p>
          </div>
          <div class="inner-card">
            <div class="inner-head">
              <strong>运行授权</strong>
              <span class="muted">按调用确认</span>
            </div>
            <p class="muted">执行文稿时，按原有规则请求本次调用授权。</p>
          </div>
        </div>
        <div class="action-row">
          <button type="button" id="cap-check-lock" class="btn-outline">检查项目锁</button>
          <button type="button" id="cap-generate-lock" class="ghost">生成项目锁（CLI lock）</button>
        </div>
        <div id="project-lock-result" class="results"></div>
      </section>

      <section class="surface-card" aria-labelledby="local-cap-title">
        <div class="card-head">
          <div>
            <h2 id="local-cap-title">本地能力</h2>
            <p class="muted">来自应用的用户级能力存储。</p>
          </div>
        </div>
        <div class="inner-stack">
          <button type="button" id="cap-filter-tool" class="inner-card inner-card-btn">
            <div class="inner-head"><strong>Tool</strong><span class="muted">查看 →</span></div>
            <p id="cap-local-tool" class="muted">读取中…</p>
          </button>
          <button type="button" id="cap-filter-ext" class="inner-card inner-card-btn">
            <div class="inner-head"><strong>Ext</strong><span class="muted">查看 →</span></div>
            <p id="cap-local-ext" class="muted">读取中…</p>
          </button>
        </div>
        <div class="action-row">
          <button type="button" id="cap-open-market" class="btn-outline">打开扩展市场</button>
        </div>
      </section>
    </div>

    <section id="market" class="surface-card market-card" aria-labelledby="market-title">
      <div class="card-head">
        <div>
          <h3 id="market-title">扩展市场与能力管理</h3>
          <p class="muted">来源聚合视图：浏览与安装不是可信裁决；安装后仍需显式启用，项目锁仍由 CLI 生成。</p>
        </div>
        <button id="market-refresh" type="button" class="btn-outline">刷新市场</button>
      </div>
      <div class="segmented" role="tablist" aria-label="能力管理视图">
        <button type="button" role="tab" data-market-view="installed" aria-selected="true">已安装能力</button>
        <button type="button" role="tab" data-market-view="market" aria-selected="false">扩展市场</button>
        <button type="button" role="tab" data-market-view="project" aria-selected="false">当前项目</button>
      </div>
      <div class="market-toolbar" id="market-toolbar">
        <label>搜索<input id="market-search" autocomplete="off" placeholder="名称、摘要、来源"></label>
        <label>来源<select id="market-source"><option value="">全部来源</option></select></label>
        <label>类型<select id="market-kind"><option value="">全部类型</option><option value="tool">Tool</option><option value="ext">Ext</option></select></label>
      </div>
      <p id="market-state" class="muted" aria-live="polite">尚未读取市场。</p>
      <div id="market-installed" class="results"></div>
      <div id="runtime-tools-host" class="results"></div>
      <div id="market-list" class="list" hidden></div>
      <div id="market-detail" class="results"></div>
      <div id="market-project" class="results" hidden></div>
      <details class="source-config">
        <summary>来源配置（market.json）</summary>
        <p class="muted">来源只由你在这里或 MQDH_HOME/config/market.json 配置；模型不能添加来源、URL 或条目。删除来源前需先卸载其能力。</p>
        <form id="market-source-form" class="form">
          <div class="split">
            <label>来源 id<input name="id" required pattern="[a-z][a-z0-9-]{0,31}" placeholder="team" autocomplete="off"></label>
            <label>类型<select name="kind"><option value="gitea">gitea</option><option value="directory">directory</option></select></label>
            <label>显示名<input name="label" placeholder="团队市场" autocomplete="off"></label>
          </div>
          <div class="split">
            <label>Gitea base<input name="base" placeholder="gitea.internal（含协议的 base）" autocomplete="off"></label>
            <label>owners（逗号分隔）<input name="owners" placeholder="platform" autocomplete="off"></label>
            <label>topics（逗号分隔）<input name="topics" placeholder="marqdo-ext,marqdo-tool" autocomplete="off"></label>
          </div>
          <div class="split">
            <label>显式 repositories<input name="repositories" placeholder="owner/repo" autocomplete="off"></label>
            <label>目录路径（绝对）<input name="path" placeholder="/srv/marqdo-market" autocomplete="off"></label>
            <label>默认类型<select name="default_kind"><option value="">按 topic 判断</option><option value="ext">ext</option><option value="tool">tool</option></select></label>
          </div>
          <button type="submit">添加来源</button>
        </form>
        <ul id="market-sources" class="list"></ul>
      </details>
    </section>
  </section>

  <section id="tab-knowledge" class="panel" role="tabpanel" aria-labelledby="nav-knowledge" hidden>
    <section class="surface-card" aria-labelledby="project-knowledge-title">
      <div class="card-head">
        <div>
          <h2 id="project-knowledge-title">项目知识编译与检索</h2>
          <p class="muted">源文件是权威，<code>.marqdo/knowledge.sqlite</code> 为可重建投影。编译、检查与检索全程静态离线，不执行 <code>.mq.md</code>。</p>
        </div>
      </div>
      <form id="pk-scope-form" class="form inline plain">
        <label>项目范围<input name="scope" id="pk-scope" value="." placeholder="." autocomplete="off"></label>
        <button type="button" id="pk-compile-btn">编译项目知识</button>
        <button type="button" id="pk-rebuild-btn" class="ghost">强制重建</button>
        <button type="button" id="pk-check-btn" class="btn-outline">静态检查与整理提示</button>
      </form>
      <div id="pk-status" class="inner-card" aria-live="polite">点击「静态检查」或「编译项目知识」查看项目索引状态与引用诊断。</div>
      <form id="pk-query-form" class="form inline plain">
        <label>项目查询<input name="q" required maxlength="500" placeholder="适用范围 / 交期规则" autocomplete="off"></label>
        <label>类型<select name="kind"><option value="">全部</option><option value="section">section</option><option value="function">function</option></select></label>
        <label>关系<select name="relation"><option value="">默认</option><option value="references">references</option></select></label>
        <label><input type="checkbox" name="reverse"> 反向引用</label>
        <button type="submit">项目检索</button>
      </form>
      <div id="pk-results" class="results"></div>
    </section>
    <div class="split">
      <div class="surface-card">
        <div class="card-head">
          <h2>知识集合</h2>
        </div>
        <ul id="collections" class="list"></ul>
      </div>
      <form id="create-collection" class="form">
        <h2>新建集合</h2>
        <label>名称<input name="name" required maxlength="120" autocomplete="off"></label>
        <label>说明<input name="description" maxlength="2000" autocomplete="off"></label>
        <button type="submit">创建集合</button>
        <p class="muted">集合只保存你导入的静态原文；知识不会执行、安装或授权任何能力。</p>
      </form>
    </div>
    <div class="split">
      <form id="import-form" class="form">
        <h2>导入 Markdown</h2>
        <label>集合<select name="collection" id="import-collection" required></select></label>
        <label>选择文件<input type="file" name="file" accept=".md,.markdown" required></label>
        <button type="submit">导入副本</button>
        <p class="muted">原文件不会被修改。拒绝 .mq.md、符号链接、越界路径与超限文件。</p>
      </form>
      <form id="search-form" class="form">
        <h2>检索</h2>
        <label>查询<input name="q" required maxlength="500" autocomplete="off"></label>
        <label>集合<select name="collection" id="search-collection"><option value="">全部启用集合</option></select></label>
        <button type="submit">检索</button>
        <p class="muted" id="search-mode"></p>
      </form>
    </div>
    <div id="search-results" class="results"></div>
  </section>

  <section id="tab-work" class="panel" role="tabpanel" aria-labelledby="nav-work" hidden>
    <div class="segmented" role="tablist" aria-label="文稿与运行子视图">
      <button type="button" role="tab" data-work-view="document" aria-selected="true">文稿检查</button>
      <button type="button" role="tab" data-work-view="reader" aria-selected="false">文稿阅读</button>
      <button type="button" role="tab" data-work-view="runs" aria-selected="false">运行记录</button>
      <button type="button" role="tab" data-work-view="dev" aria-selected="false">生态开发</button>
    </div>

    <div id="work-document" class="subpanel">
      <section class="surface-card">
        <h2>文稿检查</h2>
        <form id="check-form" class="form inline plain">
          <label>工作区相对路径<input name="path" placeholder="index.mq.md" required autocomplete="off"></label>
          <button type="submit">只读检查</button>
        </form>
        <p class="muted">检查只产生 Analysis 3 与诊断，绝不执行文稿。执行请回到对话，由 marqdo_program 请求审批。</p>
      </section>
      <div id="document-result" class="results"></div>
      <section class="surface-card">
        <h2>函数即工具投影（Opt-in）</h2>
        <p class="muted">显式勾选工作区 <code>.mq.md</code> 文稿后，其导出函数将按 Analysis 3 投影为强类型工具代理（<code>mq_fn__*</code>），绑定 <code>source_digest</code>，所有调用仍经审批与 Observation 1 留证。</p>
        <form id="fn-tools-form" class="form">
          <div class="split">
            <label><input type="checkbox" name="enabled" id="fn-tools-enabled"> 启用工作区函数工具投影</label>
            <label>文稿路径（逗号分隔）<input name="documents" id="fn-tools-docs" placeholder="examples/geometry.mq.md" autocomplete="off"></label>
          </div>
          <button type="submit">保存投影配置并刷新</button>
        </form>
        <div id="fn-tools-list" class="results"></div>
      </section>
    </div>

    <div id="work-reader" class="subpanel" hidden>
      <section class="surface-card">
        <h2>文稿阅读</h2>
        <p class="muted">正文由已安装 View Tool 的公开 <code>export --embed</code> 生成；打开只做静态检查与本地导出，不执行文稿，也不联网。</p>
        <form id="reader-form" class="form inline plain">
          <label>工作区相对路径<input name="path" placeholder="index.mq.md" required autocomplete="off"></label>
          <label>主题<select name="theme"><option value="light">light</option><option value="dark">dark</option></select></label>
          <label>锚点（可选）<input name="anchor" placeholder="heading-id" autocomplete="off"></label>
          <button type="submit">只读打开</button>
        </form>
        <div id="reader-status" class="inner-card" aria-live="polite">尚未打开文稿。</div>
        <div class="reader-toolbar">
          <button id="reader-source-toggle" class="ghost" type="button" disabled>查看源码</button>
          <button id="reader-runs" class="ghost" type="button">查看运行记录</button>
          <span id="reader-identity" class="muted"></span>
        </div>
        <div class="reader-frame">
          <iframe id="reader-frame" title="View 只读阅读" sandbox="allow-same-origin" referrerpolicy="no-referrer"></iframe>
        </div>
        <div id="reader-links" class="inner-card" aria-live="polite">打开工作区文稿后，这里展示来自 Knowledge 的出链、反向引用（backlinks）及经 CLI Analysis 3 核验的关联函数。</div>
        <pre id="reader-source-text" class="code" hidden></pre>
      </section>
    </div>

    <div id="work-runs" class="subpanel" hidden>
      <section class="surface-card">
        <h2>运行记录</h2>
        <p class="muted">记录绑定源文稿摘要、Analysis、CLI/Bundle 身份与 Observation 终态；源变更后标记为过期。</p>
        <ul id="runs" class="list"></ul>
        <div id="run-detail" class="results"></div>
      </section>
    </div>

    <div id="work-dev" class="subpanel" hidden>
      <section class="surface-card">
        <h2>生态组件开发（tool / std / ext / app）</h2>
        <p class="muted">遵循 Marqdo 生态防膨胀与单一事实源规范：校验最低文件集、AGENTS 规范头、密钥/路径防泄漏及真实 CLI Analysis 3 正反例，不复制解析器。</p>
        <form id="dev-audit-form" class="form inline plain">
          <label>组件目录（工作区相对路径）<input name="path" placeholder="." autocomplete="off"></label>
          <label>类型<select name="kind"><option value="">自动识别</option><option value="tool">tool</option><option value="std">std</option><option value="ext">ext</option><option value="app">app</option></select></label>
          <button type="submit">静态合规检查</button>
          <button type="button" id="dev-verify-btn" class="ghost">执行 CLI 正反例验证并生成证据</button>
        </form>
        <div id="dev-report" class="results"></div>
      </section>
      <section class="surface-card">
        <h2>新建最小合规组件脚手架</h2>
        <form id="dev-scaffold-form" class="form">
          <div class="split">
            <label>组件类型<select name="kind"><option value="tool">tool</option><option value="std">std</option><option value="ext">ext</option><option value="app">app</option></select></label>
            <label>组件名称（kebab-case）<input name="name" required pattern="[a-z][a-z0-9-]{1,48}" placeholder="sample-rule-tool" autocomplete="off"></label>
            <label>子目录（可选）<input name="directory" placeholder="默认同名目录" autocomplete="off"></label>
          </div>
          <div class="split">
            <label>说明<input name="description" placeholder="最小可运行 Marqdo 组件" autocomplete="off"></label>
            <label>扩展领域（仅 ext）<input name="domain" placeholder="web" autocomplete="off"></label>
          </div>
          <button type="submit">生成合规骨架</button>
        </form>
        <div id="dev-scaffold-result" class="results"></div>
      </section>
    </div>
  </section>

  <section id="view-environment" class="panel" hidden>
    <div class="subview-head">
      <button type="button" id="env-back" class="ghost">← 返回概览</button>
      <h2>本地运行环境详情</h2>
    </div>
    <div id="env-detail-cards" class="catalog"></div>
    <div id="ecosystem-detail" class="results"></div>
    <div class="split">
      <form id="install-form" class="form">
        <h3>安装 / 切换 Runtime</h3>
        <label>版本（留空取最新可信 release）<input name="version" placeholder="3.1.0-beta.1" autocomplete="off"></label>
        <button type="submit" data-destructive="true">验证并切换</button>
        <p class="muted">只接受权威 release 的不可变 tag、资产名、平台、大小与 SHA-256；失败保留当前环境。</p>
      </form>
      <div class="form">
        <h3>恢复与清理</h3>
        <div class="action-row">
          <button id="check-candidates-btn" type="button" class="btn-outline">检查可用候选</button>
          <button id="rollback" type="button">回退到上一个环境</button>
          <button id="cleanup" type="button" class="ghost">清理未引用环境</button>
        </div>
        <p class="muted" id="ecosystem-note"></p>
      </div>
    </div>
  </section>

  <section id="view-maintenance" class="panel" hidden>
    <div class="subview-head">
      <button type="button" id="maint-back" class="ghost">← 返回工作台</button>
      <h2>应用维护</h2>
    </div>
    <div class="segmented" role="tablist" aria-label="应用维护分类">
      <button type="button" role="tab" data-maint-view="bootstrap" aria-selected="true">首次启动</button>
      <button type="button" role="tab" data-maint-view="update" aria-selected="false">更新与网络</button>
      <button type="button" role="tab" data-maint-view="reports" aria-selected="false">诊断报告</button>
      <button type="button" role="tab" data-maint-view="diagnostics" aria-selected="false">设置与诊断</button>
    </div>

    <div id="maint-bootstrap" class="subpanel">
      <section class="surface-card">
        <h3>首次启动与环境引导</h3>
        <p class="muted">自动发现、下载、校验并 smoke 受信任的 Marqdo Runtime 与默认 Tool。进度来自真实下载字节与步骤，不是估算。</p>
        <div id="bootstrap-summary" class="inner-card"></div>
        <ol id="bootstrap-steps" class="list"></ol>
        <form id="bootstrap-form" class="form inline plain">
          <label>通道<select name="channel"><option value="stable">stable</option><option value="beta">beta</option></select></label>
          <label>离线目录<input name="offline" placeholder="可选：本地发行包目录" autocomplete="off"></label>
          <button type="submit">开始 / 重试引导</button>
          <button id="bootstrap-repair" type="button" class="ghost">修复派生状态</button>
        </form>
        <p class="muted">修复只重建 staging、索引与引导状态，不删除用户知识、不切换运行时。</p>
      </section>
    </div>

    <div id="maint-update" class="subpanel" hidden>
      <section class="surface-card">
        <h3>应用更新</h3>
        <p class="muted">更新只切换应用安装目录；MQDH_HOME、运行时与私人知识保持不变。</p>
        <div id="update-summary" class="inner-card"></div>
        <div class="action-row">
          <form id="update-form" class="form inline plain">
            <label>通道<select name="channel"><option value="stable">stable</option><option value="beta">beta</option></select></label>
            <button type="submit">检查更新</button>
          </form>
          <button id="update-install" type="button" class="ghost">安装最新候选</button>
          <button id="update-rollback" type="button" class="ghost">回退到上一版本</button>
        </div>
      </section>
      <section class="surface-card">
        <div class="card-head">
          <h3>网络出口</h3>
          <button id="network-check" type="button" class="btn-outline">探测各用途出口</button>
        </div>
        <div id="network-summary" class="inner-card"></div>
        <pre id="network-audit" class="code"></pre>
      </section>
    </div>

    <div id="maint-reports" class="subpanel" hidden>
      <section class="surface-card">
        <h3>诊断报告</h3>
        <p class="muted">错误先保存在本地并默认脱敏；只有你核对完整内容并点击提交后才会发送到责任仓库。</p>
        <ul id="reports" class="list"></ul>
        <div id="report-preview" class="results"></div>
      </section>
    </div>

    <div id="maint-diagnostics" class="subpanel" hidden>
      <section class="surface-card">
        <div class="card-head">
          <h3>设置与诊断</h3>
          <button id="load-diagnostics" type="button" class="btn-outline">生成脱敏诊断预览</button>
        </div>
        <dl class="facts" id="settings"></dl>
        <pre id="diagnostics" class="code"></pre>
        <p class="muted">诊断不包含私人知识、完整会话、环境变量、密钥或绝对用户路径，也不会自动外发。</p>
      </section>
    </div>
  </section>
</main>
<footer class="foot">Marqdo Harness · 本地部署 · 默认 loopback · 无遥测</footer>
</body>
</html>
`

/** The workbench stylesheet. */
export const APP_CSS = `:root {
  color-scheme: light dark;
  --background: light-dark(#fafafa, #1c1d20);
  --surface: light-dark(#ffffff, #232528);
  --surface-subtle: light-dark(#fcfcfd, #1f2124);
  --field: light-dark(#ffffff, #1c1d20);
  --ink: light-dark(#1f2328, #ecedf0);
  --muted: light-dark(#616770, #a7acb5);
  --line: light-dark(#e3e5e8, #34373c);
  --control-line: light-dark(#d0d4da, #464a51);
  --hover: light-dark(#f1f3f5, #2d3035);
  --accent: light-dark(#495c3a, #a7b996);
  --accent-line: light-dark(#758668, #78896d);
  --selection: light-dark(#dce4d6, #3c4636);
  --ok-bg: light-dark(#e8f0e3, #2d3929);
  --ok-ink: light-dark(#3b522e, #b6cea5);
  --status: light-dark(#ebedf0, #32353a);
  --warning-bg: light-dark(#f4e9d9, #463628);
  --warning-ink: light-dark(#714b22, #f2c89a);
  --danger-bg: light-dark(#fbeeee, #3c2324);
  --danger: light-dark(#9d3435, #f1a6a5);
  --track: light-dark(#e6e8e5, #34373b);
  --radius: 10px;
  --radius-lg: 12px;
  font: 13px / 1.55 -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC',
    'Hiragino Sans GB', 'Microsoft YaHei', 'Helvetica Neue', Helvetica, Arial, sans-serif;
}

:root[data-mqdh-scheme="light"] { color-scheme: light; }
:root[data-mqdh-scheme="dark"] { color-scheme: dark; }

* { box-sizing: border-box; }
body { margin: 0; background: var(--background); color: var(--ink); }
h1, h2, h3, strong, b { font-weight: 500; }
a { color: var(--accent); }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; }
.muted { color: var(--muted); overflow-wrap: anywhere; }

.top {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 12px 28px;
  border-bottom: 1px solid var(--line);
  background: var(--surface);
}
.brand, .links { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
:root[data-mqdh-scheme="dark"] .brand img { content: url('/mqdh/brand-dark.png'); }
@media (prefers-color-scheme: dark) {
  :root:not([data-mqdh-scheme="light"]) .brand img { content: url('/mqdh/brand-dark.png'); }
}
body[data-embedded] > .top { display: none; }
.brand .sub { color: var(--muted); }
.links a { text-decoration: none; }
.links a[aria-current="page"] { border-bottom: 2px solid var(--accent); }

main.wb {
  max-width: 1080px;
  margin: 0 auto;
  padding: 28px 32px 44px;
}

.wb-head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 12px 16px;
  margin-bottom: 18px;
}
.wb-title {
  margin: 0;
  font-size: 24px;
  line-height: 1.25;
  font-weight: 500;
  letter-spacing: -0.01em;
}
.wb-meta {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.wb-workspace {
  color: var(--muted);
  font-size: 13px;
}

.tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 20px;
  border-bottom: 1px solid var(--line);
  margin-bottom: 22px;
}
.tabs button {
  background: transparent;
  border: 0;
  border-block-end: 2px solid transparent;
  border-radius: 0;
  padding: 8px 2px 10px;
  color: var(--muted);
  font-size: 14px;
  margin-bottom: -1px;
}
.tabs button[aria-selected="true"] {
  color: var(--ink);
  border-block-end-color: var(--accent);
  font-weight: 500;
}
.tabs button:not(:disabled):hover {
  background: transparent;
  color: var(--ink);
}

.panel { display: flex; flex-direction: column; gap: 18px; }
.panel[hidden], .subpanel[hidden], .task-banner[hidden], .error-banner[hidden], .callout[hidden] { display: none; }
.subpanel { display: flex; flex-direction: column; gap: 16px; }
.subview-head {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.subview-head h2 { margin: 0; font-size: 18px; }
.section-heading {
  margin: 4px 0 -6px;
  font-size: 15px;
  font-weight: 500;
  color: var(--ink);
}

.surface-card, .form, .group, .list li, .hit, .reader-frame {
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--surface);
}
.surface-card {
  padding: 20px 22px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.surface-card h2 { margin: 0; font-size: 16px; line-height: 1.35; }
.surface-card h3 { margin: 0; font-size: 15px; line-height: 1.4; }
.surface-card p { margin: 0; }

.card-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  flex-wrap: wrap;
}
.card-head > div > p { margin-top: 2px; }

.env-flow {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: center;
  gap: 14px;
}
.env-node {
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--surface-subtle);
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.node-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.env-link {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  min-width: 112px;
  padding: 0 4px;
}
.env-link-label {
  font-size: 12px;
  color: var(--muted);
  white-space: nowrap;
}
.env-link-arrow {
  position: relative;
  display: block;
  width: 96px;
  height: 1px;
  background: var(--accent-line);
}
.env-link-arrow::after {
  content: '';
  position: absolute;
  right: 0;
  top: -3.5px;
  border-left: 6px solid var(--accent-line);
  border-top: 4px solid transparent;
  border-bottom: 4px solid transparent;
}

.grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}
.feature-card {
  min-height: 148px;
  justify-content: space-between;
}
.feature-card h3 { margin-bottom: 6px; }
.feature-foot {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  padding-top: 8px;
}
.knowledge-card {
  flex-direction: row;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
}
.knowledge-card h3 { margin-bottom: 4px; }

.cap-split {
  display: grid;
  grid-template-columns: minmax(0, 1.45fr) minmax(0, 1fr);
  gap: 18px;
  align-items: start;
}
.inner-stack {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.inner-card {
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--surface-subtle);
  padding: 13px 15px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.inner-card-btn {
  width: 100%;
  text-align: left;
  cursor: pointer;
  color: inherit;
}
.inner-card-btn:hover { background: var(--hover); }
.inner-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
}
.action-row {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;
}

.task-banner {
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--surface);
  padding: 12px 16px;
  margin-bottom: 16px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.task-banner-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 12px;
  flex-wrap: wrap;
}
.bar-track {
  position: relative;
  height: 6px;
  width: 100%;
  border-radius: 999px;
  background: var(--track);
  overflow: hidden;
}
.bar-fill {
  height: 100%;
  width: 0%;
  border-radius: 999px;
  background: var(--accent);
  transition: width 120ms linear;
}
.bar-track[data-indeterminate="true"] .bar-fill {
  width: 32%;
  animation: mqdh-indeterminate 1.3s ease-in-out infinite;
}
@keyframes mqdh-indeterminate {
  0% { transform: translateX(-110%); }
  100% { transform: translateX(315%); }
}
@media (prefers-reduced-motion: reduce) {
  .bar-track[data-indeterminate="true"] .bar-fill { animation: none; width: 100%; opacity: 0.45; }
}

.env-setup {
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--surface-subtle);
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.env-setup[hidden] { display: none; }
.env-setup[data-tone="failed"] {
  border-color: var(--danger);
  background: var(--danger-bg);
}
.env-setup-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.env-setup-details summary {
  cursor: pointer;
  color: var(--muted);
  font-size: 12px;
}
.env-setup-steps {
  list-style: none;
  margin: 8px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.env-setup-steps li {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 10px;
  padding: 4px 0;
  border: 0;
  border-top: 1px solid var(--line);
  border-radius: 0;
  background: transparent;
  font-size: 12px;
}
.env-setup-steps li:first-child { border-top: 0; }
button.btn-primary {
  border-color: var(--accent);
  background: var(--accent);
  color: light-dark(#ffffff, #141712);
  font-weight: 500;
}
@media (hover: hover) {
  button.btn-primary:not(:disabled):hover {
    background-color: var(--accent);
    opacity: 0.92;
  }
}

.error-banner {
  border: 1px solid var(--danger);
  border-radius: var(--radius);
  background: var(--danger-bg);
  color: var(--danger);
  padding: 10px 14px;
  margin-bottom: 14px;
}

.split {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 290px), 1fr));
  gap: 16px;
}
.form { padding: 18px 20px; display: flex; flex-direction: column; gap: 10px; }
.form.plain { padding: 0; border: 0; background: transparent; }
.form.inline { flex-direction: row; flex-wrap: wrap; align-items: end; }
.form label { display: flex; flex-direction: column; gap: 4px; }
input, select, textarea, button { font: inherit; max-inline-size: 100%; }
input, select, textarea {
  padding: 6px 10px;
  border: 1px solid var(--control-line);
  border-radius: 8px;
  background: var(--field);
  color: var(--ink);
}
button {
  padding: 6px 13px;
  border: 1px solid var(--control-line);
  border-radius: 8px;
  background: var(--surface);
  color: var(--ink);
  cursor: pointer;
}
button.btn-outline { border-color: var(--control-line); background: var(--surface); }
button.btn-active { border-color: var(--accent); background: var(--selection); color: var(--ink); }
button.ghost { background: transparent; border-color: var(--accent-line); color: var(--accent); }
button.link-btn {
  border: 0;
  background: transparent;
  padding: 4px 2px;
  color: var(--ink);
  font-weight: 500;
}
button.link-btn:hover { background: transparent; color: var(--accent); }
button[data-destructive="true"], button.danger { color: var(--danger); border-color: var(--danger); }
button:disabled { color: var(--muted); opacity: 0.65; cursor: default; }
:where(a, button, input, select, textarea, summary):focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
@media (hover: hover) {
  button:not(:disabled):hover { background-color: var(--hover); }
  button.link-btn:not(:disabled):hover { background-color: transparent; }
}

.catalog, .results { display: flex; flex-direction: column; gap: 12px; }
.results:empty { display: none; }
.group { padding: 16px 18px; display: flex; flex-direction: column; gap: 12px; }
.group-head { display: flex; justify-content: space-between; gap: 6px 16px; align-items: baseline; flex-wrap: wrap; }
.group-head h3, .group-head p { margin: 0; }
.list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.list li, .hit { padding: 12px 14px; min-inline-size: 0; }
.row { display: flex; justify-content: space-between; gap: 8px 12px; align-items: center; flex-wrap: wrap; }
.badge {
  display: inline-block;
  font-size: 12px;
  line-height: 1.4;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--status);
  color: var(--muted);
  white-space: nowrap;
}
.badge.ok { background: var(--ok-bg); color: var(--ok-ink); }
.badge.warn { background: var(--warning-bg); color: var(--warning-ink); }
.list li .badge + .badge, .hit .badge + .badge { margin-inline-start: 6px; }
.hit h3 { margin: 0 0 4px; font-size: 14px; }
.hit .src { color: var(--muted); overflow-wrap: anywhere; font-size: 12px; }
.hit pre { white-space: pre-wrap; overflow-wrap: anywhere; margin: 8px 0 0; }
.facts { display: grid; grid-template-columns: fit-content(40%) minmax(0, 1fr); gap: 6px 18px; margin: 0; }
.facts dt { color: var(--muted); overflow-wrap: anywhere; }
.facts dd { margin: 0; overflow-wrap: anywhere; }
.code {
  background: light-dark(#eef0f2, #17181b);
  color: var(--ink);
  border-radius: 8px;
  padding: 12px;
  overflow: auto;
  max-height: 30rem;
  margin: 0;
}
.code:empty { display: none; }
.foot { text-align: center; color: var(--muted); font-size: 12px; padding: 16px; border-top: 1px solid var(--line); }
.reader-toolbar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.reader-frame { overflow: hidden; }
.reader-frame iframe { display: block; width: 100%; min-height: 62vh; border: 0; background: var(--field); }
.market-toolbar { display: flex; gap: 10px; align-items: end; flex-wrap: wrap; }
.market-toolbar label { display: flex; flex-direction: column; gap: 4px; }
.segmented { display: flex; gap: 6px; flex-wrap: wrap; }
.segmented button[aria-selected="true"], .segmented button[aria-selected="true"]:hover {
  background: var(--selection);
  border-color: var(--accent-line);
  color: var(--ink);
}
.row-button { display: block; width: 100%; text-align: left; background: transparent; border: 0; color: inherit; padding: 0; }
.source-config { margin-top: 6px; }
.source-config summary { cursor: pointer; color: var(--accent); padding: 4px 0; }
.permissions { display: flex; flex-wrap: wrap; gap: 4px; margin: 6px 0; }
.permissions span { font-size: 12px; border: 1px solid var(--line); border-radius: 999px; padding: 1px 8px; }

@media (max-width: 780px) {
  main.wb, .top { padding-inline: 16px; }
  .env-flow { grid-template-columns: 1fr; }
  .env-link { flex-direction: row; justify-content: center; padding: 2px 0; }
  .env-link-arrow { width: 1px; height: 22px; }
  .env-link-arrow::after {
    right: auto;
    left: -3.5px;
    top: auto;
    bottom: 0;
    border-left: 4px solid transparent;
    border-right: 4px solid transparent;
    border-top: 6px solid var(--accent-line);
    border-bottom: 0;
  }
  .grid-2, .cap-split { grid-template-columns: 1fr; }
  .form.inline { flex-direction: column; align-items: stretch; }
}
`

/** The workbench behavior; plain ES module, no framework and no inline handlers. */
export const APP_JS = `const $ = (selector) => document.querySelector(selector);
const el = (tag, props = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (value !== undefined && value !== null) node.setAttribute(key, String(value));
  }
  for (const child of children) {
    if (child === undefined || child === null) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
};
const clear = (node) => { if (node) while (node.firstChild) node.removeChild(node.firstChild); };
const short = (value, max = 120) => {
  const text = String(value ?? '');
  return text.length > max ? text.slice(0, max) + '…' : text;
};
const workspaceName = (path) => {
  const cleaned = String(path || '').replace(/[\\\\/]+$/, '');
  if (!cleaned) return '默认工作区';
  const parts = cleaned.split(/[\\\\/]/).filter(Boolean);
  return parts[parts.length - 1] || cleaned;
};

let lastRetryAction = null;
function showError(message, retryAction = null) {
  const banner = $('#error-banner');
  const text = $('#error');
  const retry = $('#error-retry');
  lastRetryAction = retryAction;
  if (!message) {
    banner.hidden = true;
    text.textContent = '';
    retry.hidden = true;
    return;
  }
  text.textContent = message;
  retry.hidden = typeof retryAction !== 'function';
  banner.hidden = false;
}

const mibFmt = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
function setTaskProgress({ label, reading, current, total }) {
  const banner = $('#task-banner');
  const track = $('#task-track');
  const fill = $('#task-fill');
  $('#task-label').textContent = label || '正在执行操作…';
  $('#task-reading').textContent = reading || '进行中…';
  track.setAttribute('aria-label', label || '当前操作进度');
  if (typeof total === 'number' && total > 0 && typeof current === 'number') {
    const clamped = Math.max(0, Math.min(current, total));
    track.removeAttribute('data-indeterminate');
    track.setAttribute('aria-valuemin', '0');
    track.setAttribute('aria-valuemax', String(total));
    track.setAttribute('aria-valuenow', String(clamped));
    fill.style.width = ((clamped / total) * 100).toFixed(1) + '%';
  } else {
    track.setAttribute('data-indeterminate', 'true');
    track.removeAttribute('aria-valuemin');
    track.removeAttribute('aria-valuemax');
    track.removeAttribute('aria-valuenow');
    fill.style.width = '';
  }
  banner.hidden = false;
}
function clearTaskProgress() {
  $('#task-banner').hidden = true;
}

let activeTaskId = 0;
async function runLongTask({ label, immediate = true, button = null, pendingText = '处理中…', work, onRetry = null }) {
  const id = ++activeTaskId;
  const originalText = button ? button.textContent : null;
  if (button) {
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    if (pendingText) button.textContent = pendingText;
  }
  let shown = false;
  const show = () => {
    if (id !== activeTaskId) return;
    shown = true;
    setTaskProgress({ label, reading: '进行中…' });
  };
  let timer = null;
  if (immediate) show();
  else timer = setTimeout(show, 1000);
  try {
    return await work((update) => {
      if (id !== activeTaskId) return;
      shown = true;
      setTaskProgress({ label, ...update });
    });
  } catch (error) {
    showError((label ? label + '失败：' : '') + error.message, onRetry);
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
    if (shown && id === activeTaskId) clearTaskProgress();
    if (button) {
      button.disabled = false;
      button.removeAttribute('aria-busy');
      if (originalText !== null) button.textContent = originalText;
    }
  }
}

async function api(path, options = {}) {
  const response = await fetch('/mqdh/api' + path, {
    headers: options.body ? { 'content-type': 'application/json' } : undefined,
    ...options,
  });
  const text = await response.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { error: text }; }
  if (!response.ok) {
    const error = new Error(data.error || ('HTTP ' + response.status));
    error.code = data.code || null;
    throw error;
  }
  return data;
}

const appState = {
  route: 'overview',
  lastPrimary: 'overview',
  workView: 'document',
  maintView: 'bootstrap',
  status: null,
  ecosystem: null,
  project: null,
  projectCheck: null,
  knowledge: null,
  bootstrap: null,
  bootstrapChannel: 'beta',
  bootstrapChannelInitialized: false,
  offline: false,
  lastBootstrapStatus: null,
};

const BOOTSTRAP_STATUS_TEXT = {
  never: '尚未配置',
  running: '正在自动配置',
  ready: '已就绪',
  degraded: '部分就绪',
  failed: '配置失败',
};
const STEP_STATUS_TEXT = {
  pending: '等待中',
  running: '进行中',
  ok: '已完成',
  completed: '已完成',
  skipped: '已跳过',
  failed: '失败',
};
const PHASE_TEXT = {
  idle: '待启动',
  start: '初始化',
  platform: '检测平台',
  home: '检查本地环境',
  candidate: '解析发行版本',
  install: '安装运行环境',
  tools: '安装默认工具',
  smoke: '验证运行环境',
  onboard: '已完成',
};

function bootstrapProgressInfo(state) {
  const steps = state?.steps || [];
  const totalSteps = steps.length || 9;
  const doneSteps = steps.filter((s) => s.status === 'ok' || s.status === 'completed' || s.status === 'skipped').length;
  const active = steps.find((s) => s.status === 'running') || null;
  const transfer = active?.transfer;
  const total = transfer && transfer.total > 0 ? transfer.total : null;
  const received = transfer && typeof transfer.received === 'number' ? transfer.received : null;
  const reading = received !== null
    ? (total ? (mibFmt.format(received / 1048576) + ' / ' + mibFmt.format(total / 1048576) + ' MiB') : ('已下载 ' + mibFmt.format(received / 1048576) + ' MiB'))
    : ('步骤 ' + Math.min(totalSteps, doneSteps + (active ? 1 : 0)) + ' / ' + totalSteps);
  return { active, total, received, reading, doneSteps, totalSteps };
}

function createProgressTrack(label, current, total) {
  const track = el('div', { class: 'bar-track', role: 'progressbar', 'aria-label': label });
  const fill = el('div', { class: 'bar-fill' });
  if (typeof total === 'number' && total > 0 && typeof current === 'number') {
    const clamped = Math.max(0, Math.min(current, total));
    track.setAttribute('aria-valuemin', '0');
    track.setAttribute('aria-valuemax', String(total));
    track.setAttribute('aria-valuenow', String(clamped));
    fill.style.width = ((clamped / total) * 100).toFixed(1) + '%';
  } else {
    track.setAttribute('data-indeterminate', 'true');
  }
  track.append(fill);
  return track;
}

async function startAutoSetup({ channel, offline, force = false, button = null } = {}) {
  const originalText = button ? button.textContent : null;
  if (button) {
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    button.textContent = '正在启动配置…';
  }
  showError('');
  try {
    const payload = {
      confirm: true,
      channel: channel || appState.bootstrapChannel || 'beta',
      ...(offline ? { offline } : {}),
      ...(force ? { force: true } : {}),
    };
    const res = await api('/bootstrap', { method: 'POST', body: JSON.stringify(payload) });
    if (res.state) {
      appState.bootstrap = res.state;
      appState.lastBootstrapStatus = res.state.status;
      renderBootstrap(res.state);
      renderSummaryViews();
    }
    await loadBootstrap();
  } catch (error) {
    showError('启动自动配置失败：' + error.message, () => startAutoSetup({ channel, offline, force }));
  } finally {
    if (button) {
      button.disabled = false;
      button.removeAttribute('aria-busy');
      if (originalText !== null) button.textContent = originalText;
    }
  }
}

function setView(route, sub) {
  const primaryTabs = ['overview', 'capabilities', 'knowledge', 'work'];
  const isPrimary = primaryTabs.includes(route);
  appState.route = route;
  if (isPrimary) appState.lastPrimary = route;

  document.querySelectorAll('#primary-tabs [role="tab"]').forEach((btn) => {
    const selected = isPrimary && btn.dataset.tab === route;
    btn.setAttribute('aria-selected', String(selected));
    btn.tabIndex = selected || (!isPrimary && btn.dataset.tab === appState.lastPrimary) ? 0 : -1;
    $('#tab-' + btn.dataset.tab).hidden = !selected;
  });
  $('#view-environment').hidden = route !== 'environment';
  $('#view-maintenance').hidden = route !== 'maintenance';
  $('#open-maintenance').classList.toggle('btn-active', route === 'maintenance');

  if (route === 'work' && sub) setWorkView(sub);
  if (route === 'maintenance' && sub) setMaintView(sub);
  if (route === 'capabilities') { loadEcosystem(); loadMarket(); }
  if (route === 'environment') { loadEcosystem(); }
  if (route === 'knowledge') { loadCollections(); }
  if (route === 'work') { loadReaderStatus(); loadRuns(); }
  if (route === 'maintenance') { loadBootstrap(); loadUpdate(); loadNetwork(); loadReports(); }
}

function setWorkView(view) {
  appState.workView = view;
  document.querySelectorAll('[data-work-view]').forEach((btn) => {
    const selected = btn.dataset.workView === view;
    btn.setAttribute('aria-selected', String(selected));
    $('#work-' + btn.dataset.workView).hidden = !selected;
  });
  if (view === 'document') loadFunctionTools();
  if (view === 'reader') loadReaderStatus();
  if (view === 'runs') loadRuns();
  if (view === 'dev') loadDevAudit();
}

function setMaintView(view) {
  appState.maintView = view;
  document.querySelectorAll('[data-maint-view]').forEach((btn) => {
    const selected = btn.dataset.maintView === view;
    btn.setAttribute('aria-selected', String(selected));
    $('#maint-' + btn.dataset.maintView).hidden = !selected;
  });
  if (view === 'bootstrap') loadBootstrap();
  if (view === 'update') { loadUpdate(); loadNetwork(); }
  if (view === 'reports') loadReports();
}

function applyHash(raw) {
  const hash = String(raw || '').replace(/^#/, '');
  if (!hash || hash === 'overview') { setView('overview'); return; }
  if (hash === 'capabilities' || hash === 'market') { setView('capabilities'); return; }
  if (hash === 'environment' || hash === 'ecosystem') { setView('environment'); return; }
  if (hash === 'knowledge') { setView('knowledge'); return; }
  if (hash === 'work' || hash === 'document') { setView('work', 'document'); return; }
  if (hash === 'reader') { setView('work', 'reader'); return; }
  if (hash === 'runs') { setView('work', 'runs'); return; }
  if (hash === 'maintenance' || hash === 'bootstrap') { setView('maintenance', 'bootstrap'); return; }
  if (hash === 'update' || hash === 'network') { setView('maintenance', 'update'); return; }
  if (hash === 'reports') { setView('maintenance', 'reports'); return; }
  if (hash === 'diagnostics') { setView('maintenance', 'diagnostics'); return; }
  setView('overview');
}

function renderSummaryViews() {
  const status = appState.status;
  const eco = appState.ecosystem || status?.ecosystem;
  const project = appState.project || marketView.data?.project;
  const caps = marketView.data?.capabilities || [];
  const wsName = workspaceName(status?.workspace || project?.workspace);

  $('#wb-workspace').textContent = '当前工作区 · ' + wsName;
  const capSub = $('#cap-workspace-sub');
  if (capSub) capSub.textContent = '当前工作区 · ' + wsName;

  if (eco) {
    const rt = eco.runtime;
    const boot = appState.bootstrap;
    const configuring = boot?.status === 'running';
    const rtBadge = $('#ov-runtime-badge');
    rtBadge.className = 'badge ' + (rt.installed ? 'ok' : configuring ? '' : 'warn');
    rtBadge.textContent = rt.installed ? '当前生效' : configuring ? '配置中' : '未安装';
    $('#ov-runtime-desc').textContent = rt.installed
      ? ('CLI 与 Worker · ' + rt.version + ' · 已校验')
      : configuring
        ? '正在从官方发行源下载并校验 Marqdo CLI 与 Worker…'
        : '尚未安装受信任的 Marqdo CLI 与 Worker';

    const std = eco.std;
    const stdBadge = $('#ov-std-badge');
    stdBadge.className = 'badge ' + (std.installed ? 'ok' : '');
    stdBadge.textContent = std.installed ? '随环境提供' : configuring ? '配置中' : '随 Runtime';
    $('#ov-std-desc').textContent = std.installed
      ? ('标准库 ' + std.version + ' · ' + std.modules.length + ' 个模块 · 按命名空间查看')
      : configuring
        ? '将在 Runtime 校验完成后自动装配 Std Bundle…'
        : '标准库 · 安装 Runtime 后随 Bundle 自动提供';

    const setupBox = $('#env-setup-inline');
    clear(setupBox);
    setupBox.removeAttribute('data-tone');
    if (configuring) {
      const info = bootstrapProgressInfo(boot);
      const stepList = el('ul', { class: 'env-setup-steps' });
      for (const step of boot.steps || []) {
        const stCls = 'badge' + (step.status === 'ok' || step.status === 'completed' ? ' ok' : step.status === 'failed' ? ' warn' : '');
        stepList.append(el('li', {},
          el('span', { text: step.title + (step.detail && step.status === 'running' ? (' · ' + short(step.detail, 64)) : '') }),
          el('span', { class: stCls, text: STEP_STATUS_TEXT[step.status] || step.status }),
        ));
      }
      setupBox.append(
        el('div', { class: 'env-setup-head' },
          el('strong', { text: '正在自动配置 Marqdo 运行环境' }),
          el('span', { class: 'muted', text: info.reading }),
        ),
        el('p', { class: 'muted', text: (info.active?.title || '正在准备运行环境') + (info.active?.detail ? (' · ' + info.active.detail) : '') }),
        createProgressTrack(info.active?.title || '自动配置进度', info.received, info.total),
        el('details', { class: 'env-setup-details' },
          el('summary', { text: '查看配置步骤（已完成 ' + info.doneSteps + ' / ' + info.totalSteps + '）' }),
          stepList,
        ),
      );
      setupBox.hidden = false;
    } else if (!rt.installed) {
      if (boot?.status === 'failed') {
        setupBox.setAttribute('data-tone', 'failed');
        const retryBtn = el('button', { type: 'button', class: 'btn-primary', text: '重试自动配置' });
        retryBtn.addEventListener('click', () => startAutoSetup({ button: retryBtn }));
        setupBox.append(
          el('div', { class: 'env-setup-head' },
            el('div', {},
              el('strong', { text: '自动配置未能完成' }),
              el('p', { class: 'muted', text: (boot.last_error?.message || '请检查网络连接或代理配置后重试') + '。已有用户数据不受影响。' }),
            ),
            el('div', { class: 'action-row' },
              retryBtn,
              el('button', { type: 'button', class: 'btn-outline', text: '高级设置', onclick: () => setView('maintenance', 'bootstrap') }),
            ),
          ),
        );
      } else if (appState.offline) {
        setupBox.append(
          el('div', { class: 'env-setup-head' },
            el('div', {},
              el('strong', { text: '离线模式：需要本地发行包' }),
              el('p', { class: 'muted', text: '当前已启用离线模式，未发起外部网络请求。可指定本地发行包目录完成安装。' }),
            ),
            el('div', { class: 'action-row' },
              el('button', { type: 'button', class: 'btn-primary', text: '配置离线目录', onclick: () => {
                setView('maintenance', 'bootstrap');
                const input = $('#bootstrap-form input[name="offline"]');
                if (input) input.focus();
              } }),
            ),
          ),
        );
      } else {
        const startBtn = el('button', { type: 'button', class: 'btn-primary', text: '一键自动配置' });
        startBtn.addEventListener('click', () => startAutoSetup({ button: startBtn }));
        setupBox.append(
          el('div', { class: 'env-setup-head' },
            el('div', {},
              el('strong', { text: '尚未配置 Marqdo 运行环境' }),
              el('p', { class: 'muted', text: '将自动从官方发行源下载并校验 Runtime、Std Bundle 及默认工具（Knowledge / View）。' }),
            ),
            el('div', { class: 'action-row' },
              startBtn,
              el('button', { type: 'button', class: 'btn-outline', text: '高级设置', onclick: () => setView('maintenance', 'bootstrap') }),
            ),
          ),
        );
      }
      setupBox.hidden = false;
    } else if (boot?.status === 'degraded') {
      const retryToolsBtn = el('button', { type: 'button', class: 'btn-outline', text: '补装默认工具' });
      retryToolsBtn.addEventListener('click', () => startAutoSetup({ button: retryToolsBtn }));
      setupBox.append(
        el('div', { class: 'env-setup-head' },
          el('div', {},
            el('strong', { text: 'Runtime 已就绪，部分默认工具未完成安装' }),
            el('p', { class: 'muted', text: '文稿检查与运行可用；可补装 Knowledge / View 默认工具以启用编译检索与阅读。' }),
          ),
          el('div', { class: 'action-row' }, retryToolsBtn),
        ),
      );
      setupBox.hidden = false;
    } else {
      setupBox.hidden = true;
    }
  }

  // Tool & Ext counts (distinguish built-in Runtime tools from market-installed capabilities)
  const capTools = caps.filter((c) => c.kind === 'tool');
  const capExts = caps.filter((c) => c.kind === 'ext');
  const runtimeTools = eco?.tools || [];
  const capCommands = new Set(capTools.map((c) => c.command).filter(Boolean));
  const extraRuntimeTools = runtimeTools.filter((t) => !capCommands.has(t.command));
  const toolEnabledCount = capTools.filter((c) => (c.enabled || []).length > 0).length;
  let toolText = '尚未安装工具';
  if (extraRuntimeTools.length > 0 && capTools.length === 0) {
    toolText = extraRuntimeTools.length + ' 个内置工具已注册（' + extraRuntimeTools.map((t) => t.command).join('、') + '）';
  } else if (extraRuntimeTools.length > 0 && capTools.length > 0) {
    toolText = extraRuntimeTools.length + ' 个内置工具 · ' + capTools.length + ' 个市场工具（' + toolEnabledCount + ' 个已启用）';
  } else if (capTools.length > 0) {
    toolText = capTools.length + ' 个已安装 · ' + toolEnabledCount + ' 个已启用';
  }
  $('#ov-tool-summary').textContent = toolText;
  $('#cap-local-tool').textContent = toolText;
  $('#cap-local-ext').textContent = capExts.length === 0 ? '尚未安装扩展' : (capExts.length + ' 个已安装');

  // Project Ext status
  const lockBadge = $('#cap-lock-badge');
  if (project) {
    const hasManifest = Boolean(project.manifest?.present);
    const hasLock = Boolean(project.lock?.present);
    const check = appState.projectCheck;
    const importCount = caps.reduce((sum, c) => sum + ((c.imports || []).length), 0);

    $('#cap-manifest-desc').textContent = hasManifest
      ? ('已声明项目扩展 · sha256 ' + short(project.manifest.digest, 24) + ' (' + project.manifest.size + ' B)')
      : '当前工作区未发现 marqdo.yaml，可从本地已安装扩展导入项目。';

    if (hasLock) {
      const verifiedLabel = check ? (check.ok ? '已校验通过' : '校验未通过') : '版本以 CLI 校验结果为准';
      $('#cap-lock-desc').textContent = (importCount > 0 ? (importCount + ' 项应用记录导入 · ') : '') + '锁文件已存在 · ' + verifiedLabel;
    } else {
      $('#cap-lock-desc').textContent = '当前工作区尚无 marqdo.lock；由 CLI 生成并校验项目锁。';
    }

    if (check && check.ok) {
      lockBadge.className = 'badge ok';
      lockBadge.textContent = '已校验';
      $('#ov-ext-summary').textContent = (importCount > 0 ? (importCount + ' 项已锁定 · ') : '项目锁 · ') + '已校验';
    } else if (check && !check.ok) {
      lockBadge.className = 'badge warn';
      lockBadge.textContent = '校验失败';
      $('#ov-ext-summary').textContent = '项目锁校验未通过';
    } else if (hasLock) {
      lockBadge.className = 'badge';
      lockBadge.textContent = '待校验';
      $('#ov-ext-summary').textContent = (importCount > 0 ? (importCount + ' 项已锁定 · ') : '已存在锁文件 · ') + '待校验';
    } else if (hasManifest) {
      lockBadge.className = 'badge warn';
      lockBadge.textContent = '未锁定';
      $('#ov-ext-summary').textContent = '已声明 · 尚未生成锁';
    } else {
      lockBadge.className = 'badge';
      lockBadge.textContent = '无项目锁';
      $('#ov-ext-summary').textContent = '当前工作区无项目声明';
    }
  }

  // Knowledge summary
  const k = status?.knowledge;
  if (k) {
    $('#ov-knowledge-summary').textContent = k.collections === 0
      ? '尚未创建本地知识集合 · 点击右侧创建并导入 Markdown'
      : (k.collections + ' 个本地集合 · ' + k.enabled + ' 个已启用 · ' + k.sources + ' 份原文');
  }
}

async function loadStatus() {
  try {
    const status = await api('/status');
    appState.status = status;
    renderSummaryViews();
    const runtime = status.ecosystem.runtime;
    const std = status.ecosystem.std;
    const settings = $('#settings');
    clear(settings);
    const facts = [
      ['应用', 'Marqdo Harness (mqdh)'],
      ['数据目录', status.home],
      ['工作区', status.workspace],
      ['平台', status.platform],
      ['Node', status.node],
      ['Runtime', runtime.installed ? (runtime.version + ' · ' + runtime.platform) : '未安装'],
      ['Bundle', std.installed ? (std.version + ' · ' + std.digest) : '未安装'],
      ['隐私边界', '遥测关闭 · 会话上传关闭 · 默认 loopback'],
      ['环境', status.ecosystem.environments.join(', ') || '无'],
    ];
    for (const [key, value] of facts) {
      settings.append(el('dt', { text: key }), el('dd', { text: value }));
    }
  } catch (error) {
    showError('读取状态失败：' + error.message, () => loadStatus());
  }
}

function renderCollections(data) {
  appState.knowledge = data;
  const list = $('#collections');
  clear(list);
  const collectionSelect = $('#import-collection');
  const searchSelect = $('#search-collection');
  while (collectionSelect.options.length > 0) collectionSelect.remove(0);
  while (searchSelect.options.length > 1) searchSelect.remove(1);
  for (const collection of data.collections) {
    const index = collection.index;
    const statusText = index ? (index.mode === 'compiled' ? ('索引已编译' + (index.okf === 'pass' ? ' · OKF 通过' : index.okf === 'fail' ? ' · OKF 未通过' : '')) : '仅文件定位') : '未建索引';
    const badges = el('span');
    badges.append(el('span', { class: 'badge ' + (collection.enabled ? 'ok' : 'warn'), text: collection.enabled ? '已启用' : '已停用' }));
    badges.append(el('span', { class: 'badge ' + (index && index.mode === 'compiled' ? 'ok' : 'warn'), text: statusText }));
    const compileBtn = el('button', { class: 'ghost', type: 'button', text: '编译索引' });
    compileBtn.addEventListener('click', async () => {
      try {
        await runLongTask({
          label: '正在编译知识索引：' + collection.name,
          immediate: true,
          button: compileBtn,
          pendingText: '编译中…',
          work: async () => {
            await api('/knowledge/collections/' + collection.id + '/compile', { method: 'POST' });
            await loadCollections();
          },
        });
      } catch {}
    });
    const actions = el('div', { class: 'action-row' },
      el('button', { class: 'ghost', type: 'button', text: collection.enabled ? '停用' : '启用', onclick: async () => {
        await api('/knowledge/collections/' + collection.id + '/enabled', { method: 'PUT', body: JSON.stringify({ enabled: !collection.enabled }) });
        await loadCollections();
        await loadStatus();
      } }),
      compileBtn,
      el('button', { class: 'danger', type: 'button', text: '删除', onclick: async () => {
        if (!confirm('删除集合及其本地副本与派生索引？原始外部文件不受影响。')) return;
        await api('/knowledge/collections/' + collection.id, { method: 'DELETE' });
        await loadCollections();
        await loadStatus();
      } }),
    );
    list.append(el('li', {},
      el('div', { class: 'row' },
        el('div', {},
          el('strong', { text: collection.name }), ' ', badges,
          el('div', { class: 'muted', text: collection.description || '无说明' }),
          el('div', { class: 'muted', text: collection.sources.length + ' 份原文 · revision ' + collection.revision }),
        ),
        actions,
      ),
    ));
    collectionSelect.append(el('option', { value: collection.id, text: collection.name }));
    searchSelect.append(el('option', { value: collection.id, text: collection.name }));
  }
  if (data.collections.length === 0) {
    collectionSelect.append(el('option', { value: '', text: '请先新建集合' }));
    list.append(el('li', {}, el('span', { class: 'muted', text: '尚无本地知识集合。在右侧新建集合后导入 Markdown 原文。' })));
  }
}

async function loadCollections() {
  try { renderCollections(await api('/knowledge/collections')); }
  catch (error) { showError('读取知识集合失败：' + error.message, () => loadCollections()); }
}

function renderSearch(data) {
  const results = $('#search-results');
  clear(results);
  $('#search-mode').textContent = data.mode === 'compiled'
    ? ('编译索引模式 · ' + (data.index_current ? '索引当前' : '索引过期') + ' · ' + data.note)
    : ('文件定位模式（未编译）· ' + data.note);
  if (!data.hits || data.hits.length === 0) {
    results.append(el('p', { class: 'muted', text: '没有命中。' }));
    return;
  }
  for (const hit of data.hits) {
    results.append(el('div', { class: 'hit' },
      el('h3', { text: hit.title || hit.rel_path }),
      el('div', { class: 'src', text: hit.collection_name + ' / ' + hit.rel_path + ' · ' + hit.digest + (hit.stale ? ' · 源已变更(STALE)' : '') }),
      el('pre', { text: hit.snippet || '' }),
      el('button', { class: 'ghost', type: 'button', text: '在 View 阅读', onclick: () => openKnowledgeReader(hit) }),
    ));
  }
}

function envGroup(title, subtitle, rows) {
  return el('section', { class: 'group' },
    el('div', { class: 'group-head' }, el('h3', { text: title }), el('p', { class: 'muted', text: subtitle })),
    el('ul', { class: 'list' }, ...rows));
}
function envRow(name, status, detail, actions = [], tone = '') {
  const cls = 'badge' + (tone ? (' ' + tone) : (status === '不可用' || status === '未验证' || status === '未安装' ? ' warn' : ''));
  return el('li', {},
    el('div', { class: 'row' },
      el('div', {}, el('strong', { text: name }), ' ', el('span', { class: cls, text: status }), el('p', { class: 'muted', text: detail })),
      el('div', { class: 'action-row' }, ...actions)));
}

async function loadEcosystem() {
  try {
    const data = await api('/ecosystem');
    const ecosystem = data.ecosystem;
    appState.ecosystem = ecosystem;
    appState.project = data.project;
    renderSummaryViews();

    const host = $('#env-detail-cards');
    clear(host);
    const environment = ecosystem.current;
    const runtimeRows = [
      envRow('当前 Runtime', ecosystem.runtime.installed ? '当前生效' : '未安装',
        ecosystem.runtime.installed
          ? (ecosystem.runtime.version + ' · ' + ecosystem.runtime.platform + ' · ' + short(ecosystem.runtime.path, 90))
          : '未安装；可在下方安装受信任 CLI 基础发行，或在「应用维护 → 首次启动」完成引导',
        [], ecosystem.runtime.installed ? 'ok' : 'warn'),
      envRow('Std Bundle', ecosystem.std.installed ? '已校验' : '未安装',
        ecosystem.std.installed
          ? (ecosystem.std.version + ' · ' + ecosystem.std.digest + ' · ' + ecosystem.std.modules.length + ' 个模块')
          : '随 Runtime 作为单一 Bundle 安装，不提供单模块下载或启停',
        [], ecosystem.std.installed ? 'ok' : 'warn'),
      envRow('活动环境身份', environment ? '已记录' : '无',
        environment ? (environment.id + ' · source ' + (environment.source_sha || 'unknown')) : '尚未激活运行环境'),
    ];
    if (ecosystem.staging.length > 0) {
      runtimeRows.push(envRow('候选 staging', '待验证', ecosystem.staging.join(', ') + '（未激活，不会被当作已安装）', [], 'warn'));
    }
    host.append(envGroup('Runtime 与 Bundle 身份', '版本、摘要、兼容性和候选与概览视图分离；失败时保留当前环境。', runtimeRows));

    const groups = ecosystem.std.imports.reduce((acc, path) => {
      const relative = path.slice(4);
      const slash = relative.indexOf('/');
      const namespace = slash === -1 ? relative : relative.slice(0, slash);
      const existing = acc.find((item) => item.namespace === namespace);
      if (existing) existing.imports.push(path);
      else acc.push({ namespace, imports: [path] });
      return acc;
    }, []);
    groups.sort((left, right) => left.namespace.localeCompare(right.namespace));
    const stdRows = groups.length === 0
      ? [envRow('标准库命名空间', '随 Runtime', '安装受信任 Runtime 后，可按命名空间浏览随 Bundle 提供的 std: 模块')]
      : groups.map((group) => envRow(group.namespace, '随 Bundle', group.imports.join('  '),
        [el('button', { class: 'ghost', type: 'button', text: '复制导入路径', onclick: async () => {
          try { await navigator.clipboard.writeText(group.imports[0]); showError('已复制 ' + group.imports[0]); }
          catch { showError('复制不可用；请手动选择路径：' + group.imports[0]); }
        } })], 'ok'));
    host.append(envGroup('Std Bundle 命名空间', '标准库随当前 Runtime Bundle 一同安装与升级。', stdRows));

    $('#ecosystem-note').textContent = '已保存环境：' + (ecosystem.environments.join(', ') || '无') + '；候选 staging：' + (ecosystem.staging.length || 0) + ' 个。';
    renderRuntimeTools();
  } catch (error) {
    showError('读取运行环境失败：' + error.message, () => loadEcosystem());
  }
}

function renderRuntimeTools() {
  const host = $('#runtime-tools-host');
  if (!host) return;
  clear(host);
  const tools = appState.ecosystem?.tools || [];
  if (marketView.view !== 'installed' || tools.length === 0) return;
  const list = el('ul', { class: 'list' });
  for (const tool of [...tools].sort((a, b) => a.command.localeCompare(b.command))) {
    const removeBtn = el('button', { class: 'danger', type: 'button', text: '移除' });
    removeBtn.addEventListener('click', async () => {
      if (!confirm('移除已注册到当前 Runtime 的 CLI Tool ' + tool.command + '？运行时与知识数据不受影响。')) return;
      try {
        await runLongTask({
          label: '正在移除 Tool：' + tool.command,
          immediate: true,
          button: removeBtn,
          work: async () => {
            await api('/ecosystem/tool-remove', { method: 'POST', body: JSON.stringify({ confirm: true, command: tool.command }) });
            await loadEcosystem();
            await loadMarket();
          },
        });
      } catch {}
    });
    list.append(envRow(tool.command, '已注册到当前 Runtime', '版本 ' + (tool.version || 'unknown') + ' · ' + short(tool.path, 96), [removeBtn], 'ok'));
  }
  host.append(el('h3', { text: '已注册到当前 Runtime 的 Tool' }), list);
}

async function checkCandidates(button = null) {
  const host = $('#ecosystem-detail');
  clear(host);
  try {
    const data = await runLongTask({
      label: '正在读取 Runtime 与市场 Tool 候选',
      immediate: true,
      button,
      pendingText: '检查中…',
      work: () => api('/ecosystem/candidates'),
      onRetry: () => checkCandidates(button),
    });
    clear(host);
    host.append(el('h3', { text: '可用候选（Runtime 单列，Tool 来自市场来源）' }));
    for (const candidate of data.candidates) {
      if (candidate.error) {
        host.append(el('p', { class: 'muted', text: (candidate.kind || candidate.component) + '：' + candidate.error }));
        continue;
      }
      if (candidate.kind === 'market') {
        host.append(el('p', { class: 'muted', text: '市场刷新失败：' + candidate.error }));
        continue;
      }
      const title = candidate.kind === 'runtime'
        ? 'Runtime · ' + candidate.tag + (candidate.prerelease ? ' (prerelease)' : '')
        : (candidate.name || candidate.id) + ' · ' + candidate.tag + (candidate.channel === 'prerelease' ? ' (prerelease)' : '');
      const detail = candidate.kind === 'runtime'
        ? (candidate.platform + ' · ' + candidate.asset)
        : ((candidate.source_label || candidate.source_id) + ' · ' + candidate.platform + ' · ' + candidate.asset);
      const installBtn = candidate.kind === 'runtime'
        ? el('button', { class: 'ghost', type: 'button', text: '安装此 Runtime（确认）' })
        : candidate.availability !== 'available'
          ? el('p', { class: 'muted', text: '当前不可安装：' + (candidate.availability || 'unknown') })
          : el('button', { class: 'ghost', type: 'button', text: '安装此 Tool 到能力存储（确认）' });
      if (candidate.kind === 'runtime') {
        installBtn.addEventListener('click', async () => {
          if (!confirm('安装受信任 Runtime ' + candidate.tag + '？会校验 tag/资产/平台/摘要/Bundle/协议并执行 smoke。')) return;
          try {
            await runLongTask({
              label: '正在下载、校验并切换 Runtime ' + candidate.tag,
              immediate: true,
              button: installBtn,
              pendingText: '安装中…',
              work: async () => {
                await api('/ecosystem/install', { method: 'POST', body: JSON.stringify({ confirm: true, version: candidate.version }) });
                await loadEcosystem();
                await loadStatus();
              },
            });
          } catch {}
        });
      } else if (candidate.availability === 'available') {
        installBtn.addEventListener('click', async () => {
          if (!confirm('安装市场 Tool ' + candidate.name + ' ' + candidate.tag + '？安装后默认不对模型启用。')) return;
          try {
            await runLongTask({
              label: '正在安装 Tool ' + candidate.name,
              immediate: true,
              button: installBtn,
              pendingText: '安装中…',
              work: async () => {
                await api('/ecosystem/tool-install-release', { method: 'POST', body: JSON.stringify({ confirm: true, key: candidate.key }) });
                await loadEcosystem();
                await loadMarket();
              },
            });
          } catch {}
        });
      }
      host.append(el('div', { class: 'hit' },
        el('h3', { text: title }),
        el('div', { class: 'src', text: detail }),
        el('div', { class: 'src', text: 'sha256 ' + candidate.sha256 + (candidate.source_sha ? ' · source ' + candidate.source_sha : '') }),
        installBtn));
    }
  } catch {}
}

async function checkProjectLock(selector = '#project-lock-result', button = null) {
  const host = $(selector);
  clear(host);
  try {
    const result = await runLongTask({
      label: '正在校验项目锁（CLI sync --locked --json）',
      immediate: true,
      button,
      pendingText: '校验中…',
      work: () => api('/ecosystem/project-check', { method: 'POST', body: JSON.stringify({ confirm: true }) }),
      onRetry: () => checkProjectLock(selector, button),
    });
    appState.projectCheck = result;
    renderSummaryViews();
    clear(host);
    host.append(el('div', { class: 'inner-card' },
      el('div', { class: 'inner-head' },
        el('strong', { text: result.ok ? '项目锁检查通过' : '项目锁检查未通过' }),
        el('span', { class: 'badge ' + (result.ok ? 'ok' : 'warn'), text: 'exit ' + result.exit_code + (result.timed_out ? ' · 超时' : '') }),
      ),
      result.result ? el('pre', { class: 'code', text: JSON.stringify(result.result, null, 2) }) : null,
      result.stderr ? el('pre', { class: 'code', text: result.stderr }) : null,
    ));
  } catch {}
}

async function runProjectLock(button = null) {
  if (!confirm('运行 CLI marqdo lock --json？锁只由 CLI 生成，不代表运行授权。')) return;
  try {
    const result = await runLongTask({
      label: '正在生成项目锁（CLI lock）',
      immediate: true,
      button,
      pendingText: '生成中…',
      work: () => api('/market/lock', { method: 'POST', body: JSON.stringify({ confirm: true }) }),
    });
    const host = $('#project-lock-result');
    clear(host);
    host.append(el('div', { class: 'inner-card' },
      el('strong', { text: 'CLI lock 完成' }),
      el('pre', { class: 'code', text: JSON.stringify(result.result, null, 2) }),
    ));
    appState.projectCheck = null;
    await loadMarket();
    await loadEcosystem();
  } catch {}
}

const marketView = { data: null, view: 'installed', query: '', source: '', kind: '' };

function marketInstalled(key) {
  const data = marketView.data;
  return data ? data.capabilities.find((capability) => capability.key === key) : undefined;
}

function marketBadges(entry) {
  const badges = el('span');
  badges.append(el('span', { class: 'badge', text: entry.source_label + ' · ' + entry.kind }));
  if (entry.channel === 'prerelease') badges.append(el('span', { class: 'badge warn', text: 'prerelease' }));
  if (entry.change === 'new') badges.append(el('span', { class: 'badge ok', text: 'new' }));
  if (entry.change === 'changed') badges.append(el('span', { class: 'badge warn', text: 'changed' }));
  if (entry.change === 'stale' || entry.availability === 'stale') badges.append(el('span', { class: 'badge warn', text: 'stale' }));
  if (entry.availability === 'unavailable') badges.append(el('span', { class: 'badge warn', text: '不可用' }));
  const installed = marketInstalled(entry.key);
  if (installed) {
    badges.append(el('span', { class: 'badge ok', text: '已安装 ' + (installed.active_version || '未激活') }));
    if (installed.update_available) badges.append(el('span', { class: 'badge warn', text: '可更新 ' + installed.latest_version }));
  }
  return badges;
}

async function loadMarket() {
  const state = $('#market-state');
  if (state) state.textContent = '正在读取市场与本地能力索引…';
  try {
    marketView.data = await api('/market');
    renderMarket();
    renderSummaryViews();
  } catch (error) {
    if (state) state.textContent = '读取市场失败：' + error.message;
  }
}

function setMarketView(view, kind = undefined) {
  marketView.view = view;
  if (kind !== undefined) marketView.kind = kind;
  clear($('#market-detail'));
  renderMarket();
}

function renderMarket() {
  const data = marketView.data;
  if (!data) return;
  const sourceSelect = $('#market-source');
  const kindSelect = $('#market-kind');
  if (sourceSelect) {
    const selected = marketView.source;
    while (sourceSelect.options.length > 1) sourceSelect.remove(1);
    for (const source of data.config.sources) {
      sourceSelect.append(el('option', { value: source.id, text: source.label + ' (' + source.id + ')' }));
    }
    sourceSelect.value = data.config.sources.some((source) => source.id === selected) ? selected : '';
    marketView.source = sourceSelect.value;
  }
  if (kindSelect) kindSelect.value = marketView.kind;
  const generated = data.index.generated_at && !data.index.generated_at.startsWith('1970') ? data.index.generated_at : '尚未刷新';
  const states = data.index.sources.map((source) => source.id + ':' + source.status + (source.error ? ' (' + short(source.error, 80) + ')' : '')).join(' · ');
  const state = $('#market-state');
  if (state) {
    state.textContent = '索引 ' + generated + ' · ' + data.index.entries.length + ' 个条目 · 已安装 ' + data.capabilities.length + ' 个 · ' + (states || '无来源') + (data.config.offline ? ' · 离线' : '');
  }
  const sources = $('#market-sources');
  if (sources) {
    clear(sources);
    for (const source of data.config.sources) {
      const remove = el('button', { class: 'danger', type: 'button', text: '移除来源', onclick: async () => {
        if (!confirm('移除来源 ' + source.id + '？该来源的已安装能力必须先卸载。')) return;
        try {
          await api('/market/sources/remove', { method: 'POST', body: JSON.stringify({ confirm: true, id: source.id }) });
          await loadMarket();
        } catch (error) { showError('移除来源失败：' + error.message); }
      } });
      sources.append(el('li', {},
        el('div', { class: 'row' },
          el('div', {},
            el('strong', { text: source.label + ' · ' + source.kind }),
            el('div', { class: 'muted', text: source.kind === 'gitea'
              ? ('base ' + (source.base || '') + ' · topics ' + (source.topics.join(', ') || '无') + ' · owners ' + (source.owners.join(', ') || '无'))
              : ('path ' + (source.path || '')) }),
          ),
          remove,
        )));
    }
    if (data.config.sources.length === 0) sources.append(el('li', {}, el('span', { class: 'muted', text: '尚无来源；默认官方来源在首次读取时由发行源生成。' })));
  }
  const list = $('#market-list');
  const installedHost = $('#market-installed');
  const runtimeToolsHost = $('#runtime-tools-host');
  const projectHost = $('#market-project');
  if (!list || !installedHost || !projectHost) return;
  list.hidden = marketView.view !== 'market';
  $('#market-detail').hidden = marketView.view !== 'market';
  installedHost.hidden = marketView.view !== 'installed';
  if (runtimeToolsHost) runtimeToolsHost.hidden = marketView.view !== 'installed';
  projectHost.hidden = marketView.view !== 'project';
  document.querySelectorAll('[data-market-view]').forEach((button) => {
    button.setAttribute('aria-selected', String(button.dataset.marketView === marketView.view));
  });
  if (marketView.view === 'installed') { renderInstalled(); renderRuntimeTools(); return; }
  if (marketView.view === 'project') { renderMarketProject(); return; }
  renderMarketList();
}

function renderMarketList() {
  const list = $('#market-list');
  const data = marketView.data;
  if (!list || !data) return;
  clear(list);
  const query = marketView.query.trim().toLowerCase();
  const configured = new Set(data.config.sources.map((source) => source.id));
  const entries = data.index.entries.filter((entry) => {
    if (!configured.has(entry.source_id)) return false;
    if (marketView.source !== '' && entry.source_id !== marketView.source) return false;
    if (marketView.kind !== '' && entry.kind !== marketView.kind) return false;
    if (query === '') return true;
    return [entry.name, entry.id, entry.summary, entry.version, entry.source_label, entry.publisher || '']
      .join(' ').toLowerCase().includes(query);
  });
  if (entries.length === 0) {
    list.append(el('li', {}, el('span', { class: 'muted', text: data.index.entries.length === 0 ? '市场索引为空。点击“刷新市场”读取已配置来源；离线目录来源也会在同一刷新中出现。' : '没有匹配条目。' })));
    return;
  }
  for (const entry of entries) {
    const button = el('button', { class: 'row-button', type: 'button' },
      el('strong', { text: entry.name + ' · ' + entry.version }), ' ',
      marketBadges(entry),
      el('p', { class: 'muted', text: (entry.summary || '无摘要') + ' · ' + entry.id }),
    );
    button.addEventListener('click', () => showMarketEntry(entry));
    list.append(el('li', {}, button));
  }
}

function showMarketEntry(entry) {
  const host = $('#market-detail');
  if (!host) return;
  clear(host);
  const card = el('div', { class: 'hit' });
  card.append(el('h3', { text: entry.name + ' · ' + entry.version }));
  card.append(el('div', { class: 'src', text: entry.source_label + ' / ' + entry.kind + ' / ' + entry.id + ' · sha256 ' + entry.asset.sha256 }));
  card.append(el('p', { text: entry.summary || '无摘要' }));
  if (entry.description) card.append(el('pre', { text: entry.description }));
  card.append(el('p', { class: 'muted', text: '版本 ' + entry.version + ' · 平台 ' + (entry.platform || '未声明') + ' · 资产 ' + entry.asset.name + ' · ' + (entry.asset.size === null ? '大小未声明' : entry.asset.size + ' bytes') + ' · 来源 SHA ' + (entry.source_sha || '未声明') }));
  card.append(el('p', { class: 'muted', text: '发布者 ' + (entry.publisher || '未声明') + ' · 签名 ' + (entry.signature.status === 'present' ? (entry.signature.algorithm + ' / ' + entry.signature.key_id + '（未做中央信任裁决）') : 'unsigned（未提供签名，不影响安装）') }));
  card.append(el('p', { class: 'muted', text: '需要 CLI ' + (entry.manifest.min_cli || '未声明') + ' · 协议 ' + (entry.manifest.min_protocol || '未声明') }));
  const permissions = el('div', { class: 'permissions' });
  const declared = [...entry.manifest.permissions, ...entry.manifest.effects, ...entry.manifest.capabilities];
  if (declared.length === 0) permissions.append(el('span', { text: '未声明权限/能力' }));
  for (const item of declared) permissions.append(el('span', { text: item }));
  card.append(permissions);
  if (entry.manifest.tools.length > 0) card.append(el('p', { class: 'muted', text: '声明的工具：' + entry.manifest.tools.join(', ') }));
  if (entry.manifest.build && entry.manifest.build.required) {
    card.append(el('p', { class: 'badge warn', text: '安装/构建提示：该条目声明需要构建源码或安装脚本；安装前会再次询问是否执行声明的构建命令。' }));
    if (entry.manifest.build.instructions) card.append(el('p', { class: 'muted', text: entry.manifest.build.instructions }));
  }
  if (entry.risk) card.append(el('p', { class: 'muted', text: '已知风险：' + entry.risk }));
  for (const limitation of entry.known_limitations) card.append(el('p', { class: 'muted', text: '已知限制：' + limitation }));
  if (entry.availability !== 'available') {
    card.append(el('p', { class: 'muted', text: '当前不可安装：' + (entry.unavailable_reason || entry.availability) }));
  } else {
    const installed = marketInstalled(entry.key);
    const same = installed && installed.versions.some((version) => version.sha256 === entry.asset.sha256);
    if (same) {
      card.append(el('p', { class: 'muted', text: '该版本已安装。安装不等于启用；请在“已安装能力”中显式激活并授权作用域。' }));
    } else {
      const button = el('button', { type: 'button', text: installed ? '安装新版本（不自动切换）' : '安装到用户级能力存储' });
      button.addEventListener('click', async () => {
        if (!confirm('安装 ' + entry.name + ' ' + entry.version + '？会校验摘要、大小、解包路径与清单；安装不等于执行授权。')) return;
        let allowBuild = false;
        if (entry.manifest.build && entry.manifest.build.required) {
          allowBuild = confirm('该条目声明需要构建或安装脚本。是否在安装时执行声明的构建命令？取消则仅解包，稍后需要手动处理。');
        }
        try {
          await runLongTask({
            label: '正在安装 ' + entry.name + ' ' + entry.version,
            immediate: true,
            button,
            pendingText: '安装中…',
            work: async () => {
              const result = await api('/market/install', { method: 'POST', body: JSON.stringify({ confirm: true, key: entry.key, allow_build: allowBuild }) });
              let message = '已安装 ' + result.version.version;
              if (result.requires_build) message += '；需要构建，尚未激活';
              if (result.pending_activation) message += '；新版本已安装，旧版本仍激活，请在“已安装能力”中显式切换';
              await loadMarket();
              await loadEcosystem();
              await loadStatus();
              showError(message);
            },
          });
        } catch {}
      });
      card.append(button);
    }
  }
  if (entry.browser_url) card.append(el('p', { class: 'muted', text: '来源页面：' + entry.browser_url }));
  host.append(card);
}

function renderInstalled() {
  const host = $('#market-installed');
  const data = marketView.data;
  if (!host || !data) return;
  clear(host);
  const query = marketView.query.trim().toLowerCase();
  const filtered = data.capabilities.filter((cap) => {
    if (marketView.kind !== '' && cap.kind !== marketView.kind) return false;
    if (marketView.source !== '' && cap.source_id !== marketView.source) return false;
    if (query === '') return true;
    return [cap.name, cap.id, cap.source_label, cap.command || ''].join(' ').toLowerCase().includes(query);
  });
  if (filtered.length === 0) {
    host.append(el('p', { class: 'muted', text: data.capabilities.length === 0 ? '尚未在用户级能力存储中安装市场条目。可切换到“扩展市场”浏览并安装。' : '当前筛选条件下没有已安装能力。' }));
    return;
  }
  for (const capability of filtered) {
    const card = el('div', { class: 'hit' });
    const badges = el('span');
    badges.append(el('span', { class: 'badge ' + (capability.ready ? 'ok' : 'warn'), text: capability.ready ? '就绪' : '未就绪' }));
    if (capability.enabled.length > 0) badges.append(el('span', { class: 'badge ok', text: '已启用' }));
    else badges.append(el('span', { class: 'badge', text: '未启用' }));
    if (capability.build_required) badges.append(el('span', { class: 'badge warn', text: '需要构建' }));
    if (capability.update_available) badges.append(el('span', { class: 'badge warn', text: '可更新 ' + capability.latest_version }));
    card.append(el('div', { class: 'row' }, el('h3', { text: capability.name + ' · ' + capability.kind }), badges));
    card.append(el('div', { class: 'src', text: capability.source_label + ' / ' + capability.id + ' · active ' + (capability.active_version || '无') + ' · ' + capability.active_path }));
    if (capability.command) card.append(el('p', { class: 'muted', text: 'Tool 命令：' + capability.command }));
    if (capability.project_references.length > 0) card.append(el('p', { class: 'muted', text: '项目引用：' + capability.project_references.join(', ') + '（卸载前需先移除依赖）' }));
    const versions = el('div', { class: 'action-row' });
    for (const version of capability.versions) {
      const btn = el('button', { class: 'ghost', type: 'button', text: (version.active ? '当前 ' : '切换到 ') + version.version });
      btn.addEventListener('click', async () => {
        if (!confirm('激活版本 ' + version.version + '？Tool 会重新注册到当前 Runtime；已启用作用域保持。')) return;
        try {
          await runLongTask({
            label: '正在激活 ' + capability.name + ' ' + version.version,
            immediate: true,
            button: btn,
            work: async () => {
              await api('/market/activate', { method: 'POST', body: JSON.stringify({ confirm: true, key: capability.key, sha256: version.sha256 }) });
              await loadMarket();
              await loadEcosystem();
            },
          });
        } catch {}
      });
      versions.append(btn);
    }
    card.append(versions);
    const scopes = capability.enabled.length === 0 ? '未启用（模型不可见）' : capability.enabled.map((scope) => scope.kind + (scope.id ? ':' + short(scope.id, 24) : '')).join(', ');
    card.append(el('p', { class: 'muted', text: '启用作用域：' + scopes }));
    const actions = el('div', { class: 'action-row' });
    actions.append(el('button', { class: 'ghost', type: 'button', text: '启用：全局', onclick: async () => {
      if (!confirm('让所有会话的模型都看到该能力？每次调用仍需审批。')) return;
      try { await api('/market/enable', { method: 'POST', body: JSON.stringify({ confirm: true, key: capability.key, scope: 'global' }) }); await loadMarket(); }
      catch (error) { showError('启用失败：' + error.message); }
    } }));
    actions.append(el('button', { class: 'ghost', type: 'button', text: '启用：当前项目', onclick: async () => {
      if (!confirm('只在当前项目作用域启用？')) return;
      try { await api('/market/enable', { method: 'POST', body: JSON.stringify({ confirm: true, key: capability.key, scope: 'project' }) }); await loadMarket(); }
      catch (error) { showError('启用失败：' + error.message); }
    } }));
    actions.append(el('button', { class: 'ghost', type: 'button', text: '启用：会话…', onclick: async () => {
      const id = prompt('会话/智能体 id');
      if (!id) return;
      try { await api('/market/enable', { method: 'POST', body: JSON.stringify({ confirm: true, key: capability.key, scope: 'session', id }) }); await loadMarket(); }
      catch (error) { showError('启用失败：' + error.message); }
    } }));
    actions.append(el('button', { class: 'ghost', type: 'button', text: '撤销全部启用', onclick: async () => {
      try { await api('/market/disable', { method: 'POST', body: JSON.stringify({ confirm: true, key: capability.key }) }); await loadMarket(); }
      catch (error) { showError('撤销失败：' + error.message); }
    } }));
    if (capability.kind === 'ext') actions.append(el('button', { class: 'ghost', type: 'button', text: '导入项目（CLI add）', onclick: async () => {
      const alias = prompt('依赖别名', capability.id);
      if (!alias) return;
      if (!confirm('由 CLI 写入 marqdo.yaml：' + alias + ' -> marqdo-vendor/' + alias + '（项目内副本）？应用不写锁，随后需显式运行 marqdo lock。')) return;
      try {
        await runLongTask({
          label: '正在通过 CLI 导入扩展 ' + alias,
          immediate: true,
          work: async () => {
            const result = await api('/market/import', { method: 'POST', body: JSON.stringify({ confirm: true, key: capability.key, alias }) });
            await loadMarket();
            await loadEcosystem();
            showError('已由 CLI 导入 ' + result.alias + '；下一步：' + result.next);
          },
        });
      } catch {}
    } }));
    const remove = el('button', { class: 'danger', type: 'button', text: '卸载' });
    remove.addEventListener('click', async () => {
      if (!confirm('卸载该能力的全部已安装版本？被项目引用时会被拒绝。')) return;
      try {
        await api('/market/uninstall', { method: 'POST', body: JSON.stringify({ confirm: true, key: capability.key }) });
        await loadMarket();
        await loadEcosystem();
      } catch (error) {
        if (error.code === 'extension.project_referenced' && confirm(error.message + ' 仍要强制卸载？')) {
          try {
            await api('/market/uninstall', { method: 'POST', body: JSON.stringify({ confirm: true, key: capability.key, force: true }) });
            await loadMarket();
            await loadEcosystem();
            return;
          } catch (forced) { showError('强制卸载失败：' + forced.message); return; }
        }
        showError('卸载失败：' + error.message);
      }
    });
    actions.append(remove);
    card.append(actions);
    host.append(card);
  }
}

function renderMarketProject() {
  const host = $('#market-project');
  const data = marketView.data;
  if (!host || !data) return;
  clear(host);
  const project = data.project;
  const imports = [];
  for (const capability of data.capabilities) {
    for (const item of capability.imports || []) imports.push(capability.name + ' -> ' + item.alias + ' (' + item.path + ')');
  }
  host.append(el('div', { class: 'inner-card' },
    el('strong', { text: '当前项目引用与锁状态' }),
    el('p', { class: 'muted', text: '工作区 ' + project.workspace + ' · 项目作用域 ' + data.project_digest }),
    el('p', { text: 'marqdo.yaml：' + (project.manifest.present ? project.manifest.digest : '缺失') }),
    el('p', { text: 'marqdo.lock：' + (project.lock.present ? project.lock.digest : '缺失') }),
    el('p', { class: 'muted', text: imports.length === 0 ? '尚无应用记录的导入。' : '应用记录的导入：' + imports.join('；') }),
  ));
}

const readerState = { kind: 'workspace', path: '', collection: null, theme: 'light', anchor: '', package: null };

async function loadReaderStatus() {
  const status = $('#reader-status');
  if (!status) return;
  try {
    const data = await api('/reader/status');
    if (data.available) {
      const view = data.view;
      status.textContent = 'View ' + (view.version || 'unknown') + ' · ' + short(view.binary_sha256, 24) + ' · CLI ' + (data.cli?.version || 'unknown') + ' 可用。打开只读阅读不会执行文稿。';
      $('#reader-form').querySelector('button').disabled = false;
    } else {
      status.textContent = '阅读不可用：' + (data.error || 'View Tool 未安装') + '。可在「能力与扩展」安装 View Tool。';
      $('#reader-form').querySelector('button').disabled = true;
    }
  } catch (error) {
    status.textContent = '读取 View 状态失败：' + error.message;
  }
}

async function openReader(request) {
  const status = $('#reader-status');
  const identity = $('#reader-identity');
  const frame = $('#reader-frame');
  clear($('#reader-source-text'));
  $('#reader-source-text').hidden = true;
  if (status) status.textContent = '正在静态检查并导出 View 阅读包…';
  if (identity) identity.textContent = '';
  if (frame) frame.removeAttribute('src');
  try {
    const data = await runLongTask({
      label: '正在导出只读阅读包',
      immediate: false,
      work: () => api('/reader/open', { method: 'POST', body: JSON.stringify({
        confirm: true,
        kind: request.kind || 'workspace',
        path: request.path,
        collection: request.collection || undefined,
        theme: request.theme || 'light',
        anchor: request.anchor || undefined,
      }) }),
    });
    readerState.kind = data.source.kind;
    readerState.path = data.source.relative;
    readerState.collection = data.source.collection;
    readerState.theme = data.theme;
    readerState.anchor = data.anchor || '';
    readerState.package = data;
    if (frame) frame.setAttribute('src', data.package_url);
    if (status) status.textContent = (data.cached ? '已复用缓存阅读包。' : '已生成并校验阅读包。') + ' 正文来自 View ' + (data.view.version || 'unknown') + '，未执行文稿。';
    if (identity) identity.textContent = 'source ' + data.source.digest + ' · manifest ' + data.manifest_sha256 + (data.anchor ? ' · anchor ' + data.anchor : '');
    $('#reader-source-toggle').disabled = false;
    if (data.source.kind === 'workspace') {
      void loadReaderLinks(data.source.relative);
    }
  } catch (error) {
    if (status) status.textContent = '打开阅读失败：' + error.message + (error.code === 'reader.view_missing' ? '。请先在「能力与扩展」安装 View Tool。' : '');
    if (frame) frame.removeAttribute('src');
    if ((request.kind || 'workspace') === 'workspace' && request.path) {
      void loadReaderLinks(request.path);
    }
  }
}

async function loadReaderLinks(docPath) {
  const host = $('#reader-links');
  if (!host) return;
  host.textContent = '正在加载跨文稿引用与关联函数…';
  try {
    const scope = String(($('#pk-scope') && $('#pk-scope').value) || '.').trim() || '.';
    const qs = new URLSearchParams({ path: docPath, scope });
    const data = await api('/project-knowledge/links?' + qs.toString());
    host.textContent = '';
    host.appendChild(el('strong', { text: '跨文稿导航：' + data.document.path + '（索引状态：' + data.database + ' · ' + data.document.digest.slice(0, 19) + '）' }));
    if (data.outgoing && data.outgoing.length > 0) {
      host.appendChild(el('p', { class: 'muted', text: '出链（' + data.outgoing.length + '）' }));
      const ul = el('ul', { class: 'list' });
      for (const link of data.outgoing) {
        const li = el('li');
        li.appendChild(el('span', { text: '[' + link.state + '] ' + link.label + ' → ' + link.raw_target + '（' + link.reason + '） ' }));
        if (link.can_open && link.workspace_target_path) {
          const btn = el('button', { type: 'button', class: 'ghost', text: '在阅读器打开' });
          btn.addEventListener('click', () => {
            void openReader({ kind: 'workspace', path: link.workspace_target_path, theme: readerState.theme || 'light', anchor: link.anchor || '' });
          });
          li.appendChild(btn);
        }
        ul.appendChild(li);
      }
      host.appendChild(ul);
    }
    if (data.backlinks && data.backlinks.length > 0) {
      host.appendChild(el('p', { class: 'muted', text: '反向引用（' + data.backlinks.length + '）' }));
      const ul = el('ul', { class: 'list' });
      for (const back of data.backlinks) {
        const li = el('li');
        const label = back.source_path + (back.source_anchor ? '#' + back.source_anchor : '') + '：' + back.label;
        li.appendChild(el('span', { text: label + ' ' }));
        const btn = el('button', { type: 'button', class: 'ghost', text: '返回引用处' });
        btn.addEventListener('click', () => {
          void openReader({ kind: 'workspace', path: back.workspace_source_path, theme: readerState.theme || 'light', anchor: back.source_anchor || '' });
        });
        li.appendChild(btn);
        ul.appendChild(li);
      }
      host.appendChild(ul);
    }
    if (data.callable_candidates && data.callable_candidates.length > 0) {
      host.appendChild(el('p', { class: 'muted', text: '关联可执行函数（CLI Analysis 3 已校验，调用需经审批）' }));
      const ul = el('ul', { class: 'list' });
      for (const fn of data.callable_candidates) {
        const li = el('li');
        li.appendChild(el('span', { text: fn.target + ' · ' + fn.signature + ' [mode=' + fn.recommended_mode + '] ' }));
        const btn = el('button', { type: 'button', class: 'ghost', text: '查看函数源码' });
        btn.addEventListener('click', () => {
          const anchor = fn.qualified_name.includes('.') ? fn.qualified_name.split('.').pop() : fn.qualified_name;
          void openReader({ kind: 'workspace', path: fn.relative_path, theme: readerState.theme || 'light', anchor: anchor || '' });
        });
        li.appendChild(btn);
        ul.appendChild(li);
      }
      host.appendChild(ul);
    }
    if ((!data.outgoing || data.outgoing.length === 0) && (!data.backlinks || data.backlinks.length === 0)) {
      host.appendChild(el('p', { class: 'muted', text: '当前文稿暂无跨文稿出链或反向引用。' }));
    }
  } catch (err) {
    host.textContent = '跨文稿导航不可用：' + (err && err.message ? err.message : String(err));
  }
}

async function openKnowledgeReader(hit) {
  setView('work', 'reader');
  await openReader({ kind: 'knowledge', path: hit.rel_path, collection: hit.collection, theme: 'light', anchor: hit.anchor || '' });
}

async function loadReaderSource() {
  const pkg = readerState.package;
  if (!pkg) return;
  try {
    const query = new URLSearchParams({ kind: readerState.kind, path: readerState.path });
    if (readerState.collection) query.set('collection', readerState.collection);
    const data = await api('/reader/source?' + query.toString());
    const node = $('#reader-source-text');
    node.textContent = data.text + (data.truncated ? '\\n…（已截断）' : '');
    node.hidden = false;
  } catch (error) { showError('读取源码失败：' + error.message); }
}

async function loadRuns() {
  try {
    const data = await api('/runs');
    const list = $('#runs');
    clear(list);
    if (data.runs.length === 0) {
      list.append(el('li', {}, el('span', { class: 'muted', text: '尚无运行记录。在对话中执行 .mq.md 文稿后，运行证据会显示在这里。' })));
      return;
    }
    for (const run of data.runs) {
      list.append(el('li', {},
        el('div', { class: 'row' },
          el('div', {},
            el('strong', { text: run.document + ' · ' + run.status }), ' ',
            el('span', { class: 'badge ' + (run.freshness === 'fresh' ? 'ok' : 'warn'), text: run.freshness }),
            el('div', { class: 'muted', text: new Date(run.created_at).toLocaleString() + ' · ' + (run.function_name || 'main') + ' · ' + run.mode }),
            el('div', { class: 'muted', text: 'run ' + run.run_id + ' · ' + run.result.value_render }),
          ),
          el('button', { class: 'ghost', type: 'button', text: '详情', onclick: async () => {
            const detail = await api('/runs/' + run.run_id);
            const node = $('#run-detail');
            clear(node);
            node.append(el('pre', { class: 'code', text: JSON.stringify(detail.run, null, 2) }));
            if (detail.run.status === 'completed' && detail.run.freshness === 'fresh') {
              node.append(el('button', { type: 'button', text: '保存为可复用成果', onclick: async () => {
                const title = prompt('成果标题');
                if (!title) return;
                const applicability = prompt('适用条件（什么输入与边界下可复用）');
                if (!applicability) return;
                if (!confirm('保存为静态知识候选？不会再次执行文稿，也不会授予执行权限。')) return;
                try {
                  const saved = await api('/runs/' + run.run_id + '/candidate', {
                    method: 'POST', body: JSON.stringify({ confirm: true, title, applicability }),
                  });
                  await loadCollections();
                  await loadStatus();
                  alert('已保存到集合 ' + saved.collection + '：' + saved.source);
                } catch (error) { showError('保存失败：' + error.message); }
              } }));
            }
          } }),
        ),
      ));
    }
  } catch (error) {
    showError('读取运行记录失败：' + error.message);
  }
}

async function checkDocument(path) {
  try {
    const data = await runLongTask({
      label: '正在静态检查文稿 ' + path,
      immediate: false,
      work: () => api('/document?path=' + encodeURIComponent(path)),
    });
    const node = $('#document-result');
    clear(node);
    node.append(el('div', { class: 'hit' },
      el('h3', { text: path }),
      el('div', { class: 'src', text: 'source ' + data.source_digest + ' · analysis ' + data.analysis_digest }),
      el('p', { text: '诊断 ' + data.diagnostics.length + ' 条，函数 ' + data.functions.length + ' 个。' }),
    ));
    for (const fn of data.functions) {
      node.append(el('div', { class: 'hit' },
        el('h3', { text: (fn.namespace ? fn.namespace + '.' : '') + fn.local_name }),
        el('div', { class: 'src', text: fn.id + ' · effects: ' + (fn.effects.join(', ') || 'none') }),
        el('pre', { text: JSON.stringify(fn.signature, null, 2) }),
      ));
    }
    for (const diagnostic of data.diagnostics) {
      node.append(el('div', { class: 'hit' },
        el('h3', { text: diagnostic.code + ' · ' + diagnostic.severity }),
        el('div', { class: 'src', text: 'line ' + (diagnostic.line ?? '?') }),
        el('pre', { text: diagnostic.message }),
      ));
    }
  } catch {}
}

let bootstrapTimer = null;
async function loadBootstrap() {
  try {
    const data = await api('/bootstrap');
    const state = data.state || data;
    const prevStatus = appState.lastBootstrapStatus;
    if (data.default_channel) {
      appState.bootstrapChannel = data.default_channel;
      if (!appState.bootstrapChannelInitialized) {
        appState.bootstrapChannelInitialized = true;
        const select = $('#bootstrap-form select[name="channel"]');
        if (select) select.value = data.default_channel;
      }
    }
    if (typeof data.offline === 'boolean') appState.offline = data.offline;
    appState.bootstrap = state;
    appState.lastBootstrapStatus = state.status;
    renderBootstrap(state);
    renderSummaryViews();
    // Auto-refresh the whole workbench the moment background bootstrap finishes!
    if (prevStatus === 'running' && state.status !== 'running') {
      await Promise.all([loadStatus(), loadEcosystem(), loadMarket(), loadReaderStatus()]);
    }
  } catch (error) { showError('读取引导状态失败：' + error.message); }
}

function renderBootstrap(state) {
  const summary = $('#bootstrap-summary');
  clear(summary);
  const statusLabel = BOOTSTRAP_STATUS_TEXT[state.status] || state.status;
  const phaseLabel = PHASE_TEXT[state.phase] || state.phase;
  summary.append(el('strong', { text: '状态：' + statusLabel + ' · ' + phaseLabel }));
  summary.append(el('p', { class: 'muted', text: state.environment ? ('环境 ' + state.environment.id + ' · CLI ' + state.environment.version + ' · Bundle ' + short(state.environment.bundle_digest, 40)) : '尚无可用运行时' }));
  if (state.runtime_channel === 'beta-fallback') summary.append(el('p', { class: 'muted', text: '稳定通道暂无发行，已使用 beta 运行时，证据中已标注。' }));
  if (state.last_error) summary.append(el('p', { class: 'muted', text: '最近错误：' + state.last_error.code + ' — ' + state.last_error.message + (state.last_error.report_id ? ('（报告 ' + state.last_error.report_id + '）') : '') }));

  if (state.status === 'running') {
    const info = bootstrapProgressInfo(state);
    summary.prepend(
      el('div', { class: 'inner-head' }, el('strong', { text: info.active?.title || '正在自动配置运行环境…' }), el('span', { class: 'muted', text: info.reading })),
      createProgressTrack(info.active?.title || '引导进度', info.received, info.total),
    );
  }
  const list = $('#bootstrap-steps');
  clear(list);
  for (const step of state.steps) {
    const badgeCls = 'badge' + (step.status === 'completed' || step.status === 'ok' ? ' ok' : step.status === 'failed' ? ' warn' : '');
    list.append(el('li', {},
      el('div', { class: 'row' }, el('strong', { text: step.title }), el('span', { class: badgeCls, text: STEP_STATUS_TEXT[step.status] || step.status })),
      step.detail ? el('p', { class: 'muted', text: step.detail }) : null));
  }
  if (bootstrapTimer) { clearTimeout(bootstrapTimer); bootstrapTimer = null; }
  if (state.status === 'running') bootstrapTimer = setTimeout(loadBootstrap, 900);
}

async function loadUpdate() {
  try { renderUpdate(await api('/update')); }
  catch (error) { showError('读取更新状态失败：' + error.message); }
}
function renderUpdate(state) {
  const summary = $('#update-summary');
  clear(summary);
  summary.append(el('strong', { text: '当前版本 ' + ((state.current && state.current.version) || '未知') + ' · 通道 ' + state.channel }));
  const latest = state.latest;
  summary.append(el('p', { class: 'muted', text: latest ? ('候选 ' + latest.version + ' · ' + latest.signature + ' · ' + latest.asset.name + ' · ' + latest.asset.size + ' bytes') : '尚无候选（检查后显示真实结果）' }));
  summary.append(el('p', { class: 'muted', text: '可更新：' + String(state.update_available) + (state.checked_at ? (' · 检查于 ' + state.checked_at) : '') }));
  if (state.last_error) summary.append(el('p', { class: 'muted', text: '错误：' + state.last_error.code + ' — ' + state.last_error.message }));
}

async function loadNetwork() {
  try {
    const data = await api('/network');
    const summary = $('#network-summary');
    clear(summary);
    const config = data.config;
    summary.append(el('strong', { text: '发行源 ' + config.release_authority }));
    summary.append(el('p', { class: 'muted', text: 'Issue 端点 ' + config.issue_endpoint + ' · offline=' + String(config.offline) + ' · 镜像 ' + (config.mirrors.length ? config.mirrors.join(', ') : '无') }));
    summary.append(el('p', { class: 'muted', text: '代理 https=' + String(config.proxy_https) + ' http=' + String(config.proxy_http) + ' · NO_PROXY ' + config.no_proxy_entries + ' 项 · 允许的额外 host ' + config.allowed_hosts.join(', ') }));
    $('#network-audit').textContent = data.recent.map((entry) => entry.at + ' ' + entry.purpose + ' ' + entry.authority + ' ' + entry.outcome + ' ' + (entry.status === null ? '-' : entry.status) + ' ' + entry.bytes + 'B' + (entry.mirror ? ' mirror' : '')).join('\\n') || '尚无出口记录';
  } catch (error) { showError('读取出口状态失败：' + error.message); }
}

async function loadReports() {
  try {
    const data = await api('/reports');
    const list = $('#reports');
    clear(list);
    if (!data.reports.length) list.append(el('li', { class: 'muted', text: '还没有本地诊断报告。' }));
    for (const entry of data.reports) {
      const button = el('button', { class: 'ghost', type: 'button', text: '查看并提交' });
      button.addEventListener('click', () => openReport(entry.report_id));
      list.append(el('li', {},
        el('div', { class: 'row' },
          el('div', {}, el('strong', { text: entry.report_id }), el('p', { class: 'muted', text: entry.repository + ' · ' + entry.status + ' · 次数 ' + entry.occurrences + (entry.issue_url ? (' · ' + entry.issue_url) : '') })),
          button)));
    }
  } catch (error) { showError('读取报告失败：' + error.message); }
}

async function openReport(id) {
  try {
    const preview = await api('/reports/' + id + '/preview');
    const host = $('#report-preview');
    clear(host);
    const repo = el('input', { name: 'repository', value: preview.report.target.repository, autocomplete: 'off' });
    const title = el('input', { name: 'title', value: preview.title, autocomplete: 'off' });
    const body = el('textarea', { name: 'body', rows: '14' });
    body.value = preview.body;
    const token = el('input', { name: 'token', type: 'password', autocomplete: 'off', placeholder: 'Gitea token；留空使用已保存凭据' });
    const confirmBox = el('input', { type: 'checkbox' });
    const queue = el('input', { type: 'checkbox' });
    const form = el('form', { class: 'form' },
      el('label', {}, '目标仓库', repo),
      el('label', {}, '标题', title),
      el('label', {}, '正文（将完整发送，可编辑）', body),
      el('label', {}, 'Token', token),
      el('label', {}, confirmBox, ' 我已核对以上完整内容并同意发送'),
      el('label', {}, queue, ' 仅入队，暂不发送'),
      el('button', { type: 'submit', text: '提交到责任仓库' }),
      el('p', { class: 'muted', text: '模型与知识文本不能触发提交；只有这个按钮会发送。Token 只保存在本地私有凭据文件。' }));
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!confirmBox.checked) { showError('请先确认已核对完整内容'); return; }
      try {
        const result = await api('/reports/' + id + '/submit', { method: 'POST', body: JSON.stringify({ confirm: true, repository: repo.value, title: title.value, body: body.value, token: token.value || undefined, offline: queue.checked }) });
        host.append(el('p', { text: result.result.status + ' ' + (result.result.issue_url || '') }));
        if (result.token_saved) host.append(el('p', { class: 'muted', text: 'Token 已保存到本地凭据文件。' }));
        await loadReports();
      } catch (error) { showError('提交失败：' + error.message); }
    });
    host.append(el('h3', { text: preview.report.report_id + ' · ' + preview.report.status }));
    host.append(el('p', { class: 'muted', text: '指纹 ' + preview.report.fingerprint + ' · 次数 ' + preview.report.occurrences + ' · 已脱敏字段 ' + (preview.report.redaction.fields_removed.join(', ') || '无') }));
    host.append(form);
  } catch (error) { showError('读取报告失败：' + error.message); }
}

function bind() {
  const tabs = Array.from(document.querySelectorAll('#primary-tabs [role="tab"]'));
  tabs.forEach((button, index) => {
    button.addEventListener('click', () => setView(button.dataset.tab));
    button.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
      event.preventDefault();
      const next = tabs[(index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
      next.focus();
      setView(next.dataset.tab);
    });
  });

  $('#open-maintenance').addEventListener('click', () => {
    if (appState.route === 'maintenance') setView(appState.lastPrimary);
    else setView('maintenance', appState.maintView);
  });
  $('#open-environment').addEventListener('click', () => setView('environment'));
  $('#env-back').addEventListener('click', () => setView('overview'));
  $('#maint-back').addEventListener('click', () => setView(appState.lastPrimary));

  $('#ov-manage-tools').addEventListener('click', () => {
    setView('capabilities');
    setMarketView('installed', 'tool');
  });
  $('#ov-view-ext').addEventListener('click', () => {
    setView('capabilities');
    setMarketView('installed', 'ext');
  });
  $('#ov-open-knowledge').addEventListener('click', () => setView('knowledge'));

  $('#cap-check-lock').addEventListener('click', (e) => checkProjectLock('#project-lock-result', e.currentTarget));
  $('#cap-generate-lock').addEventListener('click', (e) => runProjectLock(e.currentTarget));
  $('#cap-filter-tool').addEventListener('click', () => {
    setMarketView('installed', 'tool');
    $('#market').scrollIntoView({ behavior: 'smooth' });
  });
  $('#cap-filter-ext').addEventListener('click', () => {
    setMarketView('installed', 'ext');
    $('#market').scrollIntoView({ behavior: 'smooth' });
  });
  $('#cap-open-market').addEventListener('click', () => {
    setMarketView('market', '');
    $('#market').scrollIntoView({ behavior: 'smooth' });
  });

  $('#error-dismiss').addEventListener('click', () => showError(''));
  $('#error-retry').addEventListener('click', () => {
    const action = lastRetryAction;
    showError('');
    if (typeof action === 'function') void action();
  });

  document.querySelectorAll('[data-work-view]').forEach((btn) => {
    btn.addEventListener('click', () => setWorkView(btn.dataset.workView));
  });
  document.querySelectorAll('[data-maint-view]').forEach((btn) => {
    btn.addEventListener('click', () => setMaintView(btn.dataset.maintView));
  });
  document.querySelectorAll('[data-market-view]').forEach((button) => {
    button.addEventListener('click', () => setMarketView(button.dataset.marketView || 'installed'));
  });

  $('#market-search').addEventListener('input', (event) => { marketView.query = event.target.value; renderMarket(); });
  $('#market-source').addEventListener('change', (event) => { marketView.source = event.target.value; renderMarket(); });
  $('#market-kind').addEventListener('change', (event) => { marketView.kind = event.target.value; renderMarket(); });
  $('#market-refresh').addEventListener('click', async (event) => {
    if (!confirm('刷新会访问已配置的市场来源（离线模式只读取本地目录），不会自动安装或执行任何条目。')) return;
    try {
      await runLongTask({
        label: '正在刷新扩展市场来源',
        immediate: true,
        button: event.currentTarget,
        pendingText: '刷新中…',
        work: async () => {
          await api('/market/refresh', { method: 'POST', body: JSON.stringify({ confirm: true }) });
          await loadMarket();
        },
      });
    } catch {}
  });

  $('#market-source-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    const split = (value) => String(value || '').split(',').map((item) => item.trim()).filter((item) => item !== '');
    const kind = String(form.get('kind') || 'gitea');
    const source = {
      id: String(form.get('id') || '').trim(),
      kind,
      label: String(form.get('label') || '').trim() || undefined,
      ...(kind === 'gitea'
        ? {
          base: String(form.get('base') || '').trim() || undefined,
          owners: split(form.get('owners')),
          topics: split(form.get('topics')),
          repositories: split(form.get('repositories')),
          default_kind: String(form.get('default_kind') || '') || undefined,
        }
        : { path: String(form.get('path') || '').trim() }),
    };
    if (source.label === undefined) delete source.label;
    if (source.base === undefined) delete source.base;
    if (source.default_kind === undefined) delete source.default_kind;
    if (!confirm('添加来源 ' + source.id + '？来源会进入 0600 的 market.json，刷新时才会访问。')) return;
    try {
      await api('/market/sources', { method: 'POST', body: JSON.stringify({ confirm: true, source }) });
      event.target.reset();
      await loadMarket();
    } catch (error) { showError('添加来源失败：' + error.message); }
  });

  $('#check-candidates-btn').addEventListener('click', (e) => checkCandidates(e.currentTarget));
  $('#reader-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    await openReader({ kind: 'workspace', path: String(form.get('path') || ''), theme: String(form.get('theme') || 'light'), anchor: String(form.get('anchor') || '') });
  });
  $('#reader-source-toggle').addEventListener('click', () => loadReaderSource());
  $('#reader-runs').addEventListener('click', () => setWorkView('runs'));

  $('#create-collection').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    try {
      await api('/knowledge/collections', { method: 'POST', body: JSON.stringify({ name: form.get('name'), description: form.get('description') || '' }) });
      event.target.reset();
      await loadCollections();
      await loadStatus();
    } catch (error) { showError('创建失败：' + error.message); }
  });
  $('#import-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    const file = form.get('file');
    const collection = form.get('collection');
    if (!(file instanceof File) || !collection) return;
    try {
      await runLongTask({
        label: '正在导入知识文档 ' + file.name,
        immediate: false,
        work: async () => {
          const content = await file.text();
          const result = await api('/knowledge/collections/' + collection + '/import', {
            method: 'POST', body: JSON.stringify({ filename: file.name, content }),
          });
          event.target.reset();
          await loadCollections();
          await loadStatus();
          if (result.rejected && result.rejected.length > 0) showError('部分文件被拒绝：' + result.rejected.map((item) => item.path + ': ' + item.reason).join('; '));
        },
      });
    } catch {}
  });
  $('#search-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    const params = new URLSearchParams({ q: String(form.get('q') || '') });
    if (form.get('collection')) params.set('collection', String(form.get('collection')));
    try { renderSearch(await api('/knowledge/search?' + params.toString())); }
    catch (error) { showError('检索失败：' + error.message); }
  });

  $('#install-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    const version = String(form.get('version') || '').trim();
    if (!confirm('从权威发行源下载并验证后切换运行时？失败会保留当前环境。')) return;
    const button = event.target.querySelector('button');
    try {
      await runLongTask({
        label: '正在验证并切换 Marqdo Runtime',
        immediate: true,
        button,
        pendingText: '切换中…',
        work: async () => {
          await api('/ecosystem/install', { method: 'POST', body: JSON.stringify({ confirm: true, version: version || undefined }) });
          await loadEcosystem();
          await loadStatus();
        },
      });
    } catch {}
  });
  $('#rollback').addEventListener('click', async (event) => {
    if (!confirm('显式回退到上一个已接受环境？')) return;
    try {
      await runLongTask({
        label: '正在回退运行环境',
        immediate: true,
        button: event.currentTarget,
        work: async () => {
          await api('/ecosystem/rollback', { method: 'POST', body: JSON.stringify({ confirm: true }) });
          await loadEcosystem();
          await loadStatus();
        },
      });
    } catch {}
  });
  $('#cleanup').addEventListener('click', async (event) => {
    if (!confirm('清理未被当前或回退环境引用的环境与 staging？')) return;
    try {
      await runLongTask({
        label: '正在清理未引用环境',
        immediate: false,
        button: event.currentTarget,
        work: async () => {
          await api('/ecosystem/cleanup', { method: 'POST', body: JSON.stringify({ confirm: true }) });
          await loadEcosystem();
        },
      });
    } catch {}
  });
  $('#check-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    await checkDocument(String(form.get('path') || ''));
  });
  $('#bootstrap-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    const button = event.target.querySelector('button[type="submit"]');
    const offline = String(form.get('offline') || '').trim();
    await startAutoSetup({
      channel: String(form.get('channel') || appState.bootstrapChannel || 'beta'),
      offline: offline || undefined,
      button,
    });
  });
  $('#bootstrap-repair').addEventListener('click', async (event) => {
    if (!confirm('重建 staging、知识索引与引导状态？不会删除用户知识或切换运行时。')) return;
    try {
      await runLongTask({
        label: '正在修复派生状态',
        immediate: true,
        button: event.currentTarget,
        work: async () => {
          await api('/bootstrap/repair', { method: 'POST', body: JSON.stringify({ confirm: true }) });
          await loadBootstrap();
        },
      });
    } catch {}
  });
  $('#update-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    const button = event.target.querySelector('button');
    try {
      await runLongTask({
        label: '正在检查应用更新',
        immediate: true,
        button,
        pendingText: '检查中…',
        work: async () => {
          await api('/update/check', { method: 'POST', body: JSON.stringify({ channel: form.get('channel'), force: true }) });
          await loadUpdate();
        },
      });
    } catch {}
  });
  $('#update-install').addEventListener('click', async (event) => {
    let plan;
    try {
      plan = await api('/update/plan', { method: 'POST', body: '{}' });
    } catch { return; }
    const node = plan.target.node === null ? '' : ('\\nNode 运行时：' + plan.target.node.version);
    const approval = '下载并安装 ' + plan.target.version + '？\\n计划：' + plan.plan_id.slice(0, 16) + node + '\\n需要重启：' + (plan.restart_required ? '是' : '否') + '；运行时与用户数据不变。';
    if (!confirm(approval)) return;
    try {
      await runLongTask({
        label: '正在下载并安装应用更新',
        immediate: true,
        button: event.currentTarget,
        pendingText: '安装中…',
        work: async () => {
          await api('/update/install', { method: 'POST', body: JSON.stringify({ confirm: true, plan: plan.plan_id }) });
          await loadUpdate();
        },
      });
    } catch {}
  });
  $('#update-rollback').addEventListener('click', async (event) => {
    if (!confirm('回退到上一个应用版本？')) return;
    try {
      await runLongTask({
        label: '正在回退应用版本',
        immediate: true,
        button: event.currentTarget,
        work: async () => {
          await api('/update/rollback', { method: 'POST', body: JSON.stringify({ confirm: true }) });
          await loadUpdate();
        },
      });
    } catch {}
  });
  $('#network-check').addEventListener('click', async (event) => {
    try {
      await runLongTask({
        label: '正在探测各用途网络出口',
        immediate: true,
        button: event.currentTarget,
        pendingText: '探测中…',
        work: async () => {
          const result = await api('/network/check', { method: 'POST', body: JSON.stringify({}) });
          $('#network-audit').textContent = result.probes.map((probe) => probe.purpose + ': ' + probe.code + (probe.status === null ? '' : (' HTTP ' + probe.status)) + ' — ' + probe.reason).join('\\n');
        },
      });
    } catch {}
  });
  $('#load-diagnostics').addEventListener('click', async (event) => {
    try {
      await runLongTask({
        label: '正在生成脱敏诊断预览',
        immediate: false,
        button: event.currentTarget,
        work: async () => {
          const data = await api('/diagnostics');
          $('#diagnostics').textContent = JSON.stringify(data, null, 2);
        },
      });
    } catch {}
  });
  const renderDevReport = (report, markdown) => {
    const host = $('#dev-report');
    if (!host) return;
    host.textContent = '';
    const head = el('div', { class: 'inner-card' });
    head.appendChild(el('strong', { text: '类型：' + report.component_kind + ' · 状态：' + report.status + '（错误 ' + report.summary.errors + ' / 警告 ' + report.summary.warnings + '）' }));
    head.appendChild(el('p', { class: 'muted', text: '目录：' + report.relative_root + ' · 识别依据：' + report.inspection.detectionReason }));
    host.appendChild(head);
    if (report.findings && report.findings.length > 0) {
      const ul = el('ul', { class: 'list' });
      for (const f of report.findings) {
        const loc = f.path ? ' (' + f.path + (f.line ? ':' + f.line : '') + ')' : '';
        ul.appendChild(el('li', { text: '[' + f.severity + '] ' + f.code + loc + ': ' + f.message + ' — ' + f.remediation }));
      }
      host.appendChild(ul);
    }
    if (markdown) {
      host.appendChild(el('pre', { class: 'code', text: markdown }));
    }
  };
  async function loadDevAudit() {
    const form = $('#dev-audit-form');
    if (!form) return;
    const data = new FormData(form);
    const params = new URLSearchParams();
    const p = String(data.get('path') || '').trim();
    const k = String(data.get('kind') || '').trim();
    if (p) params.set('path', p);
    if (k) params.set('kind', k);
    try {
      const report = await api('/dev/inspect' + (params.toString() ? '?' + params.toString() : ''));
      renderDevReport(report, null);
    } catch (err) {
      const host = $('#dev-report');
      if (host) host.textContent = '检查失败：' + (err && err.message ? err.message : String(err));
    }
  }
  const fnToolsForm = $('#fn-tools-form');
  async function loadFunctionTools() {
    const host = $('#fn-tools-list');
    if (!host) return;
    try {
      const proj = await api('/function-tools');
      const cb = $('#fn-tools-enabled');
      const docs = $('#fn-tools-docs');
      if (cb) cb.checked = Boolean(proj.config && proj.config.enabled);
      if (docs) docs.value = ((proj.config && proj.config.documents) || []).join(', ');
      host.textContent = '';
      if (!proj.tools || proj.tools.length === 0) {
        host.appendChild(el('p', { class: 'muted', text: proj.config && proj.config.enabled ? '当前无已投影函数（请检查文稿路径或静态检查诊断）。' : '尚未启用函数工具投影（默认关闭，需显式 opt-in）。' }));
      } else {
        const ul = el('ul', { class: 'list' });
        for (const item of proj.tools) {
          ul.appendChild(el('li', { text: item.toolName + ' → ' + item.target + ' ' + item.signature + ' [effects: ' + ((item.effects || []).join(', ') || 'none') + '] (' + item.sourceDigest.slice(0, 19) + ')' }));
        }
        host.appendChild(ul);
      }
      if (proj.warnings && proj.warnings.length > 0) {
        host.appendChild(el('p', { class: 'muted', text: '提示：' + proj.warnings.join('；') }));
      }
    } catch (err) {
      host.textContent = '加载函数投影失败：' + (err && err.message ? err.message : String(err));
    }
  }
  if (fnToolsForm) {
    fnToolsForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const cb = $('#fn-tools-enabled');
      const docsRaw = String(($('#fn-tools-docs') && $('#fn-tools-docs').value) || '');
      const documents = docsRaw.split(',').map((s) => s.trim()).filter(Boolean);
      try {
        await api('/function-tools', {
          method: 'POST',
          body: JSON.stringify({ confirm: true, enabled: Boolean(cb && cb.checked), documents }),
        });
        await loadFunctionTools();
      } catch (err) {
        const host = $('#fn-tools-list');
        if (host) host.textContent = '保存失败：' + (err && err.message ? err.message : String(err));
      }
    });
  }
  const devAuditForm = $('#dev-audit-form');
  if (devAuditForm) {
    devAuditForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      await loadDevAudit();
    });
  }
  const devVerifyBtn = $('#dev-verify-btn');
  if (devVerifyBtn) {
    devVerifyBtn.addEventListener('click', async (event) => {
      const form = $('#dev-audit-form');
      const data = form ? new FormData(form) : new FormData();
      try {
        await runLongTask({
          label: '正在运行组件合规验证与 CLI Analysis 3 正反例检查',
          immediate: true,
          button: event.currentTarget,
          pendingText: '验证中…',
          work: async () => {
            const ev = await api('/dev/verify', {
              method: 'POST',
              body: JSON.stringify({
                path: String(data.get('path') || '').trim() || undefined,
                kind: String(data.get('kind') || '').trim() || undefined,
              }),
            });
            renderDevReport(ev.compliance, ev.markdown);
          },
        });
      } catch (err) {
        const host = $('#dev-report');
        if (host) host.textContent = '验证失败：' + (err && err.message ? err.message : String(err));
      }
    });
  }
  const devScaffoldForm = $('#dev-scaffold-form');
  if (devScaffoldForm) {
    devScaffoldForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const kind = String(data.get('kind') || '');
      const name = String(data.get('name') || '').trim();
      if (!confirm('确认在工作区新建 ' + kind + ' 组件骨架 "' + name + '"？')) return;
      try {
        const created = await api('/dev/scaffold', {
          method: 'POST',
          body: JSON.stringify({
            confirm: true,
            kind,
            name,
            directory: String(data.get('directory') || '').trim() || undefined,
            description: String(data.get('description') || '').trim() || undefined,
            domain: String(data.get('domain') || '').trim() || undefined,
          }),
        });
        const out = $('#dev-scaffold-result');
        if (out) out.textContent = '已生成 ' + created.kind + ' 组件于 ' + created.relative_root + '：' + created.files.join(', ');
        if (devAuditForm) {
          const pathInput = devAuditForm.querySelector('input[name="path"]');
          if (pathInput) pathInput.value = created.relative_root;
          await loadDevAudit();
        }
      } catch (err) {
        const out = $('#dev-scaffold-result');
        if (out) out.textContent = '生成失败：' + (err && err.message ? err.message : String(err));
      }
    });
  }

  const renderProjectKnowledgeStatus = (data, label) => {
    const host = $('#pk-status');
    if (!host) return;
    host.textContent = '';
    const db = data.database || (data.ok ? 'current' : 'error');
    host.appendChild(el('strong', { text: label + ' · 范围：' + (data.scope || '.') + ' · 数据库：' + db + (data.snapshot_digest ? ' · ' + data.snapshot_digest.slice(0, 19) : '') }));
    if (data.error) {
      host.appendChild(el('p', { class: 'muted', text: '错误 [' + data.error.code + ']：' + data.error.message }));
    }
    if (data.diagnostics && data.diagnostics.length > 0) {
      const ul = el('ul', { class: 'list' });
      for (const d of data.diagnostics.slice(0, 15)) {
        ul.appendChild(el('li', { text: '[' + d.category + '/' + d.code + '] ' + (d.path || '(root)') + ': ' + d.message }));
      }
      host.appendChild(ul);
    }
    if (data.organization_hints && data.organization_hints.length > 0) {
      host.appendChild(el('p', { class: 'muted', text: '整理提示（仅建议，不会自动改写源码）：' }));
      const ul = el('ul', { class: 'list' });
      for (const h of data.organization_hints.slice(0, 10)) {
        ul.appendChild(el('li', { text: '[' + h.kind + '] ' + h.message }));
      }
      host.appendChild(ul);
    }
  };
  const pkCompileBtn = $('#pk-compile-btn');
  const pkRebuildBtn = $('#pk-rebuild-btn');
  const pkCheckBtn = $('#pk-check-btn');
  const pkQueryForm = $('#pk-query-form');
  const runPkCompile = async (rebuild, button) => {
    const scope = String(($('#pk-scope') && $('#pk-scope').value) || '.').trim() || '.';
    try {
      await runLongTask({
        label: rebuild ? '正在强制重建项目知识索引' : '正在编译项目知识索引',
        immediate: true,
        button,
        work: async () => {
          const data = await api('/project-knowledge/compile', { method: 'POST', body: JSON.stringify({ confirm: true, scope, rebuild }) });
          renderProjectKnowledgeStatus(data, rebuild ? '强制重建完成' : '编译完成');
        },
      });
    } catch (err) {
      const host = $('#pk-status');
      if (host) host.textContent = '编译失败：' + (err && err.message ? err.message : String(err));
    }
  };
  if (pkCompileBtn) pkCompileBtn.addEventListener('click', (e) => { void runPkCompile(false, e.currentTarget); });
  if (pkRebuildBtn) pkRebuildBtn.addEventListener('click', (e) => { void runPkCompile(true, e.currentTarget); });
  if (pkCheckBtn) {
    pkCheckBtn.addEventListener('click', async () => {
      const scope = String(($('#pk-scope') && $('#pk-scope').value) || '.').trim() || '.';
      try {
        const data = await api('/project-knowledge/check?scope=' + encodeURIComponent(scope));
        renderProjectKnowledgeStatus(data, '静态检查完成');
      } catch (err) {
        const host = $('#pk-status');
        if (host) host.textContent = '检查失败：' + (err && err.message ? err.message : String(err));
      }
    });
  }
  if (pkQueryForm) {
    pkQueryForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const scope = String(($('#pk-scope') && $('#pk-scope').value) || '.').trim() || '.';
      const qs = new URLSearchParams({ q: String(form.get('q') || ''), scope });
      const kind = String(form.get('kind') || '').trim();
      const relation = String(form.get('relation') || '').trim();
      if (kind) qs.set('kind', kind);
      if (relation) qs.set('relation', relation);
      if (form.get('reverse')) qs.set('reverse', '1');
      const host = $('#pk-results');
      if (!host) return;
      host.textContent = '检索中…';
      try {
        const data = await api('/project-knowledge/query?' + qs.toString());
        host.textContent = '';
        if (data.stale) {
          host.appendChild(el('p', { class: 'muted', text: '当前项目索引已过期（knowledge.database_stale），请先重新编译。' }));
          return;
        }
        if (data.missing) {
          host.appendChild(el('p', { class: 'muted', text: '项目知识索引尚未建立，请先点击「编译项目知识」。' }));
          return;
        }
        if (!data.hits || data.hits.length === 0) {
          host.appendChild(el('p', { class: 'muted', text: '未命中任何项目知识节点。' }));
          return;
        }
        const ul = el('ul', { class: 'list' });
        for (const hit of data.hits) {
          const li = el('li');
          li.appendChild(el('strong', { text: '[' + hit.kind + '] ' + hit.disambiguated_label + ' ' }));
          li.appendChild(el('span', { class: 'muted', text: '(' + (hit.source.digest || '').slice(0, 19) + ') ' }));
          const openBtn = el('button', { type: 'button', class: 'ghost', text: '在阅读器打开' });
          openBtn.addEventListener('click', () => {
            setView('work', 'reader');
            void openReader({ kind: 'workspace', path: hit.source.workspace_path, theme: readerState.theme || 'light', anchor: hit.location.primary_anchor || '' });
          });
          li.appendChild(openBtn);
          if (hit.callable) {
            li.appendChild(el('div', { class: 'muted', text: '可执行候选：' + hit.callable.target + ' · ' + hit.callable.signature + ' [mode=' + hit.callable.recommended_mode + ']' }));
          }
          if (hit.snippet) {
            li.appendChild(el('p', { class: 'muted', text: hit.snippet.slice(0, 260) }));
          }
          ul.appendChild(li);
        }
        host.appendChild(ul);
      } catch (err) {
        host.textContent = '项目检索失败：' + (err && err.message ? err.message : String(err));
      }
    });
  }

  window.addEventListener('hashchange', () => applyHash(location.hash));
  applyHash(location.hash);
}

bind();
loadStatus();
loadEcosystem();
loadMarket();
loadCollections();
loadBootstrap();
`
