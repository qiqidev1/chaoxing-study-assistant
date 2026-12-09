'use strict';

const { ipcRenderer } = require('electron');

try {
  const adapter = ipcRenderer.sendSync('adapter:get-sync');
  const encoded = encodeURIComponent(JSON.stringify(adapter || {}));
  const apply = () => {
    if (document.documentElement) {
      document.documentElement.setAttribute('data-csa-adapter', encoded);
    }
  };
  apply();
  document.addEventListener('readystatechange', apply, { passive: true });
  window.addEventListener('DOMContentLoaded', apply, { once: true });
} catch {
  // 页面仍可使用内置选择器；适配器失败不会阻止学习通打开。
}

// 学习通很多页面在 document/window 上装了 keydown 拦截器，把 Ctrl+C/V 吃掉。
// content script 在隔离世界跑，摸不到 preload 的 ipcRenderer，所以用 DOM 自定义事件搭桥：
// content script dispatchEvent -> 这里收到 -> 主进程执行 webContents.paste()/copy() 等原生命令。
try {
  const EDIT_COMMANDS = new Set(['undo', 'redo', 'cut', 'copy', 'paste', 'pasteAndMatchStyle', 'selectAll']);
  document.addEventListener('dsh-study-edit', (event) => {
    try {
      const detail = event && event.detail ? event.detail : {};
      const command = String(detail.command || '');
      if (!EDIT_COMMANDS.has(command)) return;
      ipcRenderer.send('edit:command', command);
    } catch {
      // 编辑命令失败不该影响页面本身
    }
  }, true);
} catch {
  // preload 注入失败时页面照常可用，只是少了快捷键兜底
}

// cx-scan-ipc-v1：content script 在隔离世界，摸不到 ipcRenderer；用 DOM 事件把扫描请求转给主进程。
try {
  const cxWaiters = new Map();
  document.addEventListener('dsh-study-cx', (event) => {
    let detail = null;
    try { detail = JSON.parse(String((event && event.detail) || '')); } catch (_e) { detail = null; }
    if (!detail) return;
    const reqId = String(detail.reqId || '');
    if (!reqId) return;
    const reply = (result) => {
      try {
        document.dispatchEvent(new CustomEvent('dsh-study-cx-result', {
          detail: JSON.stringify({ reqId: reqId, result: result }),
        }));
      } catch (_e) {
        // 回传失败不影响页面
      }
    };
    if (detail.action === 'ping') { reply({ ok: true, pong: 1 }); return; }
    // study-answer-ipc：自动答题在无 Key 时走本机桥接；service worker 被回收时这里仍然通。
    if (detail.action === 'answer') {
      cxWaiters.set(reqId, reply);
      ipcRenderer
        .invoke('cx-answer', detail.payload || {})
        .then((r) => { if (cxWaiters.has(reqId)) { cxWaiters.delete(reqId); reply(r); } })
        .catch((e) => { if (cxWaiters.has(reqId)) { cxWaiters.delete(reqId); reply({ ok: false, error: String((e && e.message) || e) }); } });
      return;
    }
    // cx-quiz-bridge：任务点题/视频题指令走主进程广播（不依赖 service worker）。
    if (detail.action === 'quiz' || detail.action === 'quiz-stop') {
      cxWaiters.set(reqId, reply);
      ipcRenderer
        .invoke('cx-quiz', { cmd: detail.action === 'quiz-stop' ? 'quiz-stop' : 'quiz-now' })
        .then((r) => { if (cxWaiters.has(reqId)) { cxWaiters.delete(reqId); reply(r); } })
        .catch((e) => { if (cxWaiters.has(reqId)) { cxWaiters.delete(reqId); reply({ ok: false, error: String((e && e.message) || e) }); } });
      return;
    }
    const action = String(detail.action || 'scan-batch');
    if (!action) return;
    cxWaiters.set(reqId, reply);
    ipcRenderer.invoke('cx-scan-batch', {
      action: action,
      urls: Array.isArray(detail.urls) ? detail.urls : [],
      url: typeof detail.url === 'string' ? detail.url : '',
      js: typeof detail.js === 'string' ? detail.js : '',
      click: typeof detail.click === 'string' ? detail.click : '',
      deep: detail.deep ? 1 : 0,
      offset: detail.offset,
      limit: detail.limit,
    })
      .then((result) => {
        if (!cxWaiters.has(reqId)) return;
        cxWaiters.delete(reqId);
        reply(result);
      })
      .catch((error) => {
        if (!cxWaiters.has(reqId)) return;
        cxWaiters.delete(reqId);
        reply({ ok: false, error: String((error && error.message) || error) });
      });
  }, true);
} catch {
  // 桥不可用时 content 会自动回退到扩展后台通道
}
