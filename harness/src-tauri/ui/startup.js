const title = document.querySelector('h1');
const statusText = document.querySelector('#status');
const transfer = document.querySelector('#transfer');
const progress = document.querySelector('#progress');
const bytes = document.querySelector('#bytes');
const failure = document.querySelector('#failure');
const mib = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });

window.mqdhStage = (message) => {
  statusText.textContent = message;
  transfer.hidden = true;
};

window.mqdhDownload = (label, received, total) => {
  if (statusText.textContent !== label) statusText.textContent = label;
  progress.setAttribute('aria-label', label);
  if (total > 0) {
    progress.max = total;
    progress.value = received;
  } else {
    progress.removeAttribute('value');
  }
  const downloaded = mib.format(received / 1048576);
  bytes.textContent = total > 0 ? `${downloaded} / ${mib.format(total / 1048576)} MiB` : `${downloaded} MiB`;
  transfer.hidden = false;
};

window.mqdhStartupError = (detail) => {
  title.textContent = 'MQDH 启动失败';
  window.mqdhStage('请检查网络或本地安装后重试。');
  document.querySelector('#detail').textContent = detail;
  failure.hidden = false;
};

document.querySelector('#retry').addEventListener('click', () => window.location.reload());
