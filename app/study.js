/**
 * study.js —— 学习通助手自研学习引擎
 *
 * 覆盖页面：
 *   · /knowledge/cards              任务点页：扫描任务点、判断类型与完成状态、自动调度
 *   · /ananas/modules/video/*       视频：倍速 / 静音 / 音量 / 防暂停 / 防挂机
 *   · /ananas/modules/audio/*       音频：同上
 *   · /ananas/modules/doc/*         文档：自动滚动 + 停留计时
 *   · /mycourse/studentstudy        学习框架：自动下一节
 *   · 视频内嵌题 / 课程任务点题      AI 作答、精确匹配、错误重试
 *
 * 与 hub.js 的分工：hub.js 负责「读」页面（采集作业/任务/考试），study.js 负责「动」页面（刷课）。
 */

(function () {
  'use strict';
  if (window.__CX_STUDY_LOADED__) return;
  window.__CX_STUDY_LOADED__ = true;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clean = (value) => {
    const s = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
    // 超星用 font-cxsecret 把题干/选项的字形打乱（码位保留、字形替换），
    // 这里按 font-decode.js 内置的逆映射还原成真字，否则模型只会看到一堆生僻字。
    return (typeof window.__xsDecode === 'function') ? window.__xsDecode(s) : s;
  };
  const log = (...a) => console.log('%c[学习]', 'color:#16a34a', ...a);
  const CFG_KEY = 'study_cfg_v2';

  const DEFAULT_CFG = {
    rate: 1.5,          // 视频倍速 1~16
    volume: 0,          // 音量 0~1
    muted: true,        // 静音
    mode: 'job',        // job=智能模式（找未完成任务点） / next=完成后跳下一节 / manual=完成后暂停
    jumpMode: 'smart',  // smart=智能跳转 / random=随机章节 / sequential=顺序章节
    videoQuizMode: 'ai', // ai=答案接口 / random=随机选项 / off=不答题
    restudy: false,     // 复习模式：已完成的也学
    forceLearn: false,  // 强制学习：非任务点也学
    restartAfterDone: false, // 全部完成后从第一节重新学习
    goFirstTask: true,  // 自动定位首个未完成任务点
    customEditor: true, // 页面编辑框的自定义编辑浮层
    faceNotify: true,   // 人脸识别时暂停并通知
    autoPlay: true,     // 自动播放视频/音频
    docAuto: true,      // PPT/书籍自动翻页与滚动
    chapterQuiz: true,  // 章节任务题自动作答
    linkAuto: true,     // 链接任务自动打开
    taskWaitMs: 'auto', // 任务加载等待：auto 或固定毫秒
    autoNext: true,     // 完成后自动下一节
    keepAlive: true,    // 反挂机：定时模拟交互
    autoSubmitTask: true, // 只用于 /ananas/modules/work 课程任务点
    enabled: false,     // 刷课独立开关：由面板「自动刷课」或唯一快捷键启停
  };

  let CFG = { ...DEFAULT_CFG };
  let loaded = false;

  function getRunnerSessionMode() {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: 'runner-session-get' }, (result) => {
          const error = chrome.runtime.lastError;
          if (error) {
            resolve(null);
            return;
          }
          resolve(result && result.mode === 'study' ? 'study' : '');
        });
      } catch (_e) {
        resolve(null);
      }
    });
  }

  // ---------- 配置 ----------
  function loadCfg() {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get([CFG_KEY], (r) => {
          if (chrome.runtime.lastError) { resolve(CFG); return; }
          const saved = (r && r[CFG_KEY]) || {};
          CFG = { ...DEFAULT_CFG, ...saved };
          loaded = true;
          resolve(CFG);
        });
      } catch (_e) { resolve(CFG); }
    });
  }

  function saveCfg(patch) {
    CFG = { ...CFG, ...patch };
    try {
      chrome.storage.local.set({ [CFG_KEY]: CFG }, () => void chrome.runtime.lastError);
    } catch (_e) { /* ignore */ }
    return CFG;
  }

  function resolvedTaskWaitMs(cards) {
    const raw = CFG.taskWaitMs;
    if (raw && raw !== 'auto') return Math.max(1000, Math.min(120000, Number(raw) || 5000));
    const count = Array.isArray(cards) ? cards.length : 0;
    return Math.max(5000, Math.min(30000, 4500 + count * 1200));
  }

  function isVisible(el) {
    if (!el || !el.getClientRects || !el.getClientRects().length) return false;
    try {
      const style = getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity || 1) > 0.01;
    } catch (_e) {
      return true;
    }
  }

  const SELECTOR_FALLBACKS = Object.freeze({
    questionContainers: '.questionLi, .TiMu, .queBox, .question-item, .questionItem, .question_box, [data-questionid], [data-question-id]',
    optionNodes: '.answerBg, .answerBg_dx, [qid][role="radio"], [qid][role="checkbox"]',
    taskCards: '.ans-attach-ct',
    chapterItems: '.chapter_item, .catalog_item',
    nextButtons: '#prevNextFocusNext, .prev_next.next, .nextChapter, #next, .next_btn',
    media: 'video, audio',
  });

  function selectorCss(key) {
    try {
      const configured = typeof window.__CX_SELECTORS__ === 'function'
        ? window.__CX_SELECTORS__(key)
        : '';
      return configured || SELECTOR_FALLBACKS[key] || '';
    } catch (_e) {
      return SELECTOR_FALLBACKS[key] || '';
    }
  }

  function queryAllCx(root, key) {
    const scope = root && typeof root.querySelectorAll === 'function' ? root : document;
    const selector = selectorCss(key);
    try {
      return selector ? Array.from(scope.querySelectorAll(selector)) : [];
    } catch (_e) {
      try {
        return Array.from(scope.querySelectorAll(SELECTOR_FALLBACKS[key] || ''));
      } catch (_fallbackError) {
        return [];
      }
    }
  }

  function queryFirstCx(root, key) {
    const scope = root && typeof root.querySelector === 'function' ? root : document;
    const selector = selectorCss(key);
    try {
      return selector ? scope.querySelector(selector) : null;
    } catch (_e) {
      try {
        return scope.querySelector(SELECTOR_FALLBACKS[key] || '');
      } catch (_fallbackError) {
        return null;
      }
    }
  }

  function queryFirstFromList(root, selectors) {
    const scope = root && typeof root.querySelector === 'function' ? root : document;
    for (const selector of selectors) {
      if (!selector) continue;
      try {
        const hit = scope.querySelector(selector);
        if (hit) return hit;
      } catch (_e) { /* one stale selector must not stop the rest */ }
    }
    return null;
  }

  let faceHold = false;
  let faceNotifiedAt = 0;
  let faceClearSince = 0;
  let faceHitCount = 0;
  const FACE_RE = /人脸识别|人脸验证|人脸采集|请进行人脸|请完成人脸|活体检测|开启摄像头|打开摄像头/;

  function detectFaceChallenge() {
    // 只在真实弹层或摄像头任务区判断，避免页面普通说明文字误触发“暂停”。
    const surfaces = document.querySelectorAll([
      '[role="dialog"]', '.layui-layer', '.swal2-popup', '.x-dialog', '.modal',
      '.popup', '.maskDiv', '.face-dialog', '.face-verify', '.camera-box',
      '[class*="face-dialog" i]', '[class*="face-verify" i]', '[id*="face-dialog" i]',
    ].join(','));
    for (const node of surfaces) {
      if (!node || node.closest('#ds-study-assistant-host') || !isVisible(node)) continue;
      const text = clean(node.innerText || node.getAttribute('aria-label') || '');
      const hasCamera = !!node.querySelector('video, canvas, [class*="camera" i], input[type="file"][accept*="image"]');
      if (text.length <= 1200 && FACE_RE.test(text) && (hasCamera || /dialog|layer|popup|modal|mask|face|camera/i.test(String(node.className || '') + node.id))) {
        return node;
      }
    }
    return null;
  }

  function checkFaceChallenge() {
    const hit = detectFaceChallenge();
    if (hit) {
      faceHitCount += 1;
      faceClearSince = 0;
      if (!faceHold && faceHitCount >= 2) {
        faceHold = true;
        const media = pickMedia();
        if (media && !media.paused) media.pause();
        setDomMark(pageKind(), { faceHold: true });
      }
      if (faceHold && CFG.enabled && CFG.faceNotify !== false && Date.now() - faceNotifiedAt > 10 * 60 * 1000) {
        faceNotifiedAt = Date.now();
        const text = clean(hit.innerText || '').slice(0, 180) || '当前页面需要完成人脸识别';
        try {
          chrome.runtime.sendMessage({
            type: 'study-face-detected',
            payload: { url: location.href, text },
          }, () => void chrome.runtime.lastError);
        } catch (_e) { /* ignore */ }
        log('检测到人脸识别，已暂停并通知');
      }
      return true;
    }
    faceHitCount = 0;
    if (faceHold) {
      if (!faceClearSince) faceClearSince = Date.now();
      if (Date.now() - faceClearSince > 2500) {
        faceHold = false;
        faceClearSince = 0;
        setDomMark(pageKind(), { faceHold: false });
        log('人脸识别提示已消失，自动流程恢复');
        const media = pickMedia();
        if (media) applyMediaCfg(media, true);
      }
    }
    return faceHold;
  }

  setInterval(() => {
    if (CFG.enabled) checkFaceChallenge();
  }, 2500);

  // ---------- 页面类型 ----------
  function pageKind() {
    const u = location.href;
    if (/\/ananas\/modules\/video\//.test(u)) return 'mod-video';
    if (/\/ananas\/modules\/audio\//.test(u)) return 'mod-audio';
    if (/\/ananas\/modules\/(?:doc|pdf|timereader)\//.test(u)) return 'mod-doc';
    if (/\/ananas\/modules\/ppt\//.test(u)) return 'mod-ppt';
    if (/\/ananas\/modules\/book\//.test(u)) return 'mod-book';
    if (/\/ananas\/modules\/hyperlink\//.test(u)) return 'mod-link';
    if (/\/ananas\/modules\/work\//.test(u)) return 'mod-work';
    if (/\/mooc-ans\/work\/(?:selectWorkQuestion|selectWork|doHomeWork|doWork|look|view)/i.test(u)) return 'mod-work';
    if (/\/knowledge\/cards/.test(u)) return 'cards';
    // 大版本课程壳页（mooc2-ans/mycourse/stu）与目录帧（mooc2-ans/mycourse/studentcourse）
    if (/\/mooc2-ans\/mycourse\/studentcourse/.test(u)) return 'catalog';
    if (/\/mycourse\/studentcourse/.test(u)) return 'catalog';
    if (/\/mooc2-ans\/mycourse\/stu(\?|$|\/)/.test(u)) return 'stu-shell';
    if (/\/mycourse\/studentstudy/.test(u)) return 'study-shell';
    if (/\/ananas\/modules\/flash\//.test(u)) return 'mod-flash';
    return 'other';
  }

  // ============================================================
  // 1. 任务点页：扫描 + 调度
  // ============================================================
  const MOD_LABEL = {
    video: '视频', audio: '音频', doc: '文档', work: '作业/测验',
    book: '图书', flash: '动画', insertvideo: '视频', insertdoc: '文档',
    insertaudio: '音频', insertbook: '图书', insertflash: '动画',
    ppt: 'PPT', pdf: 'PDF', hyperlink: '链接', timereader: '计时阅读',
  };

  function parseAttachData(ifr) {
    const raw = ifr.getAttribute('data') || '';
    if (!raw) return {};
    try { return JSON.parse(raw.replace(/&quot;/g, '"')); } catch (_e) { return {}; }
  }

  function scanCards() {
    const list = [];
    queryAllCx(document, 'taskCards').forEach((ct, i) => {
      const ifr = ct.querySelector('iframe');
      if (!ifr) return;
      const src = ifr.getAttribute('src') || ifr.src || '';
      const m = src.match(/\/ananas\/modules\/([a-z]+)\//i);
      const mod = m ? m[1].toLowerCase() : '';
      const icon = ct.querySelector('.ans-job-icon');
      const aria = (icon && icon.getAttribute('aria-label')) || '';
      const cls = (icon && icon.className) || '';
      const finished = /已完成|jobFinish|icon_Completed/.test(aria + ' ' + cls);
      const data = parseAttachData(ifr);
      const jobid = ifr.getAttribute('jobid') || data.jobid || data._jobid || '';
      const isJob = data.job !== false && data.job !== 'false' && data.job !== 0 && data.job !== '0';
      list.push({
        index: i,
        mod,
        label: MOD_LABEL[mod] || mod || '未知',
        jobid,
        title: data.title || '',
        finished,
        isJob,
        src,
      });
    });
    return list;
  }

  function reportCards(cards) {
    try {
      chrome.runtime.sendMessage({ type: 'study-report', payload: { page: 'cards', url: location.href, cards } }, () => void chrome.runtime.lastError);
    } catch (_e) { /* ignore */ }
  }

  let cardsTimer = 0;
  let cardsLastSignature = '';
  let cardsAdvanceAt = 0;
  let cardsFinishedAt = 0;

  function refreshCards() {
    const cards = scanCards();
    const signature = cards.map((c) => `${c.mod}:${c.jobid}:${c.finished}`).join('|');
    if (signature !== cardsLastSignature) {
      cardsLastSignature = signature;
      log('任务点更新：', cards.map((c) => `${c.label}${c.finished ? '✓' : '✗'}`).join(' '));
      reportCards(cards);
      setDomMark('cards', { cards: cards.length, undone: cards.filter((c) => !c.finished).length });
    }
    if (!CFG.enabled) return cards;
    if ((CFG.jumpMode === 'smart' || CFG.mode === 'job') && CFG.goFirstTask !== false
      && !faceHold && !manualNavigationActive()) {
      const firstUndone = cards.find((c) => !c.finished && (CFG.forceLearn || c.isJob !== false));
      const ct = firstUndone ? queryAllCx(document, 'taskCards')[firstUndone.index] : null;
      if (ct && ct.scrollIntoView && !document.documentElement.hasAttribute('data-cx-study-auto-scrolled')) {
        document.documentElement.setAttribute('data-cx-study-auto-scrolled', '1');
        ct.scrollIntoView({ block: 'center', behavior: 'smooth' });
        const frame = ct.querySelector('iframe');
        if (frame) setTimeout(() => { try { frame.focus(); } catch (_e) { /* ignore */ } }, 650);
      }
    }
    const required = cards.filter((c) => CFG.forceLearn || c.isJob !== false);
    if (required.length && required.every((c) => c.finished) && !cardsFinishedAt) {
      cardsFinishedAt = Date.now();
    }
    if (!required.every((c) => c.finished)) cardsFinishedAt = 0;
    const settleMs = resolvedTaskWaitMs(required);
    if (CFG.autoNext && required.length && required.every((c) => c.finished)
      && cardsFinishedAt && Date.now() - cardsFinishedAt >= settleMs
      && Date.now() - cardsAdvanceAt > Math.max(5000, settleMs)) {
      cardsAdvanceAt = Date.now();
      try {
        chrome.runtime.sendMessage({ type: 'study-cards-done', payload: { cards, url: location.href } }, () => void chrome.runtime.lastError);
      } catch (_e) { /* ignore */ }
    }
    return cards;
  }

  function startCardsEngine() {
    if (cardsTimer) return;
    refreshCards();
    cardsTimer = setInterval(refreshCards, 3500);
  }

  /** 点「下一节」：先逐项核验，任何任务点未完成就拒绝推进 */
  function allDone(cards) {
    return cards.every((c) => c.finished);
  }

  function gotoNextChapter({ force = false } = {}) {
    if (!force) {
      const cards = scanCards();
      const undone = cards.filter((c) => !c.finished);
      if (undone.length) {
        log('拒绝推进：还有', undone.length, '个任务点未完成 →', undone.map((c) => `${c.label}「${c.title || c.jobid}」`).join('、'));
        try {
          chrome.runtime.sendMessage(
            { type: 'study-report', payload: { page: 'blocked', url: location.href, cards, reason: '任务点未完成' } },
            () => void chrome.runtime.lastError,
          );
        } catch (_e) { /* ignore */ }
        return { ok: false, reason: `${undone.length} 个任务点未完成`, undone: undone.map((c) => c.label) };
      }
    }
    const nextButton = queryFirstFromList(document, [
      selectorCss('nextButtons'),
      'a[onclick*="next"]',
      'span[onclick*="next"]',
    ]);
    if (nextButton && nextButton.offsetParent) {
      nextButton.click();
      log('点击下一节');
      return { ok: true, via: 'nextButtons' };
    }
    return { ok: false, reason: '没找到下一节按钮' };
  }

  // ============================================================
  // 2. 视频 / 音频：倍速、音量、防暂停、防挂机
  // ============================================================
  let mediaTimer = 0;
  let lastPauseAt = 0;
  let mediaObserver = null;
  let playbackNoticeAt = 0;
  let manualPauseHold = false;
  let lastManualMediaActionAt = 0;
  let lastMediaNode = null;
  let lastMediaSource = '';
  let manualNavigationHoldUntil = 0;
  let navigationIntentBound = false;
  const playbackRetryTimers = new WeakMap();
  const MANUAL_NAV_HOLD_MS = 45000;
  const MANUAL_MEDIA_INTENT_MS = 1800;
  const playbackState = {
    reason: '',
    attempts: 0,
    recovering: false,
    lastError: '',
    lastEventAt: 0,
    lastProgressAt: 0,
  };

  function pickMedia() {
    const media = queryAllCx(document, 'media');
    return media.find((node) => node && node.isConnected && isVisible(node))
      || media.find((node) => node && node.isConnected)
      || null;
  }

  function eventPath(event) {
    try {
      return typeof event.composedPath === 'function' ? event.composedPath() : [];
    } catch (_e) {
      return [];
    }
  }

  function isMediaIntent(event) {
    if (!event) return false;
    const media = pickMedia();
    if (!media) return false;
    const path = eventPath(event);
    if (path.includes(media)) return true;
    const target = event.target;
    if (!target || target.nodeType !== 1) return false;
    const control = target.closest([
      '.vjs-play-control', '.vjs-big-play-button', '.prism-play-btn', '.prism-big-play-btn',
      '.xgplayer-play', '.xgplayer-start', '.xgplayer-playback-rate',
      '.video-play', '.video-pause', '.play-btn', '.pause-btn',
      '[aria-label*="播放"]', '[aria-label*="暂停"]', '[title*="播放"]', '[title*="暂停"]',
    ].join(','));
    return Boolean(control && (control.closest('video,audio') || path.includes(media)));
  }

  function isManualNavigationIntent(event) {
    if (!event || (event.isTrusted === false)) return false;
    const path = eventPath(event);
    return path.some((node) => {
      if (!node || node.nodeType !== 1) return false;
      try {
        return node.matches([
          selectorCss('chapterItems'),
          selectorCss('nextButtons'),
          '.catalog_name a', '.clicktitle',
          'a[onclick*="next"]', 'span[onclick*="next"]',
        ].filter(Boolean).join(','));
      } catch (_e) {
        return false;
      }
    });
  }

  function manualNavigationActive() {
    return Date.now() < manualNavigationHoldUntil;
  }

  function bindManualNavigationPriority() {
    if (navigationIntentBound) return;
    navigationIntentBound = true;
    document.addEventListener('pointerdown', (event) => {
      if (!isManualNavigationIntent(event)) return;
      manualNavigationHoldUntil = Date.now() + MANUAL_NAV_HOLD_MS;
      playbackState.reason = '检测到你正在手动切换章节，自动跳转已暂时让行';
      setDomMark(pageKind(), { manualNavigationHold: true });
      try {
        chrome.runtime.sendMessage({
          type: 'study-manual-navigation',
          payload: { url: location.href, at: Date.now() },
        }, () => void chrome.runtime.lastError);
      } catch (_e) { /* background 短暂重启不影响手动切换 */ }
      log('检测到手动切换章节，45 秒内不自动抢跳');
    }, true);
  }

  function reportPlayback(phase, extra) {
    const now = Date.now();
    if (now - playbackNoticeAt < 1500) return;
    playbackNoticeAt = now;
    playbackState.lastEventAt = now;
    const payload = {
      phase,
      reason: playbackState.reason,
      attempts: playbackState.attempts,
      error: playbackState.lastError,
      recovered: phase === 'recovered',
      url: location.href,
      ...(extra || {}),
    };
    try {
      chrome.runtime.sendMessage({ type: 'study-playback-status', payload }, () => void chrome.runtime.lastError);
    } catch (_e) { /* ignore */ }
  }

  function schedulePlaybackRetry(el, reason, delay) {
    if (!CFG.enabled || CFG.autoPlay === false || faceHold || manualPauseHold || !el || el.ended) return;
    const wait = Math.max(1800, Math.min(9000, Number(delay) || 2400));
    const previous = playbackRetryTimers.get(el);
    if (previous) clearTimeout(previous);
    const timer = setTimeout(() => {
      if (playbackRetryTimers.get(el) === timer) playbackRetryTimers.delete(el);
      if (!CFG.enabled || CFG.autoPlay === false || faceHold || !el.isConnected || el.ended) return;
      if (manualPauseHold) return;
      if (el.paused) applyMediaCfg(el, true, reason || '定时恢复');
    }, wait);
    playbackRetryTimers.set(el, timer);
  }

  function applyMediaCfg(el, forcePlay, reason) {
    if (!el) return;
    try {
      const source = String(el.currentSrc || el.getAttribute('src') || '');
      if (el !== lastMediaNode || source !== lastMediaSource) {
        manualPauseHold = false;
        lastMediaNode = el;
        lastMediaSource = source;
      }
      const rate = Math.max(1, Math.min(16, Number(CFG.rate) || 1));
      if (Math.abs((el.playbackRate || 1) - rate) > 0.01) el.playbackRate = rate;
      if (el.muted !== !!CFG.muted) el.muted = !!CFG.muted;
      const vol = Math.max(0, Math.min(1, Number(CFG.volume)));
      if (Math.abs((el.volume || 1) - vol) > 0.02) el.volume = vol;
      const shouldPlay = CFG.enabled && CFG.autoPlay !== false && !faceHold
        && !manualPauseHold && (forcePlay == null || !!forcePlay);
      if (!CFG.enabled && !el.paused && forcePlay == null) el.pause();
      if (shouldPlay && el.paused && !el.ended) {
        playbackState.reason = reason || playbackState.reason || '播放器被暂停';
        playbackState.recovering = true;
        playbackState.attempts += 1;
        const p = el.play();
        if (p && p.then) {
          p.then(() => {
            playbackState.recovering = false;
            playbackState.lastError = '';
            reportPlayback('recovered');
          }).catch((error) => {
            playbackState.lastError = String((error && error.message) || error || 'play() rejected');
            reportPlayback('blocked');
            schedulePlaybackRetry(el, playbackState.reason, 1200 + playbackState.attempts * 700);
          });
        }
      }
    } catch (error) {
      playbackState.lastError = String((error && error.message) || error);
      reportPlayback('error');
    }
  }

  /** 反挂机：定时触发一点点「活动」，让超星认为页面在前台 */
  function keepAliveTick() {
    if (!CFG.keepAlive) return;
    try {
      window.dispatchEvent(new Event('mousemove', { bubbles: true }));
      const el = document.scrollingElement || document.documentElement;
      if (document.body && el) {
        const y = (el.scrollTop || 0) + ((Date.now() % 2) ? 1 : -1);
        window.scrollTo(0, Math.max(0, y));
      }
    } catch (_e) { /* ignore */ }
  }

  function startMediaEngine() {
    if (mediaTimer) return;
    mediaTimer = setInterval(() => {
      checkFaceChallenge();
      const el = pickMedia();
      if (!el) return;
      applyMediaCfg(el);
      if (!el.paused) {
        if (Date.now() - lastPauseAt > 20000) keepAliveTick();
      }
    }, 1500);

    document.addEventListener('pointerdown', (ev) => {
      if (isMediaIntent(ev)) lastManualMediaActionAt = Date.now();
    }, true);
    document.addEventListener('keydown', (ev) => {
      const media = pickMedia();
      if (isMediaIntent(ev) || (media && document.activeElement === media
        && (ev.code === 'Space' || ev.code === 'KeyK'))) {
        lastManualMediaActionAt = Date.now();
      }
    }, true);

    document.addEventListener('pause', (ev) => {
      if (!CFG.enabled || CFG.autoPlay === false || faceHold) return;
      const el = ev.target;
      if (!el || (el.tagName !== 'VIDEO' && el.tagName !== 'AUDIO')) return;
      lastPauseAt = Date.now();
      if (el.ended) return;
      if (Date.now() - lastManualMediaActionAt <= MANUAL_MEDIA_INTENT_MS) {
        manualPauseHold = true;
        playbackState.reason = '你已手动暂停播放器';
        playbackState.recovering = false;
        setDomMark(pageKind(), { manualPauseHold: true });
        reportPlayback('user-paused');
        log('检测到你手动暂停，自动起播已让行');
        return;
      }
      playbackState.reason = '播放器触发了 pause（平台弹题、切换或页面重载）';
      reportPlayback('paused');
      schedulePlaybackRetry(el, playbackState.reason, 1200);
    }, true);

    ['stalled', 'suspend'].forEach((type) => {
      document.addEventListener(type, (ev) => {
        if (!CFG.enabled || CFG.autoPlay === false || faceHold) return;
        const el = ev.target;
        if (!el || (el.tagName !== 'VIDEO' && el.tagName !== 'AUDIO') || el.ended) return;
        playbackState.reason = type === 'stalled' ? '媒体加载暂缓或网络波动' : '播放器被浏览器挂起';
        reportPlayback(type);
        schedulePlaybackRetry(el, playbackState.reason, type === 'stalled' ? 2500 : 1000);
      }, true);
    });

    document.addEventListener('playing', (ev) => {
      const el = ev.target;
      if (!el || (el.tagName !== 'VIDEO' && el.tagName !== 'AUDIO')) return;
      manualPauseHold = false;
      playbackState.recovering = false;
      playbackState.attempts = 0;
      playbackState.lastError = '';
      playbackState.lastProgressAt = Date.now();
      reportPlayback('recovered');
    }, true);

    document.addEventListener('timeupdate', (ev) => {
      const el = ev.target;
      if (!el || (el.tagName !== 'VIDEO' && el.tagName !== 'AUDIO')) return;
      playbackState.lastProgressAt = Date.now();
    }, true);

    document.addEventListener('ended', (ev) => {
      const el = ev.target;
      if (!el || (el.tagName !== 'VIDEO' && el.tagName !== 'AUDIO')) return;
      playbackState.reason = '当前媒体已播放结束';
      playbackState.recovering = false;
      reportPlayback('ended');
      log('媒体播放结束');
      try {
        chrome.runtime.sendMessage({ type: 'study-media-ended', payload: { url: location.href } }, () => void chrome.runtime.lastError);
      } catch (_e) { /* ignore */ }
    }, true);

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') schedulePlaybackRetry(pickMedia(), '页面恢复可见', 250);
    }, true);
    window.addEventListener('pageshow', () => schedulePlaybackRetry(pickMedia(), '页面恢复', 300), true);
    window.addEventListener('focus', () => schedulePlaybackRetry(pickMedia(), '页面恢复焦点', 300), true);

    if (!mediaObserver && document.documentElement) {
      mediaObserver = new MutationObserver(() => {
        const el = pickMedia();
        if (el && CFG.enabled && el.paused && !manualPauseHold) {
          schedulePlaybackRetry(el, '检测到新的播放器', 400);
        }
      });
      mediaObserver.observe(document.documentElement, { childList: true, subtree: true });
    }
  }

  // ============================================================
  // 2.1 AI 答题：视频内嵌题 + 课程任务点题
  // ============================================================
  function runtimeRequest(message, timeoutMs = 180000) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(() => finish({ ok: false, error: '答题桥接超时' }), timeoutMs);
      try {
        chrome.runtime.sendMessage(message, (response) => {
          const error = chrome.runtime.lastError;
          if (error) finish({ ok: false, error: error.message || '扩展后台无响应' });
          else finish(response || { ok: false, error: '答题桥接无响应' });
        });
      } catch (error) {
        finish({ ok: false, error: String((error && error.message) || error) });
      }
    });
  }

  function letterAt(index) {
    return String.fromCharCode(65 + Math.max(0, Math.min(25, index)));
  }

  function answerValue(response) {
    if (!response || response.ok === false) return '';
    let value = response.answer;
    if (value && typeof value === 'object') {
      value = value.answer != null ? value.answer : value.text;
    }
    if (Array.isArray(value)) value = value.join('#');
    return clean(value);
  }

  // 主进程直连答题：不依赖 MV3 service worker（扩展后台常不启动）。
  // 走 preload 桥（dsh-study-cx action=answer -> ipcRenderer.invoke('cx-answer')）。
  function askViaCx(payload) {
    return new Promise((resolve) => {
      let doc = document;
      try { if (window.top && window.top.document) doc = window.top.document; } catch (_e) { doc = document; }
      const reqId = 'ans-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
      let done = false;
      const finish = (data) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { doc.removeEventListener('dsh-study-cx-result', onResult); } catch (_e) {}
        resolve(data || null);
      };
      const onResult = (event) => {
        let parsed = null;
        try { parsed = JSON.parse(String((event && event.detail) || '')); } catch (_e) { parsed = null; }
        if (!parsed || parsed.reqId !== reqId) return;
        finish(parsed.result || null);
      };
      const timer = setTimeout(() => finish(null), 20000);
      try { doc.addEventListener('dsh-study-cx-result', onResult); } catch (_e) { return finish(null); }
      try {
        doc.dispatchEvent(new CustomEvent('dsh-study-cx', { detail: JSON.stringify({ reqId: reqId, action: 'answer', payload: payload }) }));
      } catch (_e) { finish(null); }
    });
  }

  async function askQuestion(question, options, type) {
    const body = {
      question: String(question || '').slice(0, 8000),
      options: options.map((opt, index) => `${letterAt(index)}. ${clean(opt.text || opt)}`),
      type: type || 'single',
      material: clean(document.body ? document.body.innerText : '').slice(0, 3500),
      images: [],
    };
    let response = null;
    try {
      response = await runtimeRequest({ type: 'study-answer-question', payload: body }, 20000);
    } catch (_e) {
      response = null;
    }
    if (!response || !response.ok) {
      const fallback = await askViaCx(body);
      if (fallback && fallback.ok !== false && (fallback.answer != null || fallback.text != null)) response = fallback;
    }
    if (!response || !response.ok) {
      throw new Error((response && response.error) || '答题源没有返回答案');
    }
    return {
      raw: answerValue(response),
      confidence: Number((response.extra_data || {}).confidence || 0.9),
    };
  }

  function optionBody(value) {
    return clean(value).replace(/^\s*[A-H][.、．:：)\s]+/i, '').trim();
  }

  function pickOption(options, raw, avoid) {
    const answer = clean(raw);
    const upper = answer.toUpperCase();
    const avoidSet = avoid instanceof Set ? avoid : new Set();
    const candidates = [];

    const letterTokens = new Set((upper.match(/(?:^|[^A-Z])([A-H])(?=$|[^A-Z])/g) || [])
      .map((token) => (token.match(/[A-H]/) || [])[0])
      .filter(Boolean));
    if (/^[A-H]{1,8}$/.test(upper)) upper.split('').forEach((letter) => letterTokens.add(letter));
    letterTokens.forEach((letter) => {
      const index = letter.charCodeAt(0) - 65;
      if (options[index]) candidates.push(options[index]);
    });

    const answerBody = optionBody(answer);
    options.forEach((opt) => {
      const text = clean(opt.text);
      const body = optionBody(text).toLowerCase();
      const target = answerBody.toLowerCase();
      if (!body || !target || candidates.includes(opt)) return;
      if (body === target || body.includes(target) || target.includes(body)) candidates.push(opt);
    });

    if (!candidates.length && options.length === 2) {
      if (/正确|对|是|true|√/i.test(answer)) candidates.push(options[0]);
      if (/错误|错|否|false|×/i.test(answer)) candidates.push(options[1]);
    }

    const fresh = candidates.find((opt) => !avoidSet.has(opt.letter));
    if (fresh) return fresh;
    const untried = options.find((opt) => !avoidSet.has(opt.letter));
    return untried || candidates[0] || null;
  }

  function clickChoice(option) {
    if (!option) return false;
    try {
      if (option.node && option.node.click) option.node.click();
      if (option.input && !option.input.checked && option.input.click) option.input.click();
      if (option.input && !option.input.checked) {
        option.input.checked = true;
        option.input.dispatchEvent(new Event('input', { bubbles: true }));
        option.input.dispatchEvent(new Event('change', { bubbles: true }));
      }
      return true;
    } catch (_e) {
      return false;
    }
  }

  function pickOptions(options, raw) {
    const answer = clean(raw);
    const upper = answer.toUpperCase();
    const picked = [];
    const letters = new Set();
    const direct = upper.match(/^[A-H](?:\s*[#、,，;；/|｜]\s*[A-H])*$/);
    if (direct) {
      upper.split(/[^A-H]+/).forEach((letter) => {
        if (letter) letters.add(letter);
      });
    } else {
      (upper.match(/(?:^|[^A-Z])([A-H])(?=$|[^A-Z])/g) || []).forEach((token) => {
        const letter = (token.match(/[A-H]/) || [])[0];
        if (letter) letters.add(letter);
      });
    }
    letters.forEach((letter) => {
      const option = options[letter.charCodeAt(0) - 65];
      if (option && !picked.includes(option)) picked.push(option);
    });

    if (!picked.length) {
      const bodies = answer.split(/\s*#\s*/).map(optionBody).filter(Boolean);
      bodies.forEach((body) => {
        const target = body.toLowerCase();
        options.forEach((option) => {
          const text = optionBody(option.text).toLowerCase();
          if (text && (text === target || text.includes(target) || target.includes(text)) && !picked.includes(option)) {
            picked.push(option);
          }
        });
      });
    }
    return picked;
  }

  function videoQuizFeedback(box) {
    const focus = box.querySelector('.ans-videoquiz-tip, .ans-videoquiz-result, .ans-videoquiz-msg, .result, .prompt');
    const text = clean((focus && focus.innerText) || box.innerText);
    if (/回答正确|答案正确|回答无误|答对/.test(text)) return 'correct';
    if (/回答错误|答案错误|回答不正确|答错|再试一次/.test(text)) return 'wrong';
    return '';
  }

  let videoQuizTimer = 0;
  let videoQuizBusy = false;
  const videoQuizState = new Map();
  const VIDEO_QUIZ_MAX_ATTEMPTS = 3;

  function startVideoQuizEngine() {
    if (videoQuizTimer) return;
    videoQuizTimer = setInterval(() => {
      runVideoQuiz().catch(() => {});
    }, 2500);
    setTimeout(() => runVideoQuiz().catch(() => {}), 1800);
  }

  async function runVideoQuiz(force = false) {
    const quizMode = CFG.videoQuizMode || 'ai';
    if ((!CFG.enabled && !force) || quizMode === 'off' || faceHold || videoQuizBusy) return;
    const box = document.querySelector('#video .ans-videoquiz')
      || document.querySelector('.ans-videoquiz')
      || queryAllCx(document, 'questionContainers').find((node) =>
        node.querySelector('.ans-videoquiz-opt, input[type="radio"], input[type="checkbox"]'));
    const submit = document.querySelector('#videoquiz-submit');
    if (!box || !submit || !box.isConnected) return;

    const labels = Array.from(box.querySelectorAll('.ans-videoquiz-opt label'));
    if (!labels.length) {
      queryAllCx(box, 'optionNodes').forEach((node) => {
        const input = node.matches('input') ? node : node.querySelector('input');
        const label = node.closest('label') || (input && input.closest('label'));
        if (label && !labels.includes(label)) labels.push(label);
      });
    }
    if (labels.length < 2) return;
    const titleEl = box.querySelector('.ans-videoquiz-tit, .ans-videoquiz-title, .ans-videoquiz-ti');
    const copy = box.cloneNode(true);
    copy.querySelectorAll('.ans-videoquiz-opt').forEach((node) => node.remove());
    const title = clean((titleEl && titleEl.innerText) || copy.innerText);
    const options = labels.map((node, index) => ({
      letter: letterAt(index),
      text: clean(node.innerText || (node.textContent || '')),
      node,
      input: node.querySelector('input') || (node.control && node.control.tagName === 'INPUT' ? node.control : null),
    }));
    const fingerprint = title + '|' + options.map((opt) => opt.text).join('|');
    if (!title || !fingerprint) return;
    const state = videoQuizState.get(fingerprint)
      || { attempts: 0, failures: 0, tried: new Set(), nextAt: 0, doneAt: 0 };
    videoQuizState.set(fingerprint, state);
    if (state.doneAt && Date.now() - state.doneAt < 30 * 60 * 1000) return;
    if (state.attempts >= VIDEO_QUIZ_MAX_ATTEMPTS) {
      state.doneAt = Date.now();
      log('视频题已重试 3 次仍未通过，已停止自动尝试并等待人工处理');
      return;
    }
    if (Date.now() < state.nextAt) return;

    videoQuizBusy = true;
    try {
      let choice = null;
      let answerRaw = '';
      let answerSource = 'AI';
      if (quizMode === 'random') {
        const fresh = options.filter((option) => !state.tried.has(option.letter));
        choice = (fresh.length ? fresh : options)[Math.floor(Math.random() * (fresh.length || options.length))] || null;
        answerRaw = choice ? choice.letter : '';
        answerSource = '随机';
      } else {
        const answer = await askQuestion(title, options, 'single');
        if ((!CFG.enabled && !force) || faceHold) return;
        state.failures = 0;
        choice = pickOption(options, answer.raw, state.tried);
        answerRaw = answer.raw;
      }
      if (!choice) throw new Error('视频题没有可用选项');
      if ((!CFG.enabled && !force) || CFG.videoQuizMode === 'off' || faceHold) return;
      state.tried.add(choice.letter);
      state.attempts += 1;
      state.nextAt = Date.now() + 6000;
      clickChoice(choice);
      await sleep(650);
      // 用户在 AI 等待期间关闭视频题时，不能继续提交已经过期的选择。
      if ((!CFG.enabled && !force) || CFG.videoQuizMode === 'off' || faceHold) return;
      submit.dataset.dsQuizModeAtSubmit = String(CFG.videoQuizMode || '');
      submit.dataset.dsQuizSubmitAt = String(Date.now());
      submit.click();
      log('视频题已提交', { 第几次: state.attempts, 选项: choice.letter, 答案: answerRaw, 来源: answerSource });

      await sleep(2800);
      const feedback = videoQuizFeedback(box);
      if (feedback === 'wrong') {
        if (state.attempts >= VIDEO_QUIZ_MAX_ATTEMPTS) {
          state.nextAt = 0;
          state.doneAt = Date.now();
          log('视频题反馈错误且已达到 3 次重试上限，请人工处理');
        } else {
          state.nextAt = Date.now() + 6000;
          log('视频题反馈错误，将在反馈消失后有限重试', {
            选项: choice.letter,
            已试: [...state.tried],
            剩余次数: VIDEO_QUIZ_MAX_ATTEMPTS - state.attempts,
          });
        }
      } else if (feedback === 'correct' || !box.isConnected) {
        state.doneAt = Date.now();
        log('视频题已通过');
      } else {
        // 已提交且没有错误反馈时不要反复换答案；只等待站点自己收起题目。
        state.doneAt = Date.now();
      }
    } catch (error) {
      state.failures = Number(state.failures || 0) + 1;
      state.nextAt = Date.now() + 15000;
      if (state.failures >= VIDEO_QUIZ_MAX_ATTEMPTS) {
        state.doneAt = Date.now();
        log('视频题连续 3 次未拿到可用答案，已停止自动请求并等待人工处理');
      } else {
        log('视频题暂未完成：' + String((error && error.message) || error));
      }
    } finally {
      videoQuizBusy = false;
    }
  }

  const TASK_QUESTION_SELECTOR = SELECTOR_FALLBACKS.questionContainers;
  const TASK_OPTION_SELECTOR = '.Zy_ulTop, .answerList, .optionList, .answer_list, .queUl, .mark_letter';
  let taskQuizTimer = 0;
  let taskQuizBusy = false;
  let taskQuizNowActive = false;
  let taskQuizNowStopTimer = 0;
  const taskQuizState = new Map();
  let taskSubmitAt = 0;
  const TASK_ANSWER_CACHE_MS = 30 * 60 * 1000;
  const TASK_ANSWER_MAX_ATTEMPTS = 3;

  function taskAnswerState(key) {
    const current = taskQuizState.get(key);
    if (current && typeof current === 'object') return current;
    // 兼容 v7.7.1 以前只保存时间戳的结构。
    const legacyAt = Number(current) || 0;
    const next = { answeredAt: legacyAt, attempts: 0, retryAt: 0 };
    taskQuizState.set(key, next);
    return next;
  }

  function isCourseTaskPointContext() {
    if (!/\/ananas\/modules\/work\/|\/mooc-ans\/work\/(?:selectWorkQuestion|selectWork|doHomeWork|doWork|look|view)/i.test(location.href)) return false;
    let topHref = '';
    try { topHref = String(window.top && window.top.location && window.top.location.href || ''); } catch (_e) { /* cross-origin */ }
    if (/\/knowledge\/cards|\/mycourse\/studentstudy|\/mooc2-ans\/mycourse\/stu/i.test(topHref)) return true;
    try {
      const frame = window.frameElement;
      if (frame && frame.closest && frame.closest('.ans-attach-ct')) return true;
    } catch (_e) { /* cross-origin */ }
    const referrer = String(document.referrer || '');
    return /\/knowledge\/cards/i.test(referrer);
  }

  function taskQuizQuestions() {
    const found = queryAllCx(document, 'questionContainers')
      .filter((el) => !el.closest('#ds-study-assistant-host'));
    return found.filter((el) => !found.some((other) => other !== el && el.contains(other)));
  }

  function taskOptionFromInput(input, index) {
    const label = input.closest('label') || (input.id ? document.querySelector(`label[for="${CSS.escape(input.id)}"]`) : null);
    const holder = input.closest('li.before-after-checkbox, li, .answer_p, .answerList, .answer-item, .option, .choice, .clearfix') || label;
    let text = '';
    if (holder) {
      const aria = holder.getAttribute ? holder.getAttribute('aria-label') : '';
      if (aria) text = String(aria);
      if (!text) {
        const after = holder.querySelector('a.after, .after');
        if (after) text = String(after.textContent || '');
      }
      if (!text) {
        const clone = holder.cloneNode(true);
        Array.from(clone.querySelectorAll('.num_option, .num, input, label, .before')).forEach((n) => {
          if (n.parentNode) n.parentNode.removeChild(n);
        });
        text = String(clone.textContent || '');
      }
    }
    if (!text) text = (label && label.innerText) || input.getAttribute('aria-label') || input.value || '';
    text = String(text)
      .replace(/\s*(选择|勾选|多项选择|单项选择)\s*$/, '')
      .replace(/^\s*[A-Ha-h]\s*[.、．)）:：\s]?\s*/, '')
      .replace(/\s+/g, ' ')
      .trim();
    return {
      letter: letterAt(index),
      text: clean(text),
      node: label || input,
      input,
    };
  }

  function buildTaskQuestion(el) {
    const inputs = Array.from(el.querySelectorAll('input[type=radio], input[type=checkbox]'))
      .filter((input) => !input.disabled);
    let options = inputs.map(taskOptionFromInput);
    if (options.length < 2) {
      const adaptedNodes = queryAllCx(el, 'optionNodes').filter((node) =>
        !Array.from(queryAllCx(el, 'optionNodes')).some(
          (other) => other !== node && node.contains(other),
        ));
      if (adaptedNodes.length >= 2) {
        options = adaptedNodes.map((node, index) => ({
          letter: letterAt(index),
          text: clean(node.innerText || node.textContent || node.getAttribute('aria-label') || ''),
          node,
          input: node.querySelector('input') || (node.matches('input') ? node : null),
        })).filter((opt) => opt.text);
      }
    }
    if (options.length < 2) {
      const list = el.querySelector(TASK_OPTION_SELECTOR);
      const items = list ? Array.from(list.querySelectorAll('li, .option, .answer-item')) : [];
      options = items.map((node, index) => ({
        letter: letterAt(index),
        text: clean(node.innerText),
        node,
        input: node.querySelector('input'),
      })).filter((opt) => opt.text);
    }
    const textTargets = Array.from(el.querySelectorAll(
      '.stem_answer textarea, .subject_describe textarea, textarea, [contenteditable="true"]'
    )).filter((node) => !node.disabled && node.getClientRects().length);
    const copy = el.cloneNode(true);
    copy.querySelectorAll([
      TASK_OPTION_SELECTOR,
      selectorCss('optionNodes'),
      'textarea, [contenteditable="true"], script, style',
    ].filter(Boolean).join(',')).forEach((node) => node.remove());
    const title = clean(copy.innerText).slice(0, 8000);
    if (!title || (!options.length && !textTargets.length)) return null;
    let type = options.length ? 'single' : 'fill';
    if (inputs.length && inputs[0].type === 'checkbox') type = 'multiple';
    if (/多选题|多项选择/.test(title)) type = 'multiple';
    if (/判断题/.test(title) && options.length === 2) type = 'judge';
    if (!options.length) type = /简答|论述|问答|分析|计算/.test(title) ? 'essay' : 'fill';
    return { el, title, options, textTargets, type };
  }

  function applyTaskText(q, text) {
    let wrote = false;
    String(text || '').split(/\s*(?:\|\|\||#)\s*/).forEach((part, index) => {
      const target = q.textTargets[index] || q.textTargets[0];
      if (!target) return;
      try {
        if (target.isContentEditable) {
          target.focus();
          target.textContent = part;
          target.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: part }));
        } else {
          const setter = Object.getOwnPropertyDescriptor(
            target.ownerDocument.defaultView.HTMLTextAreaElement.prototype,
            'value',
          );
          if (setter && setter.set) setter.set.call(target, part);
          else target.value = part;
          target.dispatchEvent(new Event('input', { bubbles: true }));
          target.dispatchEvent(new Event('change', { bubbles: true }));
        }
        wrote = true;
      } catch (_e) { /* try the next target */ }
    });
    return wrote;
  }

  function startTaskQuizEngine() {
    if (taskQuizTimer) return;
    taskQuizTimer = setInterval(() => {
      runTaskQuiz().catch(() => {});
    }, 3500);
    setTimeout(() => runTaskQuiz().catch(() => {}), resolvedTaskWaitMs([]));
  }

  async function runTaskQuiz(force = false) {
    const explicitlyRequested = force || taskQuizNowActive;
    if ((!CFG.enabled && !explicitlyRequested)
      || (CFG.chapterQuiz === false && !explicitlyRequested)
      || faceHold || taskQuizBusy) return { ok: true, status: 'busy-or-paused' };
    if (!isCourseTaskPointContext()) return { ok: true, status: 'not-task-question-page' };
    const elements = taskQuizQuestions();
    if (!elements.length) return { ok: true, status: 'no-questions' };
    const questionKey = (q, index) => {
      const stableId = q.el && (
        q.el.getAttribute('data-questionid')
        || q.el.getAttribute('data-question-id')
        || q.el.id
        || ''
      );
      return clean(q.title) + '|' + q.options.map((o) => o.text).join('|')
        + '|' + String(stableId || index);
    };
    const questions = elements.map((el, index) => {
      const question = buildTaskQuestion(el);
      if (question) question.key = questionKey(question, index);
      return question;
    }).filter(Boolean);
    if (!questions.length) return { ok: true, status: 'no-readable-questions' };
    const pending = questions.find((q) => {
      const entry = taskAnswerState(q.key);
      if (entry.answeredAt && Date.now() - entry.answeredAt < TASK_ANSWER_CACHE_MS) return false;
      if (entry.attempts >= TASK_ANSWER_MAX_ATTEMPTS) return false;
      return !entry.retryAt || Date.now() >= entry.retryAt;
    });
    if (pending) {
      taskQuizBusy = true;
      const fingerprint = pending.key;
      const answerState = taskAnswerState(fingerprint);
      answerState.attempts = Number(answerState.attempts || 0) + 1;
      let outcome = { ok: false, status: 'answer-failed' };
      try {
        const answer = await askQuestion(pending.title, pending.options, pending.type);
        if ((!CFG.enabled && !taskQuizNowActive) || faceHold) {
          return { ok: false, status: 'paused' };
        }
        let applied = false;
        if (pending.type === 'fill' || pending.type === 'essay') {
          applied = applyTaskText(pending, answer.raw);
        } else if (pending.type === 'multiple') {
          const choices = pickOptions(pending.options, answer.raw);
          applied = choices.length > 0 && choices.every((choice) => clickChoice(choice));
        } else {
          const choice = pickOption(pending.options, answer.raw);
          applied = clickChoice(choice);
        }
        if (!applied) {
          log('任务点题未勾上', {
            type: pending.type,
            answer: answer.raw,
            options: (pending.options || []).map((o) => String(o.letter) + ':' + String(o.text || '').slice(0, 30)),
            hasInput: (pending.options || []).map((o) => !!(o && o.input)),
            hasNode: (pending.options || []).map((o) => !!(o && o.node)),
          });
        }
        if (applied) {
          answerState.answeredAt = Date.now();
          answerState.retryAt = 0;
          outcome = { ok: true, status: 'answered', type: pending.type, answer: answer.raw };
          log('任务点题已作答', { 题型: pending.type, 答案: answer.raw });
        }
      } catch (error) {
        answerState.retryAt = Date.now() + 15000;
        if (answerState.attempts >= TASK_ANSWER_MAX_ATTEMPTS) {
          log('任务点题连续 3 次未完成，已停止自动请求并等待人工处理');
        } else {
          log('任务点题暂未完成：' + String((error && error.message) || error));
        }
        outcome = {
          ok: false,
          status: 'answer-failed',
          error: String((error && error.message) || error),
          attempts: answerState.attempts,
        };
      } finally {
        taskQuizBusy = false;
      }
      return outcome;
    }

    const unanswered = questions.filter((q) => {
      const entry = taskAnswerState(q.key);
      return !entry.answeredAt || Date.now() - entry.answeredAt >= TASK_ANSWER_CACHE_MS;
    });
    const unresolved = unanswered.filter((q) => {
      const entry = taskAnswerState(q.key);
      return Number(entry.attempts || 0) >= TASK_ANSWER_MAX_ATTEMPTS;
    });
    if (unresolved.length) {
      taskQuizNowActive = false;
      if (taskQuizNowStopTimer) {
        clearTimeout(taskQuizNowStopTimer);
        taskQuizNowStopTimer = 0;
      }
      const result = {
        ok: false,
        status: 'needs-manual',
        count: unresolved.length,
        error: `${unresolved.length} 道任务点题未能可靠作答，已停止且不会自动提交`,
      };
      log(result.error);
      notifyTaskQuizStatus(result);
      return result;
    }
    if (unanswered.length) {
      return {
        ok: true,
        status: 'waiting',
        unanswered: unanswered.length,
        reason: '仍有题目等待作答或重试，禁止提交任务点',
      };
    }

    const next = Array.from(document.querySelectorAll('button, a, input[type=button]')).find((node) =>
      node.getClientRects().length &&
      /^(下一题|下一页|继续答题)$/.test(clean(node.innerText || node.value || ''))
    );
    if (next && Date.now() - taskSubmitAt > 1800) {
      taskSubmitAt = Date.now();
      next.click();
      return { ok: true, status: 'next-question' };
    }

    if (!CFG.autoSubmitTask && !explicitlyRequested) return { ok: true, status: 'waiting' };
    const submit = Array.from(document.querySelectorAll('button, a, input[type=button], input[type=submit]')).find((node) => {
      if (!node.getClientRects().length || node.disabled) return false;
      const text = clean(node.innerText || node.value || node.getAttribute('aria-label') || '');
      return /^(提交|提交答案|完成测试)$/.test(text) && !/保存|草稿/.test(text);
    });
    if (submit && Date.now() - taskSubmitAt > 10000) {
      taskSubmitAt = Date.now();
      submit.click();
      log('课程任务点题已全部填答，正在提交任务点');
      await sleep(900);
      const dialogs = Array.from(document.querySelectorAll('.layui-layer, .swal2-popup, .x-dialog, [role="dialog"]'))
        .filter((node) => node.getClientRects().length);
      for (const dialog of dialogs.reverse()) {
        const confirm = Array.from(dialog.querySelectorAll('button, a, input[type=button]')).find((node) =>
          node.getClientRects().length &&
          /^(确定|确认|提交)$/.test(clean(node.innerText || node.value || node.getAttribute('aria-label') || ''))
        );
        if (confirm) {
          confirm.click();
          break;
        }
      }
      taskQuizNowActive = false;
      if (taskQuizNowStopTimer) {
        clearTimeout(taskQuizNowStopTimer);
        taskQuizNowStopTimer = 0;
      }
      const result = { ok: true, status: 'submitted' };
      notifyTaskQuizStatus(result);
      return result;
    }
    return { ok: true, status: 'waiting' };
  }

  async function startTaskQuizNow() {
    taskQuizNowActive = true;
    if (taskQuizNowStopTimer) clearTimeout(taskQuizNowStopTimer);
    taskQuizNowStopTimer = setTimeout(() => {
      if (!taskQuizNowActive) return;
      taskQuizNowActive = false;
      log('任务点一键答题已达到 5 分钟上限，请核对页面后继续');
      notifyTaskQuizStatus({ ok: false, status: 'timeout', error: '任务点答题已达到 5 分钟上限' });
    }, 5 * 60 * 1000);
    // 用户明确点击一键答题时，允许重新尝试此前达到上限的题。
    taskQuizState.forEach((entry) => {
      if (!entry || typeof entry !== 'object') return;
      entry.attempts = 0;
      entry.retryAt = 0;
    });
    startTaskQuizEngine();
    if (CFG.videoQuizMode !== 'off') await runVideoQuiz(true);
    const first = await runTaskQuiz(true);
    return first;
  }

  function notifyTaskQuizStatus(result) {
    if (!isCourseTaskPointContext()) return;
    try {
      chrome.runtime.sendMessage({
        type: 'study-quiz-status',
        payload: result || {},
      }, () => void chrome.runtime.lastError);
    } catch (_error) {
      // 状态提示失败不影响答题。
    }
  }

  function reportTaskQuizFrame() {
    if (!isCourseTaskPointContext()) return;
    try {
      chrome.runtime.sendMessage({
        type: 'study-quiz-ready',
        payload: { url: location.href, kind: 'task-question' },
      }, () => void chrome.runtime.lastError);
    } catch (_error) {
      // 就绪上报失败时，后台仍可按任务点上下文广播查找答题帧。
    }
  }

  function stopTaskQuizNow() {
    taskQuizNowActive = false;
    if (taskQuizNowStopTimer) {
      clearTimeout(taskQuizNowStopTimer);
      taskQuizNowStopTimer = 0;
    }
    return { ok: true, status: 'stopped' };
  }

  // ============================================================
  // 3. 文档任务点：自动滚动 + 停留
  // ============================================================
  let docTimer = 0;
  let docNextAt = 0;

  function docNextControl() {
    const selectors = [
      '.nextPage', '.pageNext', '.next-page', '.btnNext', '#nextPage',
      'a.next', 'button.next', 'input[value="下一页"]', 'button[aria-label*="下一页"]',
    ];
    for (const selector of selectors) {
      const nodes = Array.from(document.querySelectorAll(selector));
      const hit = nodes.find((node) => isVisible(node) && !node.disabled && !node.classList.contains('disabled'));
      if (hit) return hit;
    }
    const textHit = Array.from(document.querySelectorAll('button, a, span, div'))
      .find((node) => isVisible(node) && /^(下一页|下一頁|继续阅读)$/.test(clean(node.innerText || node.value || '')));
    return textHit || null;
  }

  function startDocEngine() {
    if (docTimer) return;
    let dir = 1;
    let bottomHits = 0;
    docTimer = setInterval(() => {
      if (!CFG.enabled || CFG.docAuto === false || faceHold) return;
      const el = document.scrollingElement || document.documentElement;
      const kind = pageKind();
      if (el && el.scrollHeight > el.clientHeight + 40) {
        const max = el.scrollHeight - el.clientHeight;
        let y = (el.scrollTop || 0) + dir * Math.max(24, Math.round(el.clientHeight * 0.28));
        if (y >= max) { y = max; dir = -1; bottomHits += 1; }
        if (y <= 0) { y = 0; dir = 1; }
        window.scrollTo(0, y);
      } else {
        bottomHits += 1;
      }
      // 到达页底一次即可停留等待并翻页；此前要求连续两次到底，
      // 但滚动方向已翻转为向上，实际很难再次命中底部。
      if ((kind === 'mod-ppt' || kind === 'mod-book') && bottomHits >= 1) {
        const next = docNextControl();
        const wait = resolvedTaskWaitMs([]);
        if (next && Date.now() - docNextAt >= wait) {
          docNextAt = Date.now();
          bottomHits = 0;
          dir = 1;
          next.click();
          log('文档任务自动翻页');
        } else if (!next && Date.now() - docNextAt >= wait) {
          docNextAt = Date.now();
          try {
            chrome.runtime.sendMessage({
              type: 'study-media-ended',
              payload: { url: location.href, kind, reason: '文档已滚动到末尾，未找到下一页按钮' },
            }, () => void chrome.runtime.lastError);
          } catch (_e) { /* ignore */ }
        }
      }
      keepAliveTick();
    }, 3500);
  }

  let linkTimer = 0;
  let linkStarted = false;
  let linkAttemptAt = 0;

  function startLinkEngine() {
    if (linkTimer) return;
    linkTimer = setInterval(() => {
      if (!CFG.enabled || CFG.linkAuto === false || faceHold || linkStarted) return;
      const wait = resolvedTaskWaitMs([]);
      if (Date.now() - linkAttemptAt < wait) return;
      const links = Array.from(document.querySelectorAll('a[href]'))
        .filter((a) => isVisible(a) && /^(https?:|javascript:|\/)/i.test(String(a.href || a.getAttribute('href') || '')))
        .filter((a) => !/退出|返回|上一页|首页|登录|注册/.test(clean(a.innerText || '')));
      const target = links.find((a) => a.getAttribute('target') === '_blank')
        || links.find((a) => /任务|链接|查看|打开|进入/.test(clean(a.innerText || '')))
        || links[0];
      if (!target) return;
      linkStarted = true;
      linkAttemptAt = Date.now();
      try {
        target.setAttribute('target', '_self');
        target.setAttribute('rel', 'noopener');
        const originalOpen = window.open;
        window.open = function (url) {
          if (url) {
            try { location.assign(String(url)); } catch (_e) { /* ignore */ }
          }
          return window;
        };
        try {
          chrome.runtime.sendMessage({
            type: 'study-report',
            payload: {
              page: 'link-opened',
              url: location.href,
              cards: [{ mod: 'hyperlink', label: '链接', title: clean(target.innerText || target.href), finished: false }],
            },
          }, () => void chrome.runtime.lastError);
        } catch (_e) { /* ignore */ }
        target.click();
        setTimeout(() => { window.open = originalOpen; }, 1400);
        log('链接任务已点击，不创建额外标签页');
      } catch (error) {
        linkStarted = false;
        log('链接任务打开失败：' + String((error && error.message) || error));
      }
    }, 2600);
  }

  // ============================================================
  // 4. 学习框架页：接收中继指令后核验并推进
  // ============================================================
  /** 读目录：先自身文档，再逐个 iframe（同域可读），拿当前激活章节的完成计数 */
  function readCatalog() {
    const probe = (doc) => {
      if (!doc) return null;
      const active = doc.querySelector('.posCatalog_active, .posCatalog_select.active')
        || queryAllCx(doc, 'chapterItems').find((node) =>
          node.classList && (node.classList.contains('active') || node.classList.contains('posCatalog_active')));
      if (!active) return null;
      const undone = active.querySelectorAll('.icon_Uncompleted, [class*="Uncompleted"], .icon-undo').length;
      const done = active.querySelectorAll('.icon_Completed, [class*="Completed"], .icon-done').length;
      const taskTxt = (active.querySelector('.catalog_task') || {}).innerText || '';
      return {
        available: true,
        title: (active.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 50),
        done,
        undone,
        taskText: String(taskTxt).trim(),
      };
    };

    let hit = probe(document);
    if (hit) return hit;

    for (const f of document.querySelectorAll('iframe')) {
      try {
        const d = f.contentDocument;
        const r = probe(d);
        if (r) return { ...r, via: f.id || f.src.slice(0, 60) };
      } catch (_e) { /* 跨域 iframe 跳过 */ }
    }
    return { available: false };
  }

  /** 推进：先卡完成一致性校验，再点下一节；任何异常都停住并写明原因 */
  function doAdvance(cards) {
    const list = Array.isArray(cards) ? cards : [];
    if (manualNavigationActive()) {
      const reason = '检测到你正在手动切换章节，自动推进暂时让行';
      setDomMark(pageKind(), { blocked: reason, manualNavigationHold: true });
      return { ok: false, reason, manualNavigationHold: true };
    }
    if (!list.length) {
      reportBlocked('卡片页没有回报任何任务点，拒绝推进', []);
      return { ok: false, reason: '没有任务点数据' };
    }
    const undone = list.filter((c) => !c.finished);
    if (undone.length) {
      const reason = `${undone.length} 个任务点未完成：` + undone.map((c) => `${c.label}「${c.title || c.jobid || ''}」`).join('、');
      reportBlocked(reason, list);
      return { ok: false, reason, undone: undone.map((c) => c.label) };
    }

    const cat = readCatalog();
    if (cat.available && cat.undone > 0) {
      const reason = `目录显示当前章节仍有 ${cat.undone} 个未完成任务点（${cat.title}）`;
      reportBlocked(reason, list);
      return { ok: false, reason, catalog: cat };
    }

    const btn = queryFirstCx(document, 'nextButtons');
    if (!btn || !btn.offsetParent) {
      const reason = '全部任务点已完成，但页面上找不到「下一节」按钮';
      reportBlocked(reason, list);
      return { ok: false, reason, catalog: cat };
    }
    btn.click();
    log('核验通过，推进下一节', { catalog: cat });
    try {
      chrome.runtime.sendMessage({ type: 'study-report', payload: { page: 'advanced', url: location.href, cards: list, catalog: cat } }, () => void chrome.runtime.lastError);
    } catch (_e) { /* ignore */ }
    return { ok: true, via: 'prevNext', catalog: cat, cards: list.length };
  }

  function reportBlocked(reason, cards) {
    log('停住：', reason);
    setDomMark(pageKind(), { blocked: reason });
    try {
      chrome.runtime.sendMessage({ type: 'study-report', payload: { page: 'blocked', url: location.href, cards: cards || [], reason } }, () => void chrome.runtime.lastError);
    } catch (_e) { /* ignore */ }
  }

  // ------------------------------------------------ 目录帧（mooc2-ans/mycourse/studentcourse）
  function chapterEls(doc) {
    const d = doc || document;
    const all = queryAllCx(d, 'chapterItems');
    // 只留叶子节点，父章节会包住子节点
    return all.filter((el) => !queryAllCx(el, 'chapterItems').length);
  }

  function readChapters(doc) {
    return chapterEls(doc).map((el, i) => {
      const a = el.querySelector('a.clicktitle, .catalog_name a, a[href], a[onclick]');
      const nameEl = el.querySelector('.catalog_name, .chapter_name, .tit');
      const name = clean((nameEl && nameEl.innerText) || (a && a.innerText) || el.innerText).slice(0, 60);
      const taskEl = el.querySelector('.catalog_task, [class*="catalog_task"]');
      const taskText = clean((taskEl && taskEl.innerText) || '').slice(0, 60);
      const m = taskText.match(/(\d+)\s*[\/／]\s*(\d+)/);
      const pendingEl = el.querySelector('.knowledgeJobCount, .jobUnfinishCount');
      const pendingText = clean((pendingEl && pendingEl.value) || '');
      const pendingHint = taskText.match(/(\d+)\s*个?待完成/);
      const pending = pendingHint
        ? Number(pendingHint[1])
        : (pendingText !== '' ? Number(pendingText) : (m ? Math.max(0, Number(m[2]) - Number(m[1])) : null));
      const total = m ? Number(m[2]) : (pending != null ? pending : null);
      const done = total != null && pending != null ? Math.max(0, total - pending) : null;
      const active = el.classList.contains('posCatalog_active') || el.classList.contains('active') || !!el.querySelector('.posCatalog_active');
      const html = String(el.innerHTML || '');
      const chapterId = (String(el.getAttribute('onclick') || '').match(/toOld\(\s*['"]\d+['"]\s*,\s*['"](\d+)/) || [])[1]
        || (html.match(/chapterId[=:"']+(\d{5,})/) || [])[1]
        || '';
      return {
        index: i,
        name,
        taskText,
        done,
        total,
        pending,
        hasTask: pending != null || !!taskEl,
        finished: pending != null ? pending === 0 : /已完成|全部完成/.test(taskText),
        active,
        chapterId,
      };
    });
  }

  function clickChapter(index, doc) {
    const els = chapterEls(doc);
    const el = els[index];
    if (!el) return { ok: false, reason: `找不到第 ${index} 个章节` };
    const a = el.querySelector('a.clicktitle, .catalog_name a, a[href], a[onclick]');
    if (!a) return { ok: false, reason: '该章节没有可点链接' };
    const name = clean(el.innerText).slice(0, 50);
    try { a.click(); } catch (e) { return { ok: false, reason: '点击失败：' + String(e && e.message || e).slice(0, 60) }; }
    return { ok: true, name, index };
  }

  function startCatalogEngine() {
    try {
      chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
        if (!msg || msg.type !== 'study-do') return false;
        if (msg.cmd === 'chapters') { sendResponse({ ok: true, chapters: readChapters() }); return true; }
        if (msg.cmd === 'click-chapter') { sendResponse(clickChapter(msg.index)); return true; }
        return false;
      });
    } catch (_e) { /* ignore */ }
    const fill = () => {
      const chapters = readChapters();
      try {
        chrome.runtime.sendMessage({ type: 'study-report', payload: { page: 'catalog', url: location.href, chapters } }, () => void chrome.runtime.lastError);
      } catch (_e) { /* ignore */ }
      setDomMark('catalog', { chapters: chapters.length, undone: chapters.filter((c) => c.hasTask && !c.finished).length });
    };
    fill();
    setTimeout(fill, 2500);
    setInterval(fill, 12000);
  }

  // ------------------------------------------------ 顶部壳页（mooc2-ans/mycourse/stu）
  // 目录 iframe（.../mycourse/studentcourse）会被注入并自己上报 catalog（实测 ready + chapters），
  // 壳页这条是第二条通路：壳页用同源 iframe.contentDocument 直接读目录，把章节表交 background 判断（gated），
  // 判断通过后由壳页在 iframe 文档里执行点击。两条路互不依赖，任一条可用即可推进。
  function findCatalogDoc() {
    const frames = [...document.querySelectorAll('iframe')];
    for (const f of frames) {
      const s = String(f.src || '');
      if (!/mycourse\/studentcourse|\/knowledge\/|mycourse\/stu/.test(s)) continue;
      try {
        const d = f.contentDocument;
        if (d && (queryFirstCx(d, 'chapterItems') || d.querySelector('.catalog_name'))) {
          return { doc: d, src: s.slice(0, 120) };
        }
      } catch (_e) { /* 跨域，跳过 */ }
    }
    // 退一步：任何同源 iframe 里有章节结构都认
    for (const f of frames) {
      try {
        const d = f.contentDocument;
        if (d && queryFirstCx(d, 'chapterItems')) {
          return { doc: d, src: String(f.src || '').slice(0, 120) };
        }
      } catch (_e) { /* 跨域，跳过 */ }
    }
    return null;
  }

  function startStuShell() {
    try {
      chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
        if (msg && msg.type === 'study-do' && msg.cmd === 'shell-state') {
          const cat = findCatalogDoc();
          sendResponse({
            ok: true,
            url: location.href,
            hasCatalogDoc: !!cat,
            catalogSrc: cat ? cat.src : '',
            chapters: cat ? readChapters(cat.doc) : [],
            frames: [...document.querySelectorAll('iframe')].map((f) => String(f.src || '').slice(0, 120)),
          });
          return true;
        }
        if (msg && msg.type === 'study-do' && msg.cmd === 'shell-click-chapter') {
          const cat = findCatalogDoc();
          if (!cat) { sendResponse({ ok: false, reason: '壳页找不到同源目录 iframe' }); return true; }
          const r = clickChapter(msg.index, cat.doc);
          setDomMark('stu-shell', { clicked: r });
          sendResponse(r);
          return true;
        }
        if (msg && msg.type === 'study-do' && msg.cmd === 'shell-advance-result') {
          setDomMark('stu-shell', { result: msg.result || null });
          sendResponse({ ok: true });
          return true;
        }
        return false;
      });
    } catch (_e) { /* ignore */ }

    // 读同源目录 → 交 background 判断 → 只有 ok 才在目录里点
    const tick = async () => {
      if (manualNavigationActive()) {
        setDomMark('stu-shell', { manualNavigationHold: true });
        return;
      }
      const cat = findCatalogDoc();
      if (!cat) {
        setDomMark('stu-shell', { catalog: 'none' });
        return;
      }
      const chapters = readChapters(cat.doc);
      let decision = null;
      try {
        decision = await new Promise((res) => {
          chrome.runtime.sendMessage({ type: 'study-catalog-decide', payload: { chapters, url: location.href, catalogSrc: cat.src } }, (r) => {
            void chrome.runtime.lastError;
            res(r || null);
          });
        });
      } catch (_e) { decision = null; }
      const mark = { chapters: chapters.length, undone: chapters.filter((c) => c.hasTask && !c.finished).length, decision };
      mark.delegate = 'self';
      if (decision && decision.ok && decision.action === 'click' && CFG.enabled && CFG.autoNext) {
        const r = clickChapter(decision.index, cat.doc);
        mark.clicked = r;
        setDomMark('stu-shell', mark);
        return;
      }
      setDomMark('stu-shell', mark);
    };
    setTimeout(tick, 2500);
    setInterval(tick, 15000);
  }

  function startShellEngine() {
    // 顶层只做「收指令 → 核验 → 推进」，数据来源由 background 中继
    try {
      chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
        if (!msg || msg.type !== 'study-do') return false;
        if (msg.cmd === 'advance-ok') {
          sendResponse(doAdvance(msg.cards || []));
          return true;
        }
        if (msg.cmd === 'advance-blocked') {
          reportBlocked(msg.reason || '上游判定未完成', msg.cards || []);
          sendResponse({ ok: true, blocked: true });
          return true;
        }
        if (msg.cmd === 'catalog') {
          sendResponse({ ok: true, catalog: readCatalog() });
          return true;
        }
        return false;
      });
    } catch (_e) { /* ignore */ }
  }

  // ============================================================
  // 5. 调度
  // ============================================================
  function setDomMark(kind, extra) {
    try {
      const root = document.documentElement;
      root.setAttribute('data-cx-study', 'ready');
      root.setAttribute('data-cx-study-kind', kind);
      root.setAttribute('data-cx-study-cfg', JSON.stringify({
        rate: CFG.rate, muted: CFG.muted, volume: CFG.volume, mode: CFG.mode,
        jumpMode: CFG.jumpMode, videoQuizMode: CFG.videoQuizMode, autoPlay: CFG.autoPlay,
        goFirstTask: CFG.goFirstTask, taskWaitMs: CFG.taskWaitMs, enabled: CFG.enabled,
        faceHold, manualPauseHold, recovering: playbackState.recovering,
        recoveryReason: playbackState.reason,
        manualNavigationHold: manualNavigationActive(),
      }));
      if (extra) root.setAttribute('data-cx-study-more', JSON.stringify(extra).slice(0, 400));
    } catch (_e) { /* ignore */ }
  }

  async function boot() {
    await loadCfg();
    bindManualNavigationPriority();
    // 会话查询失败不等于用户已经停止，避免后台短暂重启导致播放器误暂停。
    const sessionMode = await getRunnerSessionMode();
    if (sessionMode === 'study') CFG = { ...CFG, enabled: true };
    else if (sessionMode === '' && CFG.enabled) {
      CFG = { ...CFG, enabled: false };
    }
    const kind = pageKind();
    log('页面类型:', kind, '配置:', { rate: CFG.rate, muted: CFG.muted, mode: CFG.mode, enabled: CFG.enabled });

    if (kind === 'mod-video' || kind === 'mod-audio') {
      startMediaEngine();
      startVideoQuizEngine();
      applyMediaCfg(pickMedia());
      setDomMark(kind);
    } else if (kind === 'mod-doc' || kind === 'mod-ppt' || kind === 'mod-book') {
      startDocEngine();
      setDomMark(kind);
    } else if (kind === 'mod-link') {
      startLinkEngine();
      setDomMark(kind);
    } else if (kind === 'mod-work') {
      reportTaskQuizFrame();
      startTaskQuizEngine();
      setDomMark(kind);
    } else if (kind === 'study-shell') {
      startShellEngine();
      setDomMark(kind);
    } else if (kind === 'catalog') {
      startCatalogEngine();
      setDomMark('catalog');
    } else if (kind === 'stu-shell') {
      startStuShell();
      setDomMark('stu-shell');
    } else if (kind === 'cards') {
      // 任务加载等待可固定，也可按任务数量智能判断。
      await sleep(resolvedTaskWaitMs([]));
      const cards = scanCards();
      log('任务点:', cards.length, cards.map((c) => `${c.label}${c.finished ? '✓' : '✗'}`).join(' '));
      setDomMark(kind, { cards: cards.length, undone: cards.filter((c) => !c.finished).length });
      reportCards(cards);
      startCardsEngine();
    }
  }

  // 配置变更立即生效
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes[CFG_KEY]) {
        const next = { ...DEFAULT_CFG, ...(changes[CFG_KEY].newValue || {}) };
        if (!next.enabled) {
          CFG = next;
          const el = pickMedia();
          if (el) applyMediaCfg(el);
          return;
        }
        getRunnerSessionMode().then((mode) => {
          if (mode == null) {
            CFG = next;
            return;
          }
          CFG = { ...next, enabled: mode === 'study' };
          const el = pickMedia();
          if (el) applyMediaCfg(el);
        });
      }
    });
  } catch (_e) { /* ignore */ }

  // 对外接口（供 popup / 调试调用）
  window.CXStudy = {
    get cfg() { return { ...CFG }; },
    set cfg(v) { saveCfg(v); },
    setCfg: saveCfg,
    scan: scanCards,
    chapters: () => readChapters(),
    clickChapter,
    kind: pageKind,
    next: gotoNextChapter,
    apply: () => applyMediaCfg(pickMedia()),
    quizNow: startTaskQuizNow,
    quizStop: stopTaskQuizNow,
    waitMs: resolvedTaskWaitMs,
    checkFace: checkFaceChallenge,
    faceHold: () => faceHold,
    manualPauseHold: () => manualPauseHold,
    manualNavigationHold: () => manualNavigationActive(),
    resumeAfterManualPause: () => {
      manualPauseHold = false;
      const el = pickMedia();
      if (el) applyMediaCfg(el, true, '用户手动恢复');
    },
    pageNumbers: {
      taskWait: resolvedTaskWaitMs,
    },
    state: () => {
      const el = pickMedia();
      const recovery = {
        recovering: playbackState.recovering,
        attempts: playbackState.attempts,
        reason: playbackState.reason,
        error: playbackState.lastError,
        manualPauseHold,
        manualNavigationHold: manualNavigationActive(),
      };
      return el
        ? { has: true, paused: el.paused, ct: el.currentTime, dur: el.duration, rate: el.playbackRate, muted: el.muted, vol: el.volume, faceHold, recovery, waitMs: resolvedTaskWaitMs([]) }
        : { has: false, kind: pageKind(), faceHold, recovery, waitMs: resolvedTaskWaitMs([]) };
    },
  };

  // 供 background / popup 遥控
  try {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (!msg || msg.type !== 'study-do') return false;
      const cmd = msg.cmd;
      try {
        if (cmd === 'state') { sendResponse({ ok: true, ...window.CXStudy.state(), cfg: { ...CFG } }); return true; }
        if (cmd === 'apply') { applyMediaCfg(pickMedia()); sendResponse({ ok: true, ...window.CXStudy.state() }); return true; }
        if (cmd === 'next') {
          // 手动 next 也受配置约束：关掉启用/自动下一节就不许点
          if (!CFG.enabled) { sendResponse({ ok: false, reason: '学习引擎已关闭（enabled=false），不推进', gate: 'enabled' }); return true; }
          if (!CFG.autoNext) { sendResponse({ ok: false, reason: '自动下一节已关闭（autoNext=false），不推进', gate: 'autoNext' }); return true; }
          sendResponse({ ok: true, clicked: gotoNextChapter() });
          return true;
        }
        if (cmd === 'scan') { sendResponse({ ok: true, cards: scanCards() }); return true; }
        if (cmd === 'quiz-now') {
          if (!isCourseTaskPointContext()) return false;
          startTaskQuizNow()
            .then((result) => sendResponse({ ok: true, result }))
            .catch((error) => sendResponse({ ok: false, error: String((error && error.message) || error) }));
          return true;
        }
        if (cmd === 'quiz-stop') {
          if (!isCourseTaskPointContext()) return false;
          sendResponse(stopTaskQuizNow());
          return true;
        }
        // 目录帧：主 listener 与 startCatalogEngine 的 listener 会同时注册，
        // 这里也认这两个指令，避免「未知指令 chapters」抢先应答。
        if (cmd === 'chapters') { sendResponse({ ok: true, chapters: readChapters() }); return true; }
        if (cmd === 'click-chapter') { sendResponse(clickChapter(msg.index)); return true; }
      } catch (e) {
        sendResponse({ ok: false, error: String((e && e.message) || e) });
        return true;
      }
      sendResponse({ ok: false, error: '未知指令 ' + cmd });
      return true;
    });
  } catch (_e) { /* ignore */ }

  // dsh-study-cmd：service worker 不启动时，主进程直接向每个 frame 广播指令。
  try {
    document.addEventListener('dsh-study-cmd', (ev) => {
      const cmd = String((ev && ev.detail) || '');
      if (!cmd) return;
      try {
        if (cmd === 'quiz-now') {
          if (!isCourseTaskPointContext()) return;
          startTaskQuizNow().catch((error) => {
            try { console.warn('[学习] 任务点题失败', error); } catch (_e2) {}
          });
          return;
        }
        if (cmd === 'quiz-stop') {
          if (!isCourseTaskPointContext()) return;
          stopTaskQuizNow();
          return;
        }
      } catch (_e3) { /* ignore */ }
    }, true);
  } catch (_e4) { /* ignore */ }

  function startBoot() {
    boot().catch((error) => {
      const detail = String((error && error.stack) || error || '未知错误').slice(0, 500);
      try { console.error('[学习] 启动失败', error); } catch (_e) { /* ignore */ }
      setDomMark('error', { error: detail });
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startBoot, { once: true });
  } else {
    startBoot();
  }
})();
