'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  app,
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  session,
  shell,
} = require('electron');

const APP_NAME = '学习通助手';
const APP_VERSION = app.getVersion();
const HOME_URL = 'https://i.chaoxing.com/base';
const UPDATE_MANIFEST_URL = 'https://raw.githubusercontent.com/qiqidev1/chaoxing-study-assistant/main/updates/app.json';
const ADAPTER_MANIFEST_URL = 'https://raw.githubusercontent.com/qiqidev1/chaoxing-study-assistant/main/updates/chaoxing-adapter.json';
const PROJECT_URL = 'https://github.com/qiqidev1/chaoxing-study-assistant';
const RELEASE_URL = `${PROJECT_URL}/releases/latest`;
const MAX_MANIFEST_BYTES = 256 * 1024;
const MAX_ADAPTER_BYTES = 128 * 1024;
const ALLOWED_DOWNLOAD_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);
// 学习通网页对客户端 UA 很敏感：Electron 默认 UA 里带 "Electron/xx"、
// "chaoxing-study-assistant" 之类字样，前端会判定为不受支持的浏览器，
// 章节页/播放器只渲染出空容器——用户看到的就是"一打开课程章节就黑屏"。
// 这里统一伪装成 Windows 上的正式 Chrome，覆盖所有子 frame。
const CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

let mainWindow = null;
let updateWindow = null;
let tray = null;
let extensionInfo = null;
let quitting = false;
let startupUpdateCheckInFlight = false;

function userDataFile(name) {
  return path.join(app.getPath('userData'), name);
}

function logsDir() {
  const dir = userDataFile('logs');
  try { fs.mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }
  return dir;
}

// 主进程日志：崩溃、加载失败、白屏都写文件，方便用户直接发过来排查。
function logMain(message) {
  const line = `[${new Date().toISOString()}] ${String(message)}\n`;
  try { fs.appendFileSync(path.join(logsDir(), 'main.log'), line); } catch { /* ignore */ }
}

function gpuFallbackFlagFile() {
  return userDataFile('gpu-software-rendering');
}

function openLogDir() {
  return shell.openPath(logsDir());
}


// 强制改用软件渲染重启：GPU 驱动异常时章节页/播放器会反复黑屏，
// 写标记文件后重启，下次启动就不初始化硬件加速。
async function enableSoftwareRendering() {
  try { fs.writeFileSync(gpuFallbackFlagFile(), new Date().toISOString()); } catch { /* ignore */ }
  const answer = await dialog.showMessageBox(mainWindow || undefined, {
    type: 'question',
    title: '兼容渲染模式',
    message: '下次启动将使用软件渲染',
    detail: '已经写好标记。如果重启后课程视频恢复正常，可以继续这样使用；'
      + `想恢复硬件加速就删掉这个文件：\n${gpuFallbackFlagFile()}`,
    buttons: ['立即重启', '稍后手动重启'],
    defaultId: 0,
    cancelId: 1,
  });
  if (answer.response === 0) {
    app.relaunch();
    app.exit(0);
  }
}

function bundledFile(...parts) {
  return path.join(app.getAppPath(), ...parts);
}

function defaultSettings() {
  return {
    autoCheckApp: true,
    autoCheckAdapter: true,
    skippedAppVersion: '',
    skippedAdapterVersion: '',
  };
}

