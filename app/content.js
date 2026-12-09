// ==UserScript==
// @name         学习通助手（自动答题）
// @namespace    https://github.com/qiqidev1/chaoxing-study-assistant
// @version      8.0.0
// @description  学习通助手桌面版：只处理当前打开的课程或作业；AI 答疑、自动答题与智能刷课；默认阻止考试。
// @author       DeepSeek Study Assistant contributors
// @license      MIT
// @match        https://*.chaoxing.com/*
// @match        https://*.chaoxing.cn/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_xmlhttpRequest
// @connect      api.deepseek.com
// @run-at       document-idle
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  /* ============================================================
   * 0. 常量与配置
   * ============================================================ */

  const VERSION = '8.0.0';
  const APP_ID = 'ds-study-assistant-host';

  // 键名沿用 2.x，升级后旧 API Key 不会丢
  const KEY_API = 'ds_study_api_key';
  const KEY_API_URL = 'ds_study_api_url';
  const KEY_MODEL = 'ds_study_model';
  const KEY_CFG = 'ds_study_hw_cfg';
  const KEY_RUN = 'ds_study_hw_run';
  const KEY_PANEL_TAB = 'ds_panel_tab_v740';
  const STUDY_CFG_KEY = 'study_cfg_v2';
  const DEFAULT_STUDY_CFG = {
    rate: 1.5,
    volume: 0,
    muted: true,
    mode: 'job',
    jumpMode: 'smart',
    videoQuizMode: 'ai',
    restudy: false,
    forceLearn: false,
    restartAfterDone: false,
    goFirstTask: true,
    customEditor: true,
    faceNotify: true,
    autoPlay: true,
    docAuto: true,
    chapterQuiz: true,
    linkAuto: true,
    taskWaitMs: 'auto',
    autoNext: true,
    keepAlive: true,
    autoSubmitTask: true,
    enabled: false,
  };



  // ---- 多模型服务商表 ----------------------------------------------------
  // 这里只描述“怎么发请求”，题目拼装、解析、填写三条链路完全共用。
  // 想再加一家模型，往这张表里添一项就够，业务代码一行都不用动。
  const KEY_PROVIDER = 'ds_study_provider';

  const PROVIDERS = {
    deepseek: {
      label: 'DeepSeek 官方',
      kind: 'openai',
      base: 'https://api.deepseek.com',
      path: '/chat/completions',
      models: [
        ['deepseek-chat', 'deepseek-chat（V3.2，日常作业首选）'],
        ['deepseek-reasoner', 'deepseek-reasoner（推理更稳，慢一些）'],
      ],
      defaultModel: 'deepseek-chat',
      keyUrl: 'https://platform.deepseek.com/api_keys',
      keyHint: 'sk-…（platform.deepseek.com 创建）',
    },
    kimi: {
      label: 'Kimi（月之暗面）',
      kind: 'openai',
      base: 'https://api.moonshot.cn',
      path: '/v1/chat/completions',
      models: [
        ['kimi-latest', 'kimi-latest（自动用最新 K 系列）'],
        ['kimi-k2-0905-preview', 'kimi-k2-0905-preview（K2，长上下文）'],
        ['moonshot-v1-32k', 'moonshot-v1-32k'],
        ['moonshot-v1-128k', 'moonshot-v1-128k'],
        ['moonshot-v1-8k', 'moonshot-v1-8k（最快最便宜）'],
      ],
      defaultModel: 'kimi-latest',
      keyUrl: 'https://platform.moonshot.cn/console/api-keys',
      keyHint: 'sk-…（platform.moonshot.cn 创建）',
    },
    openai: {
      label: 'OpenAI / GPT',
      kind: 'openai',
      base: 'https://api.openai.com',
      path: '/v1/chat/completions',
      models: [
        ['gpt-4o-mini', 'gpt-4o-mini（便宜够用）'],
        ['gpt-4o', 'gpt-4o（综合强）'],
        ['gpt-4.1', 'gpt-4.1'],
        ['gpt-4.1-mini', 'gpt-4.1-mini'],
      ],
      defaultModel: 'gpt-4o-mini',
      keyUrl: 'https://platform.openai.com/api-keys',
      keyHint: 'sk-proj-…（platform.openai.com 创建）',
    },
    claude: {
      label: 'Claude（Anthropic）',
      kind: 'anthropic',
      base: 'https://api.anthropic.com',
      path: '/v1/messages',
      models: [
        ['claude-sonnet-4-20250514', 'claude-sonnet-4（推荐）'],
        ['claude-3-7-sonnet-latest', 'claude-3.7-sonnet'],
        ['claude-3-5-haiku-latest', 'claude-3.5-haiku（快）'],
        ['claude-opus-4-1-20250805', 'claude-opus-4.1（最强，贵）'],
      ],
      defaultModel: 'claude-sonnet-4-20250514',
      keyUrl: 'https://console.anthropic.com/settings/keys',
      keyHint: 'sk-ant-…（console.anthropic.com 创建）',
    },
    doubao: {
      label: '豆包（火山方舟）',
      kind: 'openai',
      base: 'https://ark.cn-beijing.volces.com',
      path: '/api/v3/chat/completions',
      models: [
        ['doubao-seed-1-6-250615', 'doubao-seed-1.6（推荐）'],
        ['doubao-1-5-pro-32k-250115', 'doubao-1.5-pro-32k'],
        ['doubao-pro-32k', 'doubao-pro-32k'],
        ['doubao-lite-32k', 'doubao-lite-32k（快）'],
      ],
      defaultModel: 'doubao-seed-1-6-250615',
      keyUrl: 'https://console.volcengine.com/ark',
      keyHint: '方舟 API Key（不是 AK/SK）',
    },
    custom: {
      label: '自定义 / 中转站（OpenAI 兼容）',
      kind: 'openai',
      base: '',
      path: '/chat/completions',
      models: [],
      defaultModel: '',
      keyUrl: '',
      keyHint: '中转站发给你的 key',
    },
  };
  const API_URL = 'https://api.deepseek.com/chat/completions';
  const BATCH_LIMIT = 5;
  const BATCH_CHAR_LIMIT = 18000;
  const MAX_STEM_CHARS = 4000;
  const MAX_LOG_LINES = 240;

  const DEFAULT_CFG = {
    targetScore: 100,
    jitter: 0,
    autoScan: true,
    autoAnswer: true,
    autoNext: true,
    skipLowConfidence: false,
    confThreshold: 0.35,
    wrongMode: 'random', // random | blank
    forceNonHomework: false,
    blockExam: true, // 考试、监考、在线测试默认阻止
    delayMs: 700,
    applyDelay: 150,
    maxPages: 15,
  };

  // 题目容器候选（按命中优先级排列）。页面适配更新会通过 __CX_SELECTORS__ 覆盖这些默认项。
  const DEFAULT_QUESTION_SELECTORS = [
    '.questionLi',
    '.TiMu',
    '.queBox',
    '.question-item',
    '.questionItem',
    '.question_box',
    '.TiMuList > .TiMu',
    '[data-questionid]',
    '[data-question-id]',
    '[data-qid]',
    '.Zy_TItle ~ .Zy_ulTop'
  ].join(',');
  function adapterSelectors(key, fallback) {
    try {
      const value = typeof window.__CX_SELECTORS__ === 'function' ? window.__CX_SELECTORS__(key) : '';
      return value || fallback;
    } catch (_error) {
      return fallback;
    }
  }
  const QUESTION_SELECTORS = adapterSelectors('questionContainers', DEFAULT_QUESTION_SELECTORS);

  const OPTION_LIST_HINTS = ['.Zy_ulTop', '.mark_letter', '.answerList', '.optionList', '.answer_list', '.queUl'];

  // 超星 mooc2 作业页的选项是 div.answerBg（没有 input），靠 onclick="addChoice(this)" 切换；
  // 选项字母在 span.num_option[data]（单选/判断）或 span.num_option_dx[data]（多选）里，
  // 选中状态是那两个 span 上的 check_answer / check_answer_dx class，
  // 真实答案值写在 input#answer<qid>.value 里（判断题是 "true"/"false"）。
  const OPTION_NODE_SELECTORS = adapterSelectors(
    'optionNodes',
    '.answerBg, .answerBg_dx, [qid][role="radio"], [qid][role="checkbox"]',
  );

  const TYPENAME_MAP = [
    [/单选题?|单项选择题?/, 'single'],
    [/多选题?|多项选择题?/, 'multiple'],
    [/判断题?/, 'judge'],
    [/填空题?|完形填空/, 'fill'],
    [/简答题?|论述题?|问答题?|计算题?|名词解释|材料分析题?|案例分析题?|作文|其他/, 'essay'],
    [/连线题?|排序题?|匹配题?|拖动题?/, 'unsupported'],
  ];

  const TYPE_WORDS = [
    ['multiple', /多选/],
    ['single', /单选/],
    ['judge', /判断/],
    ['fill', /填空/],
    ['essay', /简答|论述|问答|计算|名词解释|材料分析|案例分析|分析题/],
    ['unsupported', /连线|排序|划线|匹配|拖动/]
  ];

  const FORBIDDEN_CLICK_RE = /提交|交卷|保存并提交|发布|删除|重置|清空|退出|返回|上一/;
  const NEXT_CLICK_RE = /^(?:下一?页|下一页|下一题|next|›|»|继续答题|继续)$/i;
  const NOTICE_DEFAULT = '只处理你当前打开的页面，不会遍历其他课程；本工具不会点击「提交 / 交卷」。';

  const state = {
    running: false,
    paused: false,
    busy: false,
    picking: false,
    questions: [],
    extra: [],
    nextId: 1,
    pageIndex: 0,
    logs: 0,
    stats: { total: 0, answered: 0, correctPlan: 0, wrongPlan: 0, skipped: 0, expected: 0 },
    abort: null,
    stopReason: '',
    fatal: '',
    abortPages: false,
    limit: 0,
    pageTask: null,
    undoneLoading: false,
    overviewTasks: [],
    studyCfg: Object.assign({}, DEFAULT_STUDY_CFG),
    activeTab: 'scan',
    tabScroll: { scan: 0, work: 0, study: 0 },
    tabScrollRestoreUntil: 0,
    panelTabInitialized: false,
    workInfoBusy: false,
  };

  if (document.getElementById(APP_ID)) {
    return;
  }
  if (!document.documentElement) {
    return;
  }
  if (window.top !== window.self) {
    // 顶层才挂面板；内嵌 iframe 里由顶层脚本跨帧访问（同源）
    return;
  }

  /* ============================================================
   * 1. 存储 / 工具
   * ============================================================ */

  function getStoredValue(key, fallback) {
    try {
      if (typeof GM_getValue === 'function') {
        const value = GM_getValue(key, fallback);
        return value === undefined ? fallback : value;
      }
      const value = localStorage.getItem(`ds_study_${key}`);
      return value === null ? fallback : value;
    } catch (_error) {
      return fallback;
    }
  }

  function setStoredValue(key, value) {
    try {
      if (typeof GM_setValue === 'function') {
        GM_setValue(key, value);
      } else {
        localStorage.setItem(`ds_study_${key}`, value);
      }
    } catch (_error) {
      // 忽略存储失败
    }
  }

  function deleteStoredValue(key) {
    try {
      if (typeof GM_deleteValue === 'function') {
        GM_deleteValue(key);
      } else if (typeof GM_setValue === 'function') {
        GM_setValue(key, '');
      } else {
        localStorage.removeItem(`ds_study_${key}`);
      }
    } catch (_error) {
      // 忽略
    }
  }

  function readJson(key, fallback) {
    try {
      const raw = getStoredValue(key, '');
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : fallback;
    } catch (_error) {
      return fallback;
    }
  }

  function readCfg() {
    const stored = readJson(KEY_CFG, {});
    return Object.assign({}, DEFAULT_CFG, stored);
  }

  function saveCfg(patch) {
    const next = Object.assign({}, readCfg(), patch || {});
    setStoredValue(KEY_CFG, JSON.stringify(next));
    mirrorExamGuard(next.blockExam !== false);
    return next;
  }

  /* 用页面级标记同步考试保护状态。 */
  function mirrorExamGuard(block) {
    const value = block ? '1' : '0';
    try {
      localStorage.setItem('cx_exam_guard_enabled', value);
      document.documentElement.setAttribute('data-cx-exam-guard', value);
    } catch (_error) {
      // 忽略存储失败
    }
  }

  function readRun() {
    return readJson(KEY_RUN, null);
  }

  function saveRun(run) {
    setStoredValue(KEY_RUN, JSON.stringify(run));
  }

  function clearRun() {
    deleteStoredValue(KEY_RUN);
  }

  function timeNowText() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }

  function cleanText(value) {
    return String(value === undefined || value === null ? '' : value)
      .replace(/\u00a0/g, ' ')
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n[ \t]+/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function textOf(el) {
    if (!el) return '';
    const raw = typeof el.innerText === 'string' ? el.innerText : el.textContent;
    return cleanText(raw);
  }

  function truncate(value, limit) {
    const text = String(value || '');
    return text.length <= limit ? text : `${text.slice(0, limit)}…`;
  }

  function escapeHtml(value) {
    return String(value || '').replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[ch]));
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms || 0)));
  }

  function clamp(value, min, max) {
    const n = Number(value);
    const safe = Number.isFinite(n) ? n : min;
    return Math.min(max, Math.max(min, safe));
  }

  function runtimeRequest(message) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(message, (response) => {
          const err = chrome.runtime.lastError;
          if (err) resolve({ ok: false, error: err.message });
          else resolve(response || { ok: false, error: '后台无响应' });
        });
      } catch (e) {
        resolve({ ok: false, error: String(e && e.message || e) });
      }
    });
  }

  function workIdOfPage() {
    try { return new URL(location.href).searchParams.get('workId') || ''; } catch (_e) { return ''; }
  }

  function fire(el, type) {
    if (!el) return;
    try {
      const event = el.ownerDocument.createEvent('HTMLEvents');
      event.initEvent(type, true, true);
      el.dispatchEvent(event);
    } catch (_error) {
      try {
        el.dispatchEvent(new Event(type, { bubbles: true }));
      } catch (_ignored) {
        // 忽略
      }
    }
  }

  function isDisplayed(el) {
    if (!el) return false;
    if (el.disabled) return false;
    if (el.hidden) return false;
    const doc = el.ownerDocument;
    try {
      const style = doc.defaultView.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    } catch (_error) {
      // 忽略
    }
    return true;
  }

  function waitFor(predicate, timeoutMs = 8000, stepMs = 200) {
    return new Promise((resolve) => {
      const started = Date.now();
      (function tick() {
        let value = false;
        try {
          value = predicate();
        } catch (_error) {
          value = false;
        }
        if (value) {
          resolve(true);
          return;
        }
        if (Date.now() - started >= timeoutMs) {
          resolve(false);
          return;
        }
        setTimeout(tick, stepMs);
      })();
    });
  }

  function shuffle(list) {
    const arr = list.slice();
    for (let i = arr.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  /* ============================================================
   * 2. 面板（Shadow DOM）
   * ============================================================ */

  const pageStyle = document.createElement('style');
  pageStyle.id = 'ds-study-assistant-page-style';
  pageStyle.textContent = `
    [data-ds-hw-plan="correct"] { outline: 2px solid #16a34a !important; outline-offset: 2px !important; }
    [data-ds-hw-plan="wrong"]   { outline: 2px solid #f59e0b !important; outline-offset: 2px !important; }
    [data-ds-hw-plan="skip"]    { outline: 2px dashed #94a3b8 !important; outline-offset: 2px !important; }
    [data-ds-hw-picked="1"]     { outline: 3px solid #2563eb !important; outline-offset: 3px !important; }
  `;
  (document.head || document.documentElement).appendChild(pageStyle);

  const host = document.createElement('div');
  host.id = APP_ID;
  host.style.setProperty('all', 'initial');
  host.style.setProperty('position', 'fixed');
  host.style.setProperty('inset', '0');
  host.style.setProperty('width', '0');
  host.style.setProperty('height', '0');
  host.style.setProperty('z-index', '2147483647');
  document.documentElement.appendChild(host);

  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `
    <style>
      :host { all: initial; }
      *, *::before, *::after { box-sizing: border-box; }
      button, input, select, textarea { font: inherit; }

      .launcher {
        position: fixed; right: 22px; bottom: 22px;
        display: inline-flex; align-items: stretch;
        border-radius: 23px; overflow: hidden;
        background: linear-gradient(145deg, #0f2f6d, #1d4ed8 58%, #4338ca);
        color: #fff; box-shadow: 0 10px 26px rgba(15,47,109,.38);
        z-index: 2147483647;
        font-family: "Microsoft YaHei", "PingFang SC", system-ui, sans-serif;
        font-size: 13px; font-weight: 750; letter-spacing: .2px;
        transition: transform .16s ease, box-shadow .16s ease;
      }
      .launcher:hover { transform: translateY(-2px); box-shadow: 0 14px 32px rgba(15,47,109,.46); }
      .launcher[hidden] { display: none; }
      .launcher > button {
        border: 0; background: transparent; color: #fff; cursor: pointer;
        font: inherit; letter-spacing: inherit;
        display: inline-flex; align-items: center; justify-content: center;
      }
      .launcher-main { height: 46px; padding: 0 14px 0 13px; gap: 7px; }
      .launcher-main:hover { background: rgba(255,255,255,.1); }
      .launcher .dot {
        width: 8px; height: 8px; border-radius: 50%; background: #94a3b8;
        box-shadow: 0 0 0 3px rgba(255,255,255,.16); flex: 0 0 auto;
      }
      .launcher[data-gate="pass"] .dot { background: #34d399; box-shadow: 0 0 0 3px rgba(52,211,153,.24); }
      .launcher[data-gate="block"] .dot { background: #fb7185; box-shadow: 0 0 0 3px rgba(251,113,133,.28); }
      .statebox {
        padding: 8px 10px; border: 1px solid #e2e8f0; border-left-width: 3px;
        border-radius: 9px; background: #fff; font-size: 11.5px; color: #334155;
        white-space: pre-wrap; line-height: 1.55;
      }
      .statebox[data-state="pass"]  { border-left-color: #16a34a; background: #f0fdf4; color: #14532d; }
      .statebox[data-state="block"] { border-left-color: #ef4444; background: #fef2f2; color: #7f1d1d; }
      .statebox[data-state="idle"]  { border-left-color: #cbd5e1; color: #64748b; }

      .panel {
        position: fixed; top: 10px; right: 10px;
        width: min(680px, calc(100vw - 20px));
        height: min(740px, calc(100vh - 20px));
        max-height: calc(100vh - 20px);
        display: flex; flex-direction: column; overflow: hidden;
        border: 1px solid rgba(148,163,184,.38); border-radius: 16px;
        background: #f8fafc; color: #172033;
        box-shadow: 0 24px 70px rgba(15,23,42,.26);
        font-family: "Microsoft YaHei", "PingFang SC", system-ui, sans-serif;
        font-size: 13px; line-height: 1.5; z-index: 2147483647;
      }
      .panel[hidden] { display: none; }
      .face-notice {
        position: fixed; top: 18px; left: 50%; z-index: 2147483647;
        width: min(520px, calc(100vw - 32px)); padding: 12px 14px;
        transform: translateX(-50%);
        border: 1px solid #fecaca; border-left: 4px solid #ef4444;
        border-radius: 12px; background: #fff7f7; color: #7f1d1d;
        box-shadow: 0 16px 42px rgba(127,29,29,.2);
        font-family: "Microsoft YaHei", "PingFang SC", system-ui, sans-serif;
        font-size: 12px; line-height: 1.55;
      }
      .face-notice[hidden] { display: none; }
      .face-notice-head { display: flex; align-items: center; gap: 8px; margin-bottom: 3px; }
      .face-notice-head strong { flex: 1; font-size: 13px; }
      .face-notice p { margin: 0; color: #991b1b; }
      .face-notice button {
        border: 0; border-radius: 7px; background: #b91c1c; color: #fff;
        padding: 5px 10px; cursor: pointer; font-size: 11px; font-weight: 750;
      }

      .header {
        display: flex; align-items: center; gap: 8px;
        padding: 12px 14px; background: #14213d; color: #fff; flex: 0 0 auto;
      }
      .brand { flex: 1; min-width: 0; font-size: 14px; font-weight: 700; }
      .brand .ver { opacity: .55; font-size: 11px; font-weight: 500; margin-left: 4px; }
      .badge {
        flex: 0 0 auto; padding: 3px 9px; border-radius: 999px;
        background: rgba(255,255,255,.14); color: #dbeafe; font-size: 11px; font-weight: 600;
      }
      .badge.working { background: rgba(37,99,235,.45); color: #eff6ff; }
      .badge.paused  { background: rgba(245,158,11,.3); color: #fef3c7; }
      .badge.error   { background: rgba(220,38,38,.35); color: #fee2e2; }
      .badge.done    { background: rgba(22,163,74,.35); color: #dcfce7; }
      .icon {
        width: 28px; height: 28px; border: 0; border-radius: 8px;
        background: rgba(255,255,255,.1); color: #fff; cursor: pointer; font-size: 17px; line-height: 1;
      }

      .body { min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 12px 14px 16px; }

      .notice {
        margin-bottom: 10px; padding: 8px 10px; border: 1px solid #bfdbfe; border-radius: 9px;
        background: #eff6ff; color: #1e3a8a; font-size: 11.5px;
      }
      .notice.warn { border-color: #fde68a; background: #fffbeb; color: #92400e; }

      .guardbar {
        display: flex; align-items: center; gap: 8px; margin-bottom: 10px;
        padding: 8px 10px; border: 1px solid #fecdd3; border-radius: 10px;
        background: #fff1f2; color: #881337;
      }
      .guardbar[data-block="0"] { border-color: #bbf7d0; background: #f0fdf4; color: #14532d; }
      .guardbar .guard-label { flex: 1; min-width: 0; font-size: 11.5px; font-weight: 650; }
      .guardbar .guard-sub { display: block; color: #64748b; font-size: 10px; font-weight: 500; }
      .guard-toggle {
        flex: 0 0 auto; min-width: 92px; padding: 6px 9px; border: 1px solid #fb7185;
        border-radius: 8px; background: #fff; color: #be123c; cursor: pointer;
        font-size: 11px; font-weight: 800;
      }
      .guardbar[data-block="0"] .guard-toggle { border-color: #22c55e; color: #15803d; }

      .work-section {
        margin-bottom: 10px; padding: 9px 10px; border: 1px solid #dbeafe;
        border-radius: 10px; background: #fff;
      }
      .work-head { display: flex; align-items: center; gap: 7px; margin-bottom: 7px; }
      .work-head strong { flex: 1; color: #1e3a8a; font-size: 12px; }
      .work-head .mini {
        padding: 4px 8px; border: 1px solid #bfdbfe; border-radius: 7px;
        background: #eff6ff; color: #1d4ed8; cursor: pointer; font-size: 10.5px; font-weight: 700;
      }
      .work-head .mini:disabled { cursor: wait; opacity: .55; }
      .work-list { display: grid; gap: 5px; max-height: 260px; overflow-y: auto; }
      .work-empty { padding: 8px 4px; color: #64748b; font-size: 11px; text-align: center; }
      .work-item {
        display: block; padding: 7px 8px; border: 1px solid #e2e8f0; border-left: 3px solid #f59e0b;
        border-radius: 8px; background: #fffbeb; color: #1f2937; text-decoration: none;
      }
      .work-item:hover { border-color: #fcd34d; background: #fefce8; }
      .work-title { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11.5px; font-weight: 700; }
      .work-meta { display: flex; flex-wrap: wrap; gap: 3px 6px; margin-top: 2px; color: #64748b; font-size: 10px; }
      .work-meta .status { margin-left: auto; color: #b45309; font-weight: 700; }
      .work-hint { margin-top: 5px; color: #94a3b8; font-size: 10px; }
      .mode-tabs {
        display: grid; grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 4px; margin: 0 0 12px; padding: 4px;
        border: 1px solid #dbe4f0; border-radius: 12px; background: #eef3f9;
      }
      .mode-tab {
        min-width: 0; padding: 8px 10px; border: 1px solid transparent; border-radius: 9px;
        background: transparent; color: #526174; cursor: pointer; text-align: left;
        transition: background .15s ease, border-color .15s ease, color .15s ease;
      }
      .mode-tab:hover { background: rgba(255,255,255,.68); color: #172033; }
      .mode-tab[aria-selected="true"] {
        border-color: #cbd8e8; background: #fff; color: #14213d;
        box-shadow: 0 2px 8px rgba(15,23,42,.08);
      }
      .mode-tab:focus-visible { outline: 3px solid rgba(37,99,235,.25); outline-offset: 1px; }
      .mode-tab strong { display: block; font-size: 12.5px; line-height: 1.3; }
      .mode-tab span { display: block; margin-top: 2px; color: #7b8797; font-size: 10px; line-height: 1.35; }
      .tab-pane[hidden] { display: none; }
      .workspace {
        margin-bottom: 10px; padding: 12px; border: 1px solid #dbe4f0;
        border-radius: 12px; background: #fff;
      }
      .workspace[data-work="scan"] { border-color: #dbeafe; }
      .workspace[data-work="answer"] { border-color: #fde68a; background: #fffefa; }
      .workspace[data-work="study"] { border-color: #bbf7d0; background: #f9fffb; }
      .workspace-head {
        display: flex; align-items: center; gap: 10px; margin-bottom: 10px;
        padding-bottom: 9px; border-bottom: 1px solid #edf1f6;
      }
      .workspace-copy { flex: 1; min-width: 0; }
      .workspace-copy strong { display: block; color: #14213d; font-size: 14px; }
      .workspace-copy span { display: block; margin-top: 2px; color: #677489; font-size: 10.5px; }
      .workspace-status { flex: 0 0 auto; color: #64748b; font-size: 10.5px; font-weight: 700; }
      .info-card {
        margin: 9px 0; padding: 9px 10px; border: 1px solid #e5ebf3; border-radius: 10px;
        background: #fbfcfe;
      }
      .info-head { display: flex; align-items: center; gap: 8px; margin-bottom: 7px; }
      .info-head strong { flex: 1; color: #24324a; font-size: 11.5px; }
      .info-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 5px 10px; }
      .info-row {
        display: grid; grid-template-columns: 62px minmax(0, 1fr); gap: 6px;
        min-width: 0; color: #334155; font-size: 10.5px;
      }
      .info-row > span:first-child { color: #7b8797; }
      .info-row > span:last-child { overflow-wrap: anywhere; font-weight: 650; }
      .info-block {
        margin-top: 7px; padding: 7px 8px; border: 1px solid #edf1f6; border-radius: 8px;
        background: #fff; color: #475569; font-size: 10.5px; line-height: 1.55; white-space: pre-wrap;
        max-height: 120px; overflow-y: auto;
      }
      .info-empty { color: #94a3b8; }
      .file-list { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 6px; }
      .file-chip {
        display: inline-flex; align-items: center; gap: 4px; max-width: 100%;
        padding: 4px 7px; border: 1px solid #dbe4f0; border-radius: 7px;
        background: #fff; color: #475569; font-size: 10px;
      }
      .file-chip[data-ok="1"] { border-color: #bbf7d0; background: #f0fdf4; color: #166534; }
      .file-chip[data-ok="0"] { border-color: #fed7aa; background: #fff7ed; color: #9a3412; }
      .answer-settings { display: grid; gap: 9px; margin-top: 9px; }
      .study-section {
        margin-bottom: 10px; padding: 9px 10px; border: 1px solid #d1fae5;
        border-radius: 10px; background: #f0fdf4;
      }
      .mode-card { min-width: 0; margin-bottom: 0; }
      .mode-top { display: flex; align-items: center; gap: 7px; }
      .mode-copy { flex: 1; min-width: 0; }
      .mode-copy strong { display: block; color: #172033; font-size: 12.5px; }
      .mode-copy span { display: block; margin-top: 1px; color: #64748b; font-size: 10.5px; }
      .mode-btn {
        flex: 0 0 auto; min-width: 74px; min-height: 31px; padding: 5px 10px;
        border: 1px solid #2563eb; border-radius: 8px; background: #2563eb;
        color: #fff; cursor: pointer; font-size: 11px; font-weight: 800;
      }
      .mode-btn:hover:not(:disabled) { background: #1d4ed8; }
      .mode-btn[data-on="1"] { border-color: #f59e0b; background: #fff7ed; color: #9a3412; }
      .mode-btn:disabled { cursor: wait; opacity: .58; }
      .mode-status {
        margin-top: 8px; padding: 6px 8px; border-radius: 7px; background: rgba(241,245,249,.9);
        color: #475569; font-size: 10.5px; white-space: pre-wrap;
      }
      .mode-stats {
        display: grid; grid-template-columns: repeat(4, minmax(0,1fr));
        gap: 5px; margin-top: 7px;
      }
      .mode-stat {
        padding: 5px 3px; border: 1px solid #e2e8f0; border-radius: 7px;
        background: #fff; text-align: center;
      }
      .mode-stat b { display: block; color: #1e3a8a; font-size: 13px; line-height: 1.2; }
      .mode-stat span { color: #64748b; font-size: 9.5px; }
      .study-row { display: flex; align-items: center; gap: 8px; margin-top: 7px; color: #334155; font-size: 11.5px; }
      .study-row label { display: inline-flex; align-items: center; gap: 5px; font-weight: 650; white-space: nowrap; }
      .study-row select { min-height: 29px; padding: 3px 6px; border: 1px solid #a7f3d0; border-radius: 7px; background: #fff; }
      .study-row input[type=range] { flex: 1; min-width: 80px; accent-color: #16a34a; }
      .study-row .value { min-width: 34px; text-align: right; color: #15803d; font-weight: 750; font-variant-numeric: tabular-nums; }
      .study-row input[type=checkbox] { width: 15px; height: 15px; accent-color: #16a34a; }
      .study-select { width: 100%; min-height: 29px; padding: 3px 6px; border: 1px solid #a7f3d0; border-radius: 7px; background: #fff; color: #172033; }
      .study-field { display: grid; grid-template-columns: 92px minmax(0,1fr); align-items: center; gap: 7px; margin-top: 7px; color: #334155; font-size: 11.5px; }
      .study-field > span { font-weight: 650; }
      .study-advanced { margin-top: 9px; border: 1px solid #d1fae5; border-radius: 9px; background: #f8fffb; }
      .study-advanced > summary { padding: 8px 9px; cursor: pointer; color: #166534; font-size: 11.5px; font-weight: 800; }
      .study-advanced-body { display: grid; gap: 5px; padding: 0 9px 9px; }
      .study-toggle { display: flex; align-items: center; gap: 8px; min-height: 27px; color: #334155; font-size: 11px; cursor: pointer; }
      .study-toggle > span { flex: 1; min-width: 0; }
      .study-toggle input {
        appearance: none; position: relative; flex: 0 0 auto; width: 34px; height: 20px;
        margin: 0; border: 0; border-radius: 999px; background: #cbd5e1; cursor: pointer;
        transition: background .16s ease;
      }
      .study-toggle input::after {
        content: ""; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px;
        border-radius: 50%; background: #fff; box-shadow: 0 1px 3px rgba(15,23,42,.25);
        transition: transform .16s ease;
      }
      .study-toggle input:checked { background: #2563eb; }
      .study-toggle input:checked::after { transform: translateX(14px); }
      .study-toggle input:disabled { opacity: .5; cursor: not-allowed; }
      .quick-editor {
        position: fixed; left: 22px; bottom: 22px; width: min(520px, calc(100vw - 44px));
        z-index: 2147483647; padding: 9px; border: 1px solid #bfdbfe; border-radius: 12px;
        background: #fff; box-shadow: 0 16px 48px rgba(15,23,42,.25);
      }
      .quick-editor[hidden] { display: none; }
      .quick-editor-head { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; color: #1e3a8a; font-size: 11px; font-weight: 800; }
      .quick-editor-head span { flex: 1; }
      .quick-editor textarea {
        width: 100%; min-height: 92px; resize: vertical; padding: 7px 8px;
        border: 1px solid #cbd5e1; border-radius: 8px; color: #172033; line-height: 1.5;
      }
      .quick-editor .quick-actions { display: flex; justify-content: flex-end; gap: 6px; margin-top: 6px; }
      .quick-editor button { padding: 5px 10px; border: 1px solid #cbd5e1; border-radius: 7px; background: #fff; cursor: pointer; font-size: 11px; font-weight: 750; }
      .quick-editor button.primary { border-color: #2563eb; background: #2563eb; color: #fff; }
      @media (max-width: 760px) {
        .panel { width: calc(100vw - 20px); }
        .mode-tabs { grid-template-columns: repeat(3, minmax(0, 1fr)); }
        .mode-tab { padding: 7px 6px; }
        .mode-tab strong { font-size: 11.5px; }
        .mode-tab span { font-size: 9.5px; }
        .info-grid { grid-template-columns: 1fr; }
      }

      .stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; margin-bottom: 10px; }
      .stats[hidden] { display: none; }
      .stat {
        padding: 7px 4px; border: 1px solid #e2e8f0; border-radius: 9px;
        background: #fff; text-align: center;
      }
      .stat b { display: block; font-size: 15px; color: #1e3a8a; line-height: 1.2; }
      .stat b.bad { color: #b45309; }
      .stat span { font-size: 10px; color: #64748b; }

      .grid2 { display: grid; grid-template-columns: repeat(2, minmax(0,1fr)); gap: 8px; margin-bottom: 10px; }
      .field { display: grid; gap: 4px; color: #475569; font-size: 11.5px; font-weight: 600; }
      .input, .select {
        width: 100%; min-height: 34px; padding: 6px 8px;
        border: 1px solid #cbd5e1; border-radius: 8px; background: #fff; color: #172033; outline: none;
      }
      .input:focus, .select:focus { border-color: #60a5fa; box-shadow: 0 0 0 3px rgba(96,165,250,.16); }

      .switches { display: grid; grid-template-columns: repeat(2, minmax(0,1fr)); gap: 4px 8px; margin-bottom: 10px; }
      .switches label { display: flex; align-items: center; gap: 6px; color: #334155; font-size: 11.5px; }
      .switches input { width: 14px; height: 14px; }

      .btns { display: grid; grid-template-columns: repeat(3, minmax(0,1fr)); gap: 6px; margin-bottom: 10px; }
      .btn {
        min-height: 34px; padding: 6px 8px; border: 1px solid #cbd5e1; border-radius: 9px;
        background: #fff; color: #24324a; cursor: pointer; font-weight: 650; font-size: 12px;
      }
      .btn:hover:not(:disabled) { border-color: #93c5fd; background: #f1f7ff; }
      .btn:disabled { cursor: not-allowed; opacity: .48; }
      .btn.primary { border-color: #2563eb; background: #2563eb; color: #fff; }
      .btn.primary:hover:not(:disabled) { background: #1d4ed8; }
      .btn.danger { border-color: #fecaca; color: #b91c1c; }
      .btn.active { border-color: #f59e0b; background: #fff7ed; color: #9a3412; }

      .settings { margin: 6px 0 12px; border: 1px solid #e2e8f0; border-radius: 10px; background: #fff; }
      .settings summary { padding: 9px 11px; cursor: pointer; color: #334155; font-weight: 650; font-size: 12px; }
      .settings-content { display: grid; gap: 8px; padding: 0 11px 11px; }
      details:not([open]) > .settings-content,
      details:not([open]) > .study-advanced-body { display: none; }
      .settings-group { margin: 6px 0 10px; border: 1px solid #e2e8f0; border-radius: 10px; background: #fff; overflow: hidden; }
      .settings-group-title { padding: 9px 11px; color: #334155; font-weight: 650; font-size: 12px; border-bottom: 1px solid #f1f5f9; }
      .hint { color: #64748b; font-size: 10.5px; }

      .section { margin-top: 12px; }
      .section-title {
        display: flex; align-items: center; justify-content: space-between;
        margin: 0 0 6px; color: #24324a; font-size: 12px; font-weight: 750;
      }
      .muted { color: #94a3b8; font-size: 10.5px; font-weight: 500; }

      .preview { display: grid; gap: 5px; max-height: 240px; overflow-y: auto; }
      .pv { border: 1px solid #e2e8f0; border-left-width: 3px; border-radius: 8px; background: #fff; padding: 6px 8px; }
      .pv[data-plan="correct"] { border-left-color: #16a34a; }
      .pv[data-plan="wrong"]   { border-left-color: #f59e0b; }
      .pv[data-plan="skip"]    { border-left-color: #94a3b8; }
      .pv-head { display: flex; align-items: center; gap: 6px; font-size: 10.5px; color: #64748b; }
      .pv-no { font-weight: 750; color: #1e3a8a; }
      .pv-ans { margin-left: auto; color: #0f172a; font-weight: 700; }
      .pv-stem { margin-top: 2px; color: #334155; font-size: 11.5px; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }

      .logs {
        height: 170px; overflow-y: auto; padding: 7px 8px;
        border: 1px solid #e2e8f0; border-radius: 9px; background: #0f172a;
        color: #cbd5e1; font-family: Consolas, "Courier New", monospace; font-size: 11px; line-height: 1.55;
      }
      .log-line { white-space: pre-wrap; overflow-wrap: anywhere; }
      .log-line .t { color: #64748b; margin-right: 5px; }
      .log-line.ok { color: #86efac; }
      .log-line.warn { color: #fcd34d; }
      .log-line.error { color: #fca5a5; }
      .log-line.info { color: #93c5fd; }

      .footer { margin-top: 10px; color: #94a3b8; font-size: 10px; text-align: center; }

      /* v7.7 visual refresh: calm study desk, clear flow, reduced card noise. */
      :host {
        --ds-ink: #162623;
        --ds-ink-soft: #40534f;
        --ds-forest: #1d5a51;
        --ds-teal: #117b6d;
        --ds-teal-soft: #eaf5f1;
        --ds-paper: #f3f6f4;
        --ds-surface: #fffefa;
        --ds-line: #dbe5e0;
        --ds-line-strong: #bccdc6;
        --ds-warm: #a66b28;
        --ds-warm-soft: #fbf3e7;
        --ds-danger: #b34848;
        --ds-danger-soft: #fff1f0;
        --ds-shadow: 0 24px 60px rgba(19, 42, 37, .20), 0 2px 7px rgba(19, 42, 37, .08);
      }
      button, input, select, textarea { font-family: "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", system-ui, sans-serif; }
      button { touch-action: manipulation; }
      button:focus-visible, input:focus-visible, select:focus-visible, textarea:focus-visible,
      summary:focus-visible, a:focus-visible {
        outline: 2px solid #2d9787 !important;
        outline-offset: 2px !important;
      }

      .launcher {
        right: 18px; bottom: 18px; align-items: center; gap: 10px;
        min-height: 52px; padding: 7px 13px 7px 8px;
        border: 1px solid rgba(255,255,255,.2); border-radius: 16px;
        background: #153b35; color: #fff;
        box-shadow: 0 13px 32px rgba(15, 52, 45, .28);
        transition: transform .16s ease, box-shadow .16s ease, background .16s ease;
      }
      .launcher::after {
        content: ""; position: absolute; left: 12px; right: 12px; bottom: 4px; height: 2px;
        border-radius: 2px; background: linear-gradient(90deg, #68c8b5, #d7a55e);
        opacity: .75;
      }
      .launcher:hover { transform: translateY(-2px); background: #19463f; box-shadow: 0 16px 36px rgba(15, 52, 45, .34); }
      .launcher > button { display: contents; }
      .launcher .launcher-mark, .brand-mark {
        display: inline-grid; place-items: center; flex: 0 0 auto;
        width: 32px; height: 32px; border-radius: 10px;
        background: #f2c16e; color: #17352f;
        font-size: 16px; font-weight: 900; letter-spacing: 0;
      }
      .launcher-copy { display: grid; gap: 1px; text-align: left; }
      .launcher-copy strong { font-size: 12.5px; line-height: 1.25; font-weight: 800; }
      .launcher-copy small { color: #bcd8d1; font-size: 9.5px; font-weight: 600; }
      .launcher .dot { position: absolute; top: 8px; right: 9px; width: 7px; height: 7px; }

      .panel {
        top: 12px; right: 12px;
        width: min(700px, calc(100vw - 24px));
        height: min(748px, calc(100vh - 24px));
        max-height: calc(100vh - 24px);
        border: 1px solid rgba(121, 146, 137, .48); border-radius: 18px;
        background: var(--ds-paper); color: var(--ds-ink);
        box-shadow: var(--ds-shadow);
        font-family: "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", system-ui, sans-serif;
      }
      .header {
        min-height: 58px; padding: 11px 14px;
        background: #142a26; border-bottom: 1px solid rgba(255,255,255,.08);
      }
      .brand { display: flex; align-items: center; gap: 10px; font-size: 14px; font-weight: 800; }
      .brand-mark { width: 34px; height: 34px; border-radius: 9px; font-size: 17px; }
      .brand-copy { display: grid; gap: 1px; min-width: 0; }
      .brand-copy strong { letter-spacing: .2px; }
      .brand .ver { margin: 0; color: #adc8c1; opacity: 1; font-size: 9.5px; font-weight: 600; }
      .badge {
        padding: 4px 9px; border: 1px solid rgba(255,255,255,.14);
        background: rgba(255,255,255,.08); color: #d9e9e5; font-size: 10px;
      }
      .badge.working { border-color: rgba(102, 214, 191, .35); background: rgba(37, 130, 113, .36); }
      .badge.paused { border-color: rgba(232, 187, 105, .35); background: rgba(150, 101, 31, .32); }
      .icon {
        width: 30px; height: 30px; border: 1px solid rgba(255,255,255,.13);
        background: rgba(255,255,255,.06); color: #e9f3f0;
      }
      .icon:hover { background: rgba(255,255,255,.13); }

      .body { padding: 0 14px 18px; scrollbar-gutter: stable; }
      .notice {
        margin: 11px 0 8px; padding: 8px 10px 8px 12px;
        border: 0; border-left: 3px solid var(--ds-teal); border-radius: 7px;
        background: #eaf4f1; color: #31514a; font-size: 10.5px; line-height: 1.55;
      }
      .notice.warn { border-left-color: var(--ds-danger); background: var(--ds-danger-soft); color: #823939; }
      .guardbar {
        margin-bottom: 9px; padding: 8px 9px 8px 11px;
        border: 1px solid #ead1cf; border-left: 3px solid #bd5752; border-radius: 8px;
        background: #fff8f7; color: #833c39;
      }
      .guardbar[data-block="0"] { border-color: #c5ded7; border-left-color: var(--ds-teal); background: #f2faf7; color: #28584f; }
      .guardbar .guard-label { font-size: 10.5px; }
      .guardbar .guard-sub { margin-top: 1px; color: #70837e; font-size: 9.5px; }
      .guard-toggle {
        min-width: 92px; padding: 5px 9px; border-radius: 7px;
        border-color: #d58b86; background: #fff; font-size: 10px;
      }

      .mode-tabs {
        position: sticky; top: 0; z-index: 8;
        gap: 3px; margin-bottom: 11px; padding: 4px;
        border: 1px solid var(--ds-line); border-radius: 11px;
        background: rgba(233, 239, 236, .96);
        box-shadow: 0 5px 16px rgba(25, 58, 50, .06);
        backdrop-filter: blur(8px);
      }
      .mode-tab {
        min-height: 50px; padding: 7px 10px; border: 0; border-radius: 8px;
        color: #52635f;
      }
      .mode-tab:hover { background: #f9fbfa; color: var(--ds-ink); }
      .mode-tab[aria-selected="true"] {
        border: 0; background: var(--ds-forest); color: #fff;
        box-shadow: 0 5px 13px rgba(25, 82, 72, .20);
      }
      .mode-tab[aria-selected="true"] span { color: #bdd8d1; }
      .mode-tab strong { font-size: 12px; font-weight: 800; }
      .mode-tab span { font-size: 9.5px; line-height: 1.4; }

      .mode-top {
        padding: 2px 1px 10px; border-bottom: 1px solid var(--ds-line);
      }
      .mode-copy strong { color: var(--ds-ink); font-size: 14px; font-weight: 850; }
      .mode-copy span { margin-top: 3px; color: #6a7c77; font-size: 10px; }
      .mode-btn {
        min-width: 104px; min-height: 34px; padding: 7px 11px;
        border: 1px solid var(--ds-forest); border-radius: 8px;
        background: var(--ds-forest); font-size: 10.5px; font-weight: 800;
        box-shadow: 0 4px 10px rgba(29, 90, 81, .14);
      }
      .mode-btn:hover:not(:disabled) { background: #164b43; }
      .mode-btn[data-on="1"] { border-color: #c38742; background: var(--ds-warm-soft); color: #8a551d; box-shadow: none; }
      .mode-status { margin-top: 8px; border: 1px solid #e2eae6; border-radius: 7px; background: #f7faf8; color: #4b635d; }
      .mode-stats { gap: 1px; padding: 1px; border: 1px solid var(--ds-line); border-radius: 9px; background: var(--ds-line); overflow: hidden; }
      .mode-stat { border: 0; border-radius: 0; background: var(--ds-surface); }
      .mode-stat b { color: var(--ds-forest); font-family: Bahnschrift, "Microsoft YaHei UI", sans-serif; font-size: 15px; }
      .mode-stat span { color: #73847f; font-size: 9px; }

      .work-section, .info-card, .study-section {
        border-color: var(--ds-line); border-radius: 9px; background: var(--ds-surface);
      }
      .info-card { margin: 8px 0; padding: 10px; box-shadow: 0 1px 0 rgba(21, 50, 43, .03); }
      .info-head strong { color: var(--ds-ink); font-size: 11px; }
      .info-row { color: #344b45; }
      .info-row > span:first-child { color: #7d8e89; }
      .info-block { border-color: #e5ece8; background: #f8faf9; color: #425a54; }
      .mini-btn { border-color: #b9d4cd !important; border-radius: 7px !important; background: #edf7f4 !important; color: #17685b !important; font-weight: 750 !important; }
      .mini-btn:hover:not(:disabled) { background: #dceee9 !important; }
      .mini-btn.primary { border-color: var(--ds-forest) !important; background: var(--ds-forest) !important; color: #fff !important; }
      .mini-btn.primary:hover:not(:disabled) { background: #164b43 !important; }

      .fold-card > summary::-webkit-details-marker,
      .study-advanced > summary::-webkit-details-marker, .settings > summary::-webkit-details-marker { display: none; }
      .fold-card > summary::after, .study-advanced > summary::after, .settings > summary::after {
        content: "+"; color: #82938e; font-size: 14px; font-weight: 500;
      }
      .fold-card[open] > summary::after,
      .study-advanced[open] > summary::after, .settings[open] > summary::after { content: "−"; }

      .settings, .fold-card {
        margin: 7px 0; border: 1px solid var(--ds-line); border-radius: 9px;
        background: var(--ds-surface); overflow: hidden;
      }
      .settings > summary, .fold-card > summary {
        display: flex; align-items: center; justify-content: space-between; gap: 8px;
        min-height: 39px; padding: 8px 10px; cursor: pointer; list-style: none;
        color: #3b554e; font-size: 10.5px; font-weight: 800;
      }
      .fold-card > summary span { margin-left: auto; margin-right: 8px; color: #81918c; font-size: 9px; font-weight: 600; }
      .fold-card .settings-content { gap: 6px; padding: 0 10px 10px; border-top: 1px solid #f0f3f2; }
      .answer-strategy[open], .manual-tools[open] { background: #fcfdfc; }

      .study-field { grid-template-columns: 94px minmax(0, 1fr); margin-top: 8px; color: #344b45; }
      .study-field > span { font-size: 10.5px; }
      .study-select, .study-row select { border-color: #cadbd5; border-radius: 7px; }
      .study-row input[type=range] { accent-color: var(--ds-teal); }
      .study-row .value { color: var(--ds-forest); }
      .study-toggle { min-height: 30px; color: #344b45; font-size: 10.5px; }
      .study-toggle input { width: 36px; height: 21px; }
      .study-toggle input::after { width: 17px; height: 17px; }
      .study-toggle input:checked { background: var(--ds-teal); }
      .study-toggle input:checked::after { transform: translateX(15px); }
      .study-advanced {
        margin-top: 9px; border-color: var(--ds-line); border-radius: 9px;
        background: #f8fbf9; overflow: hidden;
      }
      .study-advanced > summary {
        display: flex; align-items: center; justify-content: space-between;
        min-height: 40px; padding: 8px 10px; color: #36554d; font-size: 10.5px;
        list-style: none;
      }
      .study-advanced > summary small { margin-left: auto; margin-right: 8px; color: #81918c; font-size: 9px; font-weight: 600; }
      .study-advanced-body { gap: 9px; padding: 0 10px 10px; border-top: 1px solid #edf2ef; }
      .setting-group { display: grid; gap: 2px; padding-top: 7px; }
      .setting-group + .setting-group { border-top: 1px dashed #dce7e2; }
      .setting-group-title { color: #72827d; font-size: 9px; font-weight: 800; letter-spacing: .4px; }
      .setting-group-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 14px; }

      .grid2, .switches { gap: 7px 10px; }
      .field { color: #526762; font-size: 10.5px; }
      .input, .select { border-color: #cbdad4; border-radius: 7px; }
      .switches label { color: #465d57; font-size: 10.5px; }
      .btns { gap: 6px; }
      .btn { min-height: 32px; border-color: #cbd8d3; border-radius: 7px; font-size: 10.5px; }
      .btn.primary { border-color: var(--ds-forest); background: var(--ds-forest); }
      .btn.primary:hover:not(:disabled) { background: #164b43; }
      .btn:hover:not(:disabled) { border-color: #96b8af; background: #f1f8f5; }
      .preview { max-height: 210px; }
      .pv { border-color: #e3ebe7; border-radius: 7px; background: #fcfdfc; }
      .logs { border-color: #273d38; border-radius: 8px; background: #14231f; color: #c9d9d5; font-family: Consolas, "Microsoft YaHei UI", monospace; }
      .footer { margin-top: 12px; color: #83938e; font-size: 9.5px; }

      @media (max-width: 760px) {
        .panel { width: calc(100vw - 16px); height: calc(100vh - 16px); top: 8px; right: 8px; }
        .body { padding: 0 10px 14px; }
        .header { padding-left: 10px; padding-right: 10px; }
        .mode-tab { min-height: 47px; padding: 6px 5px; }
        .mode-tab strong { font-size: 11px; }
        .mode-tab span { font-size: 8.5px; }
        .mode-top { flex-wrap: wrap; }
        .mode-top .mode-btn { margin-left: auto; }
        .setting-group-grid { grid-template-columns: 1fr; }
      }
      @media (prefers-reduced-motion: reduce) {
        *, *::before, *::after { scroll-behavior: auto !important; transition: none !important; animation: none !important; }
      }
    </style>

    <div class="launcher" id="launcher" data-gate="idle">
      <button class="launcher-main" id="launcherOpen" type="button"
        title="打开学习通助手" aria-controls="panel" aria-expanded="false">
        <span class="launcher-mark">通</span>
        <span class="launcher-copy"><strong id="launcherTitle">学习通助手</strong><small>Alt + Shift + H</small></span>
        <span class="dot" id="gateDot"></span>
      </button>
    </div>

    <aside class="panel" id="panel" role="dialog" aria-modal="false" aria-labelledby="panelTitle">
      <div class="header">
        <div class="brand">
          <span class="brand-mark" aria-hidden="true">通</span>
          <span class="brand-copy">
            <strong id="panelTitle">学习通助手</strong>
            <span class="ver">v8.0.0 桌面版 · Alt+Shift+H</span>
          </span>
        </div>
        <span class="badge" id="badge" aria-live="polite">待机</span>
        <button class="icon" id="closeBtn" type="button" title="收起" aria-label="收起学习通助手">×</button>
      </div>

      <div class="body">
        <div class="notice" id="notice" aria-live="polite">自动答题和自动刷课只处理你当前打开的课程或作业，不会扫描其他课程。考试页默认阻止，最终提交由你确认。</div>

        <div class="guardbar" id="examGuardBar" data-block="1">
          <div class="guard-label">考试 / 监考 / 在线测试
            <span class="guard-sub">默认阻止；开启后允许助手在该页面运行</span>
          </div>
          <button class="guard-toggle" id="examGuardToggle" type="button" aria-pressed="true">已阻止</button>
        </div>

        <div class="mode-tabs" id="modeTabs" role="tablist" aria-label="学习通助手工作区">
          <button class="mode-tab" type="button" role="tab" data-tab="scan" aria-selected="true" aria-controls="paneScan">
            <strong>未完成任务</strong><span>作业 / 考试总览</span>
          </button>
          <button class="mode-tab" type="button" role="tab" data-tab="work" aria-selected="false" aria-controls="paneWork">
            <strong>自动答题</strong><span>作业与考试</span>
          </button>
          <button class="mode-tab" type="button" role="tab" data-tab="study" aria-selected="false" aria-controls="paneStudy">
            <strong>自动刷课</strong><span>只处理当前课程</span>
          </button>
        </div>
        <div class="mode-panes" id="modeGrid">
        <div class="mode-card tab-pane" id="paneScan" data-mode="scan" data-pane="scan" role="tabpanel">
          <div class="mode-top">
            <div class="mode-copy">
              <strong>未完成作业与考试</strong>
              <span>汇总已识别的状态、类型和截止日期；由你主动查看和打开。</span>
            </div>
            <span class="muted" id="undoneCount">待识别</span>
            <button class="mode-btn" id="refreshUndoneBtn" type="button">识别全部未完成作业 / 考试</button>
          </div>
          <div class="work-list" id="undoneList" style="margin-top:8px">
            <div class="work-empty">正在读取已识别的作业与考试…</div>
          </div>
          <div class="work-hint" id="undoneHint">点击后从第一门课程开始，逐一扫描账号下全部课程的作业与考试；每次点击都重新完整识别，不会自动提交。</div>
        </div>

        <div class="mode-card tab-pane" id="paneWork" data-mode="work" data-pane="work" role="tabpanel" hidden>
          <div class="mode-top">
            <div class="mode-copy">
              <strong>自动答题</strong>
              <span>作业与课程任务点题共用识别、AI 作答和安全检查。</span>
            </div>
            <span class="muted" id="workRunState">未启动</span>
            <button class="mode-btn" id="workRunBtn" type="button" data-on="0">处理当前作业</button>
          </div>
          <div class="mode-stats">
            <div class="mode-stat"><b id="workIdentified">-</b><span>识别题目</span></div>
            <div class="mode-stat"><b id="workFilled">-</b><span>已填题目</span></div>
            <div class="mode-stat"><b id="workAccuracy">-</b><span>计划正确率</span></div>
            <div class="mode-stat"><b id="workScore">-</b><span>预计分数</span></div>
          </div>
          <div class="mode-status" id="workRunHint">先识别当前作业信息，再开始处理；不会切换到其他课程。</div>

          <div class="info-card">
            <div class="info-head">
              <strong>作业信息</strong>
              <span class="muted" id="workInfoStatus">尚未完整读取</span>
              <button class="mini-btn" id="workInfoRefreshBtn" type="button">识别作业信息</button>
            </div>
            <div class="info-grid">
              <div class="info-row"><span>作业</span><span id="workInfoTitle">读取中…</span></div>
              <div class="info-row"><span>课程</span><span id="workInfoCourse">读取中…</span></div>
              <div class="info-row"><span>截止时间</span><span id="workInfoDeadline">未识别</span></div>
              <div class="info-row"><span>状态</span><span id="workInfoState">未识别</span></div>
              <div class="info-row"><span>题目数量</span><span id="workInfoQuestions">扫描中</span></div>
            </div>
            <div class="info-block" id="workRequirements"><span class="info-empty">点击“识别作业信息”读取平台上的老师文字说明。</span></div>
          </div>
          <div class="answer-settings" id="answerSettingsMount"></div>
        </div>

        <div class="mode-card tab-pane" id="paneStudy" data-mode="study" data-pane="study" role="tabpanel" hidden>
          <div class="mode-top">
            <div class="mode-copy">
              <strong>自动刷课</strong>
              <span>只处理当前课程，完成当前章节后按设置继续本章节流程。</span>
            </div>
            <span class="muted" id="studyState">未启动</span>
            <button class="mode-btn" id="studyRunBtn" type="button" data-on="0">处理当前课程</button>
          </div>
          <div class="study-field">
            <span>视频倍速</span>
              <select class="study-select" id="studyRate">
                <option value="1">1×</option>
                <option value="1.25">1.25×</option>
                <option value="1.5" selected>1.5×</option>
                <option value="2">2×</option>
                <option value="3">3×</option>
                <option value="4">4×</option>
              </select>
          </div>
          <div class="study-field">
            <span>音量调节</span>
            <div class="study-row" style="margin-top:0">
            <input id="studyVolume" type="range" min="0" max="1" step="0.05" value="0">
            <span class="value" id="studyVolumeV">0%</span>
            <label title="默认无声"><input type="checkbox" id="studyMuted" checked> 无声</label>
            </div>
          </div>
          <div class="study-field">
            <span>视频内题目</span>
            <select class="study-select" id="studyVideoQuizMode">
              <option value="ai">AI 答题（优先正确）</option>
              <option value="random">随机答题</option>
              <option value="off">关闭</option>
            </select>
          </div>
          <div class="study-field">
            <span>跳转模式</span>
            <select class="study-select" id="studyJumpMode">
              <option value="smart">智能模式</option>
              <option value="random">随机跳转</option>
              <option value="sequential">顺序模式</option>
            </select>
          </div>
          <div class="study-field">
            <span>复习模式</span>
            <label class="study-toggle"><span>已完成章节也继续学习</span><input type="checkbox" id="studyRestudy"></label>
          </div>
          <details class="study-advanced" open>
            <summary>高级设置 <small>流程、任务点与等待时间</small></summary>
            <div class="study-advanced-body">
              <div class="setting-group">
                <div class="setting-group-title">学习流程</div>
                <div class="setting-group-grid">
                  <label class="study-toggle"><span>自动前往首个任务点</span><input type="checkbox" id="studyGoFirstTask" checked></label>
                  <label class="study-toggle"><span>强制学习</span><input type="checkbox" id="studyForceLearn"></label>
                  <label class="study-toggle"><span>完成全部后重新学习</span><input type="checkbox" id="studyRestartAfterDone"></label>
                  <label class="study-toggle"><span>编辑时显示自定义编辑框</span><input type="checkbox" id="studyCustomEditor" checked></label>
                </div>
              </div>
              <div class="setting-group">
                <div class="setting-group-title">自动完成</div>
                <div class="setting-group-grid">
                  <label class="study-toggle"><span>视频 / 音频自动播放</span><input type="checkbox" id="studyAutoPlay" checked></label>
                  <label class="study-toggle"><span>PPT / 书籍自动完成</span><input type="checkbox" id="studyDocAuto" checked></label>
                  <label class="study-toggle"><span>章节测试自动答题</span><input type="checkbox" id="studyChapterQuiz" checked></label>
                  <label class="study-toggle"><span>链接任务自动完成</span><input type="checkbox" id="studyLinkAuto" checked></label>
                </div>
              </div>
              <div class="setting-group">
                <div class="setting-group-title">提醒与等待</div>
                <label class="study-toggle"><span>出现人脸识别时通知我</span><input type="checkbox" id="studyFaceNotify" checked></label>
                <label class="study-toggle"><span>任务加载等待时长</span>
                  <select class="study-select" id="studyTaskWait" style="width:126px">
                    <option value="auto">智能判断</option>
                    <option value="5000">5 秒</option>
                    <option value="10000">10 秒</option>
                    <option value="20000">20 秒</option>
                    <option value="30000">30 秒</option>
                    <option value="60000">60 秒</option>
                  </select>
                </label>
              </div>
            </div>
          </details>
          <div class="work-hint">视频题与任务点题复用自动答题的识别和 AI 作答流程；默认静音、1.5 倍速。</div>
        </div>
        </div>

        <details class="settings" id="settings" open>
          <summary>API 接口与运行日志</summary>
          <div class="settings-content">
        <div class="section" style="margin-top:0;margin-bottom:10px">
          <h3 class="section-title">页面状态 <span class="muted" id="pageKind">识别中…</span></h3>
          <div class="statebox" id="gateBox" data-state="idle">等页面加载…</div>
          <div class="hint" id="hubBox" style="margin-top:5px"></div>
        </div>
        <div class="stats">
          <div class="stat"><b id="stPage">-</b><span>页面</span></div>
          <div class="stat"><b id="stQuestions">0</b><span>识别题目</span></div>
          <div class="stat"><b id="stAnswered">0</b><span>已填</span></div>
          <div class="stat"><b id="stScore">-</b><span>预计得分</span></div>
        </div>

        <div class="grid2">
          <label class="field">正确率等级
            <select class="select" id="gradeSelect">
              <option value="100" selected>满分 100</option>
              <option value="95">优秀 95</option>
              <option value="85">良好 85</option>
              <option value="75">中等 75</option>
              <option value="65">及格 65</option>
              <option value="50">低分 50</option>
              <option value="custom">自定义</option>
            </select>
          </label>
          <label class="field">目标分数（0-100）
            <input class="input" id="scoreInput" type="number" min="0" max="100" step="1" value="100">
          </label>
          <label class="field">分数浮动
            <select class="select" id="jitterSelect">
              <option value="0">精确 ±0</option>
              <option value="3">±3 分</option>
              <option value="5">±5 分</option>
              <option value="10">±10 分</option>
            </select>
          </label>
          <label class="field">低于置信度
            <select class="select" id="confSelect">
              <option value="0.2">0.20 也答</option>
              <option value="0.35">0.35 起</option>
              <option value="0.5">0.50 起</option>
              <option value="0.7">0.70 起（保守）</option>
            </select>
          </label>
        </div>

        <div class="switches">
          <label><input type="checkbox" id="autoScan"> 自动识别题目</label>
          <label><input type="checkbox" id="autoAnswer"> 自动作答</label>
          <label><input type="checkbox" id="autoNext"> 自动下一页</label>
          <label><input type="checkbox" id="skipLow"> 低置信度留空</label>
          <label><input type="checkbox" id="wrongBlank"> 故意题留空（不选错项）</label>
          <label><input type="checkbox" id="forceNon"> 允许非作业页（调试）</label>
        </div>
        <div style="display:flex;gap:6px;align-items:center;margin:0 0 8px;flex-wrap:wrap;">
          <button class="btn" id="btnAsk" type="button"
            style="padding:4px 9px;font-size:11px;border-radius:6px;">AI 答疑</button>
          <input id="askInput" type="text" autocomplete="off" spellcheck="false"
            placeholder="输入疑问或题目（回车发送；留空=分析整页）"
            style="flex:1;min-width:110px;padding:4px 8px;font-size:11px;border:1px solid #d1d5db;border-radius:6px;outline:none;">
          <span id="askHint" style="font-size:11px;color:#6b7280;"></span>
        </div>

        <div class="btns">
          <button class="btn primary" id="startBtn" type="button">只答本页</button>
          <button class="btn" id="probeBtn" type="button">试跑第 1 题</button>
          <button class="btn" id="pauseBtn" type="button" disabled>暂停本页</button>
          <button class="btn" id="stopBtn" type="button" disabled>停止本页</button>
          <button class="btn" id="scanBtn" type="button">重新识别本页</button>
          <button class="btn" id="pickBtn" type="button">手动点选</button>
          <button class="btn" id="diagBtn" type="button">诊断信息</button>
          <button class="btn" id="copyLogBtn" type="button">复制日志</button>
          <button class="btn danger" id="clearBtn" type="button">清除标记</button>
        </div>

        <div class="settings-group" id="modelGroup">
          <div class="settings-group-title">模型接口（DeepSeek / Kimi / GPT / Claude / 豆包）</div>
          <div class="settings-content">
            <label class="field">服务商
              <select class="select" id="providerSelect">
                <option value="deepseek">DeepSeek 官方</option>
                <option value="kimi">Kimi（月之暗面）</option>
                <option value="openai">OpenAI / GPT</option>
                <option value="claude">Claude（Anthropic）</option>
                <option value="doubao">豆包（火山方舟）</option>
                <option value="custom">自定义 / 中转站（OpenAI 兼容）</option>
              </select>
            </label>
            <label class="field">API Key
              <input class="input" id="apiKeyInput" type="password" autocomplete="off" spellcheck="false" placeholder="sk-…（只存在本机浏览器里）">
            </label>
            <div class="hint" id="providerHint" style="margin:-2px 0 6px"></div>
            <label class="field">接口地址（留空 = 用服务商默认；中转站填它的 /v1/chat/completions）
              <input class="input" id="apiUrlInput" type="text" spellcheck="false" placeholder="留空 = 用服务商默认地址">
            </label>
            <label class="field">模型
              <select class="select" id="modelSelect"></select>
            </label>
            <label class="field" id="customModelWrap" hidden>自定义模型名
              <input class="input" id="customModelInput" type="text" placeholder="例如 kimi-k2-0905-preview / ep-2024xxxx">
            </label>
            <div class="btns" style="margin-bottom:0">
              <button class="btn primary" id="saveSettingsBtn" type="button">保存设置</button>
              <button class="btn danger" id="deleteKeyBtn" type="button">删除 Key</button>
              <button class="btn" id="resetCfgBtn" type="button">恢复默认</button>
              <a class="btn" id="keyLink" href="#" style="text-decoration:none;display:inline-flex;align-items:center;justify-content:center">去创建 Key</a>
            </div>
            <div class="hint" id="keyHint">尚未保存 API Key。</div>
          </div>
        </div>

        <div class="section">
          <h3 class="section-title">本页预览 <span class="muted" id="previewCount">未扫描</span></h3>
          <div class="preview" id="previewList"></div>
        </div>

        <div class="section">
          <h3 class="section-title">运行日志 <span class="muted" id="planHint"></span></h3>
          <div class="logs" id="logList"></div>
        </div>
          </div>
        </details>

        <div class="quick-editor" id="quickEditor" hidden>
          <div class="quick-editor-head"><span id="quickEditorLabel">自定义编辑框</span><button type="button" id="quickEditorClose">关闭</button></div>
          <textarea id="quickEditorText" spellcheck="false" placeholder="在这里编辑当前输入框内容"></textarea>
          <div class="quick-actions"><button class="primary" type="button" id="quickEditorApply">应用到原输入框</button></div>
        </div>
        <div class="footer">v8.0.0 桌面版 · 只处理当前页面 · Alt+Shift+H 启动 / 暂停自动刷课</div>
      </div>
    </aside>

    <div class="face-notice" id="faceNotice" role="alert" hidden>
      <div class="face-notice-head">
        <strong>学习通需要人脸识别</strong>
        <button id="faceNoticeOpen" type="button">查看页面</button>
        <button id="faceNoticeClose" type="button" aria-label="关闭提醒">×</button>
      </div>
      <p id="faceNoticeText">自动刷课已暂停，请回到学习通完成验证。</p>
    </div>
  `;

  const refs = {
    launcher: shadow.getElementById('launcher'),
    launcherOpen: shadow.getElementById('launcherOpen'),
    launcherTitle: shadow.getElementById('launcherTitle'),
    panel: shadow.getElementById('panel'),
    faceNotice: shadow.getElementById('faceNotice'),
    faceNoticeText: shadow.getElementById('faceNoticeText'),
    faceNoticeOpen: shadow.getElementById('faceNoticeOpen'),
    faceNoticeClose: shadow.getElementById('faceNoticeClose'),
    body: shadow.querySelector('.body'),
    closeBtn: shadow.getElementById('closeBtn'),
    badge: shadow.getElementById('badge'),
    notice: shadow.getElementById('notice'),
    modeTabs: Array.from(shadow.querySelectorAll('.mode-tab')),
    tabPanes: Array.from(shadow.querySelectorAll('.tab-pane')),
    examGuardBar: shadow.getElementById('examGuardBar'),
    examGuardToggle: shadow.getElementById('examGuardToggle'),
    studyState: shadow.getElementById('studyState'),
    studyRunBtn: shadow.getElementById('studyRunBtn'),
    studyRate: shadow.getElementById('studyRate'),
    studyMuted: shadow.getElementById('studyMuted'),
    studyVolume: shadow.getElementById('studyVolume'),
    studyVolumeV: shadow.getElementById('studyVolumeV'),
    studyVideoQuizMode: shadow.getElementById('studyVideoQuizMode'),
    studyJumpMode: shadow.getElementById('studyJumpMode'),
    studyRestudy: shadow.getElementById('studyRestudy'),
    studyGoFirstTask: shadow.getElementById('studyGoFirstTask'),
    studyForceLearn: shadow.getElementById('studyForceLearn'),
    studyRestartAfterDone: shadow.getElementById('studyRestartAfterDone'),
    studyCustomEditor: shadow.getElementById('studyCustomEditor'),
    studyFaceNotify: shadow.getElementById('studyFaceNotify'),
    studyAutoPlay: shadow.getElementById('studyAutoPlay'),
    studyDocAuto: shadow.getElementById('studyDocAuto'),
    studyChapterQuiz: shadow.getElementById('studyChapterQuiz'),
    studyLinkAuto: shadow.getElementById('studyLinkAuto'),
    studyTaskWait: shadow.getElementById('studyTaskWait'),
    quickEditor: shadow.getElementById('quickEditor'),
    quickEditorLabel: shadow.getElementById('quickEditorLabel'),
    quickEditorText: shadow.getElementById('quickEditorText'),
    quickEditorApply: shadow.getElementById('quickEditorApply'),
    quickEditorClose: shadow.getElementById('quickEditorClose'),
    undoneCount: shadow.getElementById('undoneCount'),
    undoneList: shadow.getElementById('undoneList'),
    undoneHint: shadow.getElementById('undoneHint'),
    refreshUndoneBtn: shadow.getElementById('refreshUndoneBtn'),
    workRunState: shadow.getElementById('workRunState'),
    workRunBtn: shadow.getElementById('workRunBtn'),
    workRunHint: shadow.getElementById('workRunHint'),
    workIdentified: shadow.getElementById('workIdentified'),
    workFilled: shadow.getElementById('workFilled'),
    workAccuracy: shadow.getElementById('workAccuracy'),
    workScore: shadow.getElementById('workScore'),
    workInfoStatus: shadow.getElementById('workInfoStatus'),
    workInfoRefreshBtn: shadow.getElementById('workInfoRefreshBtn'),
    workInfoTitle: shadow.getElementById('workInfoTitle'),
    workInfoCourse: shadow.getElementById('workInfoCourse'),
    workInfoDeadline: shadow.getElementById('workInfoDeadline'),
    workInfoState: shadow.getElementById('workInfoState'),
    workInfoQuestions: shadow.getElementById('workInfoQuestions'),
    workRequirements: shadow.getElementById('workRequirements'),
    answerSettingsMount: shadow.getElementById('answerSettingsMount'),
    stPage: shadow.getElementById('stPage'),
    stQuestions: shadow.getElementById('stQuestions'),
    stAnswered: shadow.getElementById('stAnswered'),
    stScore: shadow.getElementById('stScore'),
    gradeSelect: shadow.getElementById('gradeSelect'),
    scoreInput: shadow.getElementById('scoreInput'),
    jitterSelect: shadow.getElementById('jitterSelect'),
    confSelect: shadow.getElementById('confSelect'),
    autoScan: shadow.getElementById('autoScan'),
    autoAnswer: shadow.getElementById('autoAnswer'),
    autoNext: shadow.getElementById('autoNext'),
    skipLow: shadow.getElementById('skipLow'),
    wrongBlank: shadow.getElementById('wrongBlank'),
    forceNon: shadow.getElementById('forceNon'),
    startBtn: shadow.getElementById('startBtn'),
    probeBtn: shadow.getElementById('probeBtn'),
    pauseBtn: shadow.getElementById('pauseBtn'),
    stopBtn: shadow.getElementById('stopBtn'),
    scanBtn: shadow.getElementById('scanBtn'),
    pickBtn: shadow.getElementById('pickBtn'),
    diagBtn: shadow.getElementById('diagBtn'),
    copyLogBtn: shadow.getElementById('copyLogBtn'),
    clearBtn: shadow.getElementById('clearBtn'),
    btnAsk: shadow.getElementById('btnAsk'),
    askHint: shadow.getElementById('askHint'),
    askInput: shadow.getElementById('askInput'),
    settings: shadow.getElementById('settings'),
    apiKeyInput: shadow.getElementById('apiKeyInput'),
    apiUrlInput: shadow.getElementById('apiUrlInput'),
    providerSelect: shadow.getElementById('providerSelect'),
    modelSelect: shadow.getElementById('modelSelect'),
    providerHint: shadow.getElementById('providerHint'),
    keyLink: shadow.getElementById('keyLink'),
    customModelWrap: shadow.getElementById('customModelWrap'),
    customModelInput: shadow.getElementById('customModelInput'),
    saveSettingsBtn: shadow.getElementById('saveSettingsBtn'),
    deleteKeyBtn: shadow.getElementById('deleteKeyBtn'),
    resetCfgBtn: shadow.getElementById('resetCfgBtn'),
    keyHint: shadow.getElementById('keyHint'),
    previewList: shadow.getElementById('previewList'),
    previewCount: shadow.getElementById('previewCount'),
    logList: shadow.getElementById('logList'),
    planHint: shadow.getElementById('planHint'),
    gateDot: shadow.getElementById('gateDot'),
    gateBox: shadow.getElementById('gateBox'),
    pageKind: shadow.getElementById('pageKind'),
    hubBox: shadow.getElementById('hubBox'),
  };

  /* ============================================================
   * 2.1 统一页面状态
   * 页面上的悬浮入口只保留本面板这一个；任务点门禁（study-gate.js）
   * 与任务中枢（hub.js）都不再自己挂悬浮件，改为把状态写进 DOM，
   * 由这里汇总显示，避免「多个小球打架」。
   * ============================================================ */

  function fmtGate(info) {
    if (!info || typeof info !== 'object') return null;
    const ok = !!info.ok;
    const lines = [];
    lines.push(ok
      ? '✅ 任务点已全部完成，可以进入下一章节'
      : '⏳ 自动流程会等任务点完成；你可以手动点击目录进入任意章节');
    if (info.chapter) lines.push('当前章节：' + String(info.chapter));
    lines.push('任务点 ' + (info.doneCount || 0) + '/' + (info.jobCount || 0));
    if (!ok && Array.isArray(info.undone) && info.undone.length) {
      info.undone.slice(0, 12).forEach((u) => {
        const kind = u && u.kind ? String(u.kind) : '任务点';
        const title = u && u.title ? String(u.title).slice(0, 42) : '';
        lines.push('· ' + kind + (title ? '：' + title : ' 未完成'));
      });
      if (info.undone.length > 12) lines.push('· 另有 ' + (info.undone.length - 12) + ' 项未完成');
    }
    if (typeof info.catalogUndone === 'number' && info.catalogUndone > 0) {
      lines.push('目录未完成标记 ' + info.catalogUndone + ' 项');
    }
    return { state: ok ? 'pass' : 'block', text: lines.join('\n') };
  }

  function refreshPageState() {
    const panelOpen = !refs.panel.hidden;
    let gateState = 'idle';

    try {
      const raw = document.documentElement.getAttribute('data-cx-gate-info');
      const info = raw ? JSON.parse(raw) : null;
      const f = fmtGate(info);
      if (f) {
        gateState = f.state;
        if (panelOpen) {
          refs.gateBox.dataset.state = f.state;
          refs.gateBox.textContent = f.text;
        }
      } else if (panelOpen) {
        refs.gateBox.dataset.state = 'idle';
        refs.gateBox.textContent = '这一页没有任务点卡片（不是课程学习页）';
      }
    } catch (_e) {
      if (panelOpen) {
        refs.gateBox.dataset.state = 'idle';
        refs.gateBox.textContent = '读取门禁状态失败';
      }
    }

    // 收起状态下也同步小圆点：绿=可跳章，红=被拦，灰=非课程页
    refs.launcher.dataset.gate = gateState;
    if (!panelOpen) return;
    try {
      const hub = window.__CX_HUB__;
      const p = hub && hub.payload;
      const kind = (p && p.page) || document.documentElement.getAttribute('data-cx-hub-page') || '';
      refs.pageKind.textContent = kind ? '页面：' + kind : '页面：未识别';
      const bits = [];
      if (p && typeof p.count === 'number') bits.push('任务 ' + p.count);
      if (p && p.title) bits.push(String(p.title).slice(0, 28));
      if (p && Array.isArray(p.items) && p.items.length) bits.push('条目 ' + p.items.length);
      refs.hubBox.textContent = bits.length ? bits.join(' · ') : '本页没有可收集的作业任务';
    } catch (_e) {
      refs.hubBox.textContent = '';
    }
  }

  function isFinishedOverviewTask(task) {
    const status = String((task && (task.statusText || task.status)) || '');
    return /已批阅|待批阅|批阅中|已完成|已提交|已交|已过期|已结束|已评分/.test(status);
  }

  function isRecognizedOverviewTask(task) {
    if (!task || typeof task !== 'object' || !String(task.title || '').trim()) return false;
    const kind = String(task.kind || task.page || 'work').toLowerCase();
    // 课程壳页只是操作入口，不能冒充“未完成作业 / 考试”记录。
    if (['course', 'study', 'mod-work', 'unknown', 'other'].includes(kind)) return false;
    return ['work', 'homework', 'activity', 'exam', 'test'].includes(kind);
  }

  function overviewTaskKey(task) {
    const item = task || {};
    const kind = String(item.kind || item.page || 'work');
    const courseId = String(item.courseId || '');
    const id = String(item.workId || item.activeId || item.href || item.title || '');
    return `${kind}:${courseId}:${id}`;
  }

  function safeOverviewHref(task) {
    try {
      const url = new URL(String((task && task.href) || ''));
      const host = url.hostname.toLowerCase();
      if (url.protocol !== 'https:') return '';
      if (host !== 'chaoxing.com' && !host.endsWith('.chaoxing.com')
        && host !== 'chaoxing.cn' && !host.endsWith('.chaoxing.cn')) return '';
      return url.href;
    } catch (_error) {
      return '';
    }
  }

  function overviewTaskLabel(task) {
    const item = task || {};
    const haystack = `${item.title || ''} ${item.href || ''} ${item.kind || ''}`;
    if (/exam|考试|监考|在线测试/i.test(haystack)) return '考试 / 测试';
    if (item.kind === 'activity') return '考试 / 活动';
    return '作业';
  }

  function mergeOverviewTasks(...groups) {
    const merged = new Map();
    groups.flat().forEach((task) => {
      if (!task || typeof task !== 'object' || !String(task.title || '').trim()) return;
      const key = overviewTaskKey(task);
      const old = merged.get(key) || {};
      merged.set(key, { ...old, ...task });
    });
    return Array.from(merged.values())
      .filter((task) => isRecognizedOverviewTask(task) && !isFinishedOverviewTask(task))
      .sort((a, b) => {
        const endA = String(a.end || a.remain || '');
        const endB = String(b.end || b.remain || '');
        if (endA && endB) return endA.localeCompare(endB, 'zh-CN');
        if (endA) return -1;
        if (endB) return 1;
        return Number(b.updatedAt || b.at || 0) - Number(a.updatedAt || a.at || 0);
      });
  }

  function renderUndoneTasks(tasks) {
    if (!refs.undoneList) return;
    const kind = pageKind();
    const hub = window.__CX_HUB__ && window.__CX_HUB__.payload;
    const current = kind === 'homework' || kind === 'exam'
      ? {
        title: workPageTitle(),
        courseName: (state.pageTask && state.pageTask.courseName) || '当前作业',
        kind: kind === 'exam' ? 'activity' : 'work',
        statusText: (state.pageTask && (state.pageTask.statusText || state.pageTask.status)) || '当前页面',
        end: workPageDeadline(state.pageTask || {}),
        href: location.href,
      }
      : null;
    const list = mergeOverviewTasks(
      Array.isArray(tasks) ? tasks : state.overviewTasks,
      current ? [current] : [],
    );
    state.overviewTasks = list;
    refs.undoneCount.textContent = list.length ? `${list.length} 项` : '暂无未完成';
    refs.undoneList.replaceChildren();
    if (!list.length) {
      const empty = document.createElement('div');
      empty.className = 'work-empty';
      empty.textContent = hub && hub.page === 'worklist'
        ? '当前列表里还没有识别到未完成项。可刷新页面后再试。'
        : '全站扫描没有返回未完成项。可稍后重试，或确认账号已加入课程。';
      refs.undoneList.appendChild(empty);
    } else {
      list.forEach((task) => {
        const href = safeOverviewHref(task);
        const row = document.createElement(href ? 'a' : 'div');
        row.className = 'work-item';
        if (href) {
          row.href = href;
          row.title = '在当前软件中打开此项';
        }
        const title = document.createElement('span');
        title.className = 'work-title';
        title.textContent = task.title || '未命名任务';
        title.title = title.textContent;
        const metaRow = document.createElement('span');
        metaRow.className = 'work-meta';
        const course = document.createElement('span');
        course.textContent = task.courseName || '当前课程';
        const type = document.createElement('span');
        type.textContent = overviewTaskLabel(task);
        const deadlineText = task.end || task.remain || task.start || '';
        const deadline = document.createElement('span');
        deadline.textContent = deadlineText
          ? `${/^\d{1,2}[-/.]\d{1,2}/.test(deadlineText) ? '截止 ' : ''}${deadlineText}`
          : '截止时间未识别';
        deadline.title = deadline.textContent;
        const status = document.createElement('span');
        status.className = 'status';
        status.textContent = task.statusText || '未完成';
        metaRow.append(course, type, deadline, status);
        row.append(title, metaRow);
        refs.undoneList.appendChild(row);
      });
    }
    refs.undoneHint.textContent = list.length
      ? `已识别 ${list.length} 项未完成作业 / 考试；点击条目可在当前软件中打开，提交仍由你确认。`
      : '没有识别到未完成项；点“识别全部未完成作业 / 考试”可重新从第一门课程扫一遍。';
  }

  async function loadUndoneTasks() {
    if (!state.pageTask) {
      const wid = workIdOfPage();
      if (!wid) state.pageTask = null;
    }
    let storedTasks = [];
    try {
      const stored = await bgOnce({ type: 'hub-get' });
      if (stored && stored.ok) storedTasks = Object.values(stored.tasks || {});
    } catch (_error) {
      storedTasks = [];
    }
    const liveTasks = window.__CX_HUB__ && window.__CX_HUB__.payload
      && Array.isArray(window.__CX_HUB__.payload.tasks)
      ? window.__CX_HUB__.payload.tasks
      : [];
    const merged = mergeOverviewTasks(state.overviewTasks, storedTasks, liveTasks);
    renderUndoneTasks(merged);
    renderWorkInfo();
    return merged;
  }

  function preferredPanelTab() {
    if (isStudyPage()) return 'study';
    if (pageKind() === 'homework') return 'work';
    const remembered = String(getStoredValue(KEY_PANEL_TAB, '') || '');
    return ['scan', 'work', 'study'].includes(remembered) ? remembered : 'scan';
  }

  function setPanelTab(tab, remember) {
    const next = ['scan', 'work', 'study'].includes(tab) ? tab : 'scan';
    if (refs.body && state.panelTabInitialized) {
      state.tabScroll[state.activeTab] = refs.body.scrollTop;
    }
    state.activeTab = next;
    refs.modeTabs.forEach((button) => {
      const active = button.dataset.tab === next;
      button.setAttribute('aria-selected', active ? 'true' : 'false');
      button.tabIndex = active ? 0 : -1;
    });
    refs.tabPanes.forEach((pane) => {
      pane.hidden = pane.dataset.pane !== next;
    });
    if (remember !== false) setStoredValue(KEY_PANEL_TAB, next);
    if (next === 'work') renderWorkInfo();
    if (next === 'study') syncStudyUi();
    if (refs.body) {
      const targetScroll = Number(state.tabScroll[next] || 0);
      state.tabScrollRestoreUntil = Date.now() + 180;
      refs.body.scrollTop = targetScroll;
      requestAnimationFrame(() => {
        if (!refs.body || state.activeTab !== next) return;
        refs.body.scrollTop = targetScroll;
        // 页签刚取消 hidden 时，内容高度可能到下一帧才稳定；
        // 再恢复一次，避免回到页签时被布局变化夹回顶部。
        requestAnimationFrame(() => {
          if (refs.body && state.activeTab === next) {
            refs.body.scrollTop = targetScroll;
          }
        });
      });
      setTimeout(() => {
        if (refs.body && state.activeTab === next) refs.body.scrollTop = targetScroll;
      }, 70);
    }
  }

  function layoutPanelWorkspaces() {
    if (!refs.answerSettingsMount) return;
    const pageState = refs.gateBox && refs.gateBox.closest('.section');
    const scanPane = shadow.getElementById('paneScan');
    const workList = refs.undoneList && refs.undoneList.closest('.work-list');
    if (pageState && scanPane && workList && pageState.parentElement !== scanPane) {
      scanPane.insertBefore(pageState, workList);
    }
    const stats = refs.stPage && refs.stPage.closest('.stats');
    const answerGrid = refs.gradeSelect && refs.gradeSelect.closest('.grid2');
    const answerSwitches = refs.autoScan && refs.autoScan.closest('.switches');
    const askRow = refs.btnAsk && refs.btnAsk.parentElement;
    const answerActions = document.createElement('div');
    answerActions.className = 'btns';
    [
      refs.startBtn, refs.probeBtn, refs.pauseBtn, refs.stopBtn,
      refs.scanBtn, refs.pickBtn, refs.clearBtn,
    ].forEach((button) => { if (button) answerActions.appendChild(button); });
    const previewSection = refs.previewList && refs.previewList.closest('.section');

    const strategy = document.createElement('details');
    strategy.className = 'fold-card answer-strategy';
    strategy.open = true;
    const strategySummary = document.createElement('summary');
    strategySummary.textContent = '答题策略';
    const strategyHint = document.createElement('span');
    strategyHint.textContent = '目标分数、自动作答与低置信度';
    strategySummary.appendChild(strategyHint);
    const strategyBody = document.createElement('div');
    strategyBody.className = 'settings-content';
    [answerGrid, answerSwitches].filter(Boolean).forEach((node) => strategyBody.appendChild(node));
    strategy.append(strategySummary, strategyBody);

    const manual = document.createElement('details');
    manual.className = 'fold-card manual-tools';
    manual.open = true;
    const manualSummary = document.createElement('summary');
    manualSummary.textContent = '本页控制与结果预览';
    const manualHint = document.createElement('span');
    manualHint.textContent = '手动控制、试跑、诊断与题目预览';
    manualSummary.appendChild(manualHint);
    const manualBody = document.createElement('div');
    manualBody.className = 'settings-content';
    [answerActions, askRow, previewSection].filter(Boolean).forEach((node) => manualBody.appendChild(node));
    manual.append(manualSummary, manualBody);

    [stats, strategy, manual].filter(Boolean)
      .forEach((node) => refs.answerSettingsMount.appendChild(node));
    if (stats) {
      stats.hidden = true;
      stats.setAttribute('aria-hidden', 'true');
    }
    const logActions = refs.diagBtn && refs.diagBtn.closest('.btns');
    const logSection = refs.logList && refs.logList.closest('.section');
    if (logActions && logSection && logSection.parentElement) {
      logSection.parentElement.insertBefore(logActions, logSection);
    }
  }

  function workPageTitle() {
    const task = state.pageTask || {};
    if (task.title) return String(task.title);
    const node = document.querySelector(
      '.prev_title, .work-title, .mark_title, .subject .mark_name, h1, h2'
    );
    const text = cleanText(textOf(node) || '');
    if (text) return truncate(text, 120);
    return cleanText(document.title || '').replace(/\s*[-_|]\s*超星.*$/i, '') || '未识别作业';
  }

  function workPageDeadline(task) {
    const item = task || {};
    const direct = item.end || item.end_at || item.deadline || item.remain || '';
    if (direct) return String(direct);
    const nodes = Array.from(document.querySelectorAll(
      '[class*="deadline"], [class*="endtime"], [class*="end-time"], .time, .date'
    ));
    const hit = nodes.map((node) => cleanText(textOf(node))).find((text) =>
      text && text.length < 80 && /(?:20\d{2}[-/.年]\d{1,2}|\d{1,2}[-/.月]\d{1,2}|剩余|截止)/.test(text));
    return hit || '未识别';
  }

  function workRequirementsText(task) {
    const text = task && task.requirements ? String(task.requirements).trim() : '';
    return cleanText(text).slice(0, 1600);
  }

  function renderWorkInfo() {
    if (!refs.workInfoTitle) return;
    const task = state.pageTask || {};
    const questions = state.questions && state.questions.length ? state.questions : scanPage();
    refs.workInfoTitle.textContent = workPageTitle();
    refs.workInfoTitle.title = refs.workInfoTitle.textContent;
    refs.workInfoCourse.textContent = task.courseName || '当前页未提供课程名';
    refs.workInfoDeadline.textContent = workPageDeadline(task);
    refs.workInfoState.textContent = task.statusText || task.status || '页面未提供状态';
    refs.workInfoQuestions.textContent = questions.length ? `${questions.length} 道` : '尚未识别到题目';
    const requirements = workRequirementsText(task);
    refs.workRequirements.replaceChildren();
    if (requirements) {
      refs.workRequirements.textContent = requirements;
    } else {
      const empty = document.createElement('span');
      empty.className = 'info-empty';
      empty.textContent = '尚未读到平台说明。点击“识别作业信息”读取老师文字要求。';
      refs.workRequirements.appendChild(empty);
    }
  }

  async function refreshWorkInformation() {
    if (state.workInfoBusy) return;
    state.workInfoBusy = true;
    if (refs.workInfoRefreshBtn) {
      refs.workInfoRefreshBtn.disabled = true;
      refs.workInfoRefreshBtn.textContent = '识别中…';
    }
    if (refs.workInfoStatus) refs.workInfoStatus.textContent = '正在读取平台说明';
    renderWorkInfo();
    try {
      const stored = await bgOnce({ type: 'hub-get' });
      const wid = workIdOfPage();
      const current = stored && stored.ok
        ? Object.values(stored.tasks || {}).find((task) => (wid && String(task.workId || '') === wid)
          || (wid && String(task.href || '').includes('workId=' + wid)))
        : null;
      if (current) state.pageTask = current;
      renderWorkInfo();
      if (refs.workInfoStatus) {
        refs.workInfoStatus.textContent = '已读取平台说明与题目';
      }
      log('作业信息识别完成；可在自动答题中使用 AI 答疑或开始作答。', 'ok');
    } catch (error) {
      if (refs.workInfoStatus) refs.workInfoStatus.textContent = '识别失败';
      log('作业信息识别失败：' + ((error && error.message) || error), 'warn');
    } finally {
      state.workInfoBusy = false;
      if (refs.workInfoRefreshBtn) {
        refs.workInfoRefreshBtn.disabled = false;
        refs.workInfoRefreshBtn.textContent = '识别作业信息';
      }
    }
  }

  // workTextToItems-v2：主进程只回原始 innerText，这里按「标题行 + 状态行」拆成条目。
  function workTextToItems(item) {
    var out = [];
    var raw = String((item && item.text) || '');
    if (!raw) return out;
    var lines = [];
    raw.split(/[\n\r]+/).forEach(function (s) {
      var t = String(s || '').replace(/\s+/g, ' ').trim();
      if (t) lines.push(t);
    });
    var seen = {};
    var STATUS = /未完成|未交|待提交|待完成|未提交|未开始|未作答/;
    for (var i = 0; i < lines.length; i += 1) {
      var ln = lines[i];
      if (ln.length > 200) continue;
      if (/^筛选/.test(ln)) continue;
      if (/^全部\s*已完成\s*未完成/.test(ln)) continue;
      if (ln === '已完成' || ln === '未完成' || ln === '全部') continue;
      // 筛选栏 / 分页计数行不是任务点，直接跳过
      if (/筛选|全部\s*已完成\s*未完成|^\d+\s*\/\s*\d+\s*$/.test(ln)) continue;
      if (!STATUS.test(ln)) continue;
      if (/暂无作业|暂无考试/.test(ln)) continue;
      var title = ln.replace(/未完成.*$|未交.*$|待提交.*$|待完成.*$|未提交.*$|未开始.*$|未作答.*$/, '').trim();
      if (title.length < 6 && i > 0) title = String(lines[i - 1] || '').trim();
      title = title.replace(/移动到/g, '').replace(/\s+/g, ' ').trim();  // workText-v4-suffix
      if (title.length < 4) continue;
      if (/^\d+\/\d+$/.test(title)) continue;
      var key = title.slice(0, 50);
      if (seen[key]) continue;
      seen[key] = 1;
      var dm = /(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?/.exec(raw);
      var rest = /剩余\s*(\d+)小时(\d+)分钟/.exec(ln) || /剩余\s*(\d+)小时(\d+)分钟/.exec(raw);
      var end = '';
      if (dm) end = dm[1] + (dm[2] ? ' ' + dm[2] : '');
      else if (rest) end = '剩余 ' + rest[1] + ' 小时 ' + rest[2] + ' 分';
      var lk = '';
      var linksObj = (item && item.links) || null;
      if (linksObj) {
        var lkKeys = Object.keys(linksObj);
        for (var li = 0; li < lkKeys.length; li += 1) { if (lkKeys[li] === title) { lk = linksObj[lkKeys[li]]; break; } }
        if (!lk) {
          for (var lj = 0; lj < lkKeys.length; lj += 1) {
            if (lkKeys[lj].indexOf(title) >= 0 || title.indexOf(lkKeys[lj]) >= 0) { lk = linksObj[lkKeys[lj]]; break; }
          }
        }
      }
      var fallback = String((item && item.courseUrl) || '');
      out.push({ title: title.slice(0, 90), status: '未完成', end: end, href: lk || fallback, courseUrl: fallback });
      if (out.length >= 20) break;
    }
    return out;
  }

  // auto-work-tab v2：从「未完成」条目点进来后（stucoursemiddle），自动切到「作业」列表
  function dsxLog(one) {
    try {
      window.__dsxLog = (window.__dsxLog || []).concat([String(one).slice(0, 160)]).slice(-40);
    } catch (e) {}
  }

  function maybeOpenWorkTab() {
    var u = String(location.href || '');
    if (u.indexOf('stucoursemiddle') >= 0) {
      try { window.name = '__dsxWork'; } catch (e) {}
      if (window.__dsxCarrierFor !== u) {
        window.__dsxCarrierFor = u;
        dsxLog('carrier ' + u.slice(0, 60));
      }
      return;
    }
    var need = false;
    try { need = String(window.name || '') === '__dsxWork'; } catch (e) {}
    if (!need && u.indexOf('__dsx=work') < 0) return;
    if (window.__dsxWorkTabFor === u) return;
    window.__dsxWorkTabFor = u;
    try { window.name = ''; } catch (e) {}
    dsxLog('armed ' + u.slice(0, 70));
    setTimeout(function () {
      var best = null;
      try {
        var ns = document.querySelectorAll('li[id^="nav_"],a[href="javascript:void(0);"],a,li');
        for (var i = 0; i < ns.length; i += 1) {
          var el = ns[i];
          var t = String(el.textContent || '').replace(/\s+/g, '');
          if (t.indexOf('作业') !== 0) continue;
          if (t.length > 10) continue;
          var r = el.getBoundingClientRect();
          if (r.width < 4 || r.height < 4) continue;
          best = { el: el, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), t: t, tag: el.tagName };
          if (el.tagName === 'LI' || el.id) break;
        }
      } catch (e) {
        dsxLog('scan-err ' + String((e && e.message) || e));
      }
      if (!best) {
        dsxLog('no-candidate');
        return;
      }
      dsxLog('hit ' + best.tag + ' ' + best.t + ' @' + best.x + ',' + best.y);
      var done = false;
      try {
        best.el.click();
        done = true;
      } catch (e) {}
      if (!done) {
        try {
          var at = document.elementFromPoint(best.x, best.y);
          if (at) at.click();
        } catch (e) {}
      }
    }, 2200);
  }

  async function refreshUndoneTasks() {
    if (state.undoneLoading) return;
    state.undoneLoading = true;
    if (refs.refreshUndoneBtn) {
      refs.refreshUndoneBtn.disabled = true;
      refs.refreshUndoneBtn.textContent = '识别中…';
    }
    if (refs.undoneCount) refs.undoneCount.textContent = '识别中…';
    if (refs.undoneHint) refs.undoneHint.textContent = '正在从第一门课程开始，逐一扫描全部课程的作业与考试…';
    try {
      // cx-scan-batch-loop: MV3 service worker 30s 会回收，全站扫描必须分批请求。
  const acc = { works: [], exams: [], diag: [], classes: 0 };
  let offset = 0;
  let guard = 0;
  let last = null;
  while (guard++ < 30) {
    const part = await scanBatchViaIpc(offset, 4);
    last = part;
    if (!part || !part.ok) break;
    acc.classes = part.classCount || acc.classes;
    acc.works = acc.works.concat(part.works || []);
    acc.exams = acc.exams.concat(part.exams || []);
    acc.diag = acc.diag.concat(part.diag || []);
    const before = offset;
    offset += (part.limit || 4);
    if (part.done) break;
    if (!part.limit) break;
    if (offset <= before) break;
  }
  const scan = (last && last.ok)
    ? {
        ok: true,
        classCount: acc.classes,
        workCount: acc.works.length,
        examCount: acc.exams.length,
        works: acc.works,
        exams: acc.exams,
        diag: acc.diag,
      }
    : (last || { ok: false, error: '后台无响应' });
      if (scan && scan.ok) {
        const pool = (Array.isArray(scan.works) ? scan.works : []).concat(Array.isArray(scan.exams) ? scan.exams : []);
        const mapped = [];
        pool.forEach((w) => {
          const items = workTextToItems(w);
          items.forEach((it) => {
            mapped.push({
              title: it.title,
              courseName: w.courseName || '',
              kind: w.kind === 'exam' ? 'activity' : 'work',
              statusText: it.status,
              end: it.end,
              start: '',
              href: it.href || '',
            });
          });
        });
        renderUndoneTasks(mapped);
        const head = `全站识别完成：${scan.classCount || 0} 门课程，${scan.workCount || 0} 份作业，${scan.examCount || 0} 场考试`;
        if (refs.undoneHint) {
          refs.undoneHint.textContent = head + '；每次点击都会从头重新完整识别，打开条目仍由你决定。';
        }
        log(head, 'ok');
        const bad = (scan.diag || []).filter((d) => d.error || (d.step === 'work' && !d.count));
        bad.slice(0, 8).forEach((d) => {
          log(`识别诊断 ${d.name || d.step}（${d.step}）：${d.error || ('HTTP ' + d.status + '，0 项')}`, 'warn');
        });
      } else {
        const tasks = await loadUndoneTasks();
        renderUndoneTasks(tasks);
        log('全站扫描未成功，已回退到本页记录：' + String((scan && scan.error) || '未知原因'), 'warn');
        if (refs.undoneHint) {
          refs.undoneHint.textContent = '全站扫描失败（' + String((scan && scan.error) || '未知原因') + '），当前只显示本页已识别的记录。';
        }
      }
    } catch (error) {
      if (refs.undoneCount) refs.undoneCount.textContent = '识别失败';
      if (refs.undoneHint) refs.undoneHint.textContent = String((error && error.message) || error);
      log('识别未完成作业 / 考试失败：' + ((error && error.message) || error), 'warn');
    } finally {
      state.undoneLoading = false;
      if (refs.refreshUndoneBtn) {
        refs.refreshUndoneBtn.disabled = false;
        refs.refreshUndoneBtn.textContent = '识别全部未完成作业 / 考试';
      }
    }
  }

  function syncExamGuardUi() {
    const block = readCfg().blockExam !== false;
    mirrorExamGuard(block);
    if (refs.examGuardBar) refs.examGuardBar.dataset.block = block ? '1' : '0';
    if (refs.examGuardToggle) {
      refs.examGuardToggle.textContent = block ? '已阻止' : '已开启';
      refs.examGuardToggle.setAttribute('aria-pressed', block ? 'true' : 'false');
      refs.examGuardToggle.title = block
        ? '考试、监考、在线测试默认阻止；点击后允许助手运行'
        : '当前允许助手在考试页运行；点击后恢复阻止';
    }
  }

  function toggleExamGuard() {
    const block = readCfg().blockExam === false;
    saveCfg({ blockExam: block });
    syncExamGuardUi();
    if (block) {
      if (ap.on) apStop('已恢复考试阻止');
      if (sr.on) studyStop('已恢复考试阻止');
      if (state.running || state.paused) stopRun();
      refs.notice.classList.add('warn');
      refs.notice.textContent = '考试保护已恢复：考试、监考、在线测试页面已阻止。';
    } else {
      refs.notice.classList.remove('warn');
      refs.notice.textContent = '考试保护已开启：助手允许在考试页运行。提交和交卷仍不会被自动点击。';
    }
    log(block ? '考试保护：阻止' : '考试保护：开启', block ? 'warn' : 'info');
  }

  function syncStudyUi() {
    const cfg = state.studyCfg;
    if (refs.studyState) refs.studyState.textContent = sr.on ? '运行中' : '未启动';
    if (refs.studyRunBtn) {
      refs.studyRunBtn.textContent = sr.on ? '暂停自动刷课' : '开始自动刷课';
      refs.studyRunBtn.dataset.on = sr.on ? '1' : '0';
    }
    if (refs.studyRate) refs.studyRate.value = String(cfg.rate || 1.5);
    if (refs.studyMuted) refs.studyMuted.checked = cfg.muted !== false;
    if (refs.studyVolume) refs.studyVolume.value = String(Number(cfg.volume) || 0);
    if (refs.studyVolume) refs.studyVolume.disabled = cfg.muted !== false;
    if (refs.studyVolumeV) refs.studyVolumeV.textContent = `${Math.round((Number(cfg.volume) || 0) * 100)}%`;
    if (refs.studyVideoQuizMode) refs.studyVideoQuizMode.value = cfg.videoQuizMode || 'ai';
    if (refs.studyJumpMode) refs.studyJumpMode.value = cfg.jumpMode || 'smart';
    if (refs.studyRestudy) refs.studyRestudy.checked = cfg.restudy === true;
    if (refs.studyGoFirstTask) refs.studyGoFirstTask.checked = cfg.goFirstTask !== false;
    if (refs.studyForceLearn) refs.studyForceLearn.checked = cfg.forceLearn === true;
    if (refs.studyRestartAfterDone) refs.studyRestartAfterDone.checked = cfg.restartAfterDone === true;
    if (refs.studyCustomEditor) refs.studyCustomEditor.checked = cfg.customEditor !== false;
    if (refs.studyFaceNotify) refs.studyFaceNotify.checked = cfg.faceNotify !== false;
    if (refs.studyAutoPlay) refs.studyAutoPlay.checked = cfg.autoPlay !== false;
    if (refs.studyDocAuto) refs.studyDocAuto.checked = cfg.docAuto !== false;
    if (refs.studyChapterQuiz) refs.studyChapterQuiz.checked = cfg.chapterQuiz !== false;
    if (refs.studyLinkAuto) refs.studyLinkAuto.checked = cfg.linkAuto !== false;
    if (refs.studyTaskWait) refs.studyTaskWait.value = String(cfg.taskWaitMs || 'auto');
  }

  function loadStudyCfg() {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get([STUDY_CFG_KEY], (r) => {
          state.studyCfg = Object.assign({}, DEFAULT_STUDY_CFG, (r && r[STUDY_CFG_KEY]) || {});
          syncStudyUi();
          resolve(state.studyCfg);
        });
      } catch (_e) {
        syncStudyUi();
        resolve(state.studyCfg);
      }
    });
  }

  let studyCfgSaveChain = Promise.resolve();
  function saveStudyCfg(patch) {
    const changes = patch || {};
    // UI 先即时响应；真正写盘时从最新持久化配置合并，避免页面刚打开、
    // 设置尚未加载完成时，用内存默认值覆盖用户原有选项。
    state.studyCfg = Object.assign({}, DEFAULT_STUDY_CFG, state.studyCfg || {}, changes);
    syncStudyUi();
    studyCfgSaveChain = studyCfgSaveChain.catch(() => {}).then(() => new Promise((resolve) => {
      try {
        chrome.storage.local.get([STUDY_CFG_KEY], (r) => {
          if (chrome.runtime.lastError) {
            resolve(state.studyCfg);
            return;
          }
          const next = Object.assign(
            {},
            DEFAULT_STUDY_CFG,
            (r && r[STUDY_CFG_KEY]) || {},
            changes,
          );
          state.studyCfg = next;
          syncStudyUi();
          chrome.storage.local.set({ [STUDY_CFG_KEY]: next }, () => {
            void chrome.runtime.lastError;
            resolve(next);
          });
        });
      } catch (_e) {
        resolve(state.studyCfg);
      }
    }));
    return studyCfgSaveChain;
  }

  let quickEditorTarget = null;

  function quickEditableTarget(target) {
    if (!target || target.nodeType !== 1 || typeof target.matches !== 'function') return null;
    if (target.closest(`#${APP_ID}`)) return null;
    if (target.matches('textarea')) return target.disabled ? null : target;
    if (target.matches('[contenteditable="true"], [contenteditable="plaintext-only"]')) return target;
    if (!target.matches('input')) return null;
    const type = String(target.type || 'text').toLowerCase();
    if (['password', 'hidden', 'button', 'submit', 'reset', 'file', 'radio', 'checkbox', 'range', 'color'].includes(type)) return null;
    return target.disabled || target.readOnly ? null : target;
  }

  function quickEditorValue(target) {
    if (!target) return '';
    return target.isContentEditable ? String(target.innerText || target.textContent || '') : String(target.value || '');
  }

  function showQuickEditor(target) {
    if (!refs.quickEditor || state.studyCfg.customEditor === false) return;
    quickEditorTarget = target;
    const label = target.getAttribute('placeholder')
      || target.getAttribute('aria-label')
      || target.getAttribute('name')
      || target.id
      || '当前输入框';
    refs.quickEditorLabel.textContent = `自定义编辑框 · ${String(label).slice(0, 42)}`;
    refs.quickEditorText.value = quickEditorValue(target);
    refs.quickEditor.hidden = false;
  }

  function hideQuickEditor() {
    quickEditorTarget = null;
    if (refs.quickEditor) refs.quickEditor.hidden = true;
  }

  function applyQuickEditor() {
    const target = quickEditorTarget;
    if (!target || !refs.quickEditorText) return false;
    const value = refs.quickEditorText.value;
    try {
      target.focus();
      if (target.isContentEditable) {
        target.textContent = value;
        target.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
      } else {
        const proto = target instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value');
        if (setter && setter.set) setter.set.call(target, value);
        else target.value = value;
        target.dispatchEvent(new Event('input', { bubbles: true }));
        target.dispatchEvent(new Event('change', { bubbles: true }));
      }
      return true;
    } catch (_e) {
      return false;
    }
  }

  function handleQuickEditorFocus(event) {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    if (path.includes(host)) return;
    const target = quickEditableTarget(event.target);
    if (target) showQuickEditor(target);
  }

  function openPanel() {
    refs.panel.hidden = false;
    refs.launcher.hidden = true;
    refs.launcherOpen.setAttribute('aria-expanded', 'true');
    if (!state.panelTabInitialized) {
      setPanelTab(preferredPanelTab(), false);
      state.panelTabInitialized = true;
    } else {
      setPanelTab(state.activeTab, false);
    }
    refreshPageState();
    loadUndoneTasks().catch(() => {});
    renderWorkInfo();
  }

  function closePanel() {
    refs.panel.hidden = true;
    refs.launcher.hidden = false;
    refs.launcherOpen.setAttribute('aria-expanded', 'false');
    refs.launcherOpen.focus({ preventScroll: true });
    refreshPageState();
  }

  let faceNoticeTimer = 0;
  function showFaceNotice(message) {
    if (!refs.faceNotice || !refs.faceNoticeText) return;
    refs.faceNoticeText.textContent = String(message || '自动刷课已暂停，请回到学习通完成验证。').slice(0, 240);
    refs.faceNotice.hidden = false;
    setBadge('需要验证', 'block');
    if (faceNoticeTimer) clearTimeout(faceNoticeTimer);
    faceNoticeTimer = setTimeout(() => { refs.faceNotice.hidden = true; }, 30000);
  }

  function setBadge(text, kind) {
    refs.badge.textContent = text;
    refs.badge.className = `badge ${kind || ''}`.trim();
  }

  const logSeenAt = Object.create(null);
  const logSuppressed = Object.create(null);
  function log(message, kind) {
    const text = String(message);
    const now = Date.now();
    if (now - (logSeenAt[text] || 0) < 5000) {
      logSuppressed[text] = (logSuppressed[text] || 0) + 1;
      return;
    }
    logSeenAt[text] = now;
    const dup = logSuppressed[text] || 0;
    delete logSuppressed[text];
    const line = document.createElement('div');
    line.className = `log-line ${kind || ''}`.trim();
    const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    const stamp = document.createElement('span');
    stamp.className = 't';
    stamp.textContent = time;
    line.appendChild(stamp);
    line.appendChild(document.createTextNode(dup > 0 ? `${text}（另有 ${dup} 条相同消息已合并）` : text));
    refs.logList.appendChild(line);
    state.logs += 1;
    while (refs.logList.childElementCount > MAX_LOG_LINES) {
      refs.logList.removeChild(refs.logList.firstElementChild);
    }
    refs.logList.scrollTop = refs.logList.scrollHeight;
    pushLogBuffer(`[${time}] ${text}`);
  }

  const LOG_BUFFER_KEY = 'ds_study_hw_logbuf';
  function pushLogBuffer(text) {
    try {
      state.logBuffer = state.logBuffer || [];
      state.logBuffer.push(String(text));
      if (state.logBuffer.length > 200) state.logBuffer.splice(0, state.logBuffer.length - 200);
      if (state.logBuffer.length % 5 === 0) {
        window.localStorage.setItem(LOG_BUFFER_KEY, state.logBuffer.join('\n'));
      }
    } catch (_error) {
      // localStorage 满了/被禁也不影响主流程
    }
  }

  function updateControls() {
    const active = state.running || state.paused;
    const locked = active || state.busy;
    refs.startBtn.disabled = locked;
    refs.probeBtn.disabled = locked;
    refs.scanBtn.disabled = locked;
    refs.pickBtn.disabled = locked;
    refs.clearBtn.disabled = locked;
    refs.pauseBtn.disabled = !active;
    refs.pauseBtn.textContent = state.paused ? '继续本页' : '暂停本页';
    refs.stopBtn.disabled = !active;
    refs.pickBtn.classList.toggle('active', state.picking);
    refs.pickBtn.textContent = state.picking ? '退出手动点选' : '手动点选';
  }

  function updateStats() {
    refs.stQuestions.textContent = String(state.stats.total);
    refs.stAnswered.textContent = String(state.stats.answered);
    refs.stScore.textContent = state.stats.total ? `${state.stats.expected}` : '-';
    refs.stScore.classList.toggle('bad', state.stats.total > 0 && state.stats.expected < 60);
    refs.stPage.textContent = String(state.pageIndex || 1);
    if (refs.workIdentified) {
      refs.workIdentified.textContent = state.stats.total ? String(state.stats.total) : '-';
    }
    if (refs.workFilled) {
      refs.workFilled.textContent = state.stats.answered ? String(state.stats.answered) : '-';
    }
    if (refs.workAccuracy) {
      refs.workAccuracy.textContent = state.stats.total
        ? `${Math.round((state.stats.correctPlan / state.stats.total) * 100)}%`
        : '-';
    }
    if (refs.workScore) {
      refs.workScore.textContent = state.stats.total ? String(state.stats.expected) : '-';
    }
  }

  function renderPreview() {
    refs.previewList.replaceChildren();
    const list = state.questions;
    if (!list.length) {
      const empty = document.createElement('div');
      empty.className = 'hint';
      empty.textContent = '还没有识别到题目。点「重新扫描」，或在工作业页刷新后再试。';
      refs.previewList.appendChild(empty);
      refs.previewCount.textContent = '未扫描';
      return;
    }

    refs.previewCount.textContent = `${list.length} 题`;
    list.forEach((q) => {
      const row = document.createElement('div');
      row.className = 'pv';
      row.dataset.plan = q.plan || 'skip';

      const head = document.createElement('div');
      head.className = 'pv-head';

      const no = document.createElement('span');
      no.className = 'pv-no';
      no.textContent = `第${q.index}题`;

      const type = document.createElement('span');
      type.textContent = typeLabel(q.type);

      const conf = document.createElement('span');
      conf.textContent = q.answer ? `置信 ${(q.answer.confidence * 100).toFixed(0)}%` : '未作答';

      const ans = document.createElement('span');
      ans.className = 'pv-ans';
      ans.textContent = answerLabel(q);

      head.append(no, type, conf, ans);

      const stem = document.createElement('div');
      stem.className = 'pv-stem';
      stem.textContent = truncate(q.stem || '(未识别到题干)', 160);
      stem.title = q.stem || '';

      row.append(head, stem);
      refs.previewList.appendChild(row);
    });
  }

  function typeLabel(type) {
    return ({
      single: '单选',
      multiple: '多选',
      judge: '判断',
      fill: '填空',
      essay: '简答',
      unsupported: '不支持',
      unknown: '未知'
    })[type] || '未知';
  }

  function answerLabel(q) {
    if (!q.answer) return '—';
    if (q.type === 'fill' || q.type === 'essay') {
      return q.answer.text ? truncate(q.answer.text.replace(/\n/g, ' '), 40) : '—';
    }
    return (q.answer.letters || []).join('') || '—';
  }

  /* ============================================================
   * 3. 页面类型 / 文档集合
   * ============================================================ */

  function collectDocs() {
    const docs = [];
    const seen = new Set();
    const push = (doc) => {
      if (!doc || seen.has(doc)) return;
      seen.add(doc);
      docs.push(doc);
    };

    push(document);
    for (let depth = 0; depth < 2; depth += 1) {
      const current = docs.slice();
      current.forEach((doc) => {
        let frames = [];
        try {
          frames = Array.from(doc.querySelectorAll('iframe, frame'));
        } catch (_error) {
          frames = [];
        }
        frames.forEach((frame) => {
          try {
            const child = frame.contentDocument;
            if (child && child.documentElement) push(child);
          } catch (_error) {
            // 跨域 iframe：忽略
          }
        });
      });
    }
    return docs;
  }

  function hasQuestionDom() {
    return collectDocs().some((doc) => {
      try {
        return doc.querySelector(QUESTION_SELECTORS) !== null;
      } catch (_error) {
        return false;
      }
    });
  }

  function pageKind() {
    const url = location.href || '';
    const title = document.title || '';

    if (/exam|reVersionTestStartNew|testStartNew|exam-ans|\/test\/|phone\/exam/i.test(url) ||
        /考试|在线测试|答题卡|监考/.test(title)) {
      return 'exam';
    }

    if (/\/work\/(?:doHomeWorkNew|dowork|doWork|studentWork|homework|selectWorkQuestionYiPiYue)/i.test(url) ||
        /\/mooc2\/work\/dowork/i.test(url) ||
        /\/work\/doHomeWork/i.test(url)) {
      return 'homework';
    }

    // 任务点内也可能出现题目。先识别课程页路由，避免视频题被误判成作业页。
    if (/\/ananas\/modules\//i.test(url)
      || /\/knowledge\/cards/i.test(url)
      || /\/mycourse\/studentstudy/i.test(url)
      || /\/mooc2-ans\/mycourse\/(?:stu|studentcourse)/i.test(url)
      || /\/mycourse\/studentcourse/i.test(url)) {
      return 'study';
    }

    if (/作业/.test(title) && /work/i.test(url)) {
      return 'homework';
    }

    if (hasQuestionDom()) {
      return 'homework';
    }

    return 'other';
  }

  function pageSignature() {
    const parts = [];
    collectDocs().forEach((doc) => {
      let nodes = [];
      try {
        nodes = Array.from(doc.querySelectorAll(QUESTION_SELECTORS));
      } catch (_error) {
        nodes = [];
      }
      parts.push(`${doc.title || ''}:${nodes.length}`);
      const first = nodes[0];
      if (first) parts.push(truncate(textOf(first), 60));
    });
    return parts.join('|');
  }

  /* ============================================================
   * 4. 题目识别
   * ============================================================ */

  function guessLetter(input, index, node) {
    const value = String(input && input.value !== undefined ? input.value : '').trim();
    if (/^[A-Ha-h]$/.test(value)) return value.toUpperCase();
    if (/^[A-Ha-h]\s*[.、．)）]/.test(value)) return value[0].toUpperCase();

    const text = textOf(node);
    const match = /^([A-Ha-h])\s*[.、．)）]/.exec(text);
    if (match) return match[1].toUpperCase();
    return 'ABCDEFGH'[index] || String(index + 1);
  }

  function stripOptionPrefix(text) {
    return cleanText(text).replace(/^\s*[A-Ha-h]\s*[.、．)）]?\s*/, '').trim();
  }

  function detectTypeWord(text) {
    for (const [type, re] of TYPE_WORDS) {
      if (re.test(text)) return type;
    }
    return '';
  }

  function buildOptionFromInput(input, index) {
    const doc = input.ownerDocument;
    const node = input.closest('li') || input.closest('label') || input.parentElement || input;
    const label = input.closest('label');
    const clickNode = label || input;
    return {
      letter: guessLetter(input, index, node),
      text: stripOptionPrefix(textOf(node)) || String(input.value || ''),
      node,
      input,
      clickNode,
      doc,
    };
  }

  function buildOptionFromNode(node, index) {
    const doc = node.ownerDocument;
    const letterNode = node.querySelector('.fl, .letter, .num, .option-letter, i, em, b');
    let letter = '';
    if (letterNode) {
      const m = /^([A-Ha-h])$/.exec(textOf(letterNode));
      if (m) letter = m[1].toUpperCase();
    }
    if (!letter) {
      const m = /^\s*([A-Ha-h])\s*[.、．)）]/.exec(textOf(node));
      if (m) letter = m[1].toUpperCase();
    }
    if (!letter) letter = 'ABCDEFGH'[index] || String(index + 1);
    return {
      letter,
      text: stripOptionPrefix(textOf(node)) || textOf(node),
      node,
      input: null,
      clickNode: node,
      doc,
    };
  }

  function findOptionList(el) {
    for (const hint of OPTION_LIST_HINTS) {
      const list = el.querySelector(hint);
      if (list && list.querySelectorAll('li').length >= 2) return list;
    }
    const uls = Array.from(el.querySelectorAll('ul, ol'));
    let best = null;
    let bestScore = 0;
    uls.forEach((ul) => {
      const items = Array.from(ul.children).filter((n) => n.tagName === 'LI');
      if (items.length < 2 || items.length > 10) return;
      const totalText = items.reduce((sum, li) => sum + textOf(li).length, 0);
      if (!totalText) return;
      const avg = totalText / items.length;
      let score = 0;
      if (avg <= 120) score += 3;
      if (avg <= 60) score += 1;
      if (items.length <= 6) score += 1;
      if (/(?:^|\s)(answer|option|mark|zy)/i.test(ul.className || '')) score += 2;
      if (score > bestScore) {
        bestScore = score;
        best = ul;
      }
    });
    return bestScore >= 3 ? best : null;
  }

  function collectChoiceNodes(el) {
    let nodes = [];
    try {
      nodes = Array.from(el.querySelectorAll(OPTION_NODE_SELECTORS));
    } catch (_error) {
      return [];
    }
    nodes = nodes.filter((node) => !node.closest(`#${APP_ID}`));
    // 去掉嵌套在外层选项里的选项
    return nodes.filter((node) => !nodes.some((other) => other !== node && other.contains(node)));
  }

  function buildOptionFromAnswerBg(node, index) {
    const doc = node.ownerDocument;
    const markSpan = node.querySelector('.num_option_dx, .num_option, span[data]');
    const rawKey = markSpan ? String(markSpan.getAttribute('data') || '') : '';
    let letter = /^[A-Ha-h]$/.test(rawKey) ? rawKey.toUpperCase() : '';
    if (!letter && markSpan) {
      const m = /^([A-Ha-h])$/.exec(textOf(markSpan).trim());
      if (m) letter = m[1].toUpperCase();
    }
    if (!letter) letter = 'ABCDEFGH'[index] || String(index + 1);
    const textNode = node.querySelector('.answer_p, .answer_p p, p') || node;
    return {
      letter,
      key: rawKey || letter,
      text: stripOptionPrefix(textOf(textNode)) || textOf(textNode),
      node,
      markSpan,
      input: null,
      clickNode: node,
      doc,
    };
  }

  function qidOfQuestion(el) {
    if (!el || !el.getAttribute) return '';
    return String(el.getAttribute('data') || el.getAttribute('qid') || el.id || '').replace(/^question/i, '');
  }

  function choiceAnswerField(q) {
    if (!q || !q.el) return null;
    const doc = q.doc || q.el.ownerDocument;
    const qid = qidOfQuestion(q.el);
    if (qid) {
      const byId = doc.getElementById(`answer${qid}`);
      if (byId) return byId;
    }
    try {
      return q.el.querySelector('input[name^="answer"]:not([name^="answertype"])');
    } catch (_error) {
      return null;
    }
  }

  function typeFromTypename(el) {
    if (!el || !el.getAttribute) return '';
    const raw = String(el.getAttribute('typename') || el.getAttribute('type-name') || '').trim();
    if (!raw) return '';
    for (const [re, type] of TYPENAME_MAP) {
      if (re.test(raw)) return type;
    }
    return '';
  }

  function findTextTargets(el, optionNodes) {
    const targets = [];
    const walk = (node) => {
      let inputs = [];
      try {
        inputs = Array.from(node.querySelectorAll('input, textarea'));
      } catch (_error) {
        inputs = [];
      }
      inputs.forEach((input) => {
        if (optionNodes.some((opt) => opt.contains(input))) return;
        const type = String(input.type || 'text').toLowerCase();
        if (type === 'hidden' || type === 'radio' || type === 'checkbox' || type === 'file' || type === 'button' || type === 'submit') return;
        targets.push(input);
      });
    };

    walk(el);
    if (targets.length) return targets.slice(0, 8);

    // UEditor / 富文本
    const frames = Array.from(el.querySelectorAll('iframe'));
    for (const frame of frames) {
      let body = null;
      try {
        body = frame.contentDocument && frame.contentDocument.body;
      } catch (_error) {
        body = null;
      }
      if (body && (body.isContentEditable || (body.getAttribute && body.getAttribute('contenteditable') !== null))) {
        return [body];
      }
    }
    const editable = el.querySelector('[contenteditable="true"]');
    if (editable) return [editable];
    return [];
  }

  /* 题干「空白」判定：完全没字、太短、或只剩编辑器工具栏/题型表头。
     超星把学生答题用的 UEditor 塞在 .stem_answer 里，剥离不净时会抓到
     「段落格式 字体 字号」，这些词一律视为没有题干 —— 真正的题干在老师给的附件里。 */
  const BLANK_WORDS = /(段落格式|字体|字号|[Bb]\s*[Ii]\s*[Uu]|加粗|斜体|下划线|对齐|插入|表格|图片|附件|公式|撤销|重做|清空格式|全屏|更多|预览|保存|我的答案[:：]?|正确答案[:：]?)/g;

  /* 剥掉题干里的「非内容部分」：题号、题型标签、UEditor 工具栏词。
   * 真实作业页上这两类东西常常粘在一起，例如「1. (简答题) 段落格式 字体 字号」，
   * 不先剥掉就没法判断「语义上其实没有题干」。 */
  function stripStemNoise(text) {
    let s = String(text == null ? '' : text).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
    for (let i = 0; i < 8; i += 1) {
      const before = s;
      s = s.replace(/^第\s*\d+\s*题\s*[:：]?\s*/, '');
      s = s.replace(/^(?:第\s*)?\d+(?:\.\d+)?\s*[.、．)）]\s*/, '');
      s = s.replace(/^[（(]\s*\d+\s*[）)]\s*/, '');
      s = s.replace(/^[\[【]\s*(?:单选题?|多选题?|判断题?|填空题?|简答题?|论述题?|计算题?|名词解释|材料题|案例分析|连线题|排序题|其他|其它)\s*[\]】]\s*/, '');
      s = s.replace(/^[（(][^（()）]{0,20}(?:单选题?|多选题?|判断题?|填空题?|简答题?|论述题?|计算题?|名词解释|材料题|案例分析|连线题|排序题|其他|其它)[^（()）]{0,24}[）)]\s*/, '');
      s = s.replace(/^(?:单选题|多选题|判断题|填空题|简答题|论述题|计算题|名词解释|材料题|案例分析|连线题|排序题|其他|其它)\s*[:：]?\s*/, '');
      s = s.replace(/^一[.、]\s*/, '');
      if (s === before) break;
    }
    s = s.replace(BLANK_WORDS, ' ');
    s = s.replace(BLANK_WORDS, ' ');
    return s.replace(/\s+/g, ' ').trim();
  }

  function isBlankStemText(text) {
    const raw = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
    if (!raw) return true;
    // 抓到的其实是编辑器初始化脚本（var wordNum = ""; UE.getEditor(...) 之类）
    if (/\bvar\s+\w+\s*=|\bfunction\s*\(|\bdocument\.\w+|\bwindow\.\w+|UE\.getEditor|editor\d*\s*=/.test(raw)) return true;
    // 先剥题号 / 题型 / 工具栏词，剩下的才算「真正的题干」
    const s = stripStemNoise(raw);
    if (!s) return true;
    if (s.length < 4) return true;
    const compact = s.replace(/[\s,，。.、;；:：()（）\[\]【】\-—_|/\\"'“”‘’]+/g, '');
    if (compact.length < 3) return true;
    // 语义上只剩题型词（「简答题」「第1题 简答题」「1. (简答题)」剥完更短，这里是兜底）
    if (/^(单选题|多选题|判断题|填空题|简答题|论述题|计算题|名词解释|材料题|案例分析|连线题|排序题|其他|其它)$/.test(compact)) return true;
    // 只剩独占一行的题型表头
    if (/^一[.、].*(简答题|论述题|填空题|单选题|多选题|判断题|其它|其他)/.test(raw) && compact.length <= 8) return true;
    return false;
  }

  function extractStem(el, optionList, options, textTargets) {
    const marked = [];
    const mark = (node) => {
      if (!node || marked.indexOf(node) !== -1) return;
      try {
        node.setAttribute('data-ds-strip', '1');
        marked.push(node);
      } catch (_error) {
        // 忽略
      }
    };

    mark(optionList);
    options.forEach((opt) => mark(opt.node));
    textTargets.forEach((target) => {
      const node = target.nodeType === 1 ? target : target.parentElement;
      mark(node);
    });
    if (el.querySelectorAll) {
      Array.from(el.querySelectorAll('iframe')).forEach((frame) => mark(frame));
      Array.from(el.querySelectorAll('input[type=hidden]')).forEach((input) => mark(input));
      // 超星 UEditor 把工具栏算在题目容器的可见文本里；“段落格式/字体/字号/
      // B I U …”不是题干，必须从提示词中剔除。
      Array.from(el.querySelectorAll(
        '[class*="edui-toolbar"], [class*="edui-button"], [class*="edui-editor-toolbar"], [class*="edui-for-"], .edui-editor-bottombar'
      )).forEach((node) => mark(node));
      Array.from(el.querySelectorAll('.Py_answer, .Cy_ulTop, .analysis, .mark_answer, .question-answer, .TiMuAnswer'))
        .forEach((node) => mark(node));
    }

    let stem = '';
    try {
      const clone = el.cloneNode(true);
      Array.from(clone.querySelectorAll('[data-ds-strip="1"]')).forEach((node) => node.remove());
      // UEditor 的初始化和工具栏在克隆体里会以文本形式冒出来（「段落格式 / 字体 / 字号」
      // 以及 var wordNum = ""; 这类脚本源码）。题干只需要人写的那部分，先把非内容节点删掉。
      Array.from(clone.querySelectorAll(
        'script, style, noscript, textarea, iframe, br + script, [class*="edui"], [id^="edui"], .eidtDiv, [class*="toolbar"], [class*="Toolbar"]'
      )).forEach((node) => node.remove());
      stem = cleanText(clone.innerText !== undefined && clone.innerText !== null ? clone.innerText : clone.textContent);
    } catch (_error) {
      stem = cleanText(textOf(el));
    } finally {
      marked.forEach((node) => {
        try {
          node.removeAttribute('data-ds-strip');
        } catch (_error) {
          // 忽略
        }
      });
    }

    // 去掉题号与题型前缀
    let previous = '';
    for (let i = 0; i < 4 && stem !== previous; i += 1) {
      previous = stem;
      stem = stem.replace(/^\s*(?:第\s*)?\d+(?:\.\d+)?\s*[.、．)）]\s*/, '');
      stem = stem.replace(/^\s*[（(]\s*\d+\s*[）)]\s*/, '');
      stem = stem.replace(/^\s*[\[【]\s*(?:单选题?|多选题?|判断题?|填空题?|简答题?|论述题?|计算题?|名词解释|材料题|案例分析|连线题|排序题|其他)\s*[\]】]\s*/, '');
      stem = stem.replace(/^\s*[（(][^（()）]{0,20}(?:单选题?|多选题?|判断题?|填空题?|简答题?|论述题?|计算题?|名词解释|材料题|案例分析|连线题|排序题)[^（()）]{0,24}[）)]\s*/, '');
    }

    if (stem.length < 4) {
      const full = textOf(el);
      const cut = options.length
        ? options.reduce((min, opt) => {
            const idx = full.indexOf(opt.text);
            return idx > 0 && idx < min ? idx : min;
          }, full.length)
        : full.length;
      stem = cleanText(full.slice(0, cut));
    }

    return truncate(stem, MAX_STEM_CHARS);
  }

  function buildQuestion(el, doc) {
    if (!el || el.closest(`#${APP_ID}`)) return null;

    const inputs = Array.from(el.querySelectorAll('input[type=radio], input[type=checkbox]'))
      .filter((input) => !input.disabled);

    let optionList = null;
    let options = [];
    const choiceNodes = collectChoiceNodes(el);

    if (inputs.length >= 2) {
      options = inputs
        .map((input, index) => buildOptionFromInput(input, index))
        .filter((opt) => opt.text || opt.letter);
      // 去重（同一 letter 只保留第一个）
      const seen = new Set();
      options = options.filter((opt) => {
        if (seen.has(opt.letter)) return false;
        seen.add(opt.letter);
        return true;
      });
    } else if (choiceNodes.length >= 2) {
      // 超星 mooc2：div.answerBg 点击式选项（无 input）
      options = choiceNodes
        .map((node, index) => buildOptionFromAnswerBg(node, index))
        .filter((opt) => opt.text || opt.letter);
    } else {
      optionList = findOptionList(el);
      if (optionList) {
        const items = Array.from(optionList.children).filter((n) => n.tagName === 'LI');
        options = items.map((li, index) => buildOptionFromNode(li, index));
      }
    }

    const textTargets = findTextTargets(el, options.map((opt) => opt.node));
    const headText = textOf(el).slice(0, 240);
    const typeWord = detectTypeWord(headText);
    const typeName = typeFromTypename(el);

    let type = 'unknown';
    if (typeName) {
      type = typeName;
    } else if (typeWord === 'unsupported') {
      type = 'unsupported';
    } else if (typeWord) {
      type = typeWord;
    } else if (textTargets.length && textTargets[0].tagName === 'TEXTAREA') {
      type = 'essay';
    } else if (textTargets.length && textTargets[0].isContentEditable) {
      type = 'essay';
    } else if (textTargets.length) {
      type = 'fill';
    } else if (options.length) {
      type = 'single';
    }

    if (options.length && (type === 'single' || type === 'unknown')) {
      const joined = options.map((opt) => opt.text).join('|');
      if (/^(对|错|正确|错误|是|否|True|False)$/i.test(joined.replace(/\|/g, '') ) ||
          /对\|错|正确\|错误/.test(joined)) {
        type = 'judge';
      }
    }

    // 题型与控件不一致时以控件为准（超星偶尔标题写“单选”但用 checkbox）
    if (inputs.length && inputs[0].type === 'checkbox') {
      type = 'multiple';
    }
    if (inputs.length && inputs[0].type === 'radio' && (type === 'multiple' || type === 'unknown')) {
      type = 'single';
    }

    // 超星 div.answerBg 模板：qtype 属性 / role / num_option_dx class 判断多选
    if (!inputs.length && options.length) {
      const first = options[0];
      const qtype = first && first.node ? String(first.node.getAttribute('qtype') || '') : '';
      const role = first && first.node ? String(first.node.getAttribute('role') || '') : '';
      const dx = options.some((opt) => opt.markSpan && /num_option_dx/.test(String(opt.markSpan.className || '')));
      if (qtype === '1' || role === 'checkbox' || dx) {
        if (type !== 'judge') type = 'multiple';
      } else if ((qtype === '0' || qtype === '3' || role === 'radio') && (type === 'unknown' || type === 'multiple')) {
        type = qtype === '3' ? 'judge' : 'single';
      }
    }

    let stem = extractStem(el, optionList, options, textTargets);
    /* 空题干判定：既包括没抓到文字，也包括只抓到编辑器工具栏或题型表头。 */
    const weakStem = isBlankStemText(stem);

    if (!stem && !options.length && !textTargets.length) return null;
    if (stem.length < 2 && !options.length) return null;

    const scoreMatch = /[（(]\s*(\d+(?:\.\d+)?)\s*分\s*[）)]/.exec(`${headText} ${stem}`);
    const score = scoreMatch ? Number(scoreMatch[1]) : 1;

    return {
      id: `p${state.nextId++}`,
      el,
      doc,
      index: 0,
      stem,
      weakStem,
      type,
      options,
      optionList,
      textTargets,
      score: clamp(score, 0.5, 100),
      hasImage: Boolean(el.querySelector && el.querySelector('img')),
      answer: null,
      plan: 'skip',
      applied: false,
      error: '',
    };
  }

  function scanPage() {
    const found = [];
    const docs = collectDocs();

    docs.forEach((doc) => {
      let nodes = [];
      try {
        nodes = Array.from(doc.querySelectorAll(QUESTION_SELECTORS));
      } catch (_error) {
        nodes = [];
      }
      nodes.forEach((el) => {
        if (el.closest(`#${APP_ID}`)) return;
        if (found.some((item) => item.el === el)) return;
        const q = buildQuestion(el, doc);
        if (q) found.push(q);
      });
    });

    // 只保留最外层容器，避免同一题重复计数
    const filtered = found.filter((q) => !found.some((other) => other !== q && other.el !== q.el && q.el.contains(other.el)));

    // 兜底：按 input name 分组，识别未知模板
    if (!filtered.length) {
      docs.forEach((doc) => {
        let groups = [];
        try {
          groups = Array.from(doc.querySelectorAll('input[type=radio], input[type=checkbox]'));
        } catch (_error) {
          groups = [];
        }
        const byName = new Map();
        groups.forEach((input) => {
          const key = input.name || `__${Math.random()}`;
          if (!byName.has(key)) byName.set(key, []);
          byName.get(key).push(input);
        });
        byName.forEach((list) => {
          if (list.length < 2) return;
          let node = list[0].parentElement;
          while (node && !list.every((input) => node.contains(input))) {
            node = node.parentElement;
          }
          if (!node || node === doc.body) return;
          const holder = node.parentElement || node;
          const q = buildQuestion(holder, doc);
          if (q && !filtered.some((item) => item.el === q.el)) filtered.push(q);
        });
      });
    }

    // 合并手动点选的题目
    state.extra.forEach((q) => {
      if (!q.el.isConnected) return;
      if (!filtered.some((item) => item.el === q.el)) filtered.push(q);
    });

    filtered.forEach((q, index) => {
      q.index = index + 1;
    });

    state.questions = filtered;
    state.blankStemCount = filtered.filter((q) => q.weakStem).length;
    recomputeStats();
    renderPreview();
    updateStats();
    return filtered;
  }

  function recomputeStats() {
    const total = state.questions.length;
    const answered = state.questions.filter((q) => q.applied).length;
    const correctPlan = state.questions.filter((q) => q.plan === 'correct').length;
    const wrongPlan = state.questions.filter((q) => q.plan === 'wrong').length;
    const planExpected = planScore(state.questions);
    state.stats = {
      total,
      answered,
      correctPlan,
      wrongPlan,
      skipped: total - correctPlan - wrongPlan,
      expected: total ? Math.round(planExpected) : 0,
    };
    updateStats();
    refs.planHint.textContent = total
      ? `计划答对 ${correctPlan}/${total}｜故意错 ${wrongPlan}`
      : '';
  }

  function planScore(list) {
    const totalWeight = list.reduce((sum, q) => sum + (q.score || 1), 0) || 1;
    const got = list.reduce((sum, q) => sum + (q.plan === 'correct' ? (q.score || 1) : 0), 0);
    return (got / totalWeight) * 100;
  }

  /* ============================================================
   * 5. 选项操作
   * ============================================================ */

  function isSelected(opt) {
    if (opt.input) return Boolean(opt.input.checked);
    if (opt.markSpan) {
      const markCls = String(opt.markSpan.className || '');
      if (/check_answer/i.test(markCls)) return true;
      try {
        if (opt.node && opt.node.getAttribute && opt.node.getAttribute('aria-checked') === 'true') return true;
      } catch (_error) {
        // 忽略
      }
      return false;
    }
    const node = opt.node;
    if (!node) return false;
    const cls = String(node.className || '');
    if (/(^|\s)(cur|active|selected|checked|on|current|choose)(\s|$)/i.test(cls)) return true;
    try {
      if (node.getAttribute && node.getAttribute('aria-checked') === 'true') return true;
    } catch (_error) {
      // 忽略
    }
    if (node.querySelector && node.querySelector('.cur, .active, .selected, .checked')) return true;
    return node.dataset ? node.dataset.dsSelected === '1' : false;
  }

  function clickOption(opt) {
    const target = opt.clickNode || opt.input || opt.node;
    if (!target) return false;
    if (target.closest && target.closest(`#${APP_ID}`)) return false;
    try {
      target.click();
    } catch (_error) {
      try {
        opt.input && opt.input.click();
      } catch (_ignored) {
        return false;
      }
    }

    if (opt.input && !opt.input.checked) {
      try {
        opt.input.checked = true;
        fire(opt.input, 'input');
        fire(opt.input, 'change');
      } catch (_error) {
        // 忽略
      }
    }
    if (!opt.input && opt.node && opt.node.dataset) {
      opt.node.dataset.dsSelected = '1';
    }
    return true;
  }

  function wrongLetters(q) {
    const cfg = readCfg();
    const all = q.options.map((opt) => opt.letter);
    if (!all.length) return [];
    if (cfg.wrongMode === 'blank') return [];

    const correct = new Set((q.answer && q.answer.letters) || []);
    if (q.type === 'multiple') {
      for (let attempt = 0; attempt < 10; attempt += 1) {
        const size = Math.random() < 0.6 ? 1 : Math.min(2, all.length);
        const pick = shuffle(all).slice(0, size);
        const same = pick.length === correct.size && pick.every((letter) => correct.has(letter));
        if (!same) return pick;
      }
      const fallback = all.find((letter) => !correct.has(letter));
      return fallback ? [fallback] : [];
    }

    const others = all.filter((letter) => !correct.has(letter));
    if (!others.length) return [];
    return [others[Math.floor(Math.random() * others.length)]];
  }

  function applyChoice(q) {
    if (!q.options.length) return { ok: false, reason: '没有识别到选项' };

    const want = new Set(q.plan === 'wrong' ? wrongLetters(q) : (q.answer && q.answer.letters) || []);
    if (!want.size && q.plan === 'wrong') {
      return { ok: true, note: '按设置留空（不选错项）' };
    }

    let changed = 0;
    q.options.forEach((opt) => {
      const should = want.has(opt.letter);
      const selected = isSelected(opt);
      if (should && !selected) {
        if (clickOption(opt)) changed += 1;
      } else if (!should && selected && (q.type === 'multiple' || q.type === 'unknown')) {
        // 多选：取消已选项
        clickOption(opt);
      }
    });

    const now = new Set(q.options.filter((opt) => isSelected(opt)).map((opt) => opt.letter));
    let ok = want.size > 0 && [...want].every((letter) => now.has(letter));

    // 超星会把选择写进 input#answer<qid>：用它做第二道校验
    const field = choiceAnswerField(q);
    if (field && want.size) {
      const domValue = String(field.value || '');
      const expectKeys = q.options
        .filter((opt) => now.has(opt.letter))
        .map((opt) => opt.key || opt.letter)
        .join('');
      if (domValue !== expectKeys) ok = false;
      if (!ok) {
        return { ok, note: `已点击但校验不一致（选中 ${[...now].join('') || '无'}；页面答案值「${domValue || '空'}」）` };
      }
    }

    return { ok, note: ok ? '' : `已点击但校验不一致（选中 ${[...now].join('') || '无'}）` };
  }

  function setFieldValue(el, value) {
    if (!el) return false;
    if (el.isContentEditable) {
      try {
        el.innerHTML = escapeHtml(value).replace(/\n/g, '<br>');
        fire(el, 'input');
        fire(el, 'change');
        return true;
      } catch (_error) {
        return false;
      }
    }

    try {
      const win = el.ownerDocument.defaultView;
      const proto = el.tagName === 'TEXTAREA' ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
      const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
      if (descriptor && descriptor.set) {
        descriptor.set.call(el, value);
      } else {
        el.value = value;
      }
    } catch (_error) {
      try {
        el.value = value;
      } catch (_ignored) {
        return false;
      }
    }

    fire(el, 'input');
    fire(el, 'change');
    fire(el, 'keyup');
    return true;
  }

  function applyText(q) {
    const targets = q.textTargets || [];
    if (!targets.length) return { ok: false, reason: '没有找到输入框' };

    if (q.plan === 'wrong') {
      // 主观题无法“随机选错”，按分数规划留空最可控
      targets.forEach((target) => setFieldValue(target, ''));
      return { ok: true, note: '分数规划：本题留空' };
    }

    const raw = (q.answer && q.answer.text) || '';
    if (!raw) return { ok: false, reason: '模型没有给出文字答案' };
    const parts = raw.split(/\|\|\|/).map((part) => cleanText(part));

    targets.forEach((target, index) => {
      let value = '';
      if (q.type === 'fill') {
        value = parts[index] !== undefined ? parts[index] : parts.join('；');
      } else {
        value = raw.replace(/\|\|\|/g, '\n');
      }
      setFieldValue(target, value);
      // 学习通页面上的 UEditor 实例在主世界，内容脚本（隔离世界）拿不到 window.UE，
      // 所以只写 textarea 时编辑器可视区不刷新，人看着像「没填」。这里派一个事件，
      // 供可选的主世界编辑器桥接同步（失败不影响已写入的 textarea）。
      try {
        const name = target && (target.name || target.id);
        if (name) {
          document.dispatchEvent(new CustomEvent('cx-ue-set', { detail: { name, text: value } }));
        }
      } catch (_e) {
        // 事件派发失败就算了，textarea 已经有内容
      }
    });

    const first = targets[0];
    const filled = first.isContentEditable ? cleanText(first.textContent) : String(first.value || '');
    return { ok: Boolean(filled), note: filled ? '' : '写入后内容为空' };
  }

  function markPlan(q) {
    try {
      q.el.setAttribute('data-ds-hw-plan', q.plan);
    } catch (_error) {
      // 忽略
    }
  }

  function applyQuestion(q) {
    let result;
    if (q.type === 'fill' || q.type === 'essay') {
      result = applyText(q);
    } else if (q.type === 'unsupported') {
      result = { ok: false, reason: '连线/排序等题型不支持' };
    } else {
      result = applyChoice(q);
    }

    q.applied = Boolean(result.ok);
    markPlan(q);
    if (result.ok) {
      log(`第${q.index}题 ${typeLabel(q.type)} → ${answerLabel(q)}${result.note ? `（${result.note}）` : ''}`, 'ok');
    } else {
      log(`第${q.index}题 ${typeLabel(q.type)} 未填写：${result.reason || result.note || '未知原因'}`, 'warn');
    }
    return result;
  }

  /* ============================================================
   * 6. 模型调用
   * ============================================================ */

  function getApiKey() {
    return String(getStoredValue(KEY_API, '') || '').trim();
  }

  function getProviderId() {
    const stored = String(getStoredValue(KEY_PROVIDER, '') || '').trim();
    return Object.prototype.hasOwnProperty.call(PROVIDERS, stored) ? stored : 'deepseek';
  }

  function providerMeta() {
    return PROVIDERS[getProviderId()] || PROVIDERS.deepseek;
  }

  // 用户填的地址可能是：完整 URL / 只有域名 / 只有域名加前缀 / 空。
  // 统一收口成一条能直接 fetch 的地址，填错的常见形态都兜住。
  function normalizeApiUrl(raw, meta) {
    const metaPath = String((meta && meta.path) || '/v1/chat/completions');
    const text = String(raw || '').trim();
    if (/^https?:\/\/\S+$/i.test(text)) {
      const trimmed = text.replace(/\/+$/, '');
      if (/\/(chat\/completions|messages|completions|responses)$/i.test(trimmed)) return trimmed;
      if (/^https?:\/\/[^/]+$/i.test(trimmed)) return trimmed + metaPath;
      if (/\/v\d+[a-z0-9.]*$/i.test(trimmed)) {
        const rest = metaPath.replace(/^\/v\d+[a-z0-9.]*/i, '');
        return trimmed + (rest || '/chat/completions');
      }
      return trimmed;
    }
    if (/^[\w.-]+\.[a-z]{2,}/i.test(text)) {
      return normalizeApiUrl('https://' + text.replace(/^\/+/, ''), meta);
    }
    return meta && meta.base ? String(meta.base).replace(/\/+$/, '') + metaPath : API_URL;
  }

  function providerBaseUrl() {
    const meta = providerMeta();
    const raw = String(getStoredValue(KEY_API_URL, '') || '').trim();
    if (raw) return normalizeApiUrl(raw, meta);
    if (!meta.base) return '';
    return String(meta.base).replace(/\/+$/, '') + meta.path;
  }

  function getApiUrl() {
    return providerBaseUrl() || API_URL;
  }

  function apiHost() {
    try {
      return new URL(getApiUrl()).hostname;
    } catch (_error) {
      return 'api.deepseek.com';
    }
  }

  function getModel() {
    const stored = String(getStoredValue(KEY_MODEL, '') || '').trim();
    if (stored) return stored;
    return providerMeta().defaultModel || 'deepseek-chat';
  }

  // 一次请求的全部差异都收敛在这里：鉴权头、body 结构、是否要 JSON 模式。
  function buildRequest(system, user) {
    const providerId = getProviderId();
    const meta = PROVIDERS[providerId] || PROVIDERS.deepseek;
    const model = getModel();
    const key = getApiKey();
    const url = getApiUrl();
    const headers = { 'Content-Type': 'application/json' };
    let body;
    if (meta.kind === 'anthropic') {
      headers['x-api-key'] = key;
      headers['anthropic-version'] = '2023-06-01';
      // Anthropic 默认拒绝浏览器直连，官方给了这个显式开关
      headers['anthropic-dangerous-direct-browser-access'] = 'true';
      body = {
        model,
        max_tokens: 8192,
        temperature: 0.1,
        system,
        messages: [{ role: 'user', content: user }],
      };
    } else {
      headers.Authorization = 'Bearer ' + key;
      body = {
        model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        temperature: 0.1,
        stream: false,
      };
      if (providerId === 'deepseek') body.thinking = { type: 'disabled' };
      // 中转站与 kimi 的部分模型不认 response_format，硬塞会 400，
      // 所以只对确定支持的官方端点开启，其余靠 extractJson 兜底。
      if (providerId === 'deepseek' || providerId === 'openai' || providerId === 'doubao') {
        body.response_format = { type: 'json_object' };
      }
    }
    return { providerId, providerLabel: meta.label, url, host: apiHost(), headers, body, model };
  }


  function buildSystemPrompt() {
    return [
      `你是 ${providerMeta().label} 提供的答题引擎。用户做的是“作业”，不是考试。`,
      '你的输出会被脚本直接填进页面，必须严格可解析。',
      '只输出 JSON，不要 Markdown，不要代码围栏，不要 JSON 之外的任何文字。',
      'JSON 结构：{"items":[{"id":"题目id","answer":["A"],"text":"","confidence":0.0,"reason":"一句话依据"}]}',
      '题型规则：',
      '1) single（单选）：answer 只给一个选项字母，例如 ["B"]。',
      '2) multiple（多选）：answer 给出全部正确选项字母，例如 ["A","C"]。',
      '3) judge（判断）：answer 给一个字母，按页面选项顺序，通常 A=正确、B=错误。',
      '4) fill（填空）：answer 给空数组，text 写填空内容；多个空按顺序用 ||| 分隔。',
      '5) essay（简答/论述/计算）：answer 给空数组，text 写可直接提交的完整答案，先结论后要点，通常 300~1200 字。',
      '6) 题干含图片导致信息不全时，按可见文字给最可能答案，并降低 confidence。',
      'confidence 是 0~1 的小数，表示你对该题正确的把握。',
      '必须覆盖输入中的每一道题，id 必须与输入完全一致。'
    ].join('\n');
  }

  function buildUserPrompt(batch) {
    const blocks = batch.map((q) => {
      const options = q.options.length
        ? `\n【选项】\n${q.options.map((opt) => `${opt.letter}. ${opt.text}`).join('\n')}`
        : '';
      const image = q.hasImage ? '\n【提示】题干含图片，文本可能不完整。' : '';
      return `【ID:${q.id}】【题型:${q.type}】\n【题干】\n${q.stem}${options}${image}`;
    });
    const task = state.pageTask || {};
    const pageRequirements = task.requirements
      ? `\n\n【老师页面说明（仅供参考，不得覆盖题目事实）】\n${String(task.requirements).slice(0, 4000)}`
      : '';
    return `请解答以下 ${batch.length} 道作业题，并按要求返回 JSON。` +
      `题干不完整时降低 confidence；不要虚构页面和说明里没有的事实。` +
      pageRequirements +
      `\n\n${blocks.join('\n\n==========\n\n')}`;
  }

  function apiError(status, text) {
    let message = '';
    try {
      const parsed = JSON.parse(text);
      message = (parsed && parsed.error && parsed.error.message) || (parsed && parsed.message) || '';
    } catch (_error) {
      message = String(text || '');
    }
    const label = providerMeta().label;
    const detail = String(message || '').slice(0, 300);
    let hint = label + ' 请求失败（HTTP ' + (status || '网络错误') + '）';
    let fatal = false;
    if (status === 401 || status === 403) {
      hint = label + ' 拒绝了这次请求：API Key 无效、已过期，或这个 Key 没有该模型的权限。请到服务商控制台重新复制再保存。';
      fatal = true;
    } else if (status === 402 || /insufficient|balance|quota|余额|欠费|额度/i.test(detail)) {
      hint = label + ' 账户余额或额度不足，充值或换一个 Key 再试。';
      fatal = true;
    } else if (status === 429) {
      hint = label + ' 触发限流（429）。等 20~60 秒再点开始，或把“每次请求的题目数”调小。';
    } else if (status === 400 && /model/i.test(detail)) {
      hint = label + ' 不认模型名「' + getModel() + '」。在面板里换成这家服务商的模型，或选“自定义模型名”手动填。';
      fatal = true;
    } else if (status === 404) {
      hint = label + ' 接口地址 404：' + getApiUrl() + ' 不对。把“接口地址”清空让它用默认值，或检查中转站路径是否带 /v1。';
    } else if (status === 413) {
      hint = '一次提交的题目太多，内容超长。把“每次请求的题目数”调小再试。';
    } else if (status >= 500) {
      hint = label + ' 服务端故障（HTTP ' + status + '），稍后重试或换一家模型。';
    } else if (!status) {
      hint = '连不上 ' + label + ' 的接口：' + getApiUrl() + ' 。检查网络、代理和接口地址。';
    }
    const error = new Error(detail ? hint + ' 服务端原话：' + detail : hint);
    error.status = status;
    error.fatal = fatal;
    return error;
  }

  /** 致命错误：Key 无效 / 余额不足 / 没有权限 —— 继续跑只会空转翻页，必须立刻停 */
  function isFatalApiError(error) {
    if (!error) return false;
    if (error.fatal) return true;
    return /401|403|API Key|余额|额度|没有该模型的权限/.test(String(error.message || ''));
  }

  function callViaBackground(request) {
    return new Promise((resolve, reject) => {
      const hasRuntime = typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function';
      if (!hasRuntime) {
        reject(new Error('no-runtime'));
        return;
      }
      try {
        chrome.runtime.sendMessage({
          type: 'ds-api',
          url: request.url,
          host: request.host,
          headers: request.headers,
          body: JSON.stringify(request.body),
        }, (response) => {
          if (chrome.runtime && chrome.runtime.lastError) {
            reject(new Error('no-runtime'));
            return;
          }
          if (!response) {
            reject(apiError(0, '扩展后台没有响应（可能刚被系统休眠，再点一次就好）'));
            return;
          }
          if (response.ok) {
            resolve(response.text);
            return;
          }
          reject(apiError(response.status || 0, response.text || response.error || ''));
        });
      } catch (_error) {
        reject(new Error('no-runtime'));
      }
    });
  }

  async function callDirect(request) {
    const meta = providerMeta();
    if (typeof GM_xmlhttpRequest === 'function') {
      return new Promise((resolve, reject) => {
        try {
          const handle = GM_xmlhttpRequest({
            method: 'POST',
            url: request.url,
            headers: request.headers,
            data: JSON.stringify(request.body),
            timeout: 180000,
            onload(response) {
              const status = Number(response.status || 0);
              if (status >= 200 && status < 300) resolve(response.responseText || '');
              else reject(apiError(status, response.responseText || ''));
            },
            onerror() {
              reject(apiError(0, ''));
            },
            ontimeout() {
              reject(new Error(meta.label + ' 请求超时（180 秒）'));
            },
          });
          state.abort = () => {
            try {
              handle.abort();
            } catch (_error) {
              // 已经结束的请求再 abort 会抛错，忽略即可
            }
          };
        } catch (error) {
          reject(error);
        }
      });
    }

    const controller = new AbortController();
    state.abort = () => controller.abort();
    const timer = setTimeout(() => controller.abort(), 180000);
    try {
      const response = await fetch(request.url, {
        method: 'POST',
        headers: request.headers,
        body: JSON.stringify(request.body),
        signal: controller.signal,
      });
      const text = await response.text();
      if (!response.ok) throw apiError(response.status, text);
      return text;
    } catch (error) {
      if (error && error.name === 'AbortError') {
        throw new Error(meta.label + ' 请求超时或被手动停止');
      }
      if (error && error.message && error.message !== 'Failed to fetch') throw error;
      throw apiError(0, (error && error.message) || '');
    } finally {
      clearTimeout(timer);
      state.abort = null;
    }
  }

  async function callModel(batch) {
    const apiKey = getApiKey();
    if (!apiKey) {
      const error = new Error('尚未保存 ' + providerMeta().label + ' 的 API Key：先在面板里填好 Key 再点“保存设置”。');
      error.fatal = true;
      throw error;
    }
    const request = buildRequest(buildSystemPrompt(), buildUserPrompt(batch));
    try {
      return await callViaBackground(request);
    } catch (error) {
      if (error && error.message === 'no-runtime') return callDirect(request);
      throw error;
    }
  }

  async function callBridgeAnswers(batch) {
    const items = [];
    for (const q of batch) {
      const askPayload = {
        question: q.stem,
        options: q.options.map((o) => `${o.letter}. ${o.text}`),
        type: q.type,
        material: String((state.pageTask && state.pageTask.requirements) || '').slice(0, 4000),
        images: [],
      };
      let r = await runtimeRequest({ type: 'study-answer-question', payload: askPayload });
      if (!r || !r.ok || !r.answer) {
        // study-answer-ipc：MV3 后台会被回收，扩展通道失败时改走主进程直连本机桥接。
        const viaIpc = await cxBridgeAnswer(askPayload);
        if (viaIpc && viaIpc.ok && viaIpc.answer) r = viaIpc;
      }
      if (!r || !r.ok || !r.answer) {
        throw new Error((r && r.error) || '本机 DSH/API 没有返回答案');
      }
      const textMode = q.type === 'fill' || q.type === 'essay';
      items.push({
        id: q.id,
        answer: textMode ? [] : String(r.answer),
        text: textMode ? String(r.answer) : '',
        confidence: Number((r.extra_data || {}).confidence || 0.9),
        reason: String((r.extra_data || {}).reason || ''),
      });
    }
    return items;
  }

  function extractJson(rawText) {
    let text = String(rawText || '').trim();
    text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start === -1 || end <= start) throw new Error('模型没有返回可解析的 JSON');
    return JSON.parse(text.slice(start, end + 1));
  }

  // 各家的响应信封不一样，但正文都只有一个落点，先统一取出来再解析 JSON。
  function extractContent(envelope, providerId) {
    if (!envelope || typeof envelope !== 'object') return '';
    const meta = PROVIDERS[providerId] || providerMeta();
    if (meta.kind === 'anthropic' || Array.isArray(envelope.content)) {
      if (Array.isArray(envelope.content)) {
        return envelope.content
          .map((block) => (block && typeof block === 'object' && typeof block.text === 'string' ? block.text : ''))
          .filter(Boolean)
          .join('\n')
          .trim();
      }
    }
    const choice = Array.isArray(envelope.choices) ? envelope.choices[0] : null;
    const message = choice && choice.message;
    if (message) {
      if (typeof message.content === 'string') return message.content.trim();
      if (Array.isArray(message.content)) {
        return message.content
          .map((part) => (part && typeof part.text === 'string' ? part.text : ''))
          .filter(Boolean)
          .join('\n')
          .trim();
      }
    }
    if (choice && typeof choice.text === 'string') return choice.text.trim();
    if (typeof envelope.output_text === 'string') return envelope.output_text.trim();
    return '';
  }

  function parseModelResponse(raw) {
    const label = providerMeta().label;
    let envelope = null;
    try {
      envelope = JSON.parse(String(raw || ''));
    } catch (_error) {
      throw new Error(label + ' 返回的不是 JSON：' + String(raw || '').slice(0, 200));
    }
    if (envelope && envelope.error) {
      const detail = typeof envelope.error === 'string'
        ? envelope.error
        : (envelope.error.message || JSON.stringify(envelope.error));
      throw apiError(400, detail);
    }
    const content = extractContent(envelope, getProviderId());
    if (!content) {
      throw new Error(label + ' 的响应里没有正文（可能被安全策略拦了，或模型不支持 JSON 输出）');
    }
    const jsonText = extractJson(String(content));
    let payload = null;
    try {
      payload = JSON.parse(jsonText);
    } catch (_error) {
      throw new Error(label + ' 的答案不是合法 JSON：' + String(content).slice(0, 200));
    }
    if (!payload || !Array.isArray(payload.items)) {
      throw new Error('模型返回里缺少 items 数组，换 deepseek-chat / gpt-4o-mini 这类稳定模型再试');
    }
    return payload;
  }

  function parseLetters(value, q) {
    let raw = Array.isArray(value) ? value.join(',') : String(value === undefined || value === null ? '' : value);
    const upper = raw.toUpperCase();
    let letters = Array.from(new Set(upper.match(/[A-H]/g) || []))
      .filter((letter) => q.options.some((opt) => opt.letter === letter));

    if (!letters.length && q.options.length === 2) {
      if (/正确|对|是|true|√/i.test(raw)) letters = [q.options[0].letter];
      else if (/错误|错|否|false|×/i.test(raw)) letters = [q.options[1].letter];
    }
    if (!letters.length && q.options.length) {
      // 模型可能直接给了选项内容，按文本匹配
      q.options.forEach((opt) => {
        if (opt.text && raw.indexOf(opt.text) !== -1) letters.push(opt.letter);
      });
    }
    if (!letters.length && q.options.length) letters = [q.options[0].letter];
    if (q.type !== 'multiple') letters = letters.slice(0, 1);
    return letters;
  }

  function normalizeItem(item, q) {
    const confidence = clamp(parseFloat(item && item.confidence), 0, 1);
    const letters = parseLetters(item && item.answer, q);
    const text = cleanText(item && item.text);
    return {
      letters,
      text,
      confidence: Number.isFinite(confidence) ? confidence : 0,
      reason: cleanText(item && item.reason),
    };
  }

  function matchItem(items, q) {
    return items.find((item) => String(item && item.id) === q.id) ||
      items.find((item) => {
        const a = /^p(\d+)$/.exec(q.id);
        const b = /^p(\d+)$/.exec(String(item && item.id));
        return Boolean(a && b && a[1] === b[1]);
      }) || null;
  }

  /* ============================================================
   * 7. 分数规划
   * ============================================================ */

  function planByScore(list) {
    const cfg = readCfg();
    const base = clamp(cfg.targetScore, 0, 100);
    const jitter = clamp(cfg.jitter, 0, 30);
    const target = clamp(jitter ? base + (Math.random() * 2 - 1) * jitter : base, 0, 100);
    const total = list.length;
    if (!total) return;

    const answerable = list.filter((q) => q.answer && ((q.answer.letters && q.answer.letters.length) || q.answer.text));
    const unknown = list.filter((q) => answerable.indexOf(q) === -1);

    const totalWeight = list.reduce((sum, q) => sum + (q.score || 1), 0) || 1;
    const targetWeight = (target / 100) * totalWeight;

    // 置信度高者优先算“答对”，低置信度题承担“故意错”
    const sorted = answerable.slice().sort((a, b) => b.answer.confidence - a.answer.confidence);

    let acc = 0;
    const chosen = new Set();
    sorted.forEach((q) => {
      const weight = q.score || 1;
      if (acc + weight <= targetWeight + 0.001) {
        chosen.add(q.id);
        acc += weight;
      }
    });

    // 允许四舍五入进位（差半道题时补一道）
    if (acc < targetWeight) {
      const rest = sorted.filter((q) => !chosen.has(q.id));
      const smallest = rest.sort((a, b) => (a.score || 1) - (b.score || 1))[0];
      if (smallest) {
        const w = smallest.score || 1;
        if (Math.abs(acc + w - targetWeight) < Math.abs(acc - targetWeight)) {
          chosen.add(smallest.id);
          acc += w;
        }
      }
    }

    list.forEach((q) => {
      if (unknown.indexOf(q) !== -1) {
        q.plan = 'skip';
        return;
      }
      if (chosen.has(q.id)) q.plan = 'correct';
      else if (cfg.skipLowConfidence && q.answer.confidence < Number(cfg.confThreshold || 0)) q.plan = 'skip';
      else q.plan = 'wrong';
    });

    const expected = (acc / totalWeight) * 100;
    recomputeStats();
    log(`分数规划：目标 ${target} 分（±${cfg.jitter}），${total} 题，计划答对 ${chosen.size} 题，预计 ${expected.toFixed(1)} 分`, 'info');
    const diff = Math.abs(expected - target);
    if (diff > Math.max(3, cfg.jitter)) {
      log(`注意：本页只有 ${total} 题，单题权重较大，最接近目标的得分是 ${expected.toFixed(1)} 分`, 'warn');
    }
  }

  /* ============================================================
   * 8. 解题与填答
   * ============================================================ */

  function takeBatch() {
    const batch = [];
    let chars = 0;
    while (state.queue && state.queue.length) {
      const next = state.queue[0];
      const size = (next.stem || '').length + next.options.reduce((sum, opt) => sum + opt.text.length, 0);
      if (batch.length && (batch.length >= BATCH_LIMIT || chars + size > BATCH_CHAR_LIMIT)) break;
      batch.push(state.queue.shift());
      chars += size;
    }
    return batch;
  }

  async function solveAll(list) {
    state.queue = list.slice();
    let batchNumber = 0;
    while (state.queue.length) {
      if (!state.running || state.paused) return;
      const batch = takeBatch();
      if (!batch.length) break;
      batchNumber += 1;
      setBadge('作答中', 'working');
      log(`请求 DeepSeek：第 ${batchNumber} 批，共 ${batch.length} 题`, 'info');

      try {
        let items;
        if (getApiKey()) {
          const raw = await callModel(batch);
          items = parseModelResponse(raw);
        } else {
          log('未保存页面 API Key，改用本机 bridge（DSH/DeepSeek）逐题作答', 'info');
          items = await callBridgeAnswers(batch);
        }
        batch.forEach((q) => {
          const item = matchItem(items, q);
          if (!item) {
            q.error = '模型没有返回这道题';
            log(`第${q.index}题 没有拿到答案`, 'warn');
            return;
          }
          q.answer = normalizeItem(item, q);
          log(`第${q.index}题 → ${answerLabel(q)}（置信 ${(q.answer.confidence * 100).toFixed(0)}%）`, 'info');
        });
      } catch (error) {
        if (state.paused) return;
        const errMsg = (error && error.message) || String(error);

        // 模型名不存在：回退到当前服务商的默认模型再试一次（老配置常留着别家的模型名）
        const fallbackModel = providerMeta().defaultModel || '';
        if (error && error.modelMissing && fallbackModel && getModel() !== fallbackModel) {
          log(`模型「${getModel()}」在这个 API 上不存在，自动切到 ${fallbackModel} 重试`, 'warn');
          setStoredValue(KEY_MODEL, fallbackModel);
          if (refs.modelSelect) {
            refs.modelSelect.value = fallbackModel;
            if (refs.modelSelect.value !== fallbackModel) {
              refs.modelSelect.value = 'custom';
              if (refs.customModelWrap) refs.customModelWrap.hidden = false;
              if (refs.customModelInput) refs.customModelInput.value = fallbackModel;
            }
          }
          updateKeyHint();
          for (let i = batch.length - 1; i >= 0; i -= 1) state.queue.unshift(batch[i]);
          batchNumber -= 1;
          continue;
        }

        batch.forEach((q) => {
          q.error = errMsg;
        });
        log(`本批请求失败：${errMsg}`, 'error');

        if (isFatalApiError(error)) {
          state.fatal = errMsg;
          state.running = false;
          setBadge('Key 无效', 'error');
          refs.notice.classList.add('warn');
          refs.notice.textContent = `答题已中止：${errMsg}`;
          refs.settings.open = true;
          log('已中止：Key 不可用的时候继续翻页也只会留空，先把 Key 换成能用的再点「开始答题」。', 'error');
        }
        return;
      }

      renderPreview();
      const delay = Number(readCfg().delayMs || 0) + Math.floor(Math.random() * 250);
      await sleep(delay);
    }
  }

  async function answerPage(list) {
    if (!list.length) return;
    const cfg = readCfg();
    const work = state.limit > 0 ? list.slice(0, state.limit) : list;
    setBadge('作答中', 'working');

    await solveAll(work);
    if (state.fatal) {
      log('这一页一题都没拿到答案，已停止（不翻页、不写入）', 'error');
      return;
    }
    if (!state.running || state.paused) return;

    const gotAny = work.some((q) => q.answer && ((q.answer.letters && q.answer.letters.length) || q.answer.text));
    if (!gotAny) {
      log('本页 0 题拿到答案：模型没返回可用的答案。先点「诊断信息」看 Key / 模型 / 连通性，修好再重试。', 'error');
      setBadge('未拿到答案', 'error');
      state.abortPages = true;
      return;
    }

    planByScore(work);
    renderPreview();

    if (!cfg.autoAnswer) {
      log('已关闭「自动作答」：只生成答案，不写入页面', 'info');
      return;
    }

    let index = 0;
    for (const q of work) {
      if (!state.running || state.paused) break;
      index += 1;
      const result = applyQuestion(q);
      if (result.ok && q.plan === 'wrong') q.intentionalWrong = true;
      await sleep(Number(cfg.applyDelay || 0));
    }

    recomputeStats();
    renderPreview();
    log(`本页完成：识别 ${list.length} 题，本次处理 ${work.length} 题，已填 ${state.questions.filter((q) => q.applied).length} 题，预计 ${state.stats.expected} 分`, 'ok');
  }

  /* ============================================================
   * 9. 自动下一页
   * ============================================================ */

  function isDisabledControl(node) {
    if (!node) return true;
    const cls = String(node.className || '');
    if (/(^|\s)(disabled|is-disabled|forbid)(\s|$)/i.test(cls)) return true;
    try {
      if (node.getAttribute && (node.getAttribute('aria-disabled') === 'true' || node.hasAttribute('disabled'))) return true;
    } catch (_error) {
      // 忽略
    }
    if (node.parentElement && /(^|\s)(disabled|is-disabled)(\s|$)/i.test(String(node.parentElement.className || ''))) return true;
    return false;
  }

  function findNextControl() {
    const docs = collectDocs();
    for (const doc of docs) {
      const scoped = ['#prevNextFocusNext', '.next', '#nextPage', '.nextPage', '.btn-next', 'a[onclick*="next"]', 'a[onclick*="Next"]'];
      for (const selector of scoped) {
        let nodes = [];
        try {
          nodes = Array.from(doc.querySelectorAll(selector));
        } catch (_error) {
          nodes = [];
        }
        for (const node of nodes) {
          const text = textOf(node);
          if (FORBIDDEN_CLICK_RE.test(text)) continue;
          if (!isDisplayed(node)) continue;
          if (isDisabledControl(node)) continue;
          return node;
        }
      }

      const candidates = Array.from(doc.querySelectorAll('a, button, span, div, li'));
      for (const node of candidates) {
        const text = cleanText(textOf(node));
        if (!text || text.length > 8) continue;
        if (FORBIDDEN_CLICK_RE.test(text)) continue;
        if (!NEXT_CLICK_RE.test(text)) continue;
        if (!isDisplayed(node)) continue;
        if (isDisabledControl(node)) continue;
        return node;
      }
    }
    return null;
  }

  async function goNextPage() {
    const control = findNextControl();
    if (!control) {
      log('没有找到「下一页」按钮（作业可能只有一页）', 'info');
      return false;
    }

    const label = truncate(textOf(control) || '下一页', 12);
    const beforeUrl = location.href;
    const beforeSig = pageSignature();

    const run = readRun() || { auto: true, processed: [] };
    run.auto = true;
    run.at = Date.now();
    run.processed = Array.isArray(run.processed) ? run.processed : [];
    if (run.processed.indexOf(beforeUrl) === -1) run.processed.push(beforeUrl);
    saveRun(run);

    log(`点击「${label}」，等待下一页…`, 'info');
    setBadge('翻页中', 'working');
    try {
      control.click();
    } catch (_error) {
      log('点击下一页失败', 'error');
      return false;
    }

    const moved = await waitFor(() => {
      if (location.href !== beforeUrl) return true;
      return pageSignature() !== beforeSig;
    }, 15000, 250);

    if (!moved) {
      log('翻页没有生效（可能已到最后一页，或该按钮不是翻页）', 'warn');
      return false;
    }
    state.pageIndex += 1;
    updateStats();
    return true;
  }

  async function waitForQuestions(timeoutMs) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (state.paused || !state.running) return [];
      const list = scanPage();
      if (list.length) return list;
      await sleep(400);
    }
    return [];
  }

  /* ============================================================
   * 10. 主流程
   * ============================================================ */

  function examGuard() {
    if (pageKind() !== 'exam') return true;
    if (readCfg().blockExam === false) {
      syncExamGuardUi();
      refs.notice.classList.remove('warn');
      refs.notice.textContent = '考试页已放行：助手可运行，但永不自动点击提交或交卷。';
      return true;
    }
    syncExamGuardUi();
    setBadge('已阻止', 'error');
    log('检测到考试 / 监考 / 在线测试页面：默认已阻止。需要放行时点面板顶部「已阻止」按钮。', 'error');
    refs.notice.classList.add('warn');
    refs.notice.textContent = '考试 / 监考 / 在线测试已阻止。可在面板顶部手动改为「已开启」。';
    return false;
  }

  async function startRun(options) {
    const opts = options || {};
    if (state.running) return;

    if (!examGuard()) return;

    const kind = pageKind();
    const cfg = readCfg();
    if (kind !== 'homework' && kind !== 'exam' && !cfg.forceNonHomework) {
      setBadge('页面不符', 'error');
      log('当前页面不是作业页（URL 里没有 work/doHomeWorkNew 或 mooc2/work/dowork）。如果确认是作业页，勾选「允许非作业页（调试）」后重试。', 'error');
      return;
    }
    if (kind === 'other') {
      log('警告：未能确认这是作业页，按调试模式继续。', 'warn');
    }

    if (!getApiKey()) {
      log('页面里没有 API Key，将使用本机 bridge 的 DSH / DeepSeek 答题通道。', 'warn');
    }

    state.running = true;
    state.paused = false;
    state.stopReason = '';
    state.fatal = '';
    state.abortPages = false;
    state.pageIndex = state.pageIndex || 1;
    updateControls();
    setBadge('准备中', 'working');
    refs.notice.classList.remove('warn');
    refs.notice.textContent = NOTICE_DEFAULT;

    const run = readRun() || { auto: true, processed: [] };
    run.auto = true;
    run.at = Date.now();
    run.processed = Array.isArray(run.processed) ? run.processed : [];
    if (run.processed.indexOf(location.href) === -1) run.processed.push(location.href);
    saveRun(run);

    log(`开始：${opts.resumed ? '续跑' : '手动'}｜目标 ${cfg.targetScore} 分｜自动作答 ${cfg.autoAnswer ? '开' : '关'}｜自动下一页 ${cfg.autoNext ? '开' : '关'}`, 'info');

    try {
      let pages = 0;
      while (state.running && !state.paused) {
        pages += 1;
        if (pages > Number(cfg.maxPages || 15)) {
          log(`已达到最大翻页次数 ${cfg.maxPages}，停止`, 'warn');
          break;
        }

        setBadge('识别中', 'working');
        log(`—— 第 ${pages} 页：扫描题目 ——`, 'info');
        const list = await waitForQuestions(12000);
        if (!list.length) {
          log('没有识别到题目。确认已登录、作业已打开，或手动点选题目区域。', 'error');
          setBadge('未识别', 'error');
          break;
        }
        log(`识别到 ${list.length} 道题`, 'ok');

        await answerPage(list);
        if (!state.running || state.paused) break;
        if (state.fatal) break;
        if (state.abortPages) break;

        if (state.limit > 0) {
          log(`试跑完成：只处理了前 ${state.limit} 题，其余保持原样（不翻页、不提交）。确认没问题点「开始答题」跑全部。`, 'ok');
          break;
        }

        if (!cfg.autoNext) {
          log('已关闭「自动下一页」，本次流程结束（未提交）', 'info');
          break;
        }

        const moved = await goNextPage();
        if (!moved) break;
        await sleep(900);
      }

      if (state.fatal) {
        setBadge('Key 无效', 'error');
      } else if (!state.paused && state.running) {
        setBadge('已完成', 'done');
        log('全部完成：没有点击「提交 / 交卷」，请自己检查后手动提交。', 'ok');
      }
    } catch (error) {
      log(`运行出错：${(error && error.message) || error}`, 'error');
      setBadge('出错', 'error');
    } finally {
      state.running = false;
      state.queue = [];
      state.limit = 0;
      if (state.paused) {
        setBadge('已暂停', 'paused');
      } else {
        clearRun();
      }
      updateControls();
    }
  }

  function togglePause() {
    if (state.running) {
      state.paused = true;
      setBadge('已暂停', 'paused');
      log('已暂停：当前这一步做完就停。点「继续」会从本页重新过一遍；不会提交任何内容。', 'warn');
      updateControls();
      return;
    }
    if (state.paused) {
      state.paused = false;
      setBadge('继续中', 'working');
      log('继续运行…', 'info');
      updateControls();
      startRun({ resumed: true });
    }
  }

  function stopRun() {
    if (!state.running && !state.paused) return;
    state.running = false;
    state.paused = false;
    state.queue = [];
    state.stopReason = 'user';
    clearRun();
    updateControls();
    setBadge('已停止', 'idle');
    log('已停止（不会提交任何内容）', 'warn');
  }

  async function manualScan() {
    if (state.running) return;
    state.busy = true;
    updateControls();
    setBadge('扫描中', 'working');
    const list = scanPage();
    state.busy = false;
    updateControls();
    if (list.length) {
      setBadge('已识别', 'idle');
      log(`扫描完成：${list.length} 题`, 'ok');
      list.forEach((q) => {
        log(`  第${q.index}题 ${typeLabel(q.type)}｜${truncate(q.stem.replace(/\n/g, ' '), 50)}`, 'info');
      });
    } else {
      setBadge('未识别', 'error');
      log('没有识别到题目。可以点「手动点选」，然后点页面上每一道题的区域。', 'error');
    }
  }

  /* ============================================================
   * 11.5 诊断 / 日志导出
   * ============================================================ */

  function diagLines() {
    const cfg = readCfg();
    const key = getApiKey();
    const list = state.questions || [];
    const docs = collectDocs();
    const submitHits = [];
    docs.forEach((doc) => {
      Array.from(doc.querySelectorAll('a, button, span, div, input[type=button], input[type=submit]')).forEach((node) => {
        const text = cleanText(textOf(node) || (node.value || ''));
        if (!text || text.length > 10) return;
        if (/提交|交卷|保存并提交/.test(text) && submitHits.length < 5) submitHits.push(text);
      });
    });
    const types = list.map((q) => `${q.index}:${q.type}/${q.options.length}项${q.answer ? '' : '(无答案)'}`);
    const lines = [
      '===== 学习通助手 诊断 =====',
      `版本 ${VERSION}｜时间 ${new Date().toLocaleString('zh-CN', { hour12: false })}`,
      `页面类型 ${pageKind()}｜URL ${location.href}`,
      `标题 ${document.title}`,
      `API Key ${key ? `已存（${key.slice(0, 8)}…，长度 ${key.length}）` : '未保存'}`,
      `接口 ${getApiUrl()}`,
      `模型 ${getModel()}｜通道 ${typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id ? 'background worker' : 'fetch 直连'}`,
      `配置 目标 ${cfg.targetScore} 分｜浮动 ±${cfg.jitter}｜自动作答 ${cfg.autoAnswer}｜自动下一页 ${cfg.autoNext}｜低置信度留空 ${cfg.skipLowConfidence}(${cfg.confThreshold})｜底分类 ${cfg.wrongMode}｜上限 ${cfg.maxPages} 页`,
      `已识别 ${list.length} 题${list.length ? `：${types.join('  ')}` : ''}`,
      `提交类按钮（仅统计，不点击）${submitHits.length ? submitHits.join(' / ') : '无'}`,
      `同源 iframe ${docs.length - 1} 个｜面板已注入 ${Boolean(document.getElementById(APP_ID))}`,
    ];
    return lines;
  }

  function runDiagnostics() {
    const lines = diagLines();
    lines.forEach((line) => log(line, 'info'));
    try {
      if (state.logBuffer) window.localStorage.setItem(LOG_BUFFER_KEY, state.logBuffer.join('\n'));
    } catch (_error) {
      // 忽略
    }
    copyTextToClipboard(lines.join('\n'));
    log('诊断信息已写进日志并复制到剪贴板，直接粘贴发给我就行。', 'ok');
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id && typeof chrome.runtime.sendMessage === 'function') {
      try {
        chrome.runtime.sendMessage({ type: 'ds-ping' }, (res) => {
          if (chrome.runtime.lastError) {
            log(`background 无响应：${chrome.runtime.lastError.message}（会退回 fetch 直连）`, 'warn');
            return;
          }
          log(`background 通道正常（${res && res.ok ? 'ok' : 'unknown'}）`, 'info');
        });
      } catch (_error) {
        log('background 探活失败（会退回 fetch 直连）', 'warn');
      }
    }
  }

  function copyTextToClipboard(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(String(text)).catch(() => fallbackCopy(text));
      } else {
        fallbackCopy(text);
      }
    } catch (_error) {
      fallbackCopy(text);
    }
  }

  function fallbackCopy(text) {
    try {
      const area = document.createElement('textarea');
      area.value = String(text);
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      document.body.removeChild(area);
    } catch (_error) {
      // 忽略
    }
  }

  function copyLogText() {
    const text = state.logBuffer && state.logBuffer.length
      ? state.logBuffer.join('\n')
      : (refs.logList.textContent || '').trim();
    copyTextToClipboard(text);
    log(`日志已复制（${text.split('\n').length} 行）`, 'ok');
  }

  function clearMarks() {
    if (state.running) return;
    collectDocs().forEach((doc) => {
      Array.from(doc.querySelectorAll('[data-ds-hw-plan],[data-ds-hw-picked]')).forEach((node) => {
        node.removeAttribute('data-ds-hw-plan');
        node.removeAttribute('data-ds-hw-picked');
      });
    });
    state.questions = [];
    state.extra = [];
    renderPreview();
    recomputeStats();
    log('已清除标记（不会清除页面上已填的答案）', 'info');
  }

  /* ============================================================
   * 11. 手动点选
   * ============================================================ */

  function findQuestionContainer(start) {
    let node = start instanceof Element ? start : start && start.parentElement;
    for (let depth = 0; node && depth < 12; depth += 1, node = node.parentElement) {
      if (node === document.body || node === document.documentElement) break;
      const text = textOf(node);
      if (text.length < 20 || text.length > 20000) continue;
      const hasInput = node.querySelector('input, textarea, [contenteditable="true"]');
      const hasList = node.querySelector('ul li, ol li');
      if (hasInput || hasList) return node;
    }
    return null;
  }

  function togglePicking() {
    state.picking = !state.picking;
    updateControls();
    if (state.picking) {
      setBadge('点选中', 'working');
      log('手动点选：依次点击页面上的每道题区域；按 Esc 退出。', 'info');
    } else {
      setBadge('待机', 'idle');
      log('已退出手动点选', 'info');
    }
  }

  function handlePageClick(event) {
    if (!state.picking || event.button !== 0) return;
    const path = event.composedPath ? event.composedPath() : [];
    if (path.indexOf(host) !== -1) return;

    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();

    const container = findQuestionContainer(event.target);
    if (!container) {
      log('这个位置没识别到题目区域，点题干或选项附近再试。', 'warn');
      return;
    }
    if (state.questions.some((q) => q.el === container) || state.extra.some((q) => q.el === container)) {
      log('这道题已经在列表里了', 'info');
      return;
    }

    const q = buildQuestion(container, container.ownerDocument);
    if (!q) {
      log('识别失败：题目内容太短或结构不认识', 'warn');
      return;
    }
    q.index = state.questions.length + state.extra.length + 1;
    try {
      container.setAttribute('data-ds-hw-picked', '1');
    } catch (_error) {
      // 忽略
    }
    state.extra.push(q);
    state.questions = state.questions.concat([q]);
    renderPreview();
    recomputeStats();
    log(`已手动加入第 ${q.index} 题（${typeLabel(q.type)}）`, 'ok');
  }

  /* ============================================================
   * 12. 设置 UI
   * ============================================================ */

  function syncScoreUi() {
    const cfg = readCfg();
    refs.scoreInput.value = String(cfg.targetScore);
    refs.jitterSelect.value = String(cfg.jitter);
    refs.confSelect.value = String(cfg.confThreshold);
    refs.autoScan.checked = Boolean(cfg.autoScan);
    refs.autoAnswer.checked = Boolean(cfg.autoAnswer);
    refs.autoNext.checked = Boolean(cfg.autoNext);
    refs.skipLow.checked = Boolean(cfg.skipLowConfidence);
    refs.wrongBlank.checked = cfg.wrongMode === 'blank';
    refs.forceNon.checked = Boolean(cfg.forceNonHomework);

    const grade = ['100', '95', '85', '75', '65', '50'].indexOf(String(cfg.targetScore)) !== -1
      ? String(cfg.targetScore)
      : 'custom';
    refs.gradeSelect.value = grade;
  }

  function fillModelOptions(providerId, currentModel) {
    const meta = PROVIDERS[providerId] || PROVIDERS.deepseek;
    const select = refs.modelSelect;
    if (!select) return;
    select.textContent = '';
    const models = meta.models || [];
    models.forEach((entry) => {
      const option = document.createElement('option');
      option.value = entry[0];
      option.textContent = entry[1] || entry[0];
      select.appendChild(option);
    });
    const customOption = document.createElement('option');
    customOption.value = 'custom';
    customOption.textContent = '自定义模型名…';
    select.appendChild(customOption);

    const known = models.map((entry) => entry[0]);
    const wanted = String(currentModel || '').trim();
    if (wanted && known.indexOf(wanted) !== -1) {
      select.value = wanted;
      if (refs.customModelWrap) refs.customModelWrap.hidden = true;
      return;
    }
    if (wanted) {
      // 存着的模型不在当前服务商的清单里（换服务商 / 中转站自定义名）
      select.value = 'custom';
      if (refs.customModelWrap) refs.customModelWrap.hidden = false;
      if (refs.customModelInput) {
        refs.customModelInput.value = wanted;
        refs.customModelInput.placeholder = '例如 kimi-k2-0905-preview / ep-2024xxxx';
      }
      return;
    }
    if (known.length) {
      select.value = known.indexOf(meta.defaultModel) !== -1 ? meta.defaultModel : known[0];
      if (refs.customModelWrap) refs.customModelWrap.hidden = true;
      return;
    }
    select.value = 'custom';
    if (refs.customModelWrap) refs.customModelWrap.hidden = false;
  }

  function syncProviderHint() {
    const meta = providerMeta();
    if (refs.providerHint) {
      const baseUrl = meta.base ? meta.base + (meta.path || '') : '自定义地址';
      refs.providerHint.textContent = meta.label + '｜默认接口 ' + baseUrl
        + (meta.keyUrl ? '｜Key 创建页 ' + meta.keyUrl : '');
    }
    if (refs.keyLink) {
      if (meta.keyUrl) {
        refs.keyLink.hidden = false;
        refs.keyLink.setAttribute('data-url', meta.keyUrl);
        refs.keyLink.textContent = '去创建 Key';
      } else {
        refs.keyLink.hidden = true;
        refs.keyLink.setAttribute('data-url', '');
      }
    }
    if (refs.apiKeyInput) refs.apiKeyInput.placeholder = meta.keyHint || 'API Key';
  }

  function syncModelUi() {
    try {
      if (refs.apiUrlInput && !String(refs.apiUrlInput.value || '').trim()) {
        refs.apiUrlInput.value = providerBaseUrl(getProviderId());
      }
    } catch (_e) {
      // 忽略
    }
    try {
      if (refs.apiUrlInput && !String(refs.apiUrlInput.value || '').trim()) {
        refs.apiUrlInput.value = providerBaseUrl(getProviderId());
      }
    } catch (_e) {
      // 忽略
    }
    const providerId = getProviderId();
    if (refs.providerSelect) refs.providerSelect.value = providerId;
    fillModelOptions(providerId, getModel());
    syncProviderHint();
  }

  function updateKeyHint() {
    const key = getApiKey();
    const meta = providerMeta();
    const url = getApiUrl();
    const usingDefault = !String(getStoredValue(KEY_API_URL, '') || '').trim();
    if (refs.keyHint) {
      refs.keyHint.textContent = key
        ? '已保存 ' + meta.label + ' 的 Key（' + key.slice(0, 4) + '…' + key.slice(-3) + '），模型 '
          + getModel() + '，接口 ' + (usingDefault ? '默认 ' + url : url)
        : '尚未保存 ' + meta.label + ' 的 API Key' + (meta.keyUrl ? '（在 ' + meta.keyUrl + ' 创建）' : '') + '。';
    }
  }

  function readUiCfg() {
    let score = clamp(refs.scoreInput.value, 0, 100);
    if (refs.gradeSelect.value !== 'custom') score = clamp(refs.gradeSelect.value, 0, 100);
    return {
      targetScore: score,
      jitter: Number(refs.jitterSelect.value || 0),
      confThreshold: Number(refs.confSelect.value || 0.35),
      autoScan: refs.autoScan.checked,
      autoAnswer: refs.autoAnswer.checked,
      autoNext: refs.autoNext.checked,
      skipLowConfidence: refs.skipLow.checked,
      wrongMode: refs.wrongBlank.checked ? 'blank' : 'random',
      forceNonHomework: refs.forceNon.checked,
      blockExam: readCfg().blockExam !== false,
    };
  }

  function persistUiCfg() {
    const cfg = saveCfg(readUiCfg());
    refs.scoreInput.value = String(cfg.targetScore);
    syncExamGuardUi();
    recomputeStats();
    return cfg;
  }

  function saveSettings() {
    const providerId = refs.providerSelect ? refs.providerSelect.value : getProviderId();
    setStoredValue(KEY_PROVIDER, providerId);
    const key = refs.apiKeyInput ? refs.apiKeyInput.value.trim() : '';
    if (key) {
      setStoredValue(KEY_API, key);
      if (refs.apiKeyInput) refs.apiKeyInput.value = '';
    }
    let model = refs.modelSelect ? refs.modelSelect.value : '';
    if (model === 'custom') {
      model = refs.customModelInput ? refs.customModelInput.value.trim() : '';
      if (!model) model = (PROVIDERS[providerId] || PROVIDERS.deepseek).defaultModel || 'deepseek-chat';
    }
    if (!model) model = (PROVIDERS[providerId] || PROVIDERS.deepseek).defaultModel || 'deepseek-chat';
    const rawUrl = String(refs.apiUrlInput ? refs.apiUrlInput.value : '').trim();
    if (rawUrl) setStoredValue(KEY_API_URL, rawUrl);
    else deleteStoredValue(KEY_API_URL);
    setStoredValue(KEY_MODEL, model);
    persistUiCfg();
    syncModelUi();
    updateKeyHint();
    log('设置已保存（' + providerMeta().label + '｜模型 ' + model + '｜接口 ' + apiHost() + '）', 'ok');
  }

  function deleteKey() {
    deleteStoredValue(KEY_API);
    if (refs.apiKeyInput) refs.apiKeyInput.value = '';
    updateKeyHint();
    log(providerMeta().label + ' 的 API Key 已删除', 'warn');
  }

  function resetCfg() {
    deleteStoredValue(KEY_CFG);
    saveCfg(DEFAULT_CFG);
    syncScoreUi();
    syncExamGuardUi();
    renderPreview();
    log('设置已恢复默认（API Key 未动）', 'info');
  }

  /* ============================================================
   * 13. 续跑 / 事件绑定 / 启动
   * ============================================================ */

  function maybeAutoResume() {
    const run = readRun();
    if (!run || !run.auto) return;
    if (!run.at || Date.now() - run.at > 15 * 60 * 1000) {
      clearRun();
      return;
    }
    const cfg = readCfg();
    if (!cfg.autoNext) {
      clearRun();
      return;
    }
    const url = location.href;
    if (Array.isArray(run.processed) && run.processed.indexOf(url) !== -1) {
      // 这一页已经处理过（例如刷新），不再自动跑
      return;
    }
    if (pageKind() !== 'homework') return;

    setTimeout(() => {
      if (state.running) return;
      openPanel();
      log('检测到上一页的答题流程，自动续跑本页…', 'info');
      startRun({ resumed: true });
    }, 2600);
  }

  // ---------------------------------------------------------------- 快捷入口
  // 「AI 答疑」把当前页面和题目交给本机 bridge；不读取文件或平台附件。
  // 只走已有的 /chat，不新增任何文件处理或系统命令能力。
  function askContext() {
    const t = state.pageTask || {};
    const qs = (state.questions || []).map((q, i) => ({
      index: q.index || i + 1,
      type: q.type || '',
      stem: String(q.stem || '').slice(0, 400),
      blank: !!q.weakStem,
    }));
    const ctx = {
      task: {
        id: String(location.pathname + location.search).slice(0, 200),
        title: (t && t.title) || document.title || '',
        courseName: (t && t.courseName) || '',
        requirements: (t && t.requirements) || '',
        start_at: (t && (t.start || t.start_at)) || '',
        end_at: (t && (t.end || t.end_at)) || '',
        statusText: (t && (t.status || t.statusText)) || '',
      },
      questions: qs,
    };
    return ctx;
  }

  function sendAsk(question, previewOnly) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage({
        type: 'hub-ask',
        messages: [{ role: 'user', content: String(question || '') }],
        context: askContext(),
        previewOnly: !!previewOnly,
      }, (r) => {
        void chrome.runtime.lastError;
        resolve(r || { ok: false, error: chrome.runtime.lastError ? chrome.runtime.lastError.message : '扩展后台无响应' });
      });
    });
  }


  /* 用面板里配置的模型回答自由问答（AI 答疑），不走 hub 桥接 */
  async function askModel(question) {
    const apiKey = getApiKey();
    if (!apiKey) {
      const error = new Error('尚未保存 ' + providerMeta().label + ' 的 API Key：先在「设置」里填好 Key 并保存。');
      error.noKey = true;
      throw error;
    }
    const pageText = (() => {
      try {
        return String((document.body && document.body.innerText) || '')
          .replace(/[ \t]+/g, ' ')
          .replace(/\n{3,}/g, '\n\n')
          .slice(0, 2600);
      } catch (_e) {
        return '';
      }
    })();
    const kindText = refs.pageKind ? String(refs.pageKind.textContent || '').trim() : '';
    const system = '你是学习通学习助手。回答简洁、准确、直接给结论；需要步骤时用短编号列表。不要输出 JSON，不要 Markdown 代码围栏。';
    const user = [
      '页面标题：' + String(document.title || '').slice(0, 120),
      '页面地址：' + String(location.href || '').slice(0, 300),
      kindText ? '页面类型：' + kindText.slice(0, 40) : '',
      pageText ? '页面正文（截断）：\n' + pageText : '',
      '我的问题：' + String(question || '请分析这个页面要点，并给出下一步该先做的三件事。'),
    ].filter(Boolean).join('\n\n');
    const request = buildRequest(system, user);
    let text = '';
    try {
      text = await callViaBackground(request);
    } catch (error) {
      if (error && error.message === 'no-runtime') text = await callDirect(request);
      else throw error;
    }
    return String(text || '').trim();
  }

  async function onAskDsH() {
    const typed = refs.askInput ? String(refs.askInput.value || '').trim() : '';
    if (refs.askHint) refs.askHint.textContent = '发送中…';
    const question = typed || '请基于下面的页面内容，讲解关键知识点，并指出解题思路和该先做的三件事。';
    // 1) 优先用面板里配置的模型
    try {
      log('AI 答疑（' + providerMeta().label + '）：' + (typed ? ('「' + typed.slice(0, 80) + '」') : '（默认整页分析）'), 'info');
      const reply = await askModel(question);
      if (!reply) throw new Error('模型返回空内容');
      log('AI 回答（' + providerMeta().label + '·' + String(reply).length + ' 字）：' + String(reply).slice(0, 1200), 'info');
      if (refs.askHint) refs.askHint.textContent = '已回答：' + providerMeta().label + '·' + String(reply).length + ' 字';
      if (refs.askInput) refs.askInput.value = '';
      return;
    } catch (error) {
      const reason = String((error && error.message) || error || '未知错误');
      log('配置的模型没能回答：' + reason.slice(0, 160), 'warn');
      if (refs.askHint) refs.askHint.textContent = (error && error.noKey ? '未保存 Key，' : '') + '改用本机桥接…';
    }
    // 2) 回退到本机 DSH / 桥接通道
    try {
      log('AI 答疑（本机桥接）：' + (typed ? ('「' + typed.slice(0, 80) + '」') : '（默认整页分析）'), 'info');
      const r = await sendAsk(question, false);
      if (!r || !r.ok) {
        const err = (r && r.error) || '未知';
        log('AI 答疑失败：' + err, 'warn');
        if (refs.askHint) refs.askHint.textContent = '失败：' + String(err).slice(0, 40);
        return;
      }
      log('AI 回答（' + (r.backend || 'bridge') + '·' + String(r.reply || '').length + ' 字）：' + String(r.reply || '').slice(0, 1200), 'info');
      if (refs.askHint) {
        refs.askHint.textContent = '已回答：' + ((r.backend || 'bridge') + '·' + String(r.reply || '').length + ' 字');
      }
      if (refs.askInput) refs.askInput.value = '';
    } catch (e) {
      log('AI 答疑异常：' + ((e && e.message) || e), 'warn');
      if (refs.askHint) refs.askHint.textContent = '异常';
    }
  }

  const ap = {
    on: false,
    timer: 0,
    round: 0,
    item: '',
    fails: Object.create(null),
    log: [],
    startedAt: 0,
    busy: false,
    fresh: true,
    scanFails: 0,
    workStarted: false,
    taskQuizStarted: false,
  };
  const sr = {
    on: false,
    timer: 0,
    round: 0,
    item: '',
    busy: false,
    fails: Object.create(null),
  };
  const AP_ACTIVE_KEY = 'ds_autopilot_active_v1'; // 旧版迁移用
  const WORK_ACTIVE_KEY = 'ds_work_runner_active_v2';
  const LAYOUT_MIGRATION_KEY = 'ds_study_layout_v712_migrated';

  function storageGet(keys) {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get(keys, (value) => resolve(value || {}));
      } catch (_e) {
        resolve({});
      }
    });
  }

  function storageSet(value) {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.set(value || {}, () => resolve(true));
      } catch (_e) {
        resolve(false);
      }
    });
  }

  async function getRunnerSessionMode() {
    const result = await bgOnce({ type: 'runner-session-get' });
    return result && (result.mode === 'study' || result.mode === 'work') ? result.mode : '';
  }

  async function setRunnerSessionMode(mode) {
    return bgOnce({ type: 'runner-session-set', mode: mode || '' });
  }

  async function migrateLayoutStateOnce() {
    const stored = await storageGet([LAYOUT_MIGRATION_KEY, STUDY_CFG_KEY]);
    if (stored[LAYOUT_MIGRATION_KEY]) return;
    const study = Object.assign({}, DEFAULT_STUDY_CFG, stored[STUDY_CFG_KEY] || {}, {
      enabled: false,
    });
    await storageSet({
      [LAYOUT_MIGRATION_KEY]: true,
      [AP_ACTIVE_KEY]: false,
      [WORK_ACTIVE_KEY]: false,
      [STUDY_CFG_KEY]: study,
    });
    saveCfg({ targetScore: 100 });
  }

  function isStudyPage() {
    if (document.documentElement.getAttribute('data-cx-gate-info')
      || document.documentElement.getAttribute('data-cx-gate')
      || document.documentElement.getAttribute('data-cx-study')) return true;
    return /knowledge\/cards|studentstudy|mooc2-ans\/mycourse\/stu|\/ananas\/modules\//i.test(location.href);
  }

  function isTaskPointQuizWorkspace() {
    return pageKind() !== 'exam' && isStudyPage();
  }

  function apNote(text) {
    const line = String(text || '').slice(0, 150);
    if (!line) return;
    ap.log.push({ at: Date.now(), text: line });
    if (ap.log.length > 20) ap.log.shift();
    ap.item = line;
    try { log(line, 'info'); } catch (_e) { /* ignore */ }
    apRender();
  }

  function syncRunnerBadge() {
    if (ap.on) setBadge('当前作业', 'working');
    else if (sr.on) setBadge('当前课程', 'working');
    else if (refs.badge && /运行中/.test(refs.badge.textContent || '')) setBadge('待机', 'idle');
    if (refs.launcherTitle) {
      refs.launcherTitle.textContent = ap.on
        ? '当前作业'
        : (sr.on ? '当前课程' : '学习通助手');
    }
  }

  function apRender() {
    if (refs.workRunState) refs.workRunState.textContent = ap.on ? '运行中' : '未启动';
    if (refs.workRunBtn) {
      refs.workRunBtn.dataset.on = ap.on ? '1' : '0';
      refs.workRunBtn.textContent = ap.on ? '暂停当前作业' : '处理当前作业';
      refs.workRunBtn.title = ap.on
        ? `运行中（第 ${ap.round} 轮）：${ap.item || '处理中'}；点击暂停`
        : '只处理当前打开的作业或考试；不会提交或交卷';
    }
    if (refs.workRunHint) {
      refs.workRunHint.textContent = ap.on
        ? (ap.item || '正在处理当前作业…')
        : (state.stats.total
          ? `本页已填 ${state.stats.answered}/${state.stats.total} 题；预计 ${state.stats.expected} 分，未自动提交。`
          : '只处理当前打开的作业，识别结果会在这里显示。');
    }
    syncRunnerBadge();
    updateStats();
  }

  function syncStudyRunUi() {
    if (refs.studyState) refs.studyState.textContent = sr.on ? '运行中' : '未启动';
    if (refs.studyRunBtn) {
      refs.studyRunBtn.dataset.on = sr.on ? '1' : '0';
      refs.studyRunBtn.textContent = sr.on ? '暂停当前课程' : '处理当前课程';
      refs.studyRunBtn.title = sr.on
        ? `运行中：${sr.item || '识别任务点'}；点击暂停`
        : '只处理当前课程中的视频、音频、文档、视频题和任务点题';
    }
    syncRunnerBadge();
  }

  // cx-scan-ipc-v1：MV3 service worker 在本 Electron 版本不启动，扫描优先走主进程 IPC 桥。
  let cxBridgeState = null;
  function cxBridgePing() {
    return new Promise((resolve) => {
      let done = false;
      const reqId = 'p' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);
      const finish = (value) => {
        if (done) return;
        done = true;
        document.removeEventListener('dsh-study-cx-result', onPong, true);
        clearTimeout(timer);
        resolve(value);
      };
      const onPong = (ev) => {
        let payload = null;
        try { payload = JSON.parse(String((ev && ev.detail) || '')); } catch (_e) { payload = null; }
        if (!payload || payload.reqId !== reqId) return;
        finish(!!(payload.result && payload.result.ok));
      };
      const timer = setTimeout(() => finish(false), 900);
      document.addEventListener('dsh-study-cx-result', onPong, true);
      try {
        document.dispatchEvent(new CustomEvent('dsh-study-cx', {
          detail: JSON.stringify({ action: 'ping', reqId }),
        }));
      } catch (_e) {
        finish(false);
      }
    });
  }
  function cxBridgeAnswer(payload) {
    return new Promise((resolve) => {
      let done = false;
      const reqId = 'a' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);
      const finish = (value) => {
        if (done) return;
        done = true;
        document.removeEventListener('dsh-study-cx-result', onResult, true);
        clearTimeout(timer);
        resolve(value);
      };
      const onResult = (ev) => {
        let got = null;
        try { got = JSON.parse(String((ev && ev.detail) || '')); } catch (_e) { got = null; }
        if (!got || got.reqId !== reqId) return;
        finish(got.result || null);
      };
      const timer = setTimeout(() => finish({ ok: false, error: '本机桥接作答超时' }), 180000);
      document.addEventListener('dsh-study-cx-result', onResult, true);
      try {
        document.dispatchEvent(new CustomEvent('dsh-study-cx', {
          detail: JSON.stringify({ action: 'answer', reqId, payload: payload || {} }),
        }));
      } catch (_e) {
        finish({ ok: false, error: '本页没有可用的主进程桥接' });
      }
    });
  }
  function cxBridgeBatch(offset, limit) {
    return new Promise((resolve) => {
      let done = false;
      const reqId = 'c' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);
      const finish = (value) => {
        if (done) return;
        done = true;
        document.removeEventListener('dsh-study-cx-result', onResult, true);
        clearTimeout(timer);
        resolve(value);
      };
      const onResult = (ev) => {
        let payload = null;
        try { payload = JSON.parse(String((ev && ev.detail) || '')); } catch (_e) { payload = null; }
        if (!payload || payload.reqId !== reqId) return;
        finish(payload.result || null);
      };
      const timer = setTimeout(() => finish(null), 240000);
      document.addEventListener('dsh-study-cx-result', onResult, true);
      try {
        document.dispatchEvent(new CustomEvent('dsh-study-cx', {
          detail: JSON.stringify({ action: 'undone-scan', offset, limit, reqId }),
        }));
      } catch (_e) {
        finish(null);
      }
    });
  }
  async function scanBatchViaIpc(offset, limit) {
    // 全站扫描只走主进程通道。MV3 service worker 会随机失效，而 background.js 里那份
    // cx-scan-all 走的是 getAllWork 接口版：从 i.chaoxing.com 取只会拿到 828 字节的空
    // JSON 和空 works（CORS 挡掉），拿不到任何作业列表，所以这里不再回退到后台。
    const r = await cxBridgeBatch(offset, limit);
    if (r && typeof r.ok === 'boolean') return r;
    return { ok: false, error: '主进程扫描通道不可用：请用 launch.py 启动软件后再试' };
  }
  function bgOnce(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => {
          void chrome.runtime.lastError;
          resolve(res || { ok: false, error: '后台无响应' });
        });
      } catch (e) {
        resolve({ ok: false, error: String(e) });
      }
    });
  }

  // 任务点题/视频题：SW 活着走后台，SW 死了走主进程广播（cx-quiz-broadcast）。
  function cxBridgeQuiz(cmd) {
    return new Promise((resolve) => {
      let done = false;
      const reqId = 'q' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);
      const finish = (v) => { if (done) return; done = true; document.removeEventListener('dsh-study-cx-result', onR, true); clearTimeout(timer); resolve(v); };
      const onR = (ev) => {
        let pl = null;
        try { pl = JSON.parse(String((ev && ev.detail) || '')); } catch (_e) { pl = null; }
        if (!pl || pl.reqId !== reqId) return;
        finish(pl.result || null);
      };
      const timer = setTimeout(() => finish(null), 20000);
      document.addEventListener('dsh-study-cx-result', onR, true);
      try {
        document.dispatchEvent(new CustomEvent('dsh-study-cx', { detail: JSON.stringify({ action: cmd === 'quiz-stop' ? 'quiz-stop' : 'quiz', reqId }) }));
      } catch (_e) { finish(null); }
    });
  }
  async function quizNowIpc() {
    if (cxBridgeState === null) cxBridgeState = await cxBridgePing();
    if (!cxBridgeState) return null;
    return cxBridgeQuiz('quiz-now');
  }

  async function apTick() {
    if (!ap.on || ap.busy) return;
    ap.busy = true;
    ap.round += 1;
    try {
      const kind = pageKind();
      if (kind === 'exam') {
        apStop('考试保护已阻止自动答题');
        return;
      }

      if (isTaskPointQuizWorkspace()) {
        apStop('任务点题已归入自动刷课，请改用「自动刷课」处理当前课程');
        return;
      }

      if (kind === 'homework') {
        ap.item = '作业页：自动作答中（不提交）';
        const running = refs.pauseBtn && !refs.pauseBtn.disabled;
        if (running) {
          ap.workStarted = true;
          apRender();
          return;
        }
        if (ap.workStarted) {
          ap.workStarted = false;
          apStop('当前作业已处理完成；没有切换到其他课程，也未自动提交');
          apRender();
          return;
        }
        if (refs.startBtn && !state.running) {
          persistUiCfg();
          state.limit = 0;
          if (!scanPage().length) {
            apStop('当前页面没有可自动作答的题目；请确认作业已经展开');
            apRender();
            return;
          }
          ap.workStarted = true;
          apNote('作业页：已开始自动作答，永不点击提交 / 交卷');
          await startRun({});
          if (ap.on) {
            apStop('当前作业已处理完成；没有切换到其他课程，也未自动提交');
          }
        }
        apRender();
        return;
      }

      apStop('请先打开一份具体作业，再使用自动答题');
      apRender();
    } finally {
      ap.busy = false;
    }
  }

  function apStart(fresh) {
    if (ap.on) return;
    if (isTaskPointQuizWorkspace()) {
      refs.notice.classList.add('warn');
      refs.notice.textContent = '任务点题已归入「自动刷课」；自动答题只处理作业和考试。';
      log('任务点题请用「自动刷课」处理', 'warn');
      return;
    }
    const kind = pageKind();
    if (kind === 'exam' && readCfg().blockExam !== false) {
      syncExamGuardUi();
      refs.notice.classList.add('warn');
      refs.notice.textContent = '考试 / 监考 / 在线测试已被阻止。需要放行请先点面板顶部「已阻止」。';
      apNote('已拦截：考试保护为“阻止”');
      return;
    }
    if (sr.on) studyStop('切换到自动答题');
    ap.on = true;
    ap.round = 0;
    ap.item = '启动中';
    ap.busy = false;
    ap.fresh = fresh !== false;
    ap.scanFails = 0;
    ap.workStarted = false;
    ap.taskQuizStarted = false;
    ap.fails = Object.create(null);
    ap.log = [];
    ap.startedAt = Date.now();
    setRunnerSessionMode('work').catch(() => {});
    storageSet({ [WORK_ACTIVE_KEY]: true, [AP_ACTIVE_KEY]: false }).catch(() => {});
    if (ap.timer) clearInterval(ap.timer);
    ap.timer = setInterval(() => { apTick().catch(() => {}); }, 12000);
    refs.notice.classList.remove('warn');
    refs.notice.classList.remove('warn');
    refs.notice.textContent = kind === 'homework'
      ? '自动答题已启动：只识别并填写当前作业；不提交、不交卷。'
      : '请先打开一份具体作业，再启动自动答题。';
    apNote('自动答题已启动：只处理当前作业；不提交、不交卷');
    apRender();
    apTick().catch(() => {});
  }

  function apStop(why) {
    const wasOn = ap.on;
    ap.on = false;
    if (ap.timer) { clearInterval(ap.timer); ap.timer = 0; }

    if (wasOn && (state.running || state.paused)) stopRun();
    setRunnerSessionMode('').catch(() => {});
    storageSet({ [WORK_ACTIVE_KEY]: false, [AP_ACTIVE_KEY]: false }).catch(() => {});
    if (wasOn) apNote(why ? '自动答题已暂停：' + why : '自动答题已暂停');
    apRender();
  }

  function riskControlText() {
    const parts = [];
    try { if (document.body) parts.push(String(document.body.innerText || '')); } catch (_e) { /* ignore */ }
    try {
      const frames = document.querySelectorAll('iframe');
      for (let i = 0; i < frames.length; i += 1) {
        try {
          const doc = frames[i].contentDocument;
          if (doc && doc.body) parts.push(String(doc.body.innerText || ''));
        } catch (_e) { /* 跨域 frame 忽略 */ }
      }
    } catch (_e) { /* ignore */ }
    return parts.join('\n');
  }

  function riskControlHit() {
    let text = '';
    try { text = riskControlText(); } catch (_e) { return ''; }
    if (!text) return '';
    if (text.indexOf('9010') >= 0) return '学习通风控（9010）：需要手动输入图片验证码';
    if (text.indexOf('请输入图片中的验证码') >= 0 || text.indexOf('操作异常，请') >= 0) return '学习通风控：需要手动输入图片验证码';
    return '';
  }

  function taskQuizLabel(status, detail) {
    const info = detail && typeof detail === 'object' ? detail : {};
    if (status === 'submitted') return '本章任务点题已提交，继续推进下一节';
    if (status === 'answered') return `任务点题已作答：${String(info.answer || '已填写').slice(0, 60)}`;
    if (status === 'next-question') return '任务点题已作答，正在识别下一题';
    if (status === 'answer-failed') return `任务点题重试中：${String(info.error || '答题源暂不可用').slice(0, 60)}`;
    if (status === 'stopped') return '任务点题已暂停';
    return '任务点题识别与作答中';
  }

  async function studyTick() {
    if (!sr.on || sr.busy || !isStudyPage()) return;
    const risk = riskControlHit();
    if (risk) {
      studyStop(risk);
      log(`${risk}；自动刷课已停止，请手动完成验证后重新开始`, 'warn');
      return;
    }
    sr.busy = true;
    sr.round += 1;
    try {
      let quiz = null;
      const viaIpc = await quizNowIpc();
      if (viaIpc && viaIpc.ok) quiz = { ok: true, result: { status: 'ipc-dispatched', frames: viaIpc.frames } };
      else quiz = await bgOnce({ type: 'study-quiz-now' });
      const qd = quiz && quiz.result && typeof quiz.result === 'object' ? quiz.result : {};
      const qs = String(qd.status || '');
      if (quiz && quiz.ok && qs && qs !== 'not-task-question-page' && qs !== 'no-questions') {
        sr.item = taskQuizLabel(qs, qd);
        syncStudyRunUi();
        return;
      }
      const r = await bgOnce({ type: 'autopilot-advance' });
      const reason = String((r && r.reason) || '');
      if (r && r.ok) {
        sr.item = '任务点已全部完成，正在推进下一节';
      } else {
        sr.item = reason || '自动播放与作答中';
      }
      syncStudyRunUi();
    } finally {
      sr.busy = false;
    }
  }

  async function studyStart() {
    if (sr.on) return;
    if (ap.on) apStop('切换到自动刷课');
    if (pageKind() === 'exam' && readCfg().blockExam !== false) {
      syncExamGuardUi();
      refs.notice.classList.add('warn');
      refs.notice.textContent = '考试 / 监考 / 在线测试已被阻止，不能在此页启动自动刷课。';
      return;
    }
    if (!isStudyPage()) {
      refs.notice.classList.add('warn');
      refs.notice.textContent = '当前不是课程任务点页。请先进入课程章节，再开始自动刷课。';
      log('自动刷课未启动：当前页面没有课程任务点', 'warn');
      return;
    }
    sr.on = true;
    sr.round = 0;
    sr.item = '正在识别任务点';
    sr.fails = Object.create(null);
    await setRunnerSessionMode('study').catch(() => {});
    state.studyCfg = Object.assign({}, state.studyCfg, { enabled: true });
    syncStudyRunUi();
    syncStudyUi();
    await saveStudyCfg({ enabled: true }).catch(() => {});
    if (sr.timer) clearInterval(sr.timer);
    sr.timer = setInterval(() => { studyTick().catch(() => {}); }, 12000);
    log('自动刷课已启动：任务点、视频题和课程任务点题由本模块处理。', 'info');
    studyTick().catch(() => {});
  }

  function studyStop(why) {
    const wasOn = sr.on;
    sr.on = false;
    if (sr.timer) { clearInterval(sr.timer); sr.timer = 0; }
    if (wasOn) bgOnce({ type: 'study-quiz-stop' }).catch(() => {});
    setRunnerSessionMode('').catch(() => {});
    state.studyCfg = Object.assign({}, state.studyCfg, { enabled: false });
    syncStudyRunUi();
    syncStudyUi();
    saveStudyCfg({ enabled: false }).catch(() => {});
    if (wasOn) log(why ? `自动刷课已暂停：${why}` : '自动刷课已暂停', 'info');
  }

  function resumeStudyRunner() {
    if (sr.on || !state.studyCfg.enabled) return;
    sr.on = true;
    sr.round = 0;
    sr.item = '恢复识别任务点';
    syncStudyRunUi();
    if (sr.timer) clearInterval(sr.timer);
    sr.timer = setInterval(() => { studyTick().catch(() => {}); }, 12000);
    setTimeout(() => { studyTick().catch(() => {}); }, 900);
  }

  function toggleShortcutRunner() {
    if (ap.on) {
      refs.notice.classList.add('warn');
      refs.notice.textContent = '自动答题运行中。Alt+Shift+H 只控制自动刷课，请到“自动答题”里暂停。';
      log('快捷键未操作自动答题：Alt+Shift+H 只控制自动刷课', 'info');
      return;
    }
    if (sr.on) studyStop('快捷键暂停');
    else studyStart().catch(() => {});
  }

  layoutPanelWorkspaces();
  setPanelTab(preferredPanelTab(), false);
  if (refs.body) {
    refs.body.addEventListener('scroll', () => {
      if (state.panelTabInitialized && Date.now() >= state.tabScrollRestoreUntil) {
        state.tabScroll[state.activeTab] = refs.body.scrollTop;
      }
    }, { passive: true });
  }
  refs.modeTabs.forEach((button) => {
    button.addEventListener('click', () => {
      setPanelTab(button.dataset.tab, true);
      if (button.dataset.tab === 'scan') loadUndoneTasks().catch(() => {});
    });
    button.addEventListener('keydown', (event) => {
      const index = refs.modeTabs.indexOf(button);
      let nextIndex = index;
      if (event.key === 'ArrowRight') nextIndex = (index + 1) % refs.modeTabs.length;
      else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + refs.modeTabs.length) % refs.modeTabs.length;
      else if (event.key === 'Home') nextIndex = 0;
      else if (event.key === 'End') nextIndex = refs.modeTabs.length - 1;
      else return;
      event.preventDefault();
      const next = refs.modeTabs[nextIndex];
      setPanelTab(next.dataset.tab, true);
      next.focus({ preventScroll: true });
      if (next.dataset.tab === 'scan') loadUndoneTasks().catch(() => {});
    });
  });
  try {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message && message.type === 'study-quiz-notice') {
        const payload = message.payload || {};
        if (payload.status === 'submitted') {
          apStop('任务点题已全部完成并提交');
        } else if (payload.status === 'needs-manual') {
          apStop(payload.error || '部分任务点题需要人工核对');
        } else if (payload.status === 'timeout') {
          apStop(payload.error || '任务点答题已达到等待上限');
        } else if (ap.on) {
          ap.item = payload.error || `任务点题状态：${payload.status || '处理中'}`;
          apRender();
        }
        sendResponse({ ok: true });
        return false;
      }
      if (message && message.type === 'study-playback-notice') {
        const payload = message.payload || {};
        const recovering = payload.phase === 'paused' || payload.phase === 'stalled' || payload.phase === 'suspend' || payload.phase === 'blocked';
        if (recovering) {
          sr.item = `播放器自动恢复中：${payload.reason || '临时暂停'}（第 ${payload.attempts || 1} 次）`;
          log(`${sr.item}${payload.error ? `；${payload.error}` : ''}`, 'warn');
        } else if (payload.phase === 'user-paused') {
          sr.item = '检测到你手动暂停，自动刷课正在等你继续';
          log(sr.item, 'info');
        } else if (payload.recovered) {
          sr.item = '播放器已恢复，继续自动刷课';
          log(sr.item, 'ok');
        }
        if (sr.on) syncStudyRunUi();
        sendResponse({ ok: true });
        return false;
      }
      if (message && message.type === 'study-face-notice') {
        const payload = message.payload || {};
        const text = String(payload.text || '自动刷课已暂停，请回到学习通完成人脸验证。');
        showFaceNotice(text);
        sr.item = '检测到人脸识别，自动流程已暂停';
        log(`${sr.item}：${text}`, 'warn');
        if (sr.on) syncStudyRunUi();
        sendResponse({ ok: true });
        return false;
      }
      if (!message || message.type !== 'ds-open-panel') return false;
      openPanel();
      sendResponse({ ok: true });
      return false;
    });
  } catch (_e) { /* ignore */ }
  if (refs.workInfoRefreshBtn) {
    refs.workInfoRefreshBtn.addEventListener('click', () => {
      refreshWorkInformation().catch(() => {});
    });
  }
  refs.launcherOpen.addEventListener('click', openPanel);
  refs.faceNoticeOpen.addEventListener('click', () => {
    refs.faceNotice.hidden = true;
    openPanel();
  });
  refs.faceNoticeClose.addEventListener('click', () => {
    refs.faceNotice.hidden = true;
  });
  refs.closeBtn.addEventListener('click', closePanel);
  refs.examGuardToggle.addEventListener('click', toggleExamGuard);
  refs.refreshUndoneBtn.addEventListener('click', () => {
    refreshUndoneTasks().catch(() => {});
  });
  if (refs.workRunBtn) {
    refs.workRunBtn.addEventListener('click', () => {
      if (ap.on) apStop('');
      else apStart(true);
    });
  }
  refs.startBtn.addEventListener('click', () => {
    persistUiCfg();
    state.limit = 0;
    startRun({});
  });
  if (refs.probeBtn) {
    refs.probeBtn.addEventListener('click', () => {
      persistUiCfg();
      state.limit = 1;
      log('试跑：只答第 1 题，用来确认 Key / 识别 / 写入都正常。', 'info');
      startRun({});
    });
  }
  refs.pauseBtn.addEventListener('click', togglePause);
  refs.stopBtn.addEventListener('click', stopRun);
  refs.scanBtn.addEventListener('click', manualScan);
  refs.pickBtn.addEventListener('click', togglePicking);
  refs.clearBtn.addEventListener('click', clearMarks);
  if (refs.studyRunBtn) {
    refs.studyRunBtn.addEventListener('click', () => {
      if (sr.on) studyStop('');
      else studyStart().catch(() => {});
    });
  }
  if (refs.studyRate) {
    refs.studyRate.addEventListener('change', () => {
      const rate = Math.max(1, Math.min(16, Number(refs.studyRate.value) || 1.5));
      refs.studyRate.value = String(rate);
      saveStudyCfg({ rate }).catch(() => {});
    });
  }
  if (refs.studyMuted) {
    refs.studyMuted.addEventListener('change', () => {
      const muted = Boolean(refs.studyMuted.checked);
      const volume = Number(state.studyCfg.volume) || 0;
      saveStudyCfg(muted ? { muted: true } : {
        muted: false,
        volume: volume > 0.01 ? volume : 0.6,
      }).catch(() => {});
    });
  }
  if (refs.studyVolume) {
    refs.studyVolume.addEventListener('input', () => {
      const volume = Math.max(0, Math.min(1, Number(refs.studyVolume.value) || 0));
      if (refs.studyVolumeV) refs.studyVolumeV.textContent = `${Math.round(volume * 100)}%`;
      saveStudyCfg({ volume, muted: volume === 0 }).catch(() => {});
    });
  }
  [
    [refs.studyVideoQuizMode, 'videoQuizMode'],
    [refs.studyJumpMode, 'jumpMode'],
    [refs.studyRestudy, 'restudy'],
    [refs.studyGoFirstTask, 'goFirstTask'],
    [refs.studyForceLearn, 'forceLearn'],
    [refs.studyRestartAfterDone, 'restartAfterDone'],
    [refs.studyCustomEditor, 'customEditor'],
    [refs.studyFaceNotify, 'faceNotify'],
    [refs.studyAutoPlay, 'autoPlay'],
    [refs.studyDocAuto, 'docAuto'],
    [refs.studyChapterQuiz, 'chapterQuiz'],
    [refs.studyLinkAuto, 'linkAuto'],
  ].forEach(([input, key]) => {
    if (!input) return;
    input.addEventListener('change', () => {
      const value = input.type === 'checkbox' ? Boolean(input.checked) : input.value;
      saveStudyCfg({ [key]: value }).catch(() => {});
    });
  });
  if (refs.studyTaskWait) {
    refs.studyTaskWait.addEventListener('change', () => {
      const raw = refs.studyTaskWait.value;
      const taskWaitMs = raw === 'auto' ? 'auto' : Math.max(1000, Number(raw) || 5000);
      saveStudyCfg({ taskWaitMs }).catch(() => {});
    });
  }
  if (refs.quickEditorApply) {
    refs.quickEditorApply.addEventListener('click', () => {
      if (applyQuickEditor()) refs.quickEditorText.value = quickEditorValue(quickEditorTarget);
    });
  }
  if (refs.quickEditorClose) refs.quickEditorClose.addEventListener('click', hideQuickEditor);
  if (refs.btnAsk) {
    refs.btnAsk.addEventListener('click', () => { onAskDsH().catch(() => {}); });
  }
  if (refs.askInput) {
    refs.askInput.addEventListener('keydown', (e) => {
      if (e && e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        onAskDsH().catch(() => {});
      }
    });
  }
  refs.diagBtn.addEventListener('click', runDiagnostics);
  refs.copyLogBtn.addEventListener('click', copyLogText);
  refs.saveSettingsBtn.addEventListener('click', saveSettings);
  refs.deleteKeyBtn.addEventListener('click', deleteKey);
  refs.resetCfgBtn.addEventListener('click', resetCfg);

  refs.gradeSelect.addEventListener('change', () => {
    if (refs.gradeSelect.value !== 'custom') {
      refs.scoreInput.value = refs.gradeSelect.value;
    }
    persistUiCfg();
  });
  refs.scoreInput.addEventListener('change', () => {
    refs.scoreInput.value = String(clamp(refs.scoreInput.value, 0, 100));
    syncScoreUi();
    persistUiCfg();
  });
  refs.jitterSelect.addEventListener('change', persistUiCfg);
  refs.confSelect.addEventListener('change', persistUiCfg);
  [refs.autoScan, refs.autoAnswer, refs.autoNext, refs.skipLow, refs.wrongBlank, refs.forceNon]
    .forEach((input) => input.addEventListener('change', persistUiCfg));

  if (refs.providerSelect) {
    refs.providerSelect.addEventListener('change', () => {
      const providerId = refs.providerSelect.value;
      setStoredValue(KEY_PROVIDER, providerId);
      // 换服务商必须换模型名和地址，否则一定 400/404，这里直接清掉旧的
      deleteStoredValue(KEY_MODEL);
      deleteStoredValue(KEY_API_URL);
      if (refs.apiUrlInput) refs.apiUrlInput.value = '';
      if (refs.customModelInput) refs.customModelInput.value = '';
      syncModelUi();
      updateKeyHint();
      log('已切换到 ' + providerMeta().label + '：填这家的 Key 再点“保存设置”', 'info');
    });
  }

  if (refs.keyLink) {
    refs.keyLink.addEventListener('click', (event) => {
      event.preventDefault();
      const url = refs.keyLink.getAttribute('data-url') || '';
      if (url) window.location.href = url; // 主进程 will-navigate 拦下来丢给系统浏览器
    });
  }

  refs.modelSelect.addEventListener('change', () => {
    const value = refs.modelSelect.value;
    if (refs.customModelWrap) refs.customModelWrap.hidden = value !== 'custom';
    if (value !== 'custom') {
      setStoredValue(KEY_MODEL, value);
      updateKeyHint();
      return;
    }
    const fallback = providerMeta().defaultModel || '';
    if (refs.customModelInput && fallback) {
      refs.customModelInput.placeholder = '留空则用 ' + fallback;
    }
  });

  document.addEventListener('focusin', handleQuickEditorFocus, true);
  document.addEventListener('click', handlePageClick, true);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && refs.quickEditor && !refs.quickEditor.hidden) {
      hideQuickEditor();
      return;
    }
    if (event.key === 'Escape' && state.picking) {
      state.picking = false;
      updateControls();
      setBadge('待机', 'idle');
      log('已退出手动点选', 'info');
      return;
    }
    // 唯一快捷键只控制自动刷课，不会在作业页误启动自动答题。
    if (event.altKey && event.shiftKey && event.code === 'KeyH') {
      event.preventDefault();
      if (ap.on || sr.on || pageKind() !== 'exam' || readCfg().blockExam === false) {
        toggleShortcutRunner();
      }
      if (refs.panel.hidden) openPanel();
      return;
    }
  }, true);

  document.addEventListener('visibilitychange', () => {
    host.style.display = document.visibilityState === 'hidden' ? 'none' : '';
  });

  // 调试/自动化入口（浏览器控制台可用）
  window.__DS_HW__ = {
    version: VERSION,
    state,
    scan: scanPage,
    start: startRun,
    stop: stopRun,
    workRun: apStart,
    workStop: apStop,
    ask: onAskDsH,
    studyRun: studyStart,
    studyStop,
    ui: {
      setTab: setPanelTab,
      renderWorkInfo,
      refreshWorkInformation,
      panelState: () => ({
        activeTab: state.activeTab,
        tabScroll: { ...state.tabScroll },
        scrollTop: refs.body ? refs.body.scrollTop : 0,
        scrollHeight: refs.body ? refs.body.scrollHeight : 0,
        clientHeight: refs.body ? refs.body.clientHeight : 0,
      }),
    },
    cfg: readCfg,
    saveCfg,
    pageKind,
    applyQuestion,
    planByScore,
    diag: () => diagLines().join('\n'),
  };

  /* ============================================================================
   * 复制 / 粘贴兜底
   * 学习通不少页面在 document/window 上装了 keydown 拦截器，把 Ctrl+C/V 直接
   * preventDefault 掉，还给题目容器写了 user-select:none。这里做三件事：
   *   1) 只对文本容器解锁选择（刻意不动 div/li，免得把拖拽题搞坏）；
   *   2) 捕获阶段盯着 Ctrl+C/V/X/A：一旦发现被页面拦掉，就交给主进程的原生
   *      编辑命令补上（preload 会把 DOM 事件转成 ipcMain）；
   *   3) 面板自己的日志、预览、输入框一律可选中可粘贴。
   * ========================================================================== */
  function deepActiveElement() {
    let el = document.activeElement;
    while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
    return el;
  }

  function isTextEditable(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.isContentEditable) return true;
    const tag = String(el.tagName || '').toLowerCase();
    if (tag === 'textarea') return true;
    if (tag === 'input') {
      const type = String(el.type || 'text').toLowerCase();
      return ['text', 'search', 'url', 'tel', 'email', 'password', 'number', 'date',
        'datetime-local', 'month', 'week', 'time'].indexOf(type) !== -1;
    }
    return false;
  }

  function currentSelectionText() {
    try {
      const el = deepActiveElement();
      if (isTextEditable(el) && typeof el.selectionStart === 'number' && typeof el.selectionEnd === 'number') {
        const start = Math.min(el.selectionStart, el.selectionEnd);
        const end = Math.max(el.selectionStart, el.selectionEnd);
        if (end > start) return String(el.value || '').slice(start, end);
      }
      return String(window.getSelection ? window.getSelection().toString() : '');
    } catch (_error) {
      return '';
    }
  }

  // 走 preload -> ipcMain -> webContents.paste()/copy()，
  // 这是 Chromium 自己的编辑命令，页面上的拦截器碰不到。
  function nativeEditCommand(command) {
    try {
      document.dispatchEvent(new CustomEvent('dsh-study-edit', { detail: { command: String(command) } }));
      return true;
    } catch (_error) {
      return false;
    }
  }

  function panelHostElement() {
    try {
      const root = refs.panel && refs.panel.getRootNode ? refs.panel.getRootNode() : null;
      return root && root.host ? root.host : null;
    } catch (_error) {
      return null;
    }
  }

  function installSelectionUnlock() {
    if (document.getElementById('dsh-study-selection-unlock')) return;
    const style = document.createElement('style');
    style.id = 'dsh-study-selection-unlock';
    style.textContent = [
      // 桌面客户端里关掉 UIA 之外的选区限制：文本容器可以选中
      'body p, body span, body td, body th, body h1, body h2, body h3, body h4, body h5, body h6,',
      'body pre, body code, body blockquote, body label, body a, body figcaption, body dt, body dd,',
      '.questionLi, .questionLi *, .Zy_TItle, .mark_item, .TiMu, .Cy_TItle, .richText, .richText *',
      '{ -webkit-user-select: text !important; user-select: text !important; }',
      'input, textarea, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]',
      '{ -webkit-user-select: text !important; user-select: text !important; cursor: text; }',
      // 拖拽题的可拖元素必须保持不可选中，否则一拖就变成拉选区
      '[draggable="true"], .ui-draggable, .drag-item, .dragable, .option-drag',
      '{ -webkit-user-select: none !important; user-select: none !important; }'
    ].join('\n');
    (document.head || document.documentElement).appendChild(style);
  }

  function unlockPanelSelection() {
    try {
      const root = refs.panel && refs.panel.getRootNode ? refs.panel.getRootNode() : null;
      if (!root || !root.host) return;
      if (root.querySelector && root.querySelector('#dsh-select-style')) return;
      const style = document.createElement('style');
      style.id = 'dsh-select-style';
      style.textContent = [
        '#logList, #logList *, #previewList, #previewList *, #quickEditorText,',
        '.logs, .logs *, .preview, .preview *, .hint, .statebox, .muted, textarea, input, .select',
        '{ -webkit-user-select: text !important; user-select: text !important; }',
        '.btn, button, summary { -webkit-user-select: none !important; user-select: none !important; }'
      ].join('\n');
      root.appendChild(style);
    } catch (_error) {
      // 面板结构变了也不该影响主流程
    }
  }

  function installClipboardGuard() {
    const host = panelHostElement();

    document.addEventListener('keydown', (event) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const key = String(event.key || '').toLowerCase();
      if (key !== 'c' && key !== 'v' && key !== 'x' && key !== 'a') return;
      if (host && (event.target === host || (host.contains && host.contains(event.target)))) return;
      // 等这一轮事件派发彻底结束再看 defaultPrevented，
      // 无论页面的监听器注册得多晚都跑不出这个窗口。
      setTimeout(() => {
        try {
          if (!event.defaultPrevented) return; // 没被拦，浏览器已经处理过了
          if (key === 'v') {
            if (!isTextEditable(deepActiveElement())) return;
            nativeEditCommand('paste');
            return;
          }
          if (key === 'c') {
            if (!currentSelectionText()) return;
            nativeEditCommand('copy');
            return;
          }
          if (key === 'x') {
            if (!isTextEditable(deepActiveElement())) return;
            nativeEditCommand('cut');
            return;
          }
          if (key === 'a' && isTextEditable(deepActiveElement())) nativeEditCommand('selectAll');
        } catch (_error) {
          // 兜底失败也不能影响页面
        }
      }, 0);
    }, true);

    // 页面在 copy 事件里写空数据时，把真实选中的文字塞回去
    document.addEventListener('copy', (event) => {
      try {
        if (event.defaultPrevented) return;
        const text = currentSelectionText();
        if (!text || !event.clipboardData) return;
        if (!event.clipboardData.getData('text/plain')) {
          event.clipboardData.setData('text/plain', text);
        }
      } catch (_error) {
        // ignore
      }
    }, true);

    // 下手就把 user-select:none 的容器解开，鼠标一拖就能选
    document.addEventListener('mousedown', (event) => {
      try {
        const target = event.target;
        if (!target || !target.closest) return;
        if (host && (target === host || host.contains(target))) return;
        const blocked = target.closest('[unselectable="on"], [style*="user-select: none"], [style*="user-select:none"]');
        if (blocked && blocked.style) {
          blocked.style.setProperty('-webkit-user-select', 'text', 'important');
          blocked.style.setProperty('user-select', 'text', 'important');
        }
      } catch (_error) {
        // ignore
      }
    }, true);
  }

  syncScoreUi();
  syncModelUi();
  syncExamGuardUi();
  apRender();
  syncStudyRunUi();
  {
    const storedUrl = String(getStoredValue(KEY_API_URL, '') || '').trim();
    if (storedUrl) refs.apiUrlInput.value = storedUrl;
  }
  updateKeyHint();
  // 顶层 frame 已由 edit-support.js（all_frames:true）接管选中与剪贴板，
  // 这里只在它缺席时兜底，避免同一份逻辑注册两遍。
  if (!window.__DSH_EDIT_SUPPORT__) {
    installSelectionUnlock();
    installClipboardGuard();
  }
  unlockPanelSelection();
  updateControls();
  updateStats();
  loadUndoneTasks().catch(() => {});

  // 统一入口状态：小圆点常驻反映当前任务点能否推进，面板打开时同步明细
  refreshPageState();
  setInterval(refreshPageState, 3000);

  const kind = pageKind();
  if (kind === 'homework') {
    closePanel();
    setBadge('作业待处理', 'idle');
    if (refs.launcherTitle) refs.launcherTitle.textContent = '作业页待处理';
    log('作业页已就绪：点击常驻入口后选择自动答题；Alt+Shift+H 只控制自动刷课。', 'info');
    if (readCfg().autoScan) {
      const list = scanPage();
      if (list.length) log(`已自动识别 ${list.length} 道题`, 'ok');
    }
  } else if (kind === 'exam') {
    if (readCfg().blockExam === false) {
      openPanel();
      setBadge('考试页 · 已开启', 'working');
      refs.notice.classList.remove('warn');
      refs.notice.textContent = '考试页已放行：可在“自动答题”工作区手动启动；提交和交卷仍不会被自动点击。';
      log('考试页已放行，助手等待手动开始。', 'warn');
    } else {
      closePanel();
      setBadge('考试页 · 已阻止', 'error');
      log('这里是考试 / 监考 / 在线测试页，已按默认设置阻止。', 'error');
      refs.notice.classList.add('warn');
      refs.notice.textContent = '考试 / 监考 / 在线测试已阻止。打开助手面板可手动改为「已开启」。';
    }
  } else {
    closePanel();
    setBadge('待机', 'idle');
    log('学习通助手已就绪（右下角入口）。课程页会显示任务点门禁状态。', 'info');
  }

  // v7.1.1 一次性迁移：旧版升级后不自动启动。只有用户点过模块后，
  // 后续跳页 / 刷新才恢复该模块。
  maybeOpenWorkTab();
  setInterval(maybeOpenWorkTab, 2000);

  migrateLayoutStateOnce()
    .then(async () => {
      await loadStudyCfg();
      const sessionMode = await getRunnerSessionMode();
      const examBlocked = pageKind() === 'exam' && readCfg().blockExam !== false;
      if (examBlocked) await setRunnerSessionMode('');
      if (sessionMode === 'study' && !examBlocked) {
        state.studyCfg = Object.assign({}, state.studyCfg, { enabled: true });
        resumeStudyRunner();
      } else if (sessionMode === 'work' && !examBlocked) {
        apStart(false);
      } else {
        if (state.studyCfg.enabled) await saveStudyCfg({ enabled: false });
        storageSet({ [WORK_ACTIVE_KEY]: false, [AP_ACTIVE_KEY]: false }).catch(() => {});
      }
    })
    .catch(() => {});
})();
