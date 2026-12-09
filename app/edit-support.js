/* 学习通助手 · 跨 frame 文本编辑支持
 *
 * 为什么需要这个脚本：
 * 1) 原版桌面端菜单里没有"编辑"分组，Electron 因此没有注册 Ctrl+C / Ctrl+V 的加速键，
 *    整个窗口（包括 API Key 输入框）都无法用快捷键复制粘贴 —— 主进程已补菜单与右键菜单。
 * 2) 但快捷键兜底逻辑原来写在 content.js 里，而 content.js 是 all_frames:false，
 *    只跑在顶层 frame。学习通的作业答题区、章节卡片常常挂在跨域 iframe 里，
 *    那些输入框既拿不到 user-select 解锁，也拿不到被拦截后的原生粘贴兜底。
 * 3) 因此把"选中/复制/粘贴/全选"这套能力单独抽成 all_frames 的小脚本，
 *    与面板 UI（content.js）彻底分开，互不覆盖、不会重复注册。
 *
 * 设计约束：
 * - 不创建任何 DOM 界面，不抢焦点，不改变页面原有行为；
 * - 只有在页面自己把按键拦掉（defaultPrevented）时才介入，绝不打断正常复制粘贴；
 * - 通过 DOM 自定义事件桥接到 preload，由主进程用 Chromium 原生编辑命令完成操作。
 */
(function () {
  'use strict';

  if (window.__DSH_EDIT_SUPPORT__) return;
  window.__DSH_EDIT_SUPPORT__ = true;

  var COMMANDS = { paste: 1, copy: 1, cut: 1, selectAll: 1, undo: 1, redo: 1 };

  function deepActiveElement() {
    var el = document.activeElement;
    try {
      while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
    } catch (_error) { /* ignore */ }
    return el;
  }

  function isTextEditable(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.isContentEditable) return true;
    var tag = String(el.tagName || '').toLowerCase();
    if (tag === 'textarea') return true;
    if (tag === 'input') {
      var type = String(el.type || 'text').toLowerCase();
      return ['text', 'search', 'url', 'tel', 'email', 'password', 'number', 'date',
        'datetime-local', 'month', 'week', 'time'].indexOf(type) !== -1;
    }
    return false;
  }

  function selectionText() {
    try {
      var el = deepActiveElement();
      if (isTextEditable(el) && typeof el.selectionStart === 'number' && typeof el.selectionEnd === 'number') {
        var start = Math.min(el.selectionStart, el.selectionEnd);
        var end = Math.max(el.selectionStart, el.selectionEnd);
        if (end > start) return String(el.value || '').slice(start, end);
      }
      var sel = window.getSelection ? window.getSelection() : null;
      return sel ? String(sel.toString()) : '';
    } catch (_error) {
      return '';
    }
  }

  // content script 在隔离世界，摸不到 preload 的 ipcRenderer，用 DOM 事件搭桥。
  function fire(command) {
    if (!COMMANDS[command]) return false;
    try {
      document.dispatchEvent(new CustomEvent('dsh-study-edit', { detail: { command: command } }));
      return true;
    } catch (_error) {
      return false;
    }
  }

  var STYLE_ID = 'dsh-edit-support-style';
  function injectStyle() {
    try {
      if (document.getElementById(STYLE_ID)) return;
      var host = document.head || document.documentElement;
      if (!host) return;
      var style = document.createElement('style');
      style.id = STYLE_ID;
      style.textContent = [
        // 学习通大量容器写了 user-select:none，鼠标拖不出选区，自然就没法复制
        'html body, html body p, html body span, html body td, html body th, html body li, html body div,',
        'html body h1, html body h2, html body h3, html body h4, html body h5, html body h6,',
        'html body pre, html body code, html body blockquote, html body label, html body figcaption,',
        'html body dt, html body dd, .questionLi, .questionLi *, .Zy_TItle, .mark_item, .TiMu,',
        '.Cy_TItle, .richText, .richText *, .answerList, .answerList *',
        '{ -webkit-user-select: text !important; user-select: text !important; }',
        'html body input, html body textarea, html body [contenteditable="true"],',
        'html body [contenteditable=""], html body [contenteditable="plaintext-only"]',
        '{ -webkit-user-select: text !important; user-select: text !important; cursor: text; }',
        // 拖拽题的可拖元素必须保持不可选中，否则一拖就变成拉选区
        'html body [draggable="true"], html body .ui-draggable, html body .drag-item,',
        'html body .dragable, html body .option-drag',
        '{ -webkit-user-select: none !important; user-select: none !important; }'
      ].join('\n');
      host.appendChild(style);
    } catch (_error) { /* ignore */ }
  }

  injectStyle();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', injectStyle, { once: true });
  }

  // 1) 快捷键兜底：等事件派发彻底结束后再看 defaultPrevented，
  //    页面监听器不管注册得多晚都跑不出这个窗口。
  document.addEventListener('keydown', function (event) {
    try {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      var key = String(event.key || '').toLowerCase();
      if (key !== 'c' && key !== 'v' && key !== 'x' && key !== 'a') return;
      setTimeout(function () {
        try {
          if (!event.defaultPrevented) return; // 没被拦，浏览器已经处理过了
          if (key === 'v') {
            if (!isTextEditable(deepActiveElement())) return;
            fire('paste');
            return;
          }
          if (key === 'c') {
            if (!selectionText()) return;
            fire('copy');
            return;
          }
          if (key === 'x') {
            if (!isTextEditable(deepActiveElement())) return;
            fire('cut');
            return;
          }
          if (key === 'a' && isTextEditable(deepActiveElement())) fire('selectAll');
        } catch (_error) { /* ignore */ }
      }, 0);
    } catch (_error) { /* ignore */ }
  }, true);

  // 2) 页面在 copy 事件里写空数据（"防复制"最常见的手段）时，把真实选中的文字塞回去
  document.addEventListener('copy', function (event) {
    try {
      if (event.defaultPrevented) return;
      var text = selectionText();
      if (!text || !event.clipboardData) return;
      if (!event.clipboardData.getData('text/plain')) {
        event.clipboardData.setData('text/plain', text);
      }
    } catch (_error) { /* ignore */ }
  }, true);

  // 3) 鼠标按下时把内联 user-select:none 就地改掉，覆盖 CSS 选择器管不到的内联样式
  document.addEventListener('mousedown', function (event) {
    try {
      var target = event.target;
      if (!target || !target.closest) return;
      var blocked = target.closest('[unselectable="on"], [style*="user-select: none"], [style*="user-select:none"]');
      if (blocked && blocked.style) {
        blocked.style.setProperty('-webkit-user-select', 'text', 'important');
        blocked.style.setProperty('user-select', 'text', 'important');
      }
    } catch (_error) { /* ignore */ }
  }, true);

  // 4) 右键菜单：站点常把 contextmenu 拦掉，这里补一个"复制/粘贴/全选"的原生菜单入口。
  //    主进程的 context-menu 事件在 webContents 级别触发，本身不受页面 preventDefault 影响，
  //    所以这里不需要额外做事，仅保留说明。
})();
