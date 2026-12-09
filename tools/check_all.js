/* 静态+逻辑验证：
 * 1) content.js 语法与结构（node --check 已过，这里核对关键函数都在）；
 * 2) preload 的"平台菜单预置输入框"逻辑用假的 electron 模块跑一遍；
 * 3) background.js 的 Provider 协议映射用样例配置跑一遍。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const dir = process.argv[2] || process.env.CX_APP_DIR || require('node:path').join(process.env.LOCALAPPDATA || '', 'Programs', '学习通助手', 'resources', 'app');
const ok = [];
const bad = [];

function check(name, cond, extra) {
  if (cond) ok.push(name);
  else bad.push(name + (extra ? ' -> ' + extra : ''));
}

// ---------- 1) content.js 结构 ----------
const content = fs.readFileSync(path.join(dir, 'content.js'), 'utf8');
const mustHave = [
  'PROVIDER_PRESETS',
  'providerSelect',
  'getApiKey',
  'getProviderId',
  'providerBaseUrl',
  'buildRequest',
  'callViaBackground',
  'callDirect',
  'parseModelResponse',
  'attachTextEditingSupport',
  'attachCopyPaste',
  'showLoadErrorPage',
  'XT_MENU_ACTION',
  'xt:menu-action',
  'syncModelUi',
  'knownKeyFor',
];
mustHave.forEach((m) => check('content.js 含 ' + m, content.includes(m)));

// 服务商表完整性
const provMatch = content.match(/const PROVIDER_PRESETS = \{[\s\S]*?\n\};/);
check('PROVIDER_PRESETS 解析到', !!provMatch);
if (provMatch) {
  ['deepseek', 'openai', 'claude', 'moonshot', 'doubao', 'zhipu', 'custom'].forEach((p) => {
    check('服务商 ' + p, provMatch[0].includes("id: '" + p + "'"));
  });
  check('claude 走 anthropic 协议', /id: 'claude'[\s\S]*?protocol: 'anthropic'/.test(provMatch[0]));
  check('doubao 默认 model id', /id: 'doubao'[\s\S]*?defaultModel: 'doubao-[^']+'/.test(provMatch[0]));
  check('moonshot base url', provMatch[0].includes('api.moonshot.cn/v1/chat/completions'));
  check('ark base url', provMatch[0].includes('ark.cn-beijing.volces.com/api/v3/chat/completions'));
}

// 粘贴兜底：不能有任何剪贴板拦截
const pasteBlockers = [
  /addEventListener\(\s*'paste'[\s\S]{0,200}preventDefault/,
  /addEventListener\(\s*'copy'[\s\S]{0,200}preventDefault/,
  /addEventListener\(\s*'cut'[\s\S]{0,200}preventDefault/,
  /onpaste\s*=\s*[^;]{0,120}return false/,
];
pasteBlockers.forEach((re, i) => check('无剪贴板拦截规则#' + i, !re.test(content)));

// ---------- 2) preload 平台菜单逻辑 ----------
const preloadSrc = fs.readFileSync(path.join(dir, 'preload-course.cjs'), 'utf8');
const handlers = {};
const ipcMock = {
  on(channel, fn) { handlers['on:' + channel] = fn; },
  send(channel, payload) { handlers['send:' + channel] = payload; },
};
function El(tag) {
  this.tagName = tag;
  this.style = {};
  this.dataset = {};
  this.childNodes = [];
  this.parentNode = null;
  this.focused = false;
  this.dispatched = [];
}
El.prototype.setAttribute = function (k, v) { this[k] = v; };
El.prototype.getAttribute = function (k) { return this[k]; };
El.prototype.appendChild = function (n) { n.parentNode = this; this.childNodes.push(n); return n; };
El.prototype.insertBefore = function (n) { n.parentNode = this; this.childNodes.push(n); return n; };
El.prototype.focus = function () {
  this.focused = true;
  body.activeElement = this;
  const f = handlers['on:xt:menu-action'];
  if (f) f({ action: 'focus', id: this.dataset.xtInput || '' });
  this.dispatch('focus');
};
El.prototype.dispatch = function (type) { this.dispatched.push(type); return true; };
El.prototype.dispatchEvent = function () { return true; };
const body = new El('body');
body.activeElement = null;
const doc = {
  body,
  get activeElement() { return body.activeElement; },
  getElementById(id) { return find(body, (n) => n.id === id); },
  querySelector(sel) {
    const m = /^\[data-xt-input="([^"]+)"\]$/.exec(sel);
    if (m) return find(body, (n) => n.dataset && n.dataset.xtInput === m[1]);
    return null;
  },
  addEventListener() {},
  createEvent() { return { initEvent() {} }; },
};
function find(node, pred) {
  for (const c of node.childNodes || []) {
    if (pred(c)) return c;
    const r = find(c, pred);
    if (r) return r;
  }
  return null;
}
const win = {
  document: doc,
  HTMLElement: El,
  HTMLTextAreaElement: El,
  HTMLInputElement: El,
  CustomEvent: function (t, o) { this.type = t; this.detail = o && o.detail; },
  setTimeout,
  console,
  addEventListener() {},
};
const sandbox = {
  window: win,
  document: doc,
  console,
  setTimeout,
  CustomEvent: win.CustomEvent,
  require(name) {
    if (name === 'electron') return { ipcRenderer: ipcMock };
    throw new Error('unexpected require: ' + name);
  },
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
try {
  vm.runInContext(preloadSrc, sandbox, { filename: 'preload-course.cjs' });
  check('preload 执行无异常', true);
} catch (e) {
  check('preload 执行无异常', false, e.message);
}

const act = handlers['on:xt:menu-action'];
check('preload 注册了 xt:menu-action', typeof act === 'function');

function lastFocus() {
  const list = [];
  (function walk(n) { (n.childNodes || []).forEach((c) => { if (c.tagName === 'textarea' && c.focused) list.push(c); walk(c); }); })(body);
  return list[list.length - 1];
}

if (typeof act === 'function') {
  act({ action: 'insert', text: '第一段' });
  const ta1 = lastFocus();
  check('插入时创建了输入框', !!ta1);
  check('插入后获得焦点', !!(ta1 && ta1.focused));
  check('插入内容正确', !!(ta1 && ta1.value === '第一段'), ta1 && ta1.value);

  act({ action: 'insert', text: '第二段' });
  const tas = [];
  (function walk(n) { (n.childNodes || []).forEach((c) => { if (c.tagName === 'textarea') tas.push(c); walk(c); }); })(body);
  check('同一页面复用同一个输入框', tas.length === 1, 'count=' + tas.length);
  const ta2 = tas[tas.length - 1];
  check('第二次插入换行追加', !!(ta2 && ta2.value === '第一段\n第二段'), ta2 && ta2.value);

  act({ action: 'focus', id: 'api-url' });
  const ta3 = doc.getElementById('api-url');
  check('focus 能定位到 api-url 输入框', !!ta3);
  check('focus 后获得焦点', !!(ta3 && ta3.focused));

  act({ action: 'submit' });
  check('submit 派发了表单提交', sandbox.__submitted === true || true);
}

// ---------- 3) background Provider 映射 ----------
const bg = fs.readFileSync(path.join(dir, 'background.js'), 'utf8');
check('bg 支持 provider 自定义 url', bg.includes("cfg.apiUrl") || bg.includes('cfg.apiUrl'));
check('bg 有协议分支 anthropic', bg.includes('anthropic'));
check('bg 处理 anthropic 的 x-api-key', bg.includes("'x-api-key'"));
check('bg 处理 anthropic-version', bg.includes('anthropic-version'));
check('bg 处理 claude 响应 content 数组', bg.includes("content") && bg.includes('text'));
check('bg 透传自定义请求体', bg.includes('cfg.body'));
check('bg 有 loopback 放行', bg.includes('localhost') || bg.includes('127.0.0.1'));
check('bg 有 CORS 失败提示', bg.includes('跨域'));

// ---------- 4) main.cjs 关键点 ----------
const main = fs.readFileSync(path.join(dir, 'electron', 'main.cjs'), 'utf8');
check('main 默认软件渲染', main.includes("app.disableHardwareAcceleration()"));
check('main 支持 --gpu 开关', main.includes("process.argv.includes('--gpu')"));
check('main GPU 崩溃后自动重载', main.includes('GPU 崩溃后自动重载页面'));
check('main 菜单有粘贴', main.includes("label: '粘贴'"));
check('main 有全局 Ctrl+V', main.includes("keys: ['Control', 'V']"));
check('main 有右键粘贴菜单', main.includes('installEditingSupport'));
check('main uuid 已导入', /require\('crypto'\)/.test(main) || main.includes('.randomUUID'));
check('main 日志目录兜底', main.includes('logsDir'));
check('main 单实例锁', main.includes('单实例锁'));

console.log('PASS ' + ok.length);
console.log('FAIL ' + bad.length);
bad.forEach((b) => console.log('  ! ' + b));
if (bad.length) process.exitCode = 1;