function readJsonSync(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function readSettings() {
  const raw = readJsonSync(userDataFile('settings.json'), {});
  return {
    ...defaultSettings(),
    ...(raw && typeof raw === 'object' ? raw : {}),
  };
}

async function writeSettings(patch) {
  const next = {
    ...readSettings(),
    ...(patch && typeof patch === 'object' ? patch : {}),
  };
  await fsp.mkdir(app.getPath('userData'), { recursive: true });
  await fsp.writeFile(userDataFile('settings.json'), JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function validVersion(value) {
  return /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(String(value || ''));
}

function compareVersion(a, b) {
  const left = String(a || '').split(/[.+-]/).slice(0, 3).map(Number);
  const right = String(b || '').split(/[.+-]/).slice(0, 3).map(Number);
  for (let index = 0; index < 3; index += 1) {
    const delta = (left[index] || 0) - (right[index] || 0);
    if (delta) return delta;
  }
  return 0;
}

function safeHttpsUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'https:';
  } catch {
    return false;
  }
}

function allowedDownloadUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'https:' && ALLOWED_DOWNLOAD_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

async function fetchText(url, limit) {
  const response = await fetch(url, {
    headers: {
      Accept: 'application/json, text/plain;q=0.9',
      'User-Agent': `${APP_NAME}/${APP_VERSION}`,
    },
    cache: 'no-store',
  });
  if (!response.ok) throw new Error(`更新服务器返回 HTTP ${response.status}`);
  const length = Number(response.headers.get('content-length') || 0);
  if (length > limit) throw new Error('更新文件超过安全大小限制');
  const body = await response.text();
  if (Buffer.byteLength(body, 'utf8') > limit) throw new Error('更新文件超过安全大小限制');
  return body;
}

async function checkAppUpdate(force = false) {
  const text = await fetchText(UPDATE_MANIFEST_URL, MAX_MANIFEST_BYTES);
  const manifest = JSON.parse(text);
  if (!manifest || manifest.schema !== 1 || !validVersion(manifest.version)) {
    throw new Error('应用更新清单格式不正确');
  }
  const available = compareVersion(manifest.version, APP_VERSION) > 0;
  return {
    currentVersion: APP_VERSION,
    latestVersion: manifest.version,
    available,
    checkedAt: Date.now(),
    force: Boolean(force),
    notes: String(manifest.notes || '').slice(0, 5000),
    releaseUrl: safeHttpsUrl(manifest.releaseUrl) ? manifest.releaseUrl : RELEASE_URL,
    setupUrl: allowedDownloadUrl(manifest.setupUrl) ? manifest.setupUrl : '',
    sha256: /^[a-f0-9]{64}$/i.test(String(manifest.sha256 || '')) ? manifest.sha256 : '',
  };
}

function selectorList(value, maxItems = 40) {
  if (!Array.isArray(value)) return null;
  const list = value
    .map((item) => String(item || '').trim())
    .filter((item) => item && item.length <= 220 && !/[<>]/.test(item));
  if (!list.length || list.length > maxItems) return null;
  return [...new Set(list)];
}

function normalizeAdapter(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('适配规则不是对象');
  if (raw.schema !== 1) throw new Error('适配规则版本不受支持');
  const adapterVersion = String(raw.adapterVersion || '').trim();
  if (!adapterVersion || adapterVersion.length > 40) throw new Error('适配规则缺少有效版本号');
  const selectors = raw.selectors && typeof raw.selectors === 'object' ? raw.selectors : {};
  const normalized = {};
  const required = ['questionContainers', 'optionNodes', 'taskCards', 'chapterItems', 'nextButtons', 'media'];
  for (const key of required) {
    const list = selectorList(selectors[key]);
    if (!list) throw new Error(`适配规则缺少有效的 ${key}`);
    normalized[key] = list;
  }
  return {
    schema: 1,
    adapterVersion,
    updatedAt: String(raw.updatedAt || '').slice(0, 40),
    notes: String(raw.notes || '').slice(0, 1200),
    selectors: normalized,
  };
}

function loadBundledAdapter() {
  const raw = readJsonSync(bundledFile('updates', 'chaoxing-adapter.json'), null);
  return normalizeAdapter(raw);
}

function loadAdapter() {
  try {
    const raw = readJsonSync(userDataFile('chaoxing-adapter.json'), null);
    return raw ? normalizeAdapter(raw) : loadBundledAdapter();
  } catch {
    try {
      return loadBundledAdapter();
    } catch {
      return {
        schema: 1,
        adapterVersion: '8.0.0-base',
        updatedAt: '',
        notes: '',
        selectors: {
          questionContainers: ['.questionLi', '.TiMu', '.queBox', '.question-item', '[data-questionid]'],
          optionNodes: ['input[type=radio]', 'input[type=checkbox]', '.answerBg'],
          taskCards: ['.ans-attach-ct'],
          chapterItems: ['.chapter_item', '.catalog_item'],
          nextButtons: ['#prevNextFocusNext', '.prev_next.next', '#next'],
          media: ['video', 'audio'],
        },
      };
    }
  }
}

async function checkAdapterUpdate(force = false) {
  const text = await fetchText(ADAPTER_MANIFEST_URL, MAX_ADAPTER_BYTES);
  const remote = normalizeAdapter(JSON.parse(text));
  const current = loadAdapter();
  const changed = !current.adapterVersion || current.adapterVersion !== remote.adapterVersion;
  return {
    ok: true,
    currentVersion: current.adapterVersion || '未安装',
    latestVersion: remote.adapterVersion || '未知',
    changed,
    force: Boolean(force),
    checkedAt: Date.now(),
    notes: remote.notes,
    updatedAt: remote.updatedAt,
    adapter: changed ? remote : current,
  };
}

async function installAdapter(adapter) {
  const normalized = normalizeAdapter(adapter);
  await fsp.mkdir(app.getPath('userData'), { recursive: true });
  await fsp.writeFile(userDataFile('chaoxing-adapter.json'), JSON.stringify(normalized, null, 2), 'utf8');
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.reload();
  return normalized;
}

async function downloadAppUpdate(info) {
  if (!info || !info.setupUrl) throw new Error('这个版本没有提供可直接下载的安装包');
  if (!/^[a-f0-9]{64}$/i.test(String(info.sha256 || ''))) {
    throw new Error('这个版本缺少 SHA-256 校验值，已停止下载');
  }
  if (!allowedDownloadUrl(info.setupUrl)) {
    throw new Error('安装包地址不是允许的 GitHub HTTPS 域名');
  }
  const response = await fetch(info.setupUrl, {
    headers: { 'User-Agent': `${APP_NAME}/${APP_VERSION}` },
    redirect: 'follow',
  });
  if (!response.ok) throw new Error(`下载失败：HTTP ${response.status}`);
  if (!allowedDownloadUrl(response.url)) {
    throw new Error('安装包下载被重定向到不受信任的域名，已停止');
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > 350 * 1024 * 1024) throw new Error('安装包超过安全大小限制');
  const sha256 = String(info.sha256).toLowerCase();
  const actual = crypto.createHash('sha256').update(buffer).digest('hex');
  if (actual !== sha256) throw new Error('安装包 SHA-256 校验失败，已停止运行');
  const file = path.join(app.getPath('temp'), `chaoxing-study-assistant-${info.latestVersion}-setup.exe`);
  await fsp.writeFile(file, buffer);
  return { ok: true, file, sha256: actual, bytes: buffer.length };
}

function createUpdateWindow() {
  if (updateWindow && !updateWindow.isDestroyed()) {
    updateWindow.show();
    updateWindow.focus();
    return updateWindow;
  }
  updateWindow = new BrowserWindow({
    width: 760,
    height: 700,
    minWidth: 680,
    minHeight: 600,
    title: `${APP_NAME} · 更新中心`,
    backgroundColor: '#eef3f8',
    icon: nativeImage.createFromPath(bundledFile('assets', 'icon.png')),
    webPreferences: {
      preload: path.join(__dirname, 'preload-updater.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  updateWindow.setMenuBarVisibility(false);
  updateWindow.loadFile(bundledFile('renderer', 'updater.html'));
  updateWindow.on('closed', () => {
    updateWindow = null;
  });
  return updateWindow;
}

function createApplicationMenu() {
  const template = [
    {
      label: APP_NAME,
      submenu: [
        { label: '返回学习通首页', accelerator: 'Alt+Home', click: () => navigateHome() },
        { label: '重新加载当前页', accelerator: 'CmdOrCtrl+R', click: () => mainWindow?.webContents.reload() },
        { label: '强制重新加载（忽略缓存）', accelerator: 'CmdOrCtrl+Shift+R', click: () => mainWindow?.webContents.reloadIgnoringCache() },
        { type: 'separator' },
        { label: '更新中心', accelerator: 'CmdOrCtrl+Shift+U', click: createUpdateWindow },
        { label: '检查应用更新', click: () => runAppUpdateCheck(true) },
        { label: '检查学习通适配', click: () => runAdapterUpdateCheck(true) },
        { type: 'separator' },
        { label: `版本 ${APP_VERSION}`, enabled: false },
        { type: 'separator' },
        { label: '以软件渲染重启（视频/章节黑屏时用）', click: enableSoftwareRendering },
        { label: '打开日志目录', click: openLogDir },
        { type: 'separator' },
        { label: '退出', accelerator: 'Alt+F4', role: 'quit' },
      ],
    },
    {
      // 编辑菜单不是装饰：Electron 只有在应用菜单里存在这些 role 时，
      // 才会把系统级 剪切/复制/粘贴 命令正确派发到当前焦点的输入框
      // （包括学习通页面里动态创建、被重设 user-select 的富文本框）。
      label: '编辑',
      submenu: [
        { label: '撤销', role: 'undo' },
        { label: '重做', role: 'redo' },
        { type: 'separator' },
        { label: '剪切', accelerator: 'CmdOrCtrl+X', click: () => cutActiveSelection(null) },
        { label: '复制', accelerator: 'CmdOrCtrl+C', click: () => copyActiveSelection(null) },
        { label: '粘贴', accelerator: 'CmdOrCtrl+V', click: () => pasteActive(null) },
        { label: '粘贴并匹配样式', role: 'pasteAndMatchStyle' },
        { label: '全选', accelerator: 'CmdOrCtrl+A', click: () => selectAllInActive(null) },
      ],
    },
    {
      label: '页面',
      submenu: [
        { label: '后退', accelerator: 'Alt+Left', click: () => mainWindow?.webContents.goBack() },
        { label: '前进', accelerator: 'Alt+Right', click: () => mainWindow?.webContents.goForward() },
        { label: '放大', role: 'zoomIn' },
        { label: '缩小', role: 'zoomOut' },
        { label: '实际大小', role: 'resetZoom' },
      ],
    },
    {
      label: '帮助',
      submenu: [
        { label: '项目主页', click: () => shell.openExternal(PROJECT_URL) },
        { label: '版本发布页', click: () => shell.openExternal(RELEASE_URL) },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createTray() {
  const iconPath = bundledFile('assets', 'icon.png');
  const image = nativeImage.createFromPath(iconPath);
  if (image.isEmpty()) return;
  tray = new Tray(image.resize({ width: 20, height: 20 }));
  tray.setToolTip(`${APP_NAME} ${APP_VERSION}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开助手', click: showMainWindow },
    { label: '更新中心', click: createUpdateWindow },
    { type: 'separator' },
    { label: '退出', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('double-click', showMainWindow);
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function navigateHome() {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.loadURL(HOME_URL);
}

function isChaoxingUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'https:' && (
      url.hostname === 'chaoxing.com'
      || url.hostname.endsWith('.chaoxing.com')
      || url.hostname === 'chaoxing.cn'
      || url.hostname.endsWith('.chaoxing.cn')
    );
  } catch {
    return false;
  }
}

async function createMainWindow() {
  await ensureExtensionLoaded();

  mainWindow = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 900,
    minHeight: 620,
    center: true,
    show: false,
    title: `${APP_NAME} v${APP_VERSION}`,
    // 底色必须是白色：学习通很多页面 body 背景是透明的，
    // 窗口底色会直接透出来，用深色会让空页面看起来像黑屏。
    backgroundColor: '#ffffff',
    icon: nativeImage.createFromPath(bundledFile('assets', 'icon.png')),
    webPreferences: {
      preload: path.join(__dirname, 'preload-course.cjs'),
      partition: 'persist:chaoxing',
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: true,
      sandbox: false,
      webviewTag: false,
      spellcheck: true,
      backgroundThrottling: false,
    },
  });

  // ready-to-show 有可能永远不触发（渲染进程卡死/GPU 进程崩溃），
  // 只靠它会让窗口一直藏在托盘里，用户以为"打不开"。加 8 秒兜底。
  const showFallbackTimer = setTimeout(() => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      logMain('ready-to-show 超时，强制显示窗口');
      mainWindow.show();
    }
  }, 8000);
  mainWindow.once('ready-to-show', () => {
    clearTimeout(showFallbackTimer);
    mainWindow.show();
  });
  mainWindow.on('close', (event) => {
    if (!quitting && tray) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isChaoxingUrl(url)) {
      setImmediate(() => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.loadURL(url).catch(() => {});
      });
      return { action: 'deny' };
    }
    // 不创建第二层浏览器窗口。外部内容只在用户主动点击菜单时交给系统浏览器。
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (isChaoxingUrl(url)) return;
    event.preventDefault();
    if (safeHttpsUrl(url)) shell.openExternal(url);
  });

  installEditingSupport(mainWindow.webContents);
  installLoadRecovery(mainWindow);

  try {
    await mainWindow.loadURL(HOME_URL);
  } catch (error) {
    logMain(`首页加载失败: ${error && error.message ? error.message : error}`);
    showLoadErrorPage(mainWindow.webContents, HOME_URL, '首页没能加载出来', String(error && error.message ? error.message : error));
  }
}

// ---------------------------------------------------------------------------
// 复制粘贴支持
// ---------------------------------------------------------------------------
// 页面级限制（user-select:none / oncopy 拦截 / 富文本编辑器）无法从主进程
// "绕过"，但 Electron 侧有三个真实缺口，全部补齐：
//   1) 没有 context-menu 监听 -> 右键根本没有菜单；
//   2) 应用菜单缺少编辑 role -> 系统级粘贴命令派发不完整；
//   3) 页面内 document.execCommand 失败时没有兜底通道。
// 第 3 点由页面脚本负责（content.js 的重试逻辑），这里补 1 和 2。
//
// 还有第 4 点：宿主脚本的面板 / 速填框都挂在 #ds-study-assistant-host 的
// shadow root 里。Chromium 的键盘编辑命令（复制 / 剪切 / 全选）只认 document
// 级焦点与选区，shadow 内聚焦时 document.activeElement 是那个 0x0 的 host，
// 于是系统 Ctrl+C 静默失效（粘贴不受影响，因为它不走选区）。
// 所以这三种命令由主进程读出真实选区再写系统剪贴板，原生命令只做兜底。
const ACTIVE_SELECTION_JS = `(() => {
  try {
    const ae = document.activeElement;
    if (ae && (ae.tagName === 'IFRAME' || ae.tagName === 'FRAME')) { return { text: '', kind: 'iframe' }; }
    const sr = ae && ae.shadowRoot;
    const inner = sr && (sr.activeElement || sr.querySelector('input:focus, textarea:focus, [contenteditable="true"]:focus'));
    const el = inner || ae;
    if (el) {
      if (typeof el.value === 'string' && typeof el.selectionStart === 'number'
        && typeof el.selectionEnd === 'number' && el.selectionEnd > el.selectionStart) {
        return { text: el.value.slice(el.selectionStart, el.selectionEnd), kind: 'input' };
      }
      if (el.isContentEditable) {
        const s = window.getSelection();
        const t = s ? String(s) : '';
        if (t) return { text: t, kind: 'rich' };
      }
    }
    const sel = window.getSelection();
    const t = sel ? String(sel) : '';
    return { text: t, kind: t ? 'selection' : 'none' };
  } catch (e) {
    return { text: '', kind: 'error' };
  }
})()`;

const DELETE_ACTIVE_SELECTION_JS = `(() => {
  try {
    const ae = document.activeElement;
    if (ae && (ae.tagName === 'IFRAME' || ae.tagName === 'FRAME')) { return false; }
    const sr = ae && ae.shadowRoot;
    const inner = sr && (sr.activeElement || sr.querySelector('input:focus, textarea:focus, [contenteditable="true"]:focus'));
    const el = inner || ae;
    if (el && typeof el.value === 'string' && typeof el.selectionStart === 'number'
      && typeof el.selectionEnd === 'number' && el.selectionEnd > el.selectionStart) {
      const s = el.selectionStart;
      const e = el.selectionEnd;
      el.setRangeText('', s, e, 'end');
      try { el.dispatchEvent(new Event('input', { bubbles: true })); } catch (err) {}
      try { el.dispatchEvent(new Event('change', { bubbles: true })); } catch (err) {}
      return true;
    }
    return false;
  } catch (e) {
    return false;
  }
})()`;

const SELECT_ALL_ACTIVE_JS = `(() => {
  try {
    const ae = document.activeElement;
    if (ae && (ae.tagName === 'IFRAME' || ae.tagName === 'FRAME')) { return false; }
    const sr = ae && ae.shadowRoot;
    const inner = sr && (sr.activeElement || sr.querySelector('input:focus, textarea:focus, [contenteditable="true"]:focus'));
    const el = inner || ae;
    if (el && typeof el.value === 'string' && el.setSelectionRange) {
      el.setSelectionRange(0, el.value.length);
      return true;
    }
    if (el && el.isContentEditable) {
      const range = document.createRange();
      range.selectNodeContents(el);
      const sel = window.getSelection();
      if (sel) { sel.removeAllRanges(); sel.addRange(range); }
      return true;
    }
    try { if (document.execCommand) { document.execCommand('selectAll'); return true; } } catch (err) {}
    return false;
  } catch (e) {
    try { document.execCommand && document.execCommand('selectAll'); } catch (err) {}
    return true;
  }
})()`;

function activeWebContents() {
  const focused = BrowserWindow.getFocusedWindow();
  const win = focused && !focused.isDestroyed() ? focused : mainWindow;
  if (!win || win.isDestroyed()) return null;
  const contents = win.webContents;
  return contents && !contents.isDestroyed() ? contents : null;
}

function frameCandidates(contents) {
  const list = [];
  try {
    const root = contents.mainFrame;
    if (!root) return list;
    list.push(root);
    let subs = [];
    try {
      if (Array.isArray(root.framesInSubtree)) subs = root.framesInSubtree;
      else if (Array.isArray(root.frames)) subs = root.frames;
    } catch { subs = []; }
    for (const frame of subs) {
      if (frame && frame !== root) list.push(frame);
    }
  } catch { /* ignore */ }
  return list;
}

async function evalInFrames(contents, code, accept) {
  const frames = frameCandidates(contents);
  let focused = null;
  try {
    focused = contents.focusedFrame;
  } catch {}
  const ordered =
    focused && frames.indexOf(focused) >= 0
      ? [focused].concat(frames.filter((f) => f !== focused))
      : frames;
  for (const frame of ordered) {
    let out = null;
    try { out = await frame.executeJavaScript(code, true); } catch { continue; }
    if (accept ? accept(out) : (out !== undefined && out !== null && out !== false)) return out;
  }
  return null;
}

function selectionHasText(out) {
  return Boolean(out && typeof out.text === 'string' && out.text);
}

async function pickSelection(contents, target) {
  // 优先「输入控件内的选区」：搜索框 / 答题框 / shadow 内的 API Key 输入框都属于这一档。
  // 页面里残留的 window.getSelection() 整页高亮不能抢在它前面，否则 Ctrl+C 复制出整页。
  const prefer = await evalInFrames(target, ACTIVE_SELECTION_JS, (o) => {
    return Boolean(o && typeof o.text === 'string' && o.text && (o.kind === 'input' || o.kind === 'rich'));
  });
  if (prefer && prefer.text) return prefer;
  return await evalInFrames(target, ACTIVE_SELECTION_JS, selectionHasText);
}

async function copyActiveSelection(contents) {
  const target = contents || activeWebContents();
  if (!target) return;
  let info = null;
  try { info = await pickSelection(contents, target); } catch { info = null; }
  const text = info && typeof info.text === 'string' ? info.text : '';
  if (text) {
    try { clipboard.writeText(text); return; } catch { /* fall through */ }
  }
  try { target.copy(); } catch { /* ignore */ }
}

async function cutActiveSelection(contents) {
  const target = contents || activeWebContents();
  if (!target) return;
  let info = null;
  try { info = await pickSelection(contents, target); } catch { info = null; }
  const text = info && typeof info.text === 'string' ? info.text : '';
  if (text) {
    try { clipboard.writeText(text); } catch { /* ignore */ }
    let removed = false;
    try { removed = await evalInFrames(target, DELETE_ACTIVE_SELECTION_JS, (v) => v === true); } catch { removed = false; }
    if (removed) return;
  }
  try { target.cut(); } catch { /* ignore */ }
}

async function selectAllInActive(contents) {
  const target = contents || activeWebContents();
  if (!target) return;
  let done = null;
  try { done = await evalInFrames(target, SELECT_ALL_ACTIVE_JS, (v) => v === true); } catch { done = null; }
  if (done === true) return;
  try { target.selectAll(); } catch { /* ignore */ }
}

function pasteActive(contents) {
  const target = contents || activeWebContents();
  if (!target) return;
  let text = '';
  try { text = clipboard.readText(); } catch { text = ''; }
  if (text) {
    try { target.insertText(text); return; } catch { /* fall through */ }
  }
  try { target.paste(); } catch { /* ignore */ }
}

function installEditingSupport(contents) {
  // 捕获阶段接管 Ctrl+C / Ctrl+X / Ctrl+A。
  // shadow DOM 内输入框聚焦时，document.activeElement 是 shadow host（不可编辑的 div），
  // renderer 的复制命令找不到选区，会把 Ctrl+C 静默消费掉，事件到不了菜单 accelerator。
  // 先 preventDefault，再走主进程实现（executeJavaScript 里能读到 shadowRoot.activeElement）。
  // Ctrl+V 不接管：renderer 不会消费它，菜单 accelerator 已经工作正常。
  contents.on('before-input-event', (event, input) => {
    try {
      if (!input || String(input.type || '') !== 'keyDown') return;
      if (input.isAutoRepeat) return;
      if (!(input.control || input.meta) || input.alt || input.shift) return;
      const key = String(input.key || '').toLowerCase();
      if (key !== 'c' && key !== 'x' && key !== 'a') return;
      event.preventDefault();
      if (key === 'c') copyActiveSelection(contents);
      else if (key === 'x') cutActiveSelection(contents);
      else selectAllInActive(contents);
    } catch (error) {
      logMain(`按键接管失败: ${error && error.message ? error.message : error}`);
    }
  });
  contents.on('context-menu', (_event, params) => {
    const flags = params.editFlags || {};
    const win = BrowserWindow.fromWebContents(contents) || mainWindow;
    const items = [];
    if (params.isEditable) {
      items.push({ label: '撤销', role: 'undo', enabled: Boolean(flags.canUndo) });
      items.push({ label: '重做', role: 'redo', enabled: Boolean(flags.canRedo) });
      items.push({ type: 'separator' });
      items.push({ label: '剪切', click: () => cutActiveSelection(contents) });
      items.push({ label: '复制', click: () => copyActiveSelection(contents) });
      items.push({ label: '粘贴', click: () => pasteActive(contents) });
      items.push({ label: '粘贴并匹配样式', role: 'pasteAndMatchStyle' });
      items.push({ label: '全选', click: () => selectAllInActive(contents) });
    } else if (String(params.selectionText || '').trim()) {
      items.push({ label: '复制', click: () => copyActiveSelection(contents) });
      items.push({ label: '全选', click: () => selectAllInActive(contents) });
    }
    if (!items.length) return;
    items.push({ type: 'separator' });
    items.push({
      label: '复制页面地址',
      click: () => {
        try { clipboard.writeText(params.pageURL || contents.getURL()); } catch { /* ignore */ }
      },
    });
    if (contents.isDevToolsOpened && !contents.isDevToolsOpened()) {
      items.push({
        label: '检查此元素',
        click: () => contents.inspectElement(params.x, params.y),
      });
    }
    try {
      Menu.buildFromTemplate(items).popup({ window: win || undefined });
    } catch (error) {
      logMain(`右键菜单弹出失败: ${error && error.message ? error.message : error}`);
    }
  });
}

// ---------------------------------------------------------------------------
// 加载失败 / 白屏自愈
// ---------------------------------------------------------------------------
const ERROR_BACKGROUND = '#0f1724';
function showLoadErrorPage(contents, url, reason, detail) {
  if (!contents || contents.isDestroyed()) return;
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>页面没有加载出来</title>
<style>
  :root { color-scheme: dark; }
  body { margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center;
    background:${ERROR_BACKGROUND}; color:#e2e8f0;
    font-family:"Microsoft YaHei","PingFang SC",system-ui,sans-serif; }
  .card { max-width:560px; padding:32px 36px; border-radius:16px; background:#16223a;
    border:1px solid #253550; box-shadow:0 18px 48px rgba(0,0,0,.45); }
  h1 { font-size:18px; margin:0 0 10px; font-weight:600; }
  p { margin:0 0 8px; font-size:13px; line-height:1.7; color:#a9b8d0; word-break:break-all; }
  code { background:#0d1626; padding:2px 6px; border-radius:6px; color:#7dd3fc; }
  .actions { margin-top:20px; display:flex; gap:10px; flex-wrap:wrap; }
  button { cursor:pointer; border:0; border-radius:9px; padding:9px 18px; font-size:13px;
    background:#2563eb; color:#fff; }
  button.ghost { background:#1e293b; color:#cbd5e1; }
</style></head><body><div class="card">
  <h1>${escapeHtmlText(reason || '页面没有加载出来')}</h1>
  <p>目标地址：<code>${escapeHtmlText(url || '')}</code></p>
  <p>错误信息：${escapeHtmlText(detail || '未知错误')}</p>
  <p>常见原因：网络断开、登录状态失效、代理或防火墙拦截、显卡驱动异常。</p>
  <div class="actions">
    <button onclick="location.replace(${JSON.stringify(String(url || ''))})">重新加载</button>
    <button class="ghost" onclick="location.replace('https://i.chaoxing.com/base')">回到首页</button>
  </div>
</div></body></html>`;
  contents.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(() => {});
}

function escapeHtmlText(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function installLoadRecovery(win) {
  const { webContents } = win;
  let lastMainUrl = HOME_URL;

  webContents.on('did-start-navigation', (event, url, _isInPlace, isMainFrame) => {
    if (isMainFrame) lastMainUrl = url;
  });

  // 只对主 frame 的失败弹错误页；子 frame（课程内容 iframe）失败会自己重试，
  // 强行替换主页面反而会打断学习通自己的加载流程。
  webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame) return;
    // -3 是 ERR_ABORTED，正常导航取消，不是错误。
    if (errorCode === -3) return;
    logMain(`页面加载失败 code=${errorCode} desc=${errorDescription} url=${validatedURL}`);
    showLoadErrorPage(webContents, validatedURL || lastMainUrl, '页面加载失败', `${errorDescription}（${errorCode}）`);
  });

  webContents.on('render-process-gone', (_event, details) => {
    logMain(`渲染进程退出 reason=${details && details.reason} exitCode=${details && details.exitCode}`);
    if (details && details.reason === 'clean-exit') return;
    showLoadErrorPage(webContents, lastMainUrl, '页面进程意外退出', `渲染进程被系统结束（${details && details.reason}）`);
  });

  // 白屏探测：加载完成但页面几乎是空的，就把证据写进日志，方便定位
  // 是"学习通拒绝渲染"还是"网络拿到了空响应"。
  webContents.on('did-finish-load', () => {
    const probe = `(() => {
      const body = document.body;
      const text = body ? String(body.innerText || '').replace(/\\s+/g, '') : '';
      return {
        url: location.href,
        title: document.title || '',
        textLength: text.length,
        childCount: body ? body.children.length : 0,
        frames: window.frames ? window.frames.length : 0,
        bg: (() => { try { return getComputedStyle(document.body).backgroundColor; } catch { return ''; } })(),
        videos: (() => {
          try {
            let v = document.querySelectorAll('video').length;
            document.querySelectorAll('iframe').forEach((f) => {
              try { v += f.contentDocument ? f.contentDocument.querySelectorAll('video').length : 0; } catch { /* cross-origin */ }
            });
            return v;
          } catch { return 0; }
        })(),
      };
    })()`;
    webContents.executeJavaScript(probe, true).then((info) => {
      if (!info) return;
      logMain(`页面就绪 url=${info.url} title=${info.title} 文本=${info.textLength} 子节点=${info.childCount} 子frame=${info.frames} 视频=${info.videos} 背景=${info.bg}`);
      if (info.textLength < 20 && info.childCount <= 1) {
        logMain(`警告：${info.url} 渲染结果接近空白（很可能是 UA 判定或网络空响应）`);
      }
    }).catch(() => {});
  });

  // ---- 像素级黑屏自愈 -------------------------------------------------
  // 白屏探测只看 DOM 文本，抓不到"DOM 有内容但画面全黑"（GPU 进程崩溃、
  // 合成层丢失、视频硬解崩掉都会这样）。这里直接对窗口截图取四边条带亮度：
  // 正常页面四周通常是浅色边距，全黑说明渲染管线已经废了。
  // capturePage 在 GPU 崩溃后会永久挂起，所以必须套超时。
  const blackReloaded = new Set();
  const raceTimeout = (promise, ms) => Promise.race([
    promise,
    new Promise((resolve) => setTimeout(() => resolve(null), ms)),
  ]);

  async function probeBlackScreen() {
    try {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (!mainWindow.isVisible() || mainWindow.isMinimized()) return;
      if (webContents.isDestroyed() || webContents.isLoading()) return;
      const url = webContents.getURL();
      if (!url || !/^https?:/i.test(url)) return;
      if (blackReloaded.has(url)) return;

      const image = await raceTimeout(webContents.capturePage(), 4000);
      if (!image || image.isEmpty()) {
        logMain(`黑屏探测：截图超时/为空（GPU 可能已崩溃）url=${url}`);
        return;
      }
      const size = image.getSize();
      if (size.width < 200 || size.height < 200) return;
      const bmp = image.toBitmap(); // BGRA
      const band = Math.min(48, Math.floor(Math.min(size.width, size.height) / 5));
      const stepX = Math.max(1, Math.floor(size.width / 90));
      const stepY = Math.max(1, Math.floor(size.height / 90));
      let sum = 0;
      let count = 0;
      for (let y = 0; y < size.height; y += stepY) {
        for (let x = 0; x < size.width; x += stepX) {
          const insideX = x > band && x < size.width - band;
          const insideY = y > band && y < size.height - band;
          if (insideX && insideY) continue;
          const i = (y * size.width + x) * 4;
          if (i + 2 >= bmp.length) continue;
          sum += bmp[i] * 0.114 + bmp[i + 1] * 0.587 + bmp[i + 2] * 0.299;
          count += 1;
        }
      }
      if (!count) return;
      const avg = sum / count;
      if (avg < 10) {
        blackReloaded.add(url);
        logMain(`黑屏自愈：四边平均亮度 ${avg.toFixed(2)}，自动重载一次 url=${url}`);
        webContents.reloadIgnoreCache();
      } else if (avg < 24) {
        logMain(`画面偏暗：四边平均亮度 ${avg.toFixed(2)} url=${url}`);
      }
    } catch (error) {
      logMain(`黑屏探测异常：${error && error.message ? error.message : error}`);
    }
  }

  webContents.on('did-finish-load', () => {
    setTimeout(() => { probeBlackScreen(); }, 3000);
  });
}

async function ensureExtensionLoaded() {
  if (extensionInfo) return extensionInfo;
  const extensionPath = bundledFile('app');
  const chaoxingSession = session.fromPartition('persist:chaoxing');
  extensionInfo = await chaoxingSession.extensions.loadExtension(extensionPath, {
    allowFileAccess: true,
  });
  return extensionInfo;
}

function notify(title, body, onClick) {
  if (!Notification.isSupported()) return;
  const notification = new Notification({ title, body, icon: bundledFile('assets', 'icon.png') });
  if (typeof onClick === 'function') notification.on('click', onClick);
  notification.show();
}

async function runAppUpdateCheck(manual = false) {
  try {
    const result = await checkAppUpdate(manual);
    if (!result.available) {
      if (manual) await dialog.showMessageBox(mainWindow || updateWindow, {
        type: 'info',
        title: '应用更新',
        message: `当前已是最新版本 v${APP_VERSION}`,
        buttons: ['确定'],
      });
      return result;
    }
    const settings = readSettings();
    if (!manual && settings.skippedAppVersion === result.latestVersion) return result;
    notify('学习通助手有新版本', `v${result.latestVersion} 可更新，当前 v${APP_VERSION}`);
    const answer = await dialog.showMessageBox(mainWindow || updateWindow, {
      type: 'info',
      title: '发现应用更新',
      message: `学习通助手 v${result.latestVersion} 可用`,
      detail: result.notes || '更新不会自动安装，你可以选择更新或稍后处理。',
      buttons: ['打开更新中心', '稍后', '跳过这个版本'],
      defaultId: 0,
      cancelId: 1,
    });
    if (answer.response === 0) createUpdateWindow();
    if (answer.response === 2) await writeSettings({ skippedAppVersion: result.latestVersion });
    return result;
  } catch (error) {
    if (manual) await dialog.showMessageBox(mainWindow || updateWindow, {
      type: 'warning',
      title: '检查更新失败',
      message: '暂时无法连接更新服务器',
      detail: String(error?.message || error),
      buttons: ['确定'],
    });
    return { ok: false, error: String(error?.message || error) };
  }
}

async function runAdapterUpdateCheck(manual = false) {
  try {
    const result = await checkAdapterUpdate(manual);
    if (!result.changed) {
      if (manual) await dialog.showMessageBox(mainWindow || updateWindow, {
        type: 'info',
        title: '学习通适配',
        message: `当前适配规则已是最新版本 ${result.latestVersion}`,
        buttons: ['确定'],
      });
      return result;
    }
    const settings = readSettings();
    if (!manual && settings.skippedAdapterVersion === result.latestVersion) return result;
    notify('学习通页面适配有更新', `适配规则 ${result.latestVersion} 可用`);
    const answer = await dialog.showMessageBox(mainWindow || updateWindow, {
      type: 'info',
      title: '发现学习通适配更新',
      message: `页面适配规则 ${result.latestVersion} 可用`,
      detail: `${result.notes || '适配规则只包含页面元素，不包含可执行脚本。'}\n\n安装后当前页面会刷新。`,
      buttons: ['更新适配', '稍后', '跳过这个版本'],
      defaultId: 0,
      cancelId: 1,
    });
    if (answer.response === 0) {
      await installAdapter(result.adapter);
      if (manual) await dialog.showMessageBox(mainWindow || updateWindow, {
        type: 'info',
        title: '学习通适配',
        message: '适配规则已更新，当前页面已刷新',
        buttons: ['确定'],
      });
    }
    if (answer.response === 2) await writeSettings({ skippedAdapterVersion: result.latestVersion });
    return result;
  } catch (error) {
    if (manual) await dialog.showMessageBox(mainWindow || updateWindow, {
      type: 'warning',
      title: '学习通适配检查失败',
      message: '暂时无法获取新的页面适配规则',
      detail: String(error?.message || error),
      buttons: ['确定'],
    });
    return { ok: false, error: String(error?.message || error) };
  }
}

function registerIpc() {
  // content script 被页面的 keydown 拦截器挡住时走后门到这里，
  // 由 Chromium 的原生编辑命令完成复制/粘贴，页面脚本无从阻拦。
  ipcMain.on('edit:command', (event, command) => {
    const allowed = new Set(['undo', 'redo', 'cut', 'copy', 'paste', 'pasteAndMatchStyle', 'selectAll']);
    if (!allowed.has(String(command || ''))) return;
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return;
    const contents = win.webContents;
    if (!contents || contents.isDestroyed()) return;
    try {
      // 复制 / 剪切 / 全选都先走 shadow 感知的实现，原生命令只做兜底
      if (command === 'copy') { copyActiveSelection(contents); return; }
      if (command === 'cut') { cutActiveSelection(contents); return; }
      if (command === 'selectAll') { selectAllInActive(contents); return; }
      if (command === 'paste') {
        // 页面常把 paste 事件拦掉；先直读系统剪贴板再插进焦点元素，绕过页面监听
        pasteActive(contents);
        return;
      }
      if (typeof contents[command] !== 'function') return;
      contents[command]();
    } catch (error) {
      logMain(`编辑命令 ${command} 执行失败: ${error && error.message ? error.message : error}`);
    }
  });

  ipcMain.on('adapter:get-sync', (event) => {
    event.returnValue = loadAdapter();
  });
  ipcMain.handle('settings:get', () => readSettings());
  ipcMain.handle('settings:set', (_event, patch) => writeSettings(patch));
  ipcMain.handle('app:version', () => APP_VERSION);
  ipcMain.handle('app:check', () => checkAppUpdate(true));
  ipcMain.handle('app:download', (_event, info) => downloadAppUpdate(info));
  ipcMain.handle('adapter:check', () => checkAdapterUpdate(true));
  ipcMain.handle('adapter:install', (_event, adapter) => installAdapter(adapter));
  ipcMain.handle('adapter:current', () => loadAdapter());
  // cx-scan-ipc-v1：MV3 service worker 在本 Electron 版本不启动，扫描改由主进程 fetch。
  // chaoxingSession.fetch 自带 persist:chaoxing 的 Cookie，绕开页面 CORS 与 SW 生命周期。
  const CX_ORIGIN = 'https://mooc1-2.chaoxing.com';
  const cxScanSession = session.fromPartition('persist:chaoxing');

  async function cxJson(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const r = await cxScanSession.fetch(url, {
        credentials: 'include',
        cache: 'no-store',
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'Referer': CX_ORIGIN + '/',
          'Accept': 'application/json, text/javascript, */*; q=0.01',
          'X-Requested-With': 'XMLHttpRequest',
        },
      });
      const text = await r.text();
      let json = null;
      try { json = JSON.parse(text); } catch (_e) { json = null; }
      return { ok: r.ok, status: r.status, len: text.length, json, text };
    } catch (e) {
      return { ok: false, status: 0, len: 0, json: null, text: '', error: String((e && e.message) || e) };
    } finally {
      clearTimeout(timer);
    }
  }

  function cxPickClasses(json) {
    const out = [];
    const ch = json && Array.isArray(json.channelList) ? json.channelList : [];
    ch.forEach((item) => {
      const data = item && item.content && item.content.course && item.content.course.data;
      if (!Array.isArray(data)) return;
      data.forEach((c) => {
        if (!c) return;
        const id = String(c.id || '').trim();
        if (!id) return;
        const square = String(c.courseSquareUrl || '');
        const pick = (k) => {
          const m = square.match(new RegExp('[?&]' + k + '=([^&#]+)'));
          return m ? decodeURIComponent(m[1]) : '';
        };
        const rec = {
          courseId: pick('courseId') || id,
          classId: pick('classId'),
          cpi: pick('personId') || String((item && item.cpi) || ''),
          enc: pick('enc') || String(c.enc || (item && item.enc) || ''),
          name: String(c.name || '').trim(),
          teacher: String(c.teacherfactor || ''),
          image: String(c.imageurl || ''),
          square: square,
        };
        if (!rec.classId) return;
        if (out.some((x) => x.classId === rec.classId && x.courseId === rec.courseId)) return;
        out.push(rec);
      });
    });
    return out;
  }

  function cxFindList(node, depth) {
    const d = depth || 0;
    if (!node || d > 5) return null;
    if (Array.isArray(node)) {
      if (!node.length) return [];
      for (const item of node) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const hasId = ('workid' in item) || ('workId' in item) || ('id' in item) || ('examId' in item);
        const hasTitle = ('workname' in item) || ('title' in item) || ('name' in item);
        if (hasId && hasTitle) return node;
      }
      for (const item of node) {
        const hit = cxFindList(item, d + 1);
        if (hit) return hit;
      }
      return null;
    }
    if (typeof node === 'object') {
      const keys = Object.keys(node);
      for (const k of keys) {
        const hit = cxFindList(node[k], d + 1);
        if (hit) return hit;
      }
    }
    return null;
  }

  function cxText(value) {
    if (value == null) return '';
    if (typeof value === 'object') return String(value.value || value.text || value.name || '');
    return String(value);
  }

  function cxNormEnd(raw) {
    const s = cxText(raw).trim();
    if (!s) return '';
    if (/^\d{10,13}$/.test(s)) {
      const n = Number(s);
      const ms = s.length >= 13 ? n : n * 1000;
      const dt = new Date(ms);
      if (!isNaN(dt.getTime())) {
        const pad = (v) => String(v).padStart(2, '0');
        return dt.getFullYear() + '-' + pad(dt.getMonth() + 1) + '-' + pad(dt.getDate()) + ' ' + pad(dt.getHours()) + ':' + pad(dt.getMinutes());
      }
    }
    return s;
  }

  function cxNormWork(item, cls, kind) {
    const rawId = item.workid != null ? item.workid
      : (item.workId != null ? item.workId
        : (item.examId != null ? item.examId : item.id));
    const id = String(rawId == null ? '' : rawId);
    const title = cxText(item.workname || item.title || item.name || item.examName || '').trim();
    const end = cxNormEnd(item.endtime || item.endTime || item.deadline || item.end || item.examEndTime || '');
    const start = cxNormEnd(item.starttime || item.startTime || item.examStartTime || '');
    const status = cxText(item.status != null ? item.status
      : (item.state != null ? item.state
        : (item.statusTag != null ? item.statusTag : '')));
    return {
      id: id,
      title: title || ('未命名' + (kind === 'exam' ? '考试' : '作业')),
      courseName: cls.name || '',
      courseId: cls.courseId,
      classId: cls.classId,
      kind: kind,
      status: status,
      end: end,
      start: start,
      href: '',
    };
  }

  async function cxScanCourse(cls) {
    const base = CX_ORIGIN + '/mooc-ans/work/getAllWork?classId=' + encodeURIComponent(cls.classId)
      + '&courseId=' + encodeURIComponent(cls.courseId) + '&isdisplaytable=2&mooc=1&ut=s&pageIndex=1&pageSize=50'
      + '&cpi=' + encodeURIComponent(cls.cpi || '')
      + (cls.enc ? ('&enc=' + encodeURIComponent(cls.enc)) : '');
    const r = await cxJson(base);
    const row = {
      courseId: cls.courseId, classId: cls.classId, name: cls.name,
      ok: r.ok, status: r.status, len: r.len, error: r.error || '',
      works: [], head: '', cpi: String(cls.cpi || ''), enc: String(cls.enc || ''), url: base,
    };
    if (r.ok && r.json) {
      const list = cxFindList(r.json, 0);
      if (Array.isArray(list)) {
        row.works = list.map((it) => cxNormWork(it, cls, 'work')).filter((w) => w.id);
      }
    }
    if (!row.works.length) row.head = String(r.text || '').slice(0, 400);
    return row;
  }

  async function cxScanExam(cls) {
    const urls = [
      CX_ORIGIN + '/exam-ans/exam/test/exam-list?classId=' + encodeURIComponent(cls.classId)
        + '&courseId=' + encodeURIComponent(cls.courseId) + '&ut=s&pageIndex=1',
      CX_ORIGIN + '/mooc-ans/exam/test/exam-list?classId=' + encodeURIComponent(cls.classId)
        + '&courseId=' + encodeURIComponent(cls.courseId) + '&ut=s&pageIndex=1',
    ];
    for (const url of urls) {
      const r = await cxJson(url);
      if (!r.ok || !r.json) continue;
      const list = cxFindList(r.json, 0);
      if (Array.isArray(list) && list.length) {
        return { ok: true, status: r.status, len: r.len, error: '', url: url, works: list.map((it) => cxNormWork(it, cls, 'exam')).filter((w) => w.id), head: '' };
      }
      return { ok: true, status: r.status, len: r.len, error: '', url: url, works: [], head: String(r.text || '').slice(0, 300) };
    }
    return { ok: false, status: 0, len: 0, error: '考试接口未命中', url: '', works: [], head: '' };
  }

  async function cxScanBatch(offset, limit) {
    const result = { ok: true, at: Date.now(), classes: [], works: [], exams: [], diag: [] };
    const cl = await cxJson(CX_ORIGIN + '/mycourse/backclazzdata?view=json&rss=1');
    result.diag.push({ step: 'backclazzdata', ok: cl.ok, status: cl.status, len: cl.len, error: cl.error || '' });
    if (!cl.ok || !cl.json) {
      result.ok = false;
      result.error = '课程列表拉取失败：' + (cl.error || ('HTTP ' + cl.status));
      return result;
    }
    result.classes = cxPickClasses(cl.json);
    const start = Math.max(0, Number(offset) || 0);
    const size = Math.min(Math.max(1, Number(limit) || 4), 8);
    const limited = result.classes.slice(start, start + size);
    for (const cls of limited) {
      const w = await cxScanCourse(cls);
      result.works = result.works.concat(w.works);
      result.diag.push({
        step: 'work', courseId: cls.courseId, classId: cls.classId, name: cls.name, cpi: w.cpi, enc: w.enc,
        ok: w.ok, status: w.status, len: w.len, error: w.error, count: w.works.length,
        head: w.head, url: w.url,
      });
      const e = await cxScanExam(cls);
      result.exams = result.exams.concat(e.works);
      if (e.works.length || !e.ok) {
        result.diag.push({
          step: 'exam', courseId: cls.courseId, classId: cls.classId, name: cls.name,
          ok: e.ok, status: e.status, len: e.len, error: e.error, count: e.works.length, url: e.url, head: e.head,
        });
      }
    }
    result.classCount = result.classes.length;
    result.workCount = result.works.length;
    result.examCount = result.exams.length;
    result.total = result.classes.length;
    result.offset = start;
    result.limit = limited.length;
    result.done = (start + limited.length) >= result.classes.length;
    return result;
  }

  // cx-quiz-broadcast：MV3 service worker 在本 Electron 里不启动，任务点题/视频题改由主进程广播 DOM 事件。
  // cx-answer-ipc：无 Key 时自动答题走本机桥接（127.0.0.1:8899）。
  // MV3 service worker 会被回收，只靠 chrome.runtime 太脆，这里给主进程留一条直连通路。
  async function cxBridgeAnswer(payload) {
    let token = '';
    try {
      const pair = await fetch('http://127.0.0.1:8899/pair', { method: 'GET', cache: 'no-store' });
      if (pair.ok) {
        const j = await pair.json();
        token = String((j && j.token) || '');
      }
    } catch (error) {
      return { ok: false, error: '本机桥接没有启动：' + String((error && error.message) || error) };
    }
    if (!token) return { ok: false, error: '本机桥接没有返回配对令牌' };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 180000);
    try {
      const res = await fetch('http://127.0.0.1:8899/study/answer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CX-Token': token },
        body: JSON.stringify(payload || {}),
        signal: controller.signal,
      });
      const text = await res.text();
      if (!res.ok) return { ok: false, error: '本机桥接 HTTP ' + res.status + '：' + text.slice(0, 200) };
      try {
        return JSON.parse(text);
      } catch (error) {
        return { ok: false, error: '本机桥接返回的不是 JSON：' + text.slice(0, 200) };
      }
    } catch (error) {
      const message = String((error && error.message) || error);
      return { ok: false, error: message.includes('abort') ? '本机桥接作答超时（180s）' : message };
    } finally {
      clearTimeout(timer);
    }
  }

  ipcMain.handle('cx-answer', async (_event, payload) => cxBridgeAnswer(payload));

  ipcMain.handle('cx-quiz', async (_event, payload) => {
    const cmd = String((payload && payload.cmd) || 'quiz-now');
    const wc = mainWindow && mainWindow.webContents;
    if (!wc) return { ok: false, error: 'no window' };
    const frames = (wc.mainFrame && wc.mainFrame.framesInSubtree) || [];
    const sent = [];
    for (let qi = 0; qi < frames.length; qi += 1) {
      const f = frames[qi];
      try {
        await f.executeJavaScript(
          "document.dispatchEvent(new CustomEvent('dsh-study-cmd', { detail: " +
            JSON.stringify(cmd) + " })); 1",
          true,
        );
        sent.push(String((f && f.url) || '').slice(0, 120));
      } catch (e) {
        sent.push('ERR ' + String((e && e.message) || e).slice(0, 80));
      }
    }
    logMain('[quiz] 广播 ' + cmd + ' 到 ' + sent.length + ' 个帧');
    return { ok: true, cmd: cmd, frames: sent.length };
  });

  ipcMain.handle('cx-scan-batch', async (_event, payload) => {
    const action = String((payload && payload.action) || 'scan-batch');
    if (action === 'probe') {
      const urls = Array.isArray(payload && payload.urls) ? payload.urls.slice(0, 12) : [];
      const results = [];
      for (const u of urls) {
        const r = await cxJson(String(u));
        results.push({
          url: String(u), ok: r.ok, status: r.status, len: r.len,
          isJson: !!r.json, head: String(r.text || '').slice(0, 260),
        });
      }
      return { ok: true, results: results };
    }
    if (action === 'eval-page') {
      // 一次性调试通道：在离屏窗口里打开任意学习通页面并执行一段 JS，用来 dump 真实 DOM。
      const url = String((payload && payload.url) || '');
      const js = String((payload && payload.js) || '');
      if (!url || !js) return { ok: false, error: 'eval-page 需要 url 和 js' };
      const sWaitX = (ms) => new Promise((r) => setTimeout(r, ms));
      const sRaceX = (p, ms, fb) =>
        Promise.race([
          Promise.resolve(p).catch(() => fb),
          new Promise((r) => setTimeout(() => r(fb), ms)),
        ]);
      const w = new BrowserWindow({
        show: true,
        x: -32000,
        y: -32000,
        width: 1366,
        height: 900,
        skipTaskbar: true,
        focusable: false,
        webPreferences: {
          partition: 'persist:chaoxing',
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: false,
          backgroundThrottling: false,
        },
      });
      try {
        await sRaceX(
          new Promise((res) => {
            w.webContents.once('dom-ready', res);
            w.loadURL(url).catch(() => {});
          }),
          15000,
          null,
        );
        await sWaitX(3000);
        const clickText = String((payload && payload.click) || '');
        if (clickText) {
          try {
            const rectCode =
              "(function(lab){ var ns=document.querySelectorAll('a,li,div,span,button'); for(var i=0;i<ns.length;i++){ var t=String(ns[i].textContent||'').replace(/\s+/g,''); if(!(t===lab||(t.length>lab.length&&t.indexOf(lab)===0))) continue; var el=ns[i]; if(el.tagName!=='A'){ var a=el.querySelector('a'); if(a) el=a; } var r=el.getBoundingClientRect(); return { x: Math.round(r.left+r.width/2), y: Math.round(r.top+r.height/2), tag: el.tagName, w: Math.round(r.width), h: Math.round(r.height) }; } return null; })(" +
              JSON.stringify(clickText) +
              ')';
            const rc = await sRaceX(w.webContents.executeJavaScript(rectCode, true), 6000, null);
            if (rc && rc.w > 0 && rc.h > 0) {
              const cx = Math.max(1, rc.x);
              const cy = Math.max(1, rc.y);
              w.webContents.sendInputEvent({ type: 'mouseMove', x: cx, y: cy });
              w.webContents.sendInputEvent({ type: 'mouseDown', x: cx, y: cy, button: 'left', clickCount: 1 });
              w.webContents.sendInputEvent({ type: 'mouseUp', x: cx, y: cy, button: 'left', clickCount: 1 });
              logMain('[eval-page] mouse click ' + clickText + ' @' + rc.tag + ' ' + cx + ',' + cy);
            } else {
              logMain('[eval-page] click target not found: ' + clickText);
            }
          } catch (_e) {}
          await sWaitX(5000);
        }
        const deep = (payload && payload.deep) ? 1 : 0;
        if (!deep) {
          const result = await sRaceX(w.webContents.executeJavaScript(js, true), 12000, 'TIMEOUT');
          return { ok: true, result: result };
        }
        const fr = (w.webContents.mainFrame && w.webContents.mainFrame.framesInSubtree) || [];
        const results = [];
        for (let fi = 0; fi < fr.length && fi < 10; fi += 1) {
          try {
            const r = await sRaceX(fr[fi].executeJavaScript(js, true), 8000, 'TIMEOUT');
            results.push({ url: String((fr[fi] && fr[fi].url) || '').slice(0, 150), result: r });
          } catch (e) {
            results.push({ url: 'ERR', result: String((e && e.message) || e).slice(0, 120) });
          }
        }
        return { ok: true, frames: results };
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e) };
      } finally {
        try {
          w.destroy();
        } catch (_e) {}
      }
    }

    if (action === 'undone-scan') {
      // undone-scan-v4 v4-name-fallback undone-v4-lines：同步返回，结构对齐 content.js（works/exams/diag）
      const sOff = Math.max(0, Number(payload && payload.offset) || 0);
      const sLim = Math.max(1, Math.min(Number(payload && payload.limit) || 3, 4));
      const sWait = (ms) => new Promise((r) => setTimeout(r, ms));
      const sRace = (p, ms, fallback) =>
        Promise.race([
          Promise.resolve(p).catch(() => fallback),
          new Promise((r) => setTimeout(() => r(fallback), ms)),
        ]);
      let ws = null;
      const works = [];
      const exams = [];
      const diag = [];
      const sStart = Date.now();
      try {
        ws = new BrowserWindow({
          show: true,
          x: -32000,
          y: -32000,
          width: 1366,
          height: 900,
          skipTaskbar: true,
          focusable: false,
          webPreferences: {
            partition: 'persist:chaoxing',
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: false,
            backgroundThrottling: false,
            paintWhenInitiallyHidden: true,
            preload: path.join(__dirname, 'preload-course.cjs'),
          },
        });
        try {
          ws.setSkipTaskbar(true);
          ws.setPosition(-32000, -32000);
        } catch (e) {}
        const wc = ws.webContents;
        const openPage = async (url) => {
          await sRace(
            new Promise((resolve) => {
              let done = false;
              const finish = () => {
                if (done) return;
                done = true;
                resolve(true);
              };
              try {
                wc.once('dom-ready', finish);
                wc.loadURL(url).catch(finish);
              } catch (e) {
                finish();
              }
              setTimeout(finish, 12000);
            }),
            13000,
            null,
          );
          await sWait(1500);
        };
        logMain('[scan] v4 打开课程列表');
        await openPage('https://mooc1-2.chaoxing.com/visit/interaction');
        const rawLinks = await sRace(
          wc.executeJavaScript(
            "(() => { var o = []; var as = document.querySelectorAll('a[href]'); for (var i = 0; i < as.length; i++) { var h = String(as[i].getAttribute('href') || ''); if (/stucoursemiddle/.test(h)) { var t = String(as[i].textContent || '').trim(); if (!t) t = String(as[i].getAttribute('title') || '').trim(); if (!t && as[i].parentElement) t = String(as[i].parentElement.textContent || '').trim(); o.push({ t: t.slice(0, 80), h: h }); } } return o; })()",
            true,
          ),
          9000,
          [],
        );
        const list = [];
        const seenIds = {};
        (rawLinks || []).forEach((x) => {
          const m = /courseid=(\d+)&clazzid=(\d+)[^"']*?cpi=(\d+)/.exec(String(x.h || ''));
          if (!m || seenIds[m[1]]) return;
          seenIds[m[1]] = 1;
          list.push({ courseId: m[1], classId: m[2], cpi: m[3], name: String(x.t || '').trim(), url: String(x.h) });
        });
        try {
          const clsMap = await sRace(
            wc.executeJavaScript(
              "(async () => { try { const r = await fetch('https://mooc1-2.chaoxing.com/mycourse/backclazzdata?view=json&rss=1', { credentials: 'include' }); const j = await r.json(); const o = {}; ((j && j.channelList) || []).forEach(function (ch) { var arr = (ch && ch.content && ch.content.course && ch.content.course.data) || []; arr.forEach(function (c) { if (c && c.id && c.name) o[String(c.id)] = String(c.name); }); }); return o; } catch (e) { return {}; } })()",
              true,
            ),
            8000,
            {},
          );
          if (clsMap && typeof clsMap === 'object') {
            list.forEach((c) => {
              const nm = String(clsMap[c.courseId] || '').trim();
              if (nm) c.name = nm;
            });
          }
        } catch (_e) {}

        logMain('[scan] v4 课程数 ' + list.length + ' t=' + (Date.now() - sStart) + 'ms');
        const part = list.slice(sOff, sOff + sLim);
        const readFrames = async () => {
          const fs3 = (wc.mainFrame && wc.mainFrame.framesInSubtree) || [];
          const hits = [];
          for (let fi = 0; fi < fs3.length; fi += 1) {
            const fu = String((fs3[fi] && fs3[fi].url) || '');
            if (!/work\/list|work\/selectWorkList|exam|test\/list|mooc2-ans\/mycourse\/stu/i.test(fu)) continue;
            hits.push(fs3[fi]);
          }
          const out = [];
          for (let hi = 0; hi < hits.length && hi < 5; hi += 1) {
            const txt = await sRace(
              hits[hi].executeJavaScript(
                "String(document.body ? document.body.innerText : '').replace(/[\\t ]+/g, ' ').replace(/\\n{2,}/g, '\\n').slice(0, 4000)",
                true,
              ),
              4000,
              '',
            );
            out.push({ url: String((hits[hi] && hits[hi].url) || '').slice(0, 200), text: String(txt || '') });
          }
          return out;
        };
        const readTaskLinks = async (scopeRe) => {
          const code = "(function(reStr){ var re = new RegExp(reStr); var o = { __diag: { il: (document.body ? document.body.innerText.length : -1), li: document.querySelectorAll('li').length, aa: document.querySelectorAll('a').length, rdy: String(document.readyState || '') } }; var ns = document.querySelectorAll('a[href],[onclick],[data-href],[data]'); for (var i=0;i<ns.length;i++){ var h=String(ns[i].getAttribute('href')||''); var oc=String(ns[i].getAttribute('onclick')||''); var dh=String(ns[i].getAttribute('data-href')||''); var da=String(ns[i].getAttribute('data')||''); var raw=h+' '+oc+' '+dh+' '+da; if(!re.test(raw)) continue; var al=String(ns[i].getAttribute('aria-label')||''); var t=(al?al.split(/[;；]/)[0]:String(ns[i].textContent||'')).replace(/\s+/g,' ').trim(); if(!t || t.length>90) continue; if(o[t]) continue; var cand=''; if(/^https?:/i.test(h)) cand=h; else { var mm=/(https?:\/\/[^'\s]+|\/mooc2\/work\/[^'\s]+|\/mooc-ans\/[^'\s]+|\/work\/[^'\s]+)/.exec(raw); if(mm) cand=mm[1]; } if(!cand) continue; try { o[t]=new URL(cand,location.href).href; } catch(e){ o[t]=cand; } } return JSON.stringify(o); })(" + JSON.stringify(scopeRe) + ")";
          const out = {};
          const fromMain = await sRace(wc.executeJavaScript(code, true), 6000, '{}');
          try { Object.assign(out, JSON.parse(String(fromMain || '{}'))); } catch (_e) { logMain('[scan-json-main] ' + String(fromMain).slice(0, 120)); }
          // OOPIF 的 WebFrameMain.executeJavaScript 会挂起；Runtime.evaluate 在 isolated world 里也取不到内容。
          // DOM 域不执行 JS，直接遍历 pierced 文档拿到 li[data] 的外层 HTML，从属性里取链接。
          try {
            if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
            await sRace(wc.debugger.sendCommand('DOM.enable'), 4000, null);
            const doc = await sRace(wc.debugger.sendCommand('DOM.getDocument', { depth: -1, pierce: true }), 10000, null);
            const rootId = doc && doc.root ? doc.root.nodeId : 0;
            let found = 0;
            // DOM 域的 querySelectorAll 只在单个 document 内生效，必须把每个 iframe 的
            // contentDocument 也当成一个根来查，否则作业列表（在 work/list iframe 里）永远是 0 条。
            const domRoots = [];
            const walkDom = (n) => {
              if (!n) return;
              if (n.nodeName === 'IFRAME' && n.contentDocument && n.contentDocument.nodeId) {
                domRoots.push(n.contentDocument.nodeId);
              }
              (n.children || []).forEach(walkDom);
              if (n.contentDocument) walkDom(n.contentDocument);
            };
            if (doc && doc.root) walkDom(doc.root);
            if (rootId) domRoots.unshift(rootId);
            for (let ri = 0; ri < domRoots.length; ri += 1) {
              const rid = domRoots[ri];
              const q = await sRace(
                wc.debugger.sendCommand('DOM.querySelectorAll', { nodeId: rid, selector: 'li[data],li[onclick]' }),
                10000,
                null,
              );
              const ids = (q && q.nodeIds) || [];
              for (let qi = 0; qi < ids.length && qi < 400; qi += 1) {
                const oh = await sRace(wc.debugger.sendCommand('DOM.getOuterHTML', { nodeId: ids[qi] }), 4000, null);
                const html = String((oh && oh.outerHTML) || '');
                if (!html) continue;
                const dm = /\bdata="([^"]+)"/.exec(html);
                if (!dm || !/https?:\/\//.test(dm[1])) continue;
                const link = dm[1];
                let ok = false;
                try { ok = new RegExp(scopeRe).test(link); } catch (_e) { ok = false; }
                if (!ok) continue;
                const txt = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90);
                if (!txt || out[txt]) continue;
                out[txt] = link;
                found += 1;
              }
            }
            logMain('[scan-dom] roots=' + domRoots.length + ' hits=' + found);
          } catch (err) {
            logMain('[scan-cdp-err] ' + String((err && err.message) || err).slice(0, 180));
          }

          return out;
        };
        const clickViaMouse = async (label) => {
          const rectCode =
            "(function(lab){ var ns=document.querySelectorAll('a,li,div,span,button'); for(var i=0;i<ns.length;i++){ var t=String(ns[i].textContent||'').replace(/\\s+/g,''); if(!(t===lab||(t.length>lab.length&&t.indexOf(lab)===0))) continue; var el=ns[i]; if(el.tagName!=='A'){ var a=el.querySelector('a'); if(a) el=a; } var r=el.getBoundingClientRect(); return { x: Math.round(r.left+r.width/2), y: Math.round(r.top+r.height/2), tag: el.tagName, w: Math.round(r.width), h: Math.round(r.height) }; } return null; })(" +
            JSON.stringify(label) +
            ')';
          let rect = null;
          try {
            rect = await sRace(wc.executeJavaScript(rectCode, true), 6000, null);
          } catch (_e) {
            rect = null;
          }
          if (!rect || !(rect.w > 0) || !(rect.h > 0)) return 'no-rect';
          const x = Math.max(1, rect.x);
          const y = Math.max(1, rect.y);
          try {
            wc.sendInputEvent({ type: 'mouseMove', x, y });
            wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
            wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
          } catch (e) {
            return 'err:' + String((e && e.message) || e).slice(0, 60);
          }
          return 'mouse@' + rect.tag + ':' + x + ',' + y;
        };
        const clickLabel = async (label) => {
          const r = await clickViaMouse(label);
          return String(r || '');
        };
        for (let ci = 0; ci < part.length; ci += 1) {
          const c = part[ci];
          const tag = String(c.name || c.courseId).slice(0, 20);
          const stage = { courseId: c.courseId, classId: c.classId, name: c.name, tWork: 0, tExam: 0, error: '' };
          try {
            logMain('[scan] v4 ' + (ci + 1) + '/' + part.length + ' ' + tag + ' t=' + (Date.now() - sStart) + 'ms');
            await openPage(c.url);
            const clicked = await clickLabel('作业');
            if (!clicked) {
              await openPage(c.url);
              await clickLabel('作业');
            }
            await sWait(4500);
            const wf = await readFrames();
            logMain('[scan-dbg] ' + tag + ' clicked=' + clicked + ' frames=' + (wf || []).map(function (f) { return String((f && f.url) || '').slice(0, 80); }).join(' | '));
            stage.tWork = wf.length;
            const wlinks = await readTaskLinks('dowork|selectWorkQuestion|work/task|workId=');
            stage.links = Object.keys(wlinks || {}).length;
        if (wlinks) logMain('[scan-diag] ' + tag + ' worklinks=' + JSON.stringify(wlinks).slice(0, 600));
            wf.forEach((f) => {
              works.push({
                courseId: c.courseId, classId: c.classId, courseName: c.name,
                title: '', kind: 'work', status: '', end: '', start: '',
                text: f.text, url: f.url, links: wlinks || {}, courseUrl: String(c.url || ''),
              });
            });
            await openPage(c.url);
            await clickLabel('考试');
            await sWait(4500);
            const ef = (await readFrames()).filter((x) => /exam|test/i.test(x.url));
            stage.tExam = ef.length;
            const elinks = await readTaskLinks('exam|test|examId|exam-ans');
            stage.elinks = Object.keys(elinks || {}).length;
            if (elinks) logMain('[scan-diag] ' + tag + ' examlinks=' + JSON.stringify(elinks).slice(0, 400));
            ef.forEach((f) => {
              exams.push({
                courseId: c.courseId, classId: c.classId, courseName: c.name,
                title: '', kind: 'exam', status: '', end: '', start: '',
                text: f.text, url: f.url, links: elinks || {}, courseUrl: String(c.url || ''),
              });
            });
          } catch (e) {
            stage.error = String((e && e.message) || e);
            logMain('[scan] v4 课程异常 ' + stage.error.slice(0, 200));
          }
          diag.push(stage);
        }
        logMain('[scan] v4 完成 works=' + works.length + ' exams=' + exams.length + ' t=' + (Date.now() - sStart) + 'ms');
        return {
          ok: true,
          offset: sOff,
          limit: sLim,
          done: sOff + sLim >= list.length,
          classCount: list.length,
          works: works,
          exams: exams,
          diag: diag,
        };
      } catch (e) {
        logMain('[scan] v4 顶层异常 ' + String((e && e.stack) || e).slice(0, 300));
        return {
          ok: false, error: String((e && e.message) || e), offset: sOff, limit: sLim,
          classCount: 0, works: [], exams: [], diag: [],
        };
      } finally {
        if (ws) {
          try {
            ws.destroy();
          } catch (e) {}
        }
      }
    }
    if (action === 'eval-page') {
      const target = String(payload && payload.url || '');
      const code = String(payload && payload.js || '');
      if (!target || !code) return { ok: false, error: '缺少 url 或 js' };
      let we = null;
      try {
        we = new BrowserWindow({
          show: false,
          width: 1280,
          height: 900,
          webPreferences: {
            partition: 'persist:chaoxing',
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: false,
            preload: path.join(__dirname, 'preload-course.cjs'),
          },
        });
        const cxRefOrigin = (() => {
          try {
            return new URL(target).origin + '/';
          } catch (e) {
            return 'https://mooc1.chaoxing.com/';
          }
        })();
        const cxRefererGuard = (details, cb) => {
          try {
            const h = details.requestHeaders || {};
            if (!h.Referer && !h.referer) h.Referer = cxRefOrigin;
            cb({ requestHeaders: h });
          } catch (e) {
            cb({});
          }
        };
        try {
          we.webContents.session.webRequest.onBeforeSendHeaders({ urls: ['*://*.chaoxing.com/*'] }, cxRefererGuard);
        } catch (e) {}
        await we.loadURL(target, { timeout: 25000 });
        await new Promise((r) => setTimeout(r, 2800));
        const result = await we.webContents.executeJavaScript(code, true);
        let deepFrames = null;
        if (payload && payload.deep) {
          deepFrames = [];
          const subFrames = we.webContents.mainFrame.framesInSubtree || [we.webContents.mainFrame];
          for (let i2 = 0; i2 < subFrames.length; i2 += 1) {
            try {
              const t2 = await subFrames[i2].executeJavaScript(
                "String(document.body ? document.body.innerText : '').replace(/\\s+/g, ' ').slice(0, 1500)",
                true,
              );
              deepFrames.push({ url: String(subFrames[i2].url || '').slice(0, 180), text: t2 });
            } catch (e) {
              deepFrames.push({ url: String((subFrames[i2] && subFrames[i2].url) || '').slice(0, 180), text: 'ERR ' + String(e && e.message || e) });
            }
          }
        }
        return { ok: true, result: result, finalUrl: String(we.webContents.getURL() || '').slice(0, 200), deep: deepFrames };
      } catch (e) {
        return { ok: false, error: String(e && e.message || e) };
      } finally {
        if (we) {
          try { we.destroy(); } catch (e) {}
        }
      }
    }
    if (action === 'full-scan') {
      const off = Number(payload && payload.offset) || 0;
      const lim = Math.max(1, Math.min(Number(payload && payload.limit) || 2, 6));
      const pause = (ms) => new Promise((r) => setTimeout(r, ms));
      const openProbe = async (win, url, waitMs) => {
        await win.loadURL(url, { timeout: 25000 });
        await pause(waitMs);
        return win.webContents.executeJavaScript(
          "(() => { var out = { title: document.title, url: location.href, links: [] }; var as = document.querySelectorAll('a[href]'); for (var i = 0; i < as.length; i++) { var h = String(as[i].getAttribute('href') || ''); if (!h || h.charAt(0) === '#') continue; out.links.push({ t: String(as[i].textContent || '').trim().slice(0, 30), h: h.slice(0, 260) }); if (out.links.length >= 60) break; } return out; })()",
          true,
        );
      };
      let w2 = null;
      try {
        w2 = new BrowserWindow({
          show: false,
          width: 1280,
          height: 900,
          webPreferences: {
            partition: 'persist:chaoxing',
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: false,
            preload: path.join(__dirname, 'preload-course.cjs'),
          },
        });
        const listPage = await openProbe(w2, 'https://mooc1-2.chaoxing.com/visit/interaction', 3000);
        const courses = [];
        const seen = {};
        (listPage.links || []).forEach((l) => {
          const m = /stucoursemiddle\?courseid=(\d+)&clazzid=(\d+)[^"']*?cpi=(\d+)/.exec(String(l.h || ''));
          if (!m || seen[m[1]]) return;
          seen[m[1]] = 1;
          courses.push({ courseId: m[1], classId: m[2], cpi: m[3], name: String(l.t || '').trim(), url: String(l.h) });
        });
        const slice = courses.slice(off, off + lim);
        const rows = [];
        for (let k = 0; k < slice.length; k += 1) {
          const c = slice[k];
          const page = await openProbe(w2, c.url, 1600);
          const clicked = await w2.webContents.executeJavaScript(
            "(() => { var ns = document.querySelectorAll('a,li,div,span'); for (var i = 0; i < ns.length; i++) { var t = String(ns[i].textContent || '').replace(/\\s+/g, ''); if (t === '作业') { try { ns[i].click(); } catch (e) {} return t; } } return ''; })()",
            true,
          );
          await pause(2600);
          const deep = [];
          const frames = w2.webContents.mainFrame.framesInSubtree || [w2.webContents.mainFrame];
          for (let fi = 0; fi < frames.length; fi += 1) {
            try {
              const got = await frames[fi].executeJavaScript(
                "(() => { var o = []; var as = document.querySelectorAll('a[href]'); for (var i = 0; i < as.length; i++) { var h = String(as[i].getAttribute('href') || ''); if (!h || h.charAt(0) === '#') continue; o.push({ t: String(as[i].textContent || '').trim().slice(0, 40), h: h.slice(0, 260) }); if (o.length >= 40) break; } return o; })()",
                true,
              );
              (got || []).forEach((x) => deep.push(x));
            } catch (e) {}
          }
          rows.push({ courseId: c.courseId, name: c.name, title: page.title, clicked: clicked, frameCount: frames.length, links: page.links, deep: deep });
        }
        return { ok: true, total: courses.length, offset: off, limit: lim, rows: rows };
      } catch (e) {
        return { ok: false, error: String(e && e.message || e) };
      } finally {
        if (w2) {
          try { w2.destroy(); } catch (e) {}
        }
      }
    }
    if (action === 'page-probe') {
      const target = String(payload && payload.url || '');
      if (!target) return { ok: false, error: '缺少 url' };
      let win = null;
      try {
        win = new BrowserWindow({
          show: false,
          width: 1280,
          height: 900,
          webPreferences: {
            partition: 'persist:chaoxing',
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: false,
            preload: path.join(__dirname, 'preload-course.cjs'),
          },
        });
        await win.loadURL(target, { timeout: 25000 });
        await new Promise((resolve) => setTimeout(resolve, 3000));
        const info = await win.webContents.executeJavaScript(
          "(() => { var out = { title: document.title, url: location.href, links: [], bodyLen: document.body ? document.body.innerHTML.length : 0 }; var as = document.querySelectorAll('a[href]'); for (var i = 0; i < as.length; i++) { var h = String(as[i].getAttribute('href') || ''); if (/work|exam|test|homework|job|studentcourse|courseId|courselist|space/i.test(h)) { out.links.push({ t: String(as[i].textContent || '').trim().slice(0, 40), h: h.slice(0, 200) }); } if (out.links.length >= 60) break; } out.text = (document.body ? String(document.body.textContent || '') : '').replace(/\\s+/g, ' ').slice(0, 400); return out; })()",
          true,
        );
        return { ok: true, info: info };
      } catch (e) {
        return { ok: false, error: String(e && e.message || e) };
      } finally {
        if (win) {
          try { win.destroy(); } catch (e) {}
        }
      }
    }
    if (action === 'backclazz') {
      const r = await cxJson(CX_ORIGIN + '/mycourse/backclazzdata?view=json&rss=1');
      return { ok: r.ok, status: r.status, len: r.len, json: r.json, text: String(r.text || '').slice(0, 200) };
    }
    const offset = Number(payload && payload.offset) || 0;
    const limit = Number(payload && payload.limit) || 4;
    try {
      return await cxScanBatch(offset, limit);
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });

  ipcMain.handle('dialog:update-app', async (_event, result) => {
    if (!result?.setupUrl || !result?.sha256) {
      await dialog.showMessageBox(updateWindow || mainWindow, {
        type: 'warning',
        title: '安装包尚未发布',
        message: '这个版本还没有带校验值的 GitHub 安装包',
        detail: '请稍后再检查，或打开项目发布页手动下载。',
        buttons: ['确定'],
      });
      return { ok: false, unavailable: true };
    }
    const answer = await dialog.showMessageBox(updateWindow || mainWindow, {
      type: 'question',
      title: '安装应用更新',
      message: `现在下载并安装 v${result.latestVersion}？`,
      detail: '安装包下载后会进行 SHA-256 校验。安装程序仍由你确认启动。',
      buttons: ['下载安装包', '暂不更新'],
      defaultId: 0,
      cancelId: 1,
    });
    if (answer.response !== 0) return { ok: false, cancelled: true };
    const downloaded = await downloadAppUpdate(result);
    const launch = await dialog.showMessageBox(updateWindow || mainWindow, {
      type: 'info',
      title: '安装包已下载',
      message: `学习通助手 v${result.latestVersion} 安装包已通过校验`,
      detail: downloaded.file,
      buttons: ['启动安装程序', '稍后'],
      defaultId: 0,
      cancelId: 1,
    });
    if (launch.response === 0) await shell.openPath(downloaded.file);
    return downloaded;
  });
  ipcMain.handle('shell:open', (_event, url) => {
    if (safeHttpsUrl(url)) return shell.openExternal(url);
    return false;
  });
}

async function checkUpdatesSilently() {
  if (startupUpdateCheckInFlight) return;
  startupUpdateCheckInFlight = true;
  try {
    const settings = readSettings();
    const tasks = [];
    if (settings.autoCheckApp) {
      tasks.push(checkAppUpdate(false).catch(() => ({ ok: false })));
    }
    if (settings.autoCheckAdapter) {
      tasks.push(checkAdapterUpdate(false).catch(() => ({ ok: false })));
    }
    if (!tasks.length) return;
    const results = await Promise.all(tasks);
    const app = results.find((item) => item && Object.prototype.hasOwnProperty.call(item, 'currentVersion') && Object.prototype.hasOwnProperty.call(item, 'latestVersion') && Object.prototype.hasOwnProperty.call(item, 'available'));
    const adapter = results.find((item) => item && Object.prototype.hasOwnProperty.call(item, 'changed'));
    const appReady = app?.available && settings.skippedAppVersion !== app.latestVersion;
    const adapterReady = adapter?.changed && settings.skippedAdapterVersion !== adapter.latestVersion;
    if (!appReady && !adapterReady) return;
    const lines = [];
    if (appReady) lines.push(`软件 v${app.latestVersion}`);
    if (adapterReady) lines.push(`学习通适配 ${adapter.latestVersion}`);
    notify(
      '学习通助手有可用更新',
      `${lines.join('；')}。未自动下载，点此查看并决定是否更新。`,
      () => createUpdateWindow(),
    );
  } finally {
    startupUpdateCheckInFlight = false;
  }
}

app.setName(APP_NAME);
app.setAppUserModelId('com.qiqidev1.chaoxing-study-assistant');
// 注意：必须先 setName 再读 userData。一旦在 setName 之前调用 app.getPath('userData')，
// Electron 会把路径永久锁定在默认目录名上，persist: 分区随之换位置，表现为"突然掉登录"。
logMain(`=== 进程启动 pid=${process.pid} version=${APP_VERSION} userData=${app.getPath('userData')}`);
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// 学习通的作业/考试列表在 work/list 这类跨站 iframe 里；默认站点隔离会让它变成
// OOPIF，WebFrameMain.executeJavaScript 会静默挂起，导致拿不到 li 的 data 链接。
app.commandLine.appendSwitch('disable-site-isolation-trials');
app.commandLine.appendSwitch('disable-features', 'IsolateOrigins,site-per-process');
// 关键修复：所有窗口（含子 frame）统一使用正式 Chrome UA。
app.userAgentFallback = CHROME_UA;
// 默认软件渲染。实测本机核显在"教学视频"章节（一个页面 8 个 video 合成层）会让
// GPU 进程直接崩溃（child-process-gone type=GPU exitCode=-1073740791 / 0xC0000409），
// 现象就是打开课程章节后整页或视频区黑屏、必须手动刷新才恢复。
// 软件渲染用 CPU 完成解码与合成，1080p 课程视频完全带得动，代价只是滚动略逊。
// 想强制硬件加速：启动加 --gpu，或设置环境变量 XT_ENABLE_GPU=1。
const forceGpu = process.argv.includes('--gpu') || process.env.XT_ENABLE_GPU === '1';
const gpuMarked = fs.existsSync(gpuFallbackFlagFile());
if (forceGpu && !gpuMarked) {
  logMain('GPU 模式：使用硬件加速（--gpu / XT_ENABLE_GPU）');
} else {
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('disable-gpu-compositing');
  logMain(`软件渲染模式（${gpuMarked ? '存在 gpu-software-rendering 标记' : '默认策略'}）`);
}

const gotLock = app.requestSingleInstanceLock();
logMain(`单实例锁 gotLock=${gotLock}`);
if (!gotLock) {
  logMain('检测到已有实例在运行，本次进程退出');
  app.quit();
} else {
  app.on('second-instance', showMainWindow);
  app.whenReady().then(async () => {
    registerIpc();
    createApplicationMenu();
    await createMainWindow();
    createTray();

    setTimeout(() => {
      checkUpdatesSilently().catch(() => {});
    }, 4500);
  }).catch(async (error) => {
    const detail = String((error && error.stack) || error || '未知错误');
    logMain(`启动失败: ${detail}`);
    try {
      await dialog.showMessageBox({
        type: 'error',
        title: `${APP_NAME} 启动失败`,
        message: '助手初始化时出错，窗口没能正常打开。',
        detail,
        buttons: ['知道了'],
      });
    } catch { /* dialog 自身失败时忽略 */ }
    app.exit(1);
  });
}

// GPU 进程崩溃是"章节视频黑屏 + 整页白屏"的常见根因。
// 记日志并留下标记，用户下次启动自动走软件渲染。
let gpuReloadAt = 0;
let gpuReloadCount = 0;

app.on('child-process-gone', (_event, details) => {
  logMain(`子进程退出 type=${details && details.type} reason=${details && details.reason} exitCode=${details && details.exitCode}`);
  if (!details || details.type !== 'GPU' || details.reason === 'clean-exit') return;

  try { fs.writeFileSync(gpuFallbackFlagFile(), new Date().toISOString()); } catch { /* ignore */ }

  // GPU 崩溃后合成表面已经失效，页面会一直黑屏。Electron 会重启 GPU 进程但不重绘，
  // 所以这里主动重载一次；8 秒内不重复、每分钟最多 3 次，防止崩溃循环把页面刷爆。
  const now = Date.now();
  if (now - gpuReloadAt > 60000) gpuReloadCount = 0;
  if (now - gpuReloadAt > 8000 && gpuReloadCount < 3 && mainWindow && !mainWindow.isDestroyed()) {
    gpuReloadAt = now;
    gpuReloadCount += 1;
    const target = mainWindow.webContents;
    setTimeout(() => {
      try {
        target.reload();
        logMain(`GPU 崩溃后自动重载页面（本次启动第 ${gpuReloadCount} 次）`);
      } catch { /* ignore */ }
    }, 1200);
  }

  notify('显卡渲染异常', '检测到 GPU 进程崩溃，已自动重新加载页面；下一次启动会自动使用软件渲染。');
});

app.on('before-quit', () => {
  quitting = true;
});

app.on('window-all-closed', () => {
  if (!tray) app.quit();
});

app.on('activate', () => {
  if (mainWindow) showMainWindow();
  else createMainWindow().catch(() => app.quit());
});
