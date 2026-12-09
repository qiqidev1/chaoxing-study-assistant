/* ============================================================
 * 学习通助手 · 任务点门禁（Task-Point Gate）
 * 运行环境：MAIN world / document_start / all_frames
 *
 * 设计目标
 *  1) 任务点硬门禁 —— 当前章节存在任何未完成任务点时，禁止进入下一章节
 *  2) 未完成任务点自主识别 —— 三源交叉校验，不依赖超星自报的 .jobUnfinishCount
 *     · DOM 卡片态：.ans-attach-ct + .ans-job-icon
 *     · 页面数据态：window.attachments（job / isPassed）
 *     · 目录节点态：.posCatalog_active 内 .icon_Uncompleted
 *  3) 兜底阻断 —— 捕获阶段拦截对章节节点 [onclick^="getTeacherAjax"] 的点击，
 *     使任何"绕过 check() 直接点目录"的路径同样失效
 *  4) 可观测 —— 门禁状态写入 data-cx-gate 属性 + 面板提示，阻塞原因可直接读到
 *
 * 对外 API（window.CXStudyGate）
 *  .check(opts)      -> Promise<Result>   等待至全部完成或超时，供自动刷课推进前 await
 *  .snapshot()       -> Result            同步快照，不等待
 *  .report()         -> void              console 打印可读清单
 *  .setEnforce(b)    -> void              手动关闭/开启硬门禁（逃生阀）
 *  .bypassOnce()     -> void              放行下一次跳章点击
 * ============================================================ */
