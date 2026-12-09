'use strict';

const api = window.desktopUpdates;

const elements = {
  appVersion: document.getElementById('appVersion'),
  currentApp: document.getElementById('currentApp'),
  latestApp: document.getElementById('latestApp'),
  appResult: document.getElementById('appResult'),
  checkApp: document.getElementById('checkApp'),
  downloadApp: document.getElementById('downloadApp'),
  skipApp: document.getElementById('skipApp'),
  currentAdapter: document.getElementById('currentAdapter'),
  latestAdapter: document.getElementById('latestAdapter'),
  adapterResult: document.getElementById('adapterResult'),
  checkAdapter: document.getElementById('checkAdapter'),
  installAdapter: document.getElementById('installAdapter'),
  skipAdapter: document.getElementById('skipAdapter'),
  autoCheckApp: document.getElementById('autoCheckApp'),
  autoCheckAdapter: document.getElementById('autoCheckAdapter'),
  openRelease: document.getElementById('openRelease'),
};

let appUpdate = null;
let adapterUpdate = null;

function setResult(node, text, tone = '') {
  node.textContent = text;
  node.className = `result${tone ? ` ${tone}` : ''}`;
}

function setBusy(button, busy, label) {
  if (!button.dataset.label) button.dataset.label = button.textContent;
  button.disabled = busy;
  button.textContent = busy ? label : button.dataset.label;
}

async function loadPage() {
  const [version, settings, adapter] = await Promise.all([
    api.getVersion(),
    api.getSettings(),
    api.currentAdapter(),
  ]);
  elements.appVersion.textContent = version;
  elements.currentApp.textContent = version;
  elements.autoCheckApp.checked = settings.autoCheckApp !== false;
  elements.autoCheckAdapter.checked = settings.autoCheckAdapter !== false;
  elements.currentAdapter.textContent = adapter.adapterVersion || '基础适配';
}

async function checkApp() {
  setBusy(elements.checkApp, true, '正在检查…');
  elements.downloadApp.hidden = true;
  elements.skipApp.hidden = true;
  try {
    appUpdate = await api.checkApp();
    elements.latestApp.textContent = appUpdate.latestVersion;
    if (appUpdate.available) {
      setResult(elements.appResult, `发现新版本 v${appUpdate.latestVersion}。是否安装由你决定。`, 'warning');
      elements.downloadApp.hidden = false;
      elements.skipApp.hidden = false;
    } else {
      setResult(elements.appResult, '当前已经是最新版本。', 'success');
    }
  } catch (error) {
    setResult(elements.appResult, `检查失败：${error.message || error}`, 'warning');
  } finally {
    setBusy(elements.checkApp, false);
  }
}

async function downloadApp() {
  if (!appUpdate || !appUpdate.available) return;
  setBusy(elements.downloadApp, true, '正在处理…');
  try {
    const result = await api.downloadApp(appUpdate);
    if (result?.ok) setResult(elements.appResult, '安装包已下载并通过安全校验。', 'success');
    else setResult(elements.appResult, '已取消，没有安装任何内容。');
  } catch (error) {
    setResult(elements.appResult, `下载失败：${error.message || error}`, 'warning');
  } finally {
    setBusy(elements.downloadApp, false);
  }
}

async function checkAdapter() {
  setBusy(elements.checkAdapter, true, '正在检查…');
  elements.installAdapter.hidden = true;
  elements.skipAdapter.hidden = true;
  try {
    adapterUpdate = await api.checkAdapter();
    elements.latestAdapter.textContent = adapterUpdate.latestVersion;
    elements.currentAdapter.textContent = adapterUpdate.currentVersion;
    if (adapterUpdate.changed) {
      setResult(
        elements.adapterResult,
        adapterUpdate.notes || `页面适配 ${adapterUpdate.latestVersion} 可用。`,
        'warning',
      );
      elements.installAdapter.hidden = false;
      elements.skipAdapter.hidden = false;
    } else {
      setResult(elements.adapterResult, '学习通适配规则已是最新版本。', 'success');
    }
  } catch (error) {
    setResult(elements.adapterResult, `检查失败：${error.message || error}`, 'warning');
  } finally {
    setBusy(elements.checkAdapter, false);
  }
}

async function installAdapter() {
  if (!adapterUpdate?.changed) return;
  setBusy(elements.installAdapter, true, '正在更新…');
  try {
    const installed = await api.installAdapter(adapterUpdate.adapter);
    elements.currentAdapter.textContent = installed.adapterVersion;
    elements.installAdapter.hidden = true;
    setResult(elements.adapterResult, '适配规则已更新，当前学习通页面已刷新。', 'success');
  } catch (error) {
    setResult(elements.adapterResult, `更新失败：${error.message || error}`, 'warning');
  } finally {
    setBusy(elements.installAdapter, false);
  }
}

async function savePreferences() {
  await api.setSettings({
    autoCheckApp: elements.autoCheckApp.checked,
    autoCheckAdapter: elements.autoCheckAdapter.checked,
  });
}

async function skipAppVersion() {
  if (!appUpdate?.latestVersion) return;
  await api.setSettings({ skippedAppVersion: appUpdate.latestVersion });
  elements.downloadApp.hidden = true;
  elements.skipApp.hidden = true;
  setResult(elements.appResult, `已跳过 v${appUpdate.latestVersion}；你仍可随时在这里手动检查。`);
}

async function skipAdapterVersion() {
  if (!adapterUpdate?.latestVersion) return;
  await api.setSettings({ skippedAdapterVersion: adapterUpdate.latestVersion });
  elements.installAdapter.hidden = true;
  elements.skipAdapter.hidden = true;
  setResult(elements.adapterResult, `已跳过这个适配版本；你仍可随时在这里手动检查。`);
}

elements.checkApp.addEventListener('click', checkApp);
elements.downloadApp.addEventListener('click', downloadApp);
elements.skipApp.addEventListener('click', skipAppVersion);
elements.checkAdapter.addEventListener('click', checkAdapter);
elements.installAdapter.addEventListener('click', installAdapter);
elements.skipAdapter.addEventListener('click', skipAdapterVersion);
elements.autoCheckApp.addEventListener('change', savePreferences);
elements.autoCheckAdapter.addEventListener('change', savePreferences);
elements.openRelease.addEventListener('click', () => {
  api.openExternal('https://github.com/qiqidev1/chaoxing-study-assistant/releases/latest');
});

loadPage().catch((error) => {
  setResult(elements.appResult, `读取版本信息失败：${error.message || error}`, 'warning');
});
