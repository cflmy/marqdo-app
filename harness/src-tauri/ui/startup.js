const PHASE_ORDER = ['download', 'verify', 'extract', 'bootstrap', 'launch'];
const DEFAULT_TITLES = {
  download: '下载运行依赖',
  verify: '校验安装文件',
  extract: '解压运行环境',
  bootstrap: '准备 Marqdo 运行时',
  launch: '启动并打开工作台',
};

const intFmt = new Intl.NumberFormat('zh-CN');
const mibFmt = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });

const headline = document.querySelector('#headline');
const subtitle = document.querySelector('#subtitle');
const liveStatus = document.querySelector('#live-status');
const failure = document.querySelector('#failure');
const detailEl = document.querySelector('#detail');
const logHintEl = document.querySelector('#log-hint');
const retryBtn = document.querySelector('#retry');

let activePhase = null;
let lastAnnounced = '';

function stepNode(phase) {
  return document.querySelector(`.step[data-phase="${phase}"]`);
}

function formatReading(unit, current, total) {
  if (typeof current !== 'number') return '进行中…';
  if (unit === 'bytes') {
    const doneMiB = mibFmt.format(current / 1048576);
    if (typeof total === 'number' && total > 0) {
      return `${doneMiB} / ${mibFmt.format(total / 1048576)} MiB`;
    }
    return `已处理 ${doneMiB} MiB`;
  }
  if (unit === 'items') {
    if (typeof total === 'number' && total > 0) {
      return `${intFmt.format(current)} / ${intFmt.format(total)} 项`;
    }
    return current > 0 ? `已处理 ${intFmt.format(current)} 项` : '进行中…';
  }
  return typeof total === 'number' && total > 0
    ? `${intFmt.format(current)} / ${intFmt.format(total)}`
    : intFmt.format(current);
}

function ensureProgressBar(node, label, current, total) {
  let track = node.querySelector('.bar-track');
  if (!track) {
    track = document.createElement('div');
    track.className = 'bar-track';
    track.setAttribute('role', 'progressbar');
    const fill = document.createElement('div');
    fill.className = 'bar-fill';
    track.append(fill);
    node.append(track);
  }
  const fill = track.querySelector('.bar-fill');
  track.setAttribute('aria-label', label);
  if (typeof total === 'number' && total > 0 && typeof current === 'number') {
    const clamped = Math.max(0, Math.min(current, total));
    const ratio = (clamped / total) * 100;
    track.removeAttribute('data-indeterminate');
    track.setAttribute('aria-valuemin', '0');
    track.setAttribute('aria-valuemax', String(total));
    track.setAttribute('aria-valuenow', String(clamped));
    fill.style.width = `${ratio.toFixed(1)}%`;
  } else {
    track.setAttribute('data-indeterminate', 'true');
    track.removeAttribute('aria-valuemin');
    track.removeAttribute('aria-valuemax');
    track.removeAttribute('aria-valuenow');
    fill.style.width = '';
  }
}

function clearProgressBar(node) {
  const track = node.querySelector('.bar-track');
  if (track) track.remove();
}

function setNote(node, text) {
  let note = node.querySelector('.step-note');
  if (!text) {
    if (note) note.remove();
    return;
  }
  if (!note) {
    note = document.createElement('p');
    note.className = 'step-note';
    node.append(note);
  }
  note.textContent = text;
}

function announce(text) {
  if (text && text !== lastAnnounced) {
    lastAnnounced = text;
    liveStatus.textContent = text;
  }
}

window.mqdhProgress = (payload) => {
  if (!payload || !payload.phase) return;
  const phase = payload.phase;
  const node = stepNode(phase);
  if (!node) return;
  if (node.hidden) node.hidden = false;

  const index = PHASE_ORDER.indexOf(phase);
  for (let i = 0; i < index; i += 1) {
    const prev = stepNode(PHASE_ORDER[i]);
    if (!prev || prev.hidden) continue;
    if (prev.dataset.state === 'running' || prev.dataset.state === 'pending') {
      prev.dataset.state = 'done';
      prev.querySelector('.step-title').textContent = DEFAULT_TITLES[PHASE_ORDER[i]];
      prev.querySelector('.step-meta').textContent = '已完成';
      clearProgressBar(prev);
    }
  }

  const titleEl = node.querySelector('.step-title');
  const metaEl = node.querySelector('.step-meta');
  const state = payload.state || 'running';

  if (state === 'done') {
    node.dataset.state = 'done';
    titleEl.textContent = DEFAULT_TITLES[phase] || payload.label;
    metaEl.textContent = '已完成';
    clearProgressBar(node);
    setNote(node, '');
    announce(`${titleEl.textContent}：已完成`);
    return;
  }

  if (state === 'degraded') {
    node.dataset.state = 'degraded';
    titleEl.textContent = payload.label || DEFAULT_TITLES[phase];
    metaEl.textContent = '暂未就绪';
    clearProgressBar(node);
    setNote(node, payload.detail || '');
    announce(`${titleEl.textContent}：${payload.detail || '暂未就绪'}`);
    return;
  }

  activePhase = phase;
  failure.hidden = true;
  node.dataset.state = 'running';
  titleEl.textContent = payload.label || DEFAULT_TITLES[phase];
  const reading = formatReading(payload.unit, payload.current, payload.total);
  metaEl.textContent = reading;
  ensureProgressBar(node, titleEl.textContent, payload.current, payload.total);
  setNote(node, payload.detail || '');
  announce(`${titleEl.textContent} ${reading}`);
};

window.mqdhStartupError = (input) => {
  const detail = typeof input === 'string' ? input : (input && input.detail) || '未知启动错误';
  const logPath = typeof input === 'object' && input && input.logPath ? input.logPath : '';

  headline.textContent = 'MQDH 启动失败';
  subtitle.textContent = '请根据下方原因排查网络、磁盘或本地安装后重试。';
  if (activePhase) {
    const node = stepNode(activePhase);
    if (node) {
      node.dataset.state = 'failed';
      node.querySelector('.step-meta').textContent = '失败';
      clearProgressBar(node);
    }
  }
  detailEl.textContent = detail;
  if (logPath) logHintEl.textContent = `诊断日志：${logPath}`;
  failure.hidden = false;
  retryBtn.disabled = false;
  retryBtn.textContent = '重试启动';
  announce(`MQDH 启动失败：${detail}`);
};

retryBtn.addEventListener('click', () => {
  if (retryBtn.disabled) return;
  retryBtn.disabled = true;
  retryBtn.textContent = '正在重试…';
  window.location.reload();
});