(function () {
  'use strict';

  if (window.__CX_STUDY_GATE_LOADED__) return;
  window.__CX_STUDY_GATE_LOADED__ = true;

  var TAG = '[学习通助手·门禁]';
  var DEFAULT_TIMEOUT_MS = 12 * 60 * 1000;   // 单章最长等待
  var POLL_MS = 2500;

  var state = {
    enforce: true,
    bypass: false,
    last: null,
    blockedNotified: 0,
    badge: null
  };

  /* ---------------- 工具 ---------------- */

  function qsa(sel, root) {
    try { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
    catch (e) { return []; }
  }

  function qs(sel, root) {
    try { return (root || document).querySelector(sel); }
    catch (e) { return null; }
  }

  function txt(el) {
    return (el && (el.textContent || '').replace(/\s+/g, ' ').trim()) || '';
  }

  function sleep(ms) {
    return new Promise(function (r) { setTimeout(r, ms); });
  }

  /* ---------------- 完成态解析 ---------------- */

  // 注意顺序：先判未完成，避免 "icon_Uncompleted" 被 /complete/i 误判为完成
  var UNDONE_RE = /(未完成|未開始|未开始|unfinished|icon_uncompleted|icon-undo|icon_undo)/i;
  var DONE_RE = /(已完成|完成|jobfinish|icon_completed|complete|finished|pass)/i;

  function iconState(icon) {
    if (!icon) return 'unknown';
    var blob = [
      icon.getAttribute('aria-label') || '',
      icon.getAttribute('title') || '',
      icon.getAttribute('data') || '',
      icon.className || '',
      txt(icon)
    ].join(' ');
    if (!blob) return 'unknown';
    if (UNDONE_RE.test(blob)) return 'undone';
    if (DONE_RE.test(blob)) return 'done';
    return 'unknown';
  }

  /* ---------------- 页面数据：window.attachments ---------------- */

  function attachmentMap() {
    var arr = [];
    try { arr = Array.isArray(window.attachments) ? window.attachments : []; } catch (e) { arr = []; }
    var map = Object.create(null);
    for (var i = 0; i < arr.length; i++) {
      var a = arr[i] || {};
      var p = a.property || {};
      var jid = a.jobid;
      if (jid == null) jid = p._jobid;
      if (jid == null) jid = p.jobid;
      if (jid == null) continue;
      map[String(jid)] = {
        isJob: !!a.job,
        isPassed: !!a.isPassed,
        name: p.name || p.title || p.bookname || p.attachmentName || '',
        mid: p.mid
      };
    }
    return map;
  }

  /* ---------------- 卡片扫描（当前章节任务点） ---------------- */

  function scanCards(doc) {
    var scope = doc || document;
    var cards = qsa('.ans-attach-ct', scope);
    var atts = attachmentMap();
    var out = [];

    for (var i = 0; i < cards.length; i++) {
      var ct = cards[i];
      var iframe = ct.querySelector('iframe');
      var src = (iframe && iframe.getAttribute('src')) || '';
      var modMatch = src.match(/\/ananas\/modules\/([a-z]+)\//i);
      var mod = modMatch ? modMatch[1].toLowerCase() : '';

      // jobid 来源：卡片 data 属性 / iframe data 属性
      var jobid = ct.getAttribute('data') || (iframe && iframe.getAttribute('data')) || '';
      var jidNum = '';
      if (jobid) {
        try {
          var pd = JSON.parse(jobid);
          jidNum = String(pd.jobid || pd._jobid || '');
        } catch (e) { /* 非常规 data，忽略 */ }
      }
      if (!jidNum) {
        var idAttr = ct.getAttribute('id') || '';
        var idm = idAttr.match(/(\d{5,})/);
        if (idm) jidNum = idm[1];
      }

      var meta = jidNum ? atts[jidNum] : null;
      var icon = ct.querySelector('.ans-job-icon');
      var domState = iconState(icon);

      // 标题：优先卡片标题节点，退化为附件元数据
      var titleEl = ct.querySelector('.ans-attach-title, .ans-attach-tit, .ans-attachment-tit, .attach-tit, .ans-job-tit, .attach-title');
      var title = txt(titleEl) || (meta && meta.name) || (mod ? MOD_CN[mod] || mod : '未命名任务点');

      // 是否任务点：attachments 明确 not-job 才算非任务点；否则按"有 jobid 即任务点"保守处理
      var isJob = meta ? meta.isJob : !!jidNum;

      // 真实完成判定：DOM 明确 done 才算完成；DOM 未知时回退 isPassed
      var done;
      if (domState === 'done') done = true;
      else if (domState === 'undone') done = false;
      else done = !!(meta && meta.isPassed);

      out.push({
        index: i,
        mod: mod,
        kind: MOD_CN[mod] || (mod || 'unknown'),
        title: title,
        jobid: jidNum,
        isJob: isJob,
        done: done,
        domState: domState,
        src: src
      });
    }

    return out;
  }

  var MOD_CN = {
    video: '视频',
    audio: '音频',
    doc: '文档',
    ppt: 'PPT',
    book: '图书',
    work: '作业/测验',
    insertdoc: '内嵌文档',
    pdf: 'PDF',
    hyperlink: '链接',
    timereader: '计时阅读',
    live: '直播'
  };

  /* ---------------- 目录节点扫描（全章视角） ---------------- */

  function scanCatalog(doc) {
    var scope = (doc && doc.querySelectorAll) ? doc : document;
    var active = qs('.posCatalog_active', scope);
    var result = { hasActive: !!active, undoneIcons: 0, activeName: '', unfinishedChapters: [] };

    if (active) {
      result.undoneIcons = qsa('.icon_Uncompleted, [class*="icon_Uncompleted"], .icon-undo', active).length;
      var nameEl = active.querySelector('.posCatalog_name');
      result.activeName = txt(nameEl) || txt(active).slice(0, 40);
      // 目录条目文字里直接写了"N个未完成"
      var m = txt(active).match(/(\d+)\s*个?\s*待完成/);
      if (m) result.undoneIcons = Math.max(result.undoneIcons, parseInt(m[1], 10));
    }

    var nodes = qsa('[onclick^="getTeacherAjax"]', scope);
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var ul = qsa('.icon_Uncompleted, [class*="icon_Uncompleted"], .icon-undo', el);
      var cntEl = el.parentElement ? el.parentElement.querySelector('.jobUnfinishCount') : null;
      var cnt = cntEl ? parseInt(cntEl.value || '0', 10) : 0;
      if (ul.length > 0 || cnt > 0) {
        result.unfinishedChapters.push({
          index: i,
          name: txt(el.querySelector('.posCatalog_name')) || txt(el).slice(0, 40),
          unfinish: Math.max(ul.length, cnt || 0)
        });
      }
    }

    return result;
  }

  /* ---------------- 综合判定 ---------------- */

  function evaluate(opts) {
    opts = opts || {};
    var cards = scanCards();
    var catalog = scanCatalog();

    var jobs = cards.filter(function (c) { return c.isJob; });
    var undoneJobs = jobs.filter(function (c) { return !c.done; });
    var unknownJobs = jobs.filter(function (c) { return !c.done && c.domState === 'unknown'; });

    var reasons = [];

    // 判据 1：任务点卡片必须全部完成
    if (undoneJobs.length > 0) {
      reasons.push('有 ' + undoneJobs.length + ' 个任务点未完成');
    }

    // 判据 2：目录当前节点不得残留未完成图标
    if (catalog.hasActive && catalog.undoneIcons > 0) {
      reasons.push('目录节点标记 ' + catalog.undoneIcons + ' 项未完成');
    }

    // 判据 3：页面上有任务点卡片却一个都没扫到（可能未渲染完）
    var rendered = cards.length > 0;
    if (!rendered && catalog.hasActive) {
      // 无卡片但目录说当前章有未完成 -> 继续等渲染
      if (catalog.undoneIcons > 0) reasons.push('任务点卡片尚未渲染');
    }

    var ok = reasons.length === 0;

    return {
      ok: ok,
      at: Date.now(),
      chapter: catalog.activeName,
      cardCount: cards.length,
      jobCount: jobs.length,
      doneCount: jobs.length - undoneJobs.length,
      undone: undoneJobs.map(function (c) {
        return { kind: c.kind, title: c.title, mod: c.mod, domState: c.domState };
      }),
      unknown: unknownJobs.map(function (c) { return c.title; }),
      catalogUndone: catalog.undoneIcons,
      unfinishedChapters: catalog.unfinishedChapters,
      reasons: reasons,
      cards: cards
    };
  }

  /* ---------------- 可观测：只写 DOM 属性，悬浮 UI 统一交给 content.js 主面板 ----------------
   * 页面上不出现独立门禁徽标，统一由助手主面板展示状态。
   * 主面板（isolated world）读 data-cx-gate 与 data-cx-gate-info 渲染统一状态条。
   */

  function publish(res) {
    var root = document.documentElement;
    if (!root) return;
    try {
      root.setAttribute('data-cx-gate', res.ok ? 'pass' : 'block');
      var brief = {
        ok: !!res.ok,
        at: Date.now(),
        chapter: res.chapter || '',
        jobCount: res.jobCount || 0,
        doneCount: res.doneCount || 0,
        undone: (res.undone || []).slice(0, 8),
        catalogUndone: res.catalogUndone || 0,
        reasons: (res.reasons || []).slice(0, 3)
      };
      root.setAttribute('data-cx-gate-info', JSON.stringify(brief));
    } catch (e) { /* 属性写失败不影响门禁判定 */ }
  }

  function paint(res) {
    publish(res);
  }

  /* 页面有任务点/目录时低频刷新状态，让主面板随时能显示当前章节进度 */
  function hasGateSurface() {
    try {
      return !!(document.querySelector('.ans-attach-ct') ||
                document.querySelector('#prevNextFocusNext') ||
                document.querySelector('.posCatalog_active') ||
                document.querySelector('.posCatalog_select'));
    } catch (e) { return false; }
  }

  function refreshStatus() {
    if (!hasGateSurface()) {
      // 离开课程页 / 章节切换的空窗：撤掉旧状态，避免胶囊一直亮着上一章的结论
      try {
        document.documentElement.removeAttribute('data-cx-gate');
        document.documentElement.removeAttribute('data-cx-gate-info');
      } catch (e) {}
      return;
    }
    try {
      var r = evaluate();
      state.last = r;
      paint(r);
    } catch (e) { /* 页面切换瞬间 DOM 不稳定，忽略 */ }
  }

  function report(res) {
    res = res || state.last || evaluate();
    console.groupCollapsed(TAG + (res.ok ? ' 通过' : ' 阻塞') + ' — ' + (res.chapter || '当前章节'));
    console.log('任务点：' + res.doneCount + '/' + res.jobCount);
    if (res.undone.length) console.table(res.undone);
    if (res.catalogUndone) console.warn('目录未完成标记：' + res.catalogUndone);
    if (res.reasons.length) console.warn('阻塞原因：' + res.reasons.join('；'));
    console.groupEnd();
    return res;
  }

  /* ---------------- 兜底：捕获阶段阻断跳章点击 ---------------- */

  function guardClick(ev) {
    if (!state.enforce) return;
    if (state.bypass) { state.bypass = false; return; }

    var t = ev.target;
    if (!t || t.nodeType !== 1) return;

    var node = null;
    if (t.closest) node = t.closest('[onclick^="getTeacherAjax"]');
    if (!node) return;

    // 只拦"进入下一章/跳章"性质的节点：当前激活节点自身的点击放行（那是超星自己的展开行为）
    var isActive = node.classList && node.classList.contains('posCatalog_active');
    if (isActive) return;

    var res = evaluate();
    if (res.ok) return;

    // 用户自己点目录时始终放行：门禁只约束脚本的自动跳章，
    // 不能用“硬门禁”把用户的手动导航也锁死。
    // 浏览器真实点击 isTrusted=true；脚本触发的 element.click() 是 false。
    if (ev.isTrusted) {
      state.last = res;
      paint(res);
      return;
    }

    ev.preventDefault();
    ev.stopImmediatePropagation();
    state.last = res;
    paint(res);

    // 每 6 秒最多提示一次，避免刷屏
    var now = Date.now();
    if (now - state.blockedNotified > 6000) {
      state.blockedNotified = now;
      try {
        if (window.top && window.top.$msgwc && window.top.$msgwc.warn) {
          window.top.$msgwc.warn({
            content: '学习通助手：当前章节还有 ' + res.undone.length + ' 个任务点未完成，已阻止进入下一章节。',
            duration: 4000
          });
        }
      } catch (e) { /* 跨域忽略 */ }
      console.warn(TAG + ' 已阻止跳章，未完成任务点：', res.undone);
    }
  }

  document.addEventListener('click', guardClick, true);
  document.addEventListener('mousedown', function (ev) {
    // 某些超星版本用 mousedown 触发 getTeacherAjax，同样兜底
    guardClick(ev);
  }, true);

  /* ---------------- 主 API：check() 等待至完成 ---------------- */

  function check(opts) {
    opts = opts || {};
    var timeout = opts.timeoutMs || DEFAULT_TIMEOUT_MS;
    var poll = opts.pollMs || POLL_MS;
    var quiet = !!opts.quiet;
    var start = Date.now();
    var rounds = 0;

    return new Promise(function (resolve) {
      function tick() {
        var res = evaluate();
        state.last = res;

        if (res.ok) {
          if (!quiet) {
            console.log(TAG + ' 门禁通过：' + res.doneCount + '/' + res.jobCount + ' 任务点已完成，允许进入下一章节。');
          }
          paint(res);
          try { document.documentElement.setAttribute('data-cx-gate', 'pass'); } catch (e) {}
          resolve(res);
          return;
        }

        rounds++;
        try { document.documentElement.setAttribute('data-cx-gate', 'block'); } catch (e) {}

        if (!quiet && rounds % 4 === 1) {
          console.log(TAG + ' 等待任务点完成（第 ' + rounds + ' 轮）：' + res.reasons.join('；'),
            res.undone);
          paint(res);
        }

        if (Date.now() - start >= timeout) {
          res.timeout = true;
          res.waitedMs = Date.now() - start;
          console.warn(TAG + ' 门禁等待超时，仍有 ' + res.undone.length + ' 个任务点未完成。', res.undone);
          paint(res);
          resolve(res);
          return;
        }

        setTimeout(tick, poll);
      }
      tick();
    });
  }

  /* ---------------- 导出 ---------------- */

  window.CXStudyGate = {
    version: '1.2.0',
    check: check,
    snapshot: function () { var r = evaluate(); state.last = r; return r; },
    report: report,
    scanCards: scanCards,
    scanCatalog: scanCatalog,
    setEnforce: function (b) {
      state.enforce = !!b;
      console.log(TAG + ' 硬门禁 ' + (state.enforce ? '已开启' : '已关闭'));
    },
    bypassOnce: function () {
      state.bypass = true;
      console.warn(TAG + ' 下次跳章点击将放行一次');
    },
    state: state
  };

  try {
    // 门禁状态对外可观测（供统一面板读取），只在任务点页面上轮询
    setTimeout(refreshStatus, 2500);
    setInterval(refreshStatus, 5000);
  } catch (e) {}

  console.log(TAG + ' 已就绪 v1.2.0（任务点识别 + 自动推进保护 + 统一状态出口）');
})();
