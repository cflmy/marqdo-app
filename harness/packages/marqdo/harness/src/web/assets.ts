/**
 * Static assets for the `/mqdh` workbench.
 *
 * They are inline strings so a packaged application needs no extra file copy
 * step and cannot accidentally reference an online asset. The page contains no
 * inline script or style, which lets the route send a strict CSP.
 *
 * @module @marqdo/mqdh-harness/web/assets
 */

import { readFileSync } from 'node:fs'

/** Local variants of the official Marqdo mark shared by the workbench and the shell. */
export const BRAND_IMAGES = new Map([
  ['/mqdh/brand-light.png', readFileSync(new URL('../../assets/marqdo-logo-black.png', import.meta.url))],
  ['/mqdh/brand-dark.png', readFileSync(new URL('../../assets/marqdo-logo-white.png', import.meta.url))],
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
  <div class="brand"><img src="/mqdh/brand-light.png" width="30" height="30" alt=""><strong>Marqdo Harness</strong><span class="sub">本地单用户工作台</span></div>
  <nav class="links">
    <a href="/">对话</a>
    <a href="/mqdh" aria-current="page">工作台</a>
    <a href="/mqdh#runs">运行记录</a>
    <a href="/mqdh#diagnostics">诊断</a>
  </nav>
</header>
<main>
  <section class="hero">
    <h1>Marqdo 工作台</h1>
    <p>查看本地运行时、私人知识和隐私状态。</p>
  </section>

  <section id="status" class="cards" aria-live="polite">
    <div class="card"><h2>Runtime</h2><p class="big" id="status-runtime">读取中…</p><p id="status-runtime-detail" class="muted"></p></div>
    <div class="card"><h2>Std Bundle</h2><p class="big" id="status-std">读取中…</p><p id="status-std-detail" class="muted"></p></div>
    <div class="card"><h2>私人知识</h2><p class="big" id="status-knowledge">读取中…</p><p id="status-knowledge-detail" class="muted"></p></div>
    <div class="card"><h2>隐私</h2><p class="big" id="status-privacy">读取中…</p><p id="status-privacy-detail" class="muted"></p></div>
  </section>

  <nav class="tabs" role="tablist">
    <button role="tab" data-tab="knowledge" aria-selected="true">私人知识</button>
    <button role="tab" data-tab="ecosystem">生态中心</button>
    <button role="tab" data-tab="document">文稿检查</button>
    <button role="tab" data-tab="reader">文稿阅读</button>
    <button role="tab" data-tab="runs">运行记录</button>
    <button role="tab" data-tab="bootstrap">首次启动</button>
    <button role="tab" data-tab="update">更新与出口</button>
    <button role="tab" data-tab="reports">诊断报告</button>
    <button role="tab" data-tab="diagnostics">设置与诊断</button>
  </nav>

  <section id="tab-knowledge" class="panel" role="tabpanel">
    <div class="split">
      <div>
        <h2>知识集合</h2>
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

  <section id="tab-ecosystem" class="panel" role="tabpanel" hidden>
    <h2>生态目录</h2>
    <p class="muted">按 Runtime、Tool、Std、Ext 和 Knowledge 查看本地环境。</p>
    <div id="catalog" class="catalog"></div>
    <div id="ecosystem-detail" class="results"></div>

    <section id="market" class="market" aria-labelledby="market-title">
      <div class="group-head">
        <h3 id="market-title">扩展市场</h3>
        <p class="muted">来源聚合视图：浏览与安装不是可信裁决；安装后仍需显式启用，项目锁仍由 CLI 生成。</p>
      </div>
      <div class="market-toolbar">
        <label>搜索<input id="market-search" autocomplete="off" placeholder="名称、摘要、来源"></label>
        <label>来源<select id="market-source"><option value="">全部来源</option></select></label>
        <label>类型<select id="market-kind"><option value="">全部类型</option><option value="ext">Ext</option><option value="tool">Tool</option></select></label>
        <button id="market-refresh" type="button">刷新市场</button>
      </div>
      <div class="segmented" role="tablist" aria-label="扩展市场视图">
        <button type="button" role="tab" data-market-view="market" aria-selected="true">市场</button>
        <button type="button" role="tab" data-market-view="installed" aria-selected="false">已安装</button>
        <button type="button" role="tab" data-market-view="project" aria-selected="false">当前项目</button>
      </div>
      <p id="market-state" class="muted" aria-live="polite">尚未读取市场。</p>
      <div id="market-list" class="list"></div>
      <div id="market-detail" class="results"></div>
      <div id="market-installed" class="results" hidden></div>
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
    <div class="split">
      <form id="install-form" class="form">
        <h2>安装 / 更新 Runtime</h2>
        <label>版本（留空取最新可信 release）<input name="version" placeholder="3.0.0-rc.6" autocomplete="off"></label>
        <button type="submit" data-destructive="true">验证并切换</button>
        <p class="muted">只接受 Gitea 权威 release 的不可变 tag、资产名、平台、大小与 SHA-256；失败保留当前环境。</p>
      </form>
      <div class="form">
        <h2>恢复与清理</h2>
        <button id="rollback" type="button">回退到上一个环境</button>
        <button id="cleanup" type="button">清理未引用环境</button>
        <p class="muted" id="ecosystem-note"></p>
      </div>
    </div>
  </section>

  <section id="tab-document" class="panel" role="tabpanel" hidden>
    <h2>文稿检查</h2>
    <form id="check-form" class="form inline">
      <label>工作区相对路径<input name="path" placeholder="index.mq.md" required autocomplete="off"></label>
      <button type="submit">只读检查</button>
    </form>
    <p class="muted">检查只产生 Analysis 3 与诊断，绝不执行文稿。执行请回到对话，由 marqdo_program 请求审批。</p>
    <div id="document-result" class="results"></div>
  </section>

  <section id="tab-reader" class="panel" role="tabpanel" hidden>
    <h2>文稿阅读</h2>
    <p class="muted">正文由已安装 View Tool 的公开 <code>export --embed</code> 生成；标题、公式、表格、主题与媒体来自同一 View 制品。打开只做静态检查与本地导出，不执行文稿，也不联网。</p>
    <form id="reader-form" class="form inline">
      <label>工作区相对路径<input name="path" placeholder="index.mq.md" required autocomplete="off"></label>
      <label>主题<select name="theme"><option value="light">light</option><option value="dark">dark</option></select></label>
      <label>锚点（可选）<input name="anchor" placeholder="heading-id" autocomplete="off"></label>
      <button type="submit">只读打开</button>
    </form>
    <div id="reader-status" class="card" aria-live="polite">尚未打开文稿。</div>
    <div class="reader-toolbar">
      <button id="reader-source-toggle" class="ghost" type="button" disabled>查看源码</button>
      <button id="reader-runs" class="ghost" type="button">查看运行记录</button>
      <span id="reader-identity" class="muted"></span>
    </div>
    <div class="reader-frame">
      <iframe id="reader-frame" title="View 只读阅读" sandbox="allow-same-origin" referrerpolicy="no-referrer"></iframe>
    </div>
    <pre id="reader-source-text" class="code" hidden></pre>
  </section>

  <section id="tab-runs" class="panel" role="tabpanel" hidden>
    <h2>运行记录</h2>
    <p class="muted">记录绑定源文稿摘要、Analysis、CLI/Bundle 身份与 Observation 终态；源变更后标记为过期。</p>
    <ul id="runs" class="list"></ul>
    <div id="run-detail" class="results"></div>
  </section>

  <section id="tab-bootstrap" class="panel" role="tabpanel" hidden>
    <h2>首次启动</h2>
    <p class="muted">自动发现、下载、校验并 smoke 受信任的 Marqdo Runtime 与默认 Tool。进度来自真实下载字节与步骤，不是估算。</p>
    <div id="bootstrap-summary" class="card"></div>
    <ol id="bootstrap-steps" class="list"></ol>
    <form id="bootstrap-form" class="form inline">
      <label>通道<select name="channel"><option value="stable">stable</option><option value="beta">beta</option></select></label>
      <label>离线目录<input name="offline" placeholder="可选：本地发行包目录" autocomplete="off"></label>
      <button type="submit">开始 / 重试引导</button>
    </form>
    <button id="bootstrap-repair" type="button" class="ghost">修复派生状态</button>
    <p class="muted">修复只重建 staging、索引与引导状态，不删除用户知识、不切换运行时。</p>
  </section>

  <section id="tab-update" class="panel" role="tabpanel" hidden>
    <h2>应用更新</h2>
    <p class="muted">更新只切换应用安装目录；MQDH_HOME、运行时与私人知识保持不变。</p>
    <div id="update-summary" class="card"></div>
    <div class="row">
      <form id="update-form" class="form inline">
        <label>通道<select name="channel"><option value="stable">stable</option><option value="beta">beta</option></select></label>
        <button type="submit">检查更新</button>
      </form>
      <button id="update-install" type="button" class="ghost">安装最新候选</button>
      <button id="update-rollback" type="button" class="ghost">回退到上一版本</button>
    </div>
    <h2>网络出口</h2>
    <div id="network-summary" class="card"></div>
    <button id="network-check" type="button" class="ghost">探测各用途出口</button>
    <pre id="network-audit" class="code"></pre>
  </section>

  <section id="tab-reports" class="panel" role="tabpanel" hidden>
    <h2>诊断报告</h2>
    <p class="muted">错误先保存在本地并默认脱敏；只有你核对完整内容并点击提交后才会发送到责任仓库。</p>
    <ul id="reports" class="list"></ul>
    <div id="report-preview" class="results"></div>
  </section>

  <section id="tab-diagnostics" class="panel" role="tabpanel" hidden>
    <h2>设置与诊断</h2>
    <dl class="facts" id="settings"></dl>
    <button id="load-diagnostics" type="button">生成脱敏诊断预览</button>
    <pre id="diagnostics" class="code"></pre>
    <p class="muted">诊断不包含私人知识、完整会话、环境变量、密钥或绝对用户路径，也不会自动外发。</p>
  </section>

  <p id="error" class="error" role="alert"></p>
</main>
<footer class="foot">Marqdo Harness · 本地部署 · 默认 loopback · 无遥测</footer>
</body>
</html>
`

/** The workbench stylesheet. */
export const APP_CSS = `:root {
  color-scheme: light dark;
  --background: light-dark(#fafafa, #202124);
  --surface: light-dark(#fff, #252629);
  --field: light-dark(#fff, #202124);
  --ink: light-dark(#202124, #ecedf0);
  --muted: light-dark(#575d66, #b4b8be);
  --line: light-dark(#e1e4e8, #37393d);
  --control-line: #838a94;
  --hover: light-dark(#eef0f2, #303236);
  --accent: light-dark(#536742, #a7b996);
  --accent-line: light-dark(#758668, #78896d);
  --selection: light-dark(#dce4d6, #414b3a);
  --status: light-dark(#ebedf0, #333538);
  --warning-bg: light-dark(#f4e9d9, #463628);
  --warning-ink: light-dark(#714b22, #f2c89a);
  --danger: light-dark(#9d3435, #f1a6a5);
  --radius: 8px;
  font: 13px / 1.5 -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC',
    'Hiragino Sans GB', 'Microsoft YaHei', 'Helvetica Neue', Helvetica, Arial, sans-serif;
}

/* The desktop shell can select a scheme independently of the operating system. */
:root[data-mqdh-scheme="light"] { color-scheme: light; }
:root[data-mqdh-scheme="dark"] { color-scheme: dark; }

* { box-sizing: border-box; }
body { margin: 0; background: var(--background); color: var(--ink); }
h1, h2, h3, strong, b { font-weight: 500; }
a { color: var(--accent); }

.top {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 12px 24px;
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
.bootstrap-progress { display: block; width: min(100%, 24rem); margin: .5rem 0; }
.links a { text-decoration: none; }
.links a[aria-current="page"] { border-bottom: 2px solid var(--accent); }

main { max-width: 1120px; margin: 0 auto; padding: 24px 24px 40px; }
.hero h1 { font-size: 22px; line-height: 28px; margin: 0 0 4px; }
.hero p { color: var(--muted); margin: 0; }
.cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 152px), 1fr));
  gap: 16px;
  margin: 20px 0;
}
.card { min-height: 136px; padding: 14px 16px; }
.card h2 { font-size: 13px; margin: 0; color: var(--muted); }
.card .big { font-size: 17px; line-height: 24px; font-weight: 500; margin: 6px 0; overflow-wrap: anywhere; }
.card .muted { margin: 0; }
.muted { color: var(--muted); overflow-wrap: anywhere; }

.tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 0 4px;
  border-bottom: 1px solid var(--line);
  margin-bottom: 16px;
}
.tabs button {
  background: transparent;
  border: 0;
  border-block-end: 2px solid transparent;
  border-radius: var(--radius) var(--radius) 0 0;
  padding: 7px 10px;
  color: var(--muted);
}
.tabs button[aria-selected="true"] {
  color: var(--ink);
  border-block-end-color: var(--accent);
  font-weight: 500;
}
.panel h2 { font-size: 17px; line-height: 24px; margin: 16px 0 8px; }
.panel > .muted { margin: 0 0 12px; }
.panel h3 { font-size: 15px; margin: 12px 0 6px; }
.split {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr));
  gap: 16px;
  margin-bottom: 16px;
}

.card, .form, .group, .list li, .hit, .market, .reader-frame {
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--surface);
}
.form { padding: 16px; display: flex; flex-direction: column; gap: 8px; }
.form.inline { flex-direction: row; flex-wrap: wrap; align-items: end; }
.form label { display: flex; flex-direction: column; gap: 4px; }
input, select, textarea, button { font: inherit; max-inline-size: 100%; }
input, select, textarea {
  padding: 6px 8px;
  border: 1px solid var(--control-line);
  border-radius: var(--radius);
  background: var(--field);
  color: var(--ink);
}
button {
  padding: 6px 12px;
  border: 1px solid var(--control-line);
  border-radius: var(--radius);
  background: var(--surface);
  color: var(--ink);
  cursor: pointer;
}
button.ghost { background: transparent; border-color: var(--accent-line); color: var(--accent); }
button[data-destructive="true"], button.danger { color: var(--danger); }
button:disabled { color: var(--muted); cursor: default; }
:where(a, button, input, select, textarea, summary):focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
@media (hover: hover) {
  button:not(:disabled):hover { background-color: var(--hover); }
}

.catalog, .results { display: flex; flex-direction: column; gap: 12px; margin-bottom: 16px; }
.group, .market { padding: 12px 16px; }
.group-head { display: flex; justify-content: space-between; gap: 6px 16px; align-items: baseline; flex-wrap: wrap; }
.group-head h3, .group-head p { margin: 0; }
.group .list { margin-top: 12px; }
.list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.list li, .hit { padding: 10px 12px; min-inline-size: 0; }
.list .row { display: flex; justify-content: space-between; gap: 8px 12px; align-items: center; flex-wrap: wrap; }
.catalog .list li { padding: 12px; }
.catalog .row { align-items: flex-start; }
.catalog .row > div:first-child { flex: 1 1 240px; min-inline-size: 0; }
.catalog .row > div:empty { display: none; }
.catalog .row p { margin: 4px 0 0; }
.badge {
  display: inline-block;
  font-size: 12px;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--status);
  color: var(--muted);
  margin-inline-start: 6px;
}
.badge.warn { background: var(--warning-bg); color: var(--warning-ink); }
.results { margin-top: 16px; }
.results:empty { display: none; }
.hit h3 { margin: 0 0 4px; }
.hit .src { color: var(--muted); overflow-wrap: anywhere; }
.hit pre { white-space: pre-wrap; overflow-wrap: anywhere; margin: 8px 0 0; }
.facts { display: grid; grid-template-columns: fit-content(40%) minmax(0, 1fr); gap: 4px 16px; }
.facts dt { color: var(--muted); overflow-wrap: anywhere; }
.facts dd { margin: 0; overflow-wrap: anywhere; }
.code {
  background: light-dark(#eef0f2, #191a1c);
  color: var(--ink);
  border-radius: var(--radius);
  padding: 12px;
  overflow: auto;
  max-height: 32rem;
}
.error { color: var(--danger); min-block-size: 1.5rem; }
.foot { text-align: center; color: var(--muted); font-size: 12px; padding: 16px; border-top: 1px solid var(--line); }
.reader-toolbar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin: 12px 0; }
.reader-frame { overflow: hidden; }
.reader-frame iframe { display: block; width: 100%; min-height: 70vh; border: 0; background: var(--field); }
.market { margin: 16px 0; }
.market-toolbar { display: flex; gap: 8px; align-items: end; flex-wrap: wrap; margin: 12px 0; }
.market-toolbar label { display: flex; flex-direction: column; gap: 4px; }
.segmented { display: flex; gap: 4px; flex-wrap: wrap; margin: 6px 0 10px; }
.segmented button[aria-selected="true"], .segmented button[aria-selected="true"]:hover { background: var(--selection); }
.row-button { display: block; width: 100%; text-align: left; background: transparent; border: 0; color: inherit; padding: 0; }
.source-config { margin-top: 16px; }
.source-config summary { cursor: pointer; color: var(--accent); }
.permissions { display: flex; flex-wrap: wrap; gap: 4px; margin: 6px 0; }
.permissions span { font-size: 12px; border: 1px solid var(--line); border-radius: 999px; padding: 1px 6px; }

@media (max-width: 640px) {
  main, .top { padding-inline: 16px; }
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
    else node.setAttribute(key, value);
  }
  for (const child of children) {
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
};
const showError = (message) => { $('#error').textContent = message || ''; };
const clear = (node) => { while (node.firstChild) node.removeChild(node.firstChild); };
async function api(path, options = {}) {
  showError('');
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
const short = (value, max = 120) => {
  const text = String(value ?? '');
  return text.length > max ? text.slice(0, max) + '…' : text;
};

async function loadStatus() {
  try {
    const status = await api('/status');
    const runtime = status.ecosystem.runtime;
    $('#status-runtime').textContent = runtime.installed ? ('marqdo ' + runtime.version) : '未安装';
    $('#status-runtime-detail').textContent = runtime.installed ? (runtime.platform + ' · ' + short(runtime.path, 90)) : '在生态中心安装受信任的 CLI 基础发行';
    const std = status.ecosystem.std;
    $('#status-std').textContent = std.installed ? ('Bundle ' + std.version) : '未安装';
    $('#status-std-detail').textContent = std.installed ? (std.modules.length + ' 个模块 · ' + short(std.digest, 70)) : '随 Runtime 作为单一 Bundle 安装';
    const knowledge = status.knowledge;
    $('#status-knowledge').textContent = knowledge.collections + ' 个集合';
    $('#status-knowledge-detail').textContent = knowledge.sources + ' 份原文 · ' + knowledge.enabled + ' 个启用';
    $('#status-privacy').textContent = '遥测关闭';
    $('#status-privacy-detail').textContent = '会话上传关闭 · 插件安装关闭 · 默认 loopback';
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
      ['环境', status.ecosystem.environments.join(', ') || '无'],
    ];
    for (const [key, value] of facts) {
      settings.append(el('dt', { text: key }), el('dd', { text: value }));
    }
  } catch (error) {
    showError('读取状态失败：' + error.message);
  }
}

function renderCollections(data) {
  const list = $('#collections');
  clear(list);
  const selects = [$('#import-collection'), $('#search-collection')];
  const collectionSelect = selects[0];
  const searchSelect = selects[1];
  while (collectionSelect.options.length > 1) collectionSelect.remove(1);
  while (searchSelect.options.length > 1) searchSelect.remove(1);
  for (const collection of data.collections) {
    const index = collection.index;
    const statusText = index ? (index.mode === 'compiled' ? ('索引已编译' + (index.okf === 'pass' ? ' · OKF 通过' : index.okf === 'fail' ? ' · OKF 未通过' : '')) : '仅文件定位') : '未建索引';
    const badges = el('span');
    badges.append(el('span', { class: 'badge' + (collection.enabled ? '' : ' warn'), text: collection.enabled ? '启用' : '停用' }));
    badges.append(el('span', { class: 'badge' + (index && index.mode === 'compiled' ? '' : ' warn'), text: statusText }));
    const actions = el('div', { class: 'row' },
      el('button', { class: 'ghost', type: 'button', text: collection.enabled ? '停用' : '启用', onclick: async () => {
        await api('/knowledge/collections/' + collection.id + '/enabled', { method: 'PUT', body: JSON.stringify({ enabled: !collection.enabled }) });
        await loadCollections();
      } }),
      el('button', { class: 'ghost', type: 'button', text: '编译索引', onclick: async () => {
        try { await api('/knowledge/collections/' + collection.id + '/compile', { method: 'POST' }); await loadCollections(); }
        catch (error) { showError('编译失败：' + error.message); }
      } }),
      el('button', { class: 'danger', type: 'button', text: '删除', onclick: async () => {
        if (!confirm('删除集合及其本地副本与派生索引？原始外部文件不受影响。')) return;
        await api('/knowledge/collections/' + collection.id, { method: 'DELETE' });
        await loadCollections();
      } }),
    );
    list.append(el('li', {},
      el('div', { class: 'row' },
        el('div', {},
          el('strong', { text: collection.name }), badges,
          el('div', { class: 'muted', text: collection.description || '无说明' }),
          el('div', { class: 'muted', text: collection.sources.length + ' 份原文 · revision ' + collection.revision }),
        ),
        actions,
      ),
    ));
    collectionSelect.append(el('option', { value: collection.id, text: collection.name }));
    searchSelect.append(el('option', { value: collection.id, text: collection.name }));
  }
  if (data.collections.length === 0) list.append(el('li', {}, el('span', { class: 'muted', text: '尚无集合。创建后导入 Markdown。' })));
}

async function loadCollections() {
  try { renderCollections(await api('/knowledge/collections')); }
  catch (error) { showError('读取知识集合失败：' + error.message); }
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

function catalogGroup(title, subtitle, rows) {
  return el('section', { class: 'group' },
    el('div', { class: 'group-head' }, el('h3', { text: title }), el('p', { class: 'muted', text: subtitle })),
    el('ul', { class: 'list' }, ...rows));
}
function catalogRow(name, status, detail, actions = []) {
  const statusBadge = el('span', { class: 'badge' + (status === '不可用' || status === '未验证' ? ' warn' : ''), text: status });
  return el('li', {},
    el('div', { class: 'row' },
      el('div', {}, el('strong', { text: name }), statusBadge, el('p', { class: 'muted', text: detail })),
      el('div', { class: 'row' }, ...actions)));
}
async function loadEcosystem() {
  try {
    const [data, knowledge] = await Promise.all([api('/ecosystem'), api('/knowledge/collections')]);
    const ecosystem = data.ecosystem;
    const project = data.project;
    const catalog = $('#catalog');
    clear(catalog);

    const environment = ecosystem.current;
    const runtimeRows = [catalogRow('当前 Runtime',
      ecosystem.runtime.installed ? '可用' : '不可用',
      ecosystem.runtime.installed
        ? (ecosystem.runtime.version + ' · ' + ecosystem.runtime.platform + ' · ' + short(ecosystem.runtime.path, 90))
        : '未安装；首次启动或生态中心可安装受信任 CLI 基础发行',
      [el('button', { class: 'ghost', type: 'button', text: '检查候选', onclick: () => checkCandidates() })])];
    runtimeRows.push(catalogRow('Bundle',
      ecosystem.std.installed ? '已校验' : '不可用',
      ecosystem.std.installed ? (ecosystem.std.version + ' · ' + ecosystem.std.digest + ' · ' + ecosystem.std.modules.length + ' 个模块') : '随 Runtime 作为单一 Bundle 安装，不逐模块启停'));
    runtimeRows.push(catalogRow('活动环境', environment ? '已记录' : '无',
      environment ? (environment.id + ' · source ' + (environment.source_sha || 'unknown')) : '尚未激活运行环境',
      [el('button', { class: 'ghost', type: 'button', text: '查看安装/恢复', onclick: () => $('#install-form').scrollIntoView({ behavior: 'smooth' }) })]));
    if (ecosystem.staging.length > 0) {
      runtimeRows.push(catalogRow('候选 staging', '待验证', ecosystem.staging.join(', ') + '（未激活，不会被当作已安装）'));
    }
    catalog.append(catalogGroup('Runtime', '当前组合与候选分开；检查候选不会下载或安装。', runtimeRows));

    const installed = [...ecosystem.tools].sort((left, right) => left.command.localeCompare(right.command));
    const toolRows = installed.length === 0
      ? [catalogRow('已安装 Tool', '无', '可通过 CLI Tool 流程安装受信任发行')]
      : installed.map(tool => catalogRow(tool.command, '可用', '版本 ' + (tool.version || 'unknown') + ' · ' + short(tool.path, 100),
        [el('button', { class: 'danger', type: 'button', text: '移除', onclick: async () => {
          if (!confirm('移除 CLI Tool ' + tool.command + '？运行时与知识数据不受影响。')) return;
          try { await api('/ecosystem/tool-remove', { method: 'POST', body: JSON.stringify({ confirm: true, command: tool.command }) }); await loadEcosystem(); }
          catch (error) { showError('移除失败：' + error.message); }
        } })]));
    catalog.append(catalogGroup('Tool', '先列已安装项；受信任候选只在显式检查后显示，安装仍走原有确认流程。', toolRows));

    const groups = ecosystem.std.imports.reduce((acc, path) => {
      const relative = path.slice(4);
      const slash = relative.indexOf('/');
      const namespace = slash === -1 ? relative : relative.slice(0, slash);
      const existing = acc.find(item => item.namespace === namespace);
      if (existing) existing.imports.push(path);
      else acc.push({ namespace, imports: [path] });
      return acc;
    }, []);
    groups.sort((left, right) => left.namespace.localeCompare(right.namespace));
    const stdRows = groups.length === 0
      ? [catalogRow('Std', '随 Runtime', '安装受信任 Runtime 后，可按命名空间浏览随 Bundle 提供的 std: 模块；没有单模块下载或启停')]
      : groups.map(group => catalogRow(group.namespace, '随 Bundle', group.imports.join('  '),
        [el('button', { class: 'ghost', type: 'button', text: '复制导入路径', onclick: async () => {
          try { await navigator.clipboard.writeText(group.imports[0]); showError('已复制 ' + group.imports[0]); }
          catch { showError('复制不可用；请手动选择路径：' + group.imports[0]); }
        } })]));
    catalog.append(catalogGroup('Std', '标准库跟随当前 Runtime Bundle，不提供单模块安装或删除。', stdRows));

    const extRows = [catalogRow('项目声明 marqdo.yaml',
      project.manifest.present ? '存在' : '缺失',
      project.manifest.present ? ('sha256 ' + short(project.manifest.digest, 70) + ' · ' + project.manifest.size + ' bytes') : '当前工作区没有 marqdo.yaml'),
    catalogRow('项目锁 marqdo.lock',
      project.lock.present ? '存在' : '缺失',
      project.lock.present ? ('sha256 ' + short(project.lock.digest, 70) + ' · ' + project.lock.size + ' bytes') : '当前工作区没有 marqdo.lock'),
    catalogRow('锁定状态', '未验证', '应用不解析第二套依赖图；只有显式检查才调用 CLI sync --locked --json',
      [el('button', { class: 'ghost', type: 'button', text: '检查项目锁', onclick: () => checkProjectLock() })])];
    extRows.push(catalogRow('扩展市场', '来源聚合', '在上方“扩展市场”中浏览、安装与启用；安装写入用户级能力存储，项目导入仍由 CLI add/lock 完成。',
      [el('button', { class: 'ghost', type: 'button', text: '打开市场', onclick: () => document.getElementById('market').scrollIntoView({ behavior: 'smooth' }) })]));
    extRows.push(catalogRow('依赖变更', '项目工作流', '使用 CLI marqdo add <source> 与 marqdo lock 修改项目依赖；应用不写入项目锁。'));
    catalog.append(catalogGroup('Ext', '以当前工作区为范围；锁存在不等于运行授权，实际调用仍逐步审批。', extRows));

    const enabled = knowledge.collections.filter(collection => collection.enabled).length;
    const sources = knowledge.collections.reduce((sum, collection) => sum + collection.sources.length, 0);
    catalog.append(catalogGroup('Knowledge', '同一私人知识集合；阅读与检索不注册执行能力。',
      [catalogRow('私人集合', enabled > 0 ? '可用' : '无启用集合', knowledge.collections.length + ' 个集合 · ' + sources + ' 份原文 · ' + enabled + ' 个启用',
        [el('button', { class: 'ghost', type: 'button', text: '打开集合', onclick: () => document.querySelector('[data-tab="knowledge"]').click() })])]));

    $('#ecosystem-note').textContent = '环境：' + (ecosystem.environments.join(', ') || '无') + '；候选 staging：' + (ecosystem.staging.length || 0) + ' 个。';
  } catch (error) {
    showError('读取生态状态失败：' + error.message);
  }
}
async function checkCandidates() {
  const host = $('#ecosystem-detail');
  clear(host);
  host.append(el('p', { class: 'muted', text: '正在读取 Runtime 与市场 Tool 候选…' }));
  try {
    const data = await api('/ecosystem/candidates');
    clear(host);
    host.append(el('h3', { text: '候选（Runtime 单列，Tool 来自市场来源）' }));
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
      const button = candidate.kind === 'runtime'
        ? el('button', { class: 'ghost', type: 'button', text: '安装此 Runtime（确认）', onclick: async () => {
          if (!confirm('安装受信任 Runtime ' + candidate.tag + '？会校验 tag/资产/平台/摘要/Bundle/协议并执行 smoke。')) return;
          try {
            await api('/ecosystem/install', { method: 'POST', body: JSON.stringify({ confirm: true, version: candidate.version }) });
            showError('Runtime 已切换为 ' + candidate.tag);
            await loadEcosystem();
            await loadStatus();
          } catch (error) { showError('安装 Runtime 失败：' + error.message); }
        } })
        : candidate.availability !== 'available'
          ? el('p', { class: 'muted', text: '当前不可安装：' + (candidate.availability || 'unknown') })
          : el('button', { class: 'ghost', type: 'button', text: '安装此 Tool 到能力存储（确认）', onclick: async () => {
            if (!confirm('安装市场 Tool ' + candidate.name + ' ' + candidate.tag + '？会校验发行资产与 tool.json，并注册到当前 Runtime 的隔离 Tool home；安装不等于对模型启用。')) return;
            try {
              await api('/ecosystem/tool-install-release', { method: 'POST', body: JSON.stringify({ confirm: true, key: candidate.key }) });
              showError('Tool ' + candidate.name + ' 已安装到用户级能力存储');
              await loadEcosystem();
              await loadMarket();
            } catch (error) { showError('安装 Tool 失败：' + error.message); }
          } });
      host.append(el('div', { class: 'hit' },
        el('h3', { text: title }),
        el('div', { class: 'src', text: detail }),
        el('div', { class: 'src', text: 'sha256 ' + candidate.sha256 + (candidate.source_sha ? ' · source ' + candidate.source_sha : '') }),
        button));
    }
    host.append(el('p', { class: 'muted', text: '以上读取不会安装或切换环境；安装仍需在按钮中显式确认。Tool 安装后会出现在“扩展市场 → 已安装”，默认不对模型启用。' }));
  } catch (error) { showError('检查候选失败：' + error.message); }
}
async function checkProjectLock(selector = '#ecosystem-detail') {
  const host = $(selector);
  clear(host);
  host.append(el('p', { class: 'muted', text: '正在调用 CLI sync --locked --json…' }));
  try {
    const result = await api('/ecosystem/project-check', { method: 'POST', body: JSON.stringify({ confirm: true }) });
    clear(host);
    host.append(el('h3', { text: result.ok ? '项目锁检查通过' : '项目锁检查失败' }));
    host.append(el('p', { class: 'muted', text: 'exit ' + result.exit_code + (result.timed_out ? ' · 超时' : '') }));
    if (result.result) host.append(el('pre', { class: 'code', text: JSON.stringify(result.result, null, 2) }));
    if (result.stderr) host.append(el('pre', { class: 'code', text: result.stderr }));
  } catch (error) { showError('检查项目锁失败：' + error.message); }
}

const marketView = { data: null, view: 'market', query: '', source: '', kind: '' };

function marketInstalled(key) {
  const data = marketView.data;
  return data ? data.capabilities.find((capability) => capability.key === key) : undefined;
}

function marketBadges(entry) {
  const badges = el('span');
  badges.append(el('span', { class: 'badge', text: entry.source_label + ' · ' + entry.kind }));
  if (entry.channel === 'prerelease') badges.append(el('span', { class: 'badge warn', text: 'prerelease' }));
  if (entry.change === 'new') badges.append(el('span', { class: 'badge', text: 'new' }));
  if (entry.change === 'changed') badges.append(el('span', { class: 'badge warn', text: 'changed' }));
  if (entry.change === 'stale' || entry.availability === 'stale') badges.append(el('span', { class: 'badge warn', text: 'stale' }));
  if (entry.availability === 'unavailable') badges.append(el('span', { class: 'badge warn', text: '不可用' }));
  const installed = marketInstalled(entry.key);
  if (installed) {
    badges.append(el('span', { class: 'badge', text: '已安装 ' + (installed.active_version || '未激活') }));
    if (installed.update_available) badges.append(el('span', { class: 'badge warn', text: '可更新 ' + installed.latest_version }));
  }
  return badges;
}

async function loadMarket() {
  const state = $('#market-state');
  if (state) state.textContent = '正在读取市场索引…';
  try {
    marketView.data = await api('/market');
    renderMarket();
  } catch (error) {
    if (state) state.textContent = '读取市场失败：' + error.message;
  }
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
  const states = data.index.sources.map((source) => source.id + ':' + source.status + (source.error ? ' (' + short(source.error, 100) + ')' : '')).join(' · ');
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
  const projectHost = $('#market-project');
  if (!list || !installedHost || !projectHost) return;
  list.hidden = marketView.view !== 'market';
  $('#market-detail').hidden = marketView.view !== 'market';
  installedHost.hidden = marketView.view !== 'installed';
  projectHost.hidden = marketView.view !== 'project';
  document.querySelectorAll('[data-market-view]').forEach((button) => {
    button.setAttribute('aria-selected', String(button.dataset.marketView === marketView.view));
  });
  if (marketView.view === 'installed') { renderInstalled(); return; }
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
      el('strong', { text: entry.name + ' · ' + entry.version }),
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
      card.append(el('p', { class: 'muted', text: '该版本已安装。安装不等于启用；请在“已安装”中显式激活并授权作用域。' }));
    } else {
      const button = el('button', { type: 'button', text: installed ? '安装新版本（不自动切换）' : '安装到用户级能力存储' });
      button.addEventListener('click', async () => {
        if (!confirm('安装 ' + entry.name + ' ' + entry.version + '？会校验摘要、大小、解包路径与清单；安装不等于执行授权。')) return;
        let allowBuild = false;
        if (entry.manifest.build && entry.manifest.build.required) {
          allowBuild = confirm('该条目声明需要构建或安装脚本。是否在安装时执行声明的构建命令？取消则仅解包，稍后需要手动处理。');
        }
        button.disabled = true;
        try {
          const result = await api('/market/install', { method: 'POST', body: JSON.stringify({ confirm: true, key: entry.key, allow_build: allowBuild }) });
          let message = '已安装 ' + result.version.version;
          if (result.requires_build) message += '；需要构建，尚未激活';
          if (result.pending_activation) message += '；新版本已安装，旧版本仍激活，请在“已安装”中显式切换';
          await loadMarket();
          await loadEcosystem();
          await loadStatus();
          showError(message);
        } catch (error) { showError('安装失败：' + error.message); }
        finally { button.disabled = false; }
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
  host.append(el('h3', { text: '已安装能力' }));
  if (data.capabilities.length === 0) {
    host.append(el('p', { class: 'muted', text: '尚未安装市场条目。安装写入用户级能力存储，模型默认不可见。' }));
    return;
  }
  for (const capability of data.capabilities) {
    const card = el('div', { class: 'hit' });
    const badges = el('span');
    badges.append(el('span', { class: 'badge' + (capability.ready ? '' : ' warn'), text: capability.ready ? '就绪' : '未就绪' }));
    if (capability.build_required) badges.append(el('span', { class: 'badge warn', text: '需要构建' }));
    if (capability.update_available) badges.append(el('span', { class: 'badge warn', text: '可更新 ' + capability.latest_version }));
    card.append(el('h3', { text: capability.name + ' · ' + capability.kind }), badges);
    card.append(el('div', { class: 'src', text: capability.source_label + ' / ' + capability.id + ' · active ' + (capability.active_version || '无') + ' · ' + capability.active_path }));
    if (capability.command) card.append(el('p', { class: 'muted', text: 'Tool 命令：' + capability.command }));
    if (capability.project_references.length > 0) card.append(el('p', { class: 'muted', text: '项目引用：' + capability.project_references.join(', ') + '（卸载前需先移除依赖）' }));
    const versions = el('div', { class: 'row' });
    for (const version of capability.versions) {
      versions.append(el('button', { class: 'ghost', type: 'button', text: (version.active ? '当前 ' : '切换到 ') + version.version, onclick: async () => {
        if (!confirm('激活版本 ' + version.version + '？Tool 会重新注册到当前 Runtime；已启用作用域保持。')) return;
        try {
          await api('/market/activate', { method: 'POST', body: JSON.stringify({ confirm: true, key: capability.key, sha256: version.sha256 }) });
          await loadMarket();
          await loadEcosystem();
        } catch (error) { showError('激活失败：' + error.message); }
      } }));
    }
    card.append(versions);
    const scopes = capability.enabled.length === 0 ? '未启用（模型不可见）' : capability.enabled.map((scope) => scope.kind + (scope.id ? ':' + short(scope.id, 24) : '')).join(', ');
    card.append(el('p', { class: 'muted', text: '启用作用域：' + scopes }));
    const actions = el('div', { class: 'row' });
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
        const result = await api('/market/import', { method: 'POST', body: JSON.stringify({ confirm: true, key: capability.key, alias }) });
        await loadMarket();
        await loadEcosystem();
        showError('已由 CLI 导入 ' + result.alias + '；下一步：' + result.next);
      } catch (error) { showError('导入失败：' + error.message); }
    } }));
    const remove = el('button', { class: 'danger', type: 'button', text: '卸载', onclick: async () => {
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
    } });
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
  host.append(el('h3', { text: '当前项目与锁' }));
  const project = data.project;
  host.append(el('p', { class: 'muted', text: '工作区 ' + project.workspace + ' · 项目作用域 ' + data.project_digest }));
  host.append(el('p', { text: 'marqdo.yaml：' + (project.manifest.present ? project.manifest.digest : '缺失') }));
  host.append(el('p', { text: 'marqdo.lock：' + (project.lock.present ? project.lock.digest : '缺失') }));
  const imports = [];
  for (const capability of data.capabilities) {
    for (const item of capability.imports || []) imports.push(capability.name + ' -> ' + item.alias + ' (' + item.path + ')');
  }
  host.append(el('p', { class: 'muted', text: imports.length === 0 ? '尚无应用记录的导入。' : '应用记录的导入：' + imports.join('；') }));
  host.append(el('p', { class: 'muted', text: '锁由 CLI 生成与校验；应用不解析第二套依赖图，也不把锁当作运行授权。' }));
  const row = el('div', { class: 'row' });
  row.append(el('button', { class: 'ghost', type: 'button', text: '检查项目锁（CLI sync --locked）', onclick: async () => {
    const target = $('#market-detail');
    if (target) target.scrollIntoView({ behavior: 'smooth' });
    await checkProjectLock('#market-detail');
  } }));
  row.append(el('button', { type: 'button', text: '生成项目锁（CLI lock）', onclick: async () => {
    if (!confirm('运行 CLI marqdo lock --json？锁只由 CLI 生成。')) return;
    try {
      const result = await api('/market/lock', { method: 'POST', body: JSON.stringify({ confirm: true }) });
      const target = $('#market-detail');
      if (target) {
        clear(target);
        target.append(el('h3', { text: 'CLI lock 完成' }));
        target.append(el('pre', { class: 'code', text: JSON.stringify(result.result, null, 2) }));
      }
      await loadMarket();
      await loadEcosystem();
    } catch (error) { showError('生成锁失败：' + error.message); }
  } }));
  host.append(row);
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
      status.textContent = '阅读不可用：' + (data.error || 'View Tool 未安装') + '。可到“生态中心 → Tool”安装 View。';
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
    const data = await api('/reader/open', { method: 'POST', body: JSON.stringify({
      confirm: true,
      kind: request.kind || 'workspace',
      path: request.path,
      collection: request.collection || undefined,
      theme: request.theme || 'light',
      anchor: request.anchor || undefined,
    }) });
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
  } catch (error) {
    if (status) status.textContent = '打开阅读失败：' + error.message + (error.code === 'reader.view_missing' ? '。请先在生态中心安装 View Tool。' : '');
    if (frame) frame.removeAttribute('src');
  }
}

async function openKnowledgeReader(hit) {
  const button = document.querySelector('[data-tab="reader"]');
  if (button) button.click();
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
      list.append(el('li', {}, el('span', { class: 'muted', text: '尚无运行记录。' })));
      return;
    }
    for (const run of data.runs) {
      list.append(el('li', {},
        el('div', { class: 'row' },
          el('div', {},
            el('strong', { text: run.document + ' · ' + run.status }),
            el('span', { class: 'badge' + (run.freshness === 'fresh' ? '' : ' warn'), text: run.freshness }),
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
    const data = await api('/document?path=' + encodeURIComponent(path));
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
  } catch (error) {
    showError('检查失败：' + error.message);
  }
}


async function loadBootstrap() {
  try {
    const data = await api('/bootstrap');
    renderBootstrap(data.state || data);
  } catch (error) { showError('读取引导状态失败：' + error.message); }
}
function renderBootstrap(state) {
  const summary = $('#bootstrap-summary');
  clear(summary);
  summary.append(el('p', { class: 'big', text: state.status + ' · ' + state.phase }));
  summary.append(el('p', { class: 'muted', text: state.environment ? ('环境 ' + state.environment.id + ' · CLI ' + state.environment.version + ' · Bundle ' + short(state.environment.bundle_digest, 40)) : '尚无可用运行时' }));
  if (state.runtime_channel === 'beta-fallback') summary.append(el('p', { class: 'muted', text: '稳定通道暂无发行，已使用 beta 运行时，证据中已标注。' }));
  if (state.last_error) summary.append(el('p', { class: 'error', text: state.last_error.code + '：' + state.last_error.message + (state.last_error.report_id ? ('（报告 ' + state.last_error.report_id + '）') : '') }));
  const download = state.steps.find(step => step.id === 'download' && step.status === 'running');
  if (state.status === 'running' && download) {
    const bar = el('progress', { class: 'bootstrap-progress', 'aria-label': '运行时下载进度' });
    if (download.transfer?.total > 0) {
      bar.max = download.transfer.total;
      bar.value = download.transfer.received;
    }
    summary.prepend(
      el('p', { text: '正在下载运行时…' }),
      bar,
      el('p', { class: 'muted', text: download.detail || '正在等待发行源响应' }),
    );
  }
  const list = $('#bootstrap-steps');
  clear(list);
  for (const step of state.steps) {
    list.append(el('li', {},
      el('div', { class: 'row' }, el('strong', { text: step.title }), el('span', { class: 'badge' + (step.status === 'failed' ? ' warn' : ''), text: step.status })),
      el('p', { class: 'muted', text: step.id === download?.id ? '' : step.detail || '' })));
  }
  if (state.status === 'running') setTimeout(loadBootstrap, 1200);
}
async function loadUpdate() {
  try {
    const state = await api('/update');
    renderUpdate(state);
  } catch (error) { showError('读取更新状态失败：' + error.message); }
}
function renderUpdate(state) {
  const summary = $('#update-summary');
  clear(summary);
  summary.append(el('p', { class: 'big', text: '当前 ' + ((state.current && state.current.version) || '未知') + ' · 通道 ' + state.channel }));
  const latest = state.latest;
  summary.append(el('p', { class: 'muted', text: latest ? ('候选 ' + latest.version + ' · ' + latest.signature + ' · ' + latest.asset.name + ' · ' + latest.asset.size + ' bytes') : '尚无候选（检查后显示真实结果）' }));
  summary.append(el('p', { class: 'muted', text: '可更新：' + String(state.update_available) + (state.checked_at ? (' · 检查于 ' + state.checked_at) : '') }));
  if (state.last_error) summary.append(el('p', { class: 'error', text: state.last_error.code + '：' + state.last_error.message }));
}
async function loadNetwork() {
  try {
    const data = await api('/network');
    const summary = $('#network-summary');
    clear(summary);
    const config = data.config;
    summary.append(el('p', { class: 'big', text: '发行源 ' + config.release_authority }));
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
  document.querySelectorAll('[role="tab"][data-tab]').forEach((button) => {
    button.addEventListener('click', () => {
      document.querySelectorAll('[role="tab"][data-tab]').forEach((other) => {
        other.setAttribute('aria-selected', String(other === button));
        document.getElementById('tab-' + other.dataset.tab).hidden = other !== button;
      });
      const tab = button.dataset.tab;
      if (tab === 'ecosystem') { loadEcosystem(); loadMarket(); }
      if (tab === 'reader') loadReaderStatus();
      if (tab === 'bootstrap') loadBootstrap();
      if (tab === 'update') { loadUpdate(); loadNetwork(); }
      if (tab === 'reports') loadReports();
    });
  });
  document.querySelectorAll('[data-market-view]').forEach((button) => {
    button.addEventListener('click', () => {
      marketView.view = button.dataset.marketView || 'market';
      clear($('#market-detail'));
      renderMarket();
    });
  });
  const marketSearch = $('#market-search');
  if (marketSearch) marketSearch.addEventListener('input', (event) => {
    marketView.query = event.target.value;
    renderMarket();
  });
  const marketSource = $('#market-source');
  if (marketSource) marketSource.addEventListener('change', (event) => {
    marketView.source = event.target.value;
    renderMarket();
  });
  const marketKind = $('#market-kind');
  if (marketKind) marketKind.addEventListener('change', (event) => {
    marketView.kind = event.target.value;
    renderMarket();
  });
  const marketRefresh = $('#market-refresh');
  if (marketRefresh) marketRefresh.addEventListener('click', async () => {
    if (!confirm('刷新会访问已配置的市场来源（离线模式只读取本地目录），不会自动安装或执行任何条目。')) return;
    marketRefresh.disabled = true;
    try {
      await api('/market/refresh', { method: 'POST', body: JSON.stringify({ confirm: true }) });
      await loadMarket();
    } catch (error) { showError('刷新失败：' + error.message); }
    finally { marketRefresh.disabled = false; }
  });
  const sourceForm = $('#market-source-form');
  if (sourceForm) sourceForm.addEventListener('submit', async (event) => {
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
  $('#reader-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    await openReader({ kind: 'workspace', path: String(form.get('path') || ''), theme: String(form.get('theme') || 'light'), anchor: String(form.get('anchor') || '') });
  });
  $('#reader-source-toggle').addEventListener('click', async () => { await loadReaderSource(); });
  $('#reader-runs').addEventListener('click', () => { document.querySelector('[data-tab="runs"]').click(); });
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
      const content = await file.text();
      const result = await api('/knowledge/collections/' + collection + '/import', {
        method: 'POST', body: JSON.stringify({ filename: file.name, content }),
      });
      event.target.reset();
      await loadCollections();
      await loadStatus();
      if (result.rejected && result.rejected.length > 0) showError('部分文件被拒绝：' + result.rejected.map(item => item.path + ': ' + item.reason).join('; '));
    } catch (error) { showError('导入失败：' + error.message); }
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
    if (!confirm('从权威 Gitea release 下载并验证后切换运行时？失败会保留当前环境。')) return;
    const button = event.target.querySelector('button');
    button.disabled = true;
    try {
      await api('/ecosystem/install', { method: 'POST', body: JSON.stringify({ confirm: true, version: version || undefined }) });
      await loadEcosystem();
      await loadStatus();
    } catch (error) { showError('安装失败：' + error.message); }
    finally { button.disabled = false; }
  });
  $('#rollback').addEventListener('click', async () => {
    if (!confirm('显式回退到上一个已接受环境？')) return;
    try { await api('/ecosystem/rollback', { method: 'POST', body: JSON.stringify({ confirm: true }) }); await loadEcosystem(); await loadStatus(); }
    catch (error) { showError('回退失败：' + error.message); }
  });
  $('#cleanup').addEventListener('click', async () => {
    if (!confirm('清理未被当前或回退环境引用的环境与 staging？')) return;
    try { await api('/ecosystem/cleanup', { method: 'POST', body: JSON.stringify({ confirm: true }) }); await loadEcosystem(); }
    catch (error) { showError('清理失败：' + error.message); }
  });
  $('#check-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    await checkDocument(String(form.get('path') || ''));
  });
  $('#bootstrap-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    try {
      const offline = String(form.get('offline') || '');
      await api('/bootstrap', { method: 'POST', body: JSON.stringify({ confirm: true, channel: form.get('channel'), offline: offline || undefined }) });
      await loadBootstrap();
      await loadStatus();
    } catch (error) { showError('引导失败：' + error.message); }
  });
  $('#bootstrap-repair').addEventListener('click', async () => {
    if (!confirm('重建 staging、知识索引与引导状态？不会删除用户知识或切换运行时。')) return;
    try { await api('/bootstrap/repair', { method: 'POST', body: JSON.stringify({ confirm: true }) }); await loadBootstrap(); }
    catch (error) { showError('修复失败：' + error.message); }
  });
  $('#update-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    try { await api('/update/check', { method: 'POST', body: JSON.stringify({ channel: form.get('channel'), force: true }) }); await loadUpdate(); }
    catch (error) { showError('检查更新失败：' + error.message); }
  });
  $('#update-install').addEventListener('click', async () => {
    if (!confirm('下载、校验并切换到最新候选应用版本？运行时与用户数据不变。')) return;
    try { await api('/update/install', { method: 'POST', body: JSON.stringify({ confirm: true }) }); await loadUpdate(); }
    catch (error) { showError('安装更新失败：' + error.message); }
  });
  $('#update-rollback').addEventListener('click', async () => {
    if (!confirm('回退到上一个应用版本？')) return;
    try { await api('/update/rollback', { method: 'POST', body: JSON.stringify({ confirm: true }) }); await loadUpdate(); }
    catch (error) { showError('回退失败：' + error.message); }
  });
  $('#network-check').addEventListener('click', async () => {
    try {
      const result = await api('/network/check', { method: 'POST', body: JSON.stringify({}) });
      $('#network-audit').textContent = result.probes.map((probe) => probe.purpose + ': ' + probe.code + (probe.status === null ? '' : (' HTTP ' + probe.status)) + ' — ' + probe.reason).join('\\n');
    } catch (error) { showError('探测失败：' + error.message); }
  });
  $('#load-diagnostics').addEventListener('click', async () => {
    try {
      const data = await api('/diagnostics');
      $('#diagnostics').textContent = JSON.stringify(data, null, 2);
    } catch (error) { showError('诊断生成失败：' + error.message); }
  });
  const hash = location.hash.replace('#', '');
  if (hash) {
    const button = document.querySelector('[data-tab="' + hash + '"]');
    if (button) button.click();
  }
}

bind();
loadStatus();
loadCollections();
loadEcosystem();
loadMarket();
loadReaderStatus();
loadRuns();
`
